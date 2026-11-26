from __future__ import annotations

import json
from hashlib import sha256
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from pcr_bff.native_audio import NativeAudioCache
from pcr_bff.native_macos_tts import MacOsSayTtsProvider
from pcr_bff.native_ops_config import register_ops_config
from pcr_bff.native_tts import AudioChunk
from pcr_bff.security import GatewayError

_ROUTING = "/v2/ops/routing/config"
_PUBLIC_CACHE = "/v2/ops/cache/public"


def _app(data_dir: Path, cache: NativeAudioCache) -> FastAPI:
    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def gateway_error(request: Request, error: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": error.error_code, "message": error.message, "trace_id": error.trace_id},
            status_code=error.status,
        )

    register_ops_config(app, data_dir, cache)
    return app


def test_routing_config_reads_legacy_snapshot_and_persists_normalized_patch(tmp_path: Path) -> None:
    path = tmp_path / "routing_policy.json"
    path.write_text(json.dumps({"t_hedge_ms": 510, "updated_at_ms": 123}))
    with TestClient(_app(tmp_path, NativeAudioCache(tmp_path))) as client:
        initial = client.get(_ROUTING)
        changed = client.put(
            _ROUTING,
            json={"policy": {"public_whitelist_domains": [" News.Example ", "news.example"]}},
        )
    assert initial.status_code == 200
    assert initial.json()["config"]["t_hedge_ms"] == 510
    assert initial.json()["updated_at_ms"] == 123
    assert changed.status_code == 200
    assert changed.json()["public_whitelist_domains"] == ["news.example"]
    assert changed.json()["policy"] == changed.json()["config"]
    assert json.loads(path.read_text()) == changed.json()["policy"]
    assert path.stat().st_mode & 0o777 == 0o600

    with TestClient(_app(tmp_path, NativeAudioCache(tmp_path))) as restarted:
        assert restarted.get(_ROUTING).json() == changed.json()


def test_invalid_routing_patch_does_not_change_file(tmp_path: Path) -> None:
    path = tmp_path / "routing_policy.json"
    previous = '{"public_domain_whitelist":[]}'
    path.write_text(previous)
    with TestClient(_app(tmp_path, NativeAudioCache(tmp_path))) as client:
        response = client.put(
            _ROUTING,
            json={"t_hedge_ms": "450", "public_domain_whitelist": ["fictional.example"]},
            headers={"X-Trace-ID": "trace_ops_input"},
        )
    assert response.status_code == 400
    assert response.json()["error_code"] == "INVALID_ROUTING_CONFIG"
    assert response.json()["trace_id"] == "trace_ops_input"
    assert path.read_text() == previous


def test_public_cache_reports_synthesis_metrics_and_clears_only_public_cache(
    tmp_path: Path,
) -> None:
    key = "pub_aud_v24_" + "f" * 64
    content = b"public fixture"
    chunk = AudioChunk(content, 450, sha256(content).hexdigest())
    cache = NativeAudioCache(tmp_path)
    cache.put_public(key, chunk)
    cache.record_public_lookup(hit=False)
    cache.record_public_lookup(hit=True)
    cache.open_private_session("task-fixture", "scope-fixture", "Global-Region", 4_000_000_000_000)
    cache.put_private("task-fixture", "u1", chunk)

    restarted = NativeAudioCache(tmp_path)
    with TestClient(_app(tmp_path, restarted)) as client:
        assert client.get(_PUBLIC_CACHE).json() == {
            "public_cache_stats": {
                "entry_count": 1,
                "total_bytes": len(content),
                "hit_count": 1,
                "miss_count": 1,
                "hit_rate_pct": 50,
            }
        }
    with TestClient(_app(tmp_path, cache)) as client:
        cleared = client.delete(_PUBLIC_CACHE)
    assert cleared.status_code == 200
    assert cleared.json() == {
        "cleared": True,
        "removed_entries": 1,
        "freed_bytes": len(content),
        "public_cache_stats": dict.fromkeys(
            ("entry_count", "total_bytes", "hit_count", "miss_count", "hit_rate_pct"), 0
        ),
    }
    assert restarted.get_public(key) is None
    assert not (tmp_path / "public-audio-cache" / f"{key}.audio").exists()
    assert cache.has_private("task-fixture", ("u1",))


async def _macos_unavailable(provider: MacOsSayTtsProvider) -> bool:
    return False


def test_routing_simulation_prices_configured_vendors_and_respects_region(
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setattr(MacOsSayTtsProvider, "is_available", _macos_unavailable)
    baseline = {
        "display_name": "Fixture voice",
        "model_id": "fixture-voice-v1",
        "protocol": "minimax_t2a",
        "region": "CN-Region",
        "base_url": "https://cn-fixture.invalid",
        "enabled": True,
        "api_key": "fixture-private-token",
        "billing": {"currency": "USD", "billing_mode": "PER_10K_CHARS", "price_rate": 4.0},
    }
    (tmp_path / "tts_vendors.json").write_text(
        json.dumps(
            {
                "version": 1,
                "vendors": [
                    {**baseline, "id": "cn-vendor", "priority": 2},
                    {**baseline, "id": "other-vendor", "priority": 1, "region": "Global-Region"},
                    {
                        **baseline,
                        "id": "cn-linked",
                        "priority": 3,
                        "api_key": "",
                        "linked_llm_vendor_id": "internal-fixture",
                    },
                ],
            }
        )
    )
    with TestClient(_app(tmp_path, NativeAudioCache(tmp_path))) as client:
        result = client.post(
            "/v2/ops/routing/simulate",
            json={
                "region_code": "CN-Region",
                "subscription_tier": "PRO",
                "char_count": 1000,
                "expected_cache_hit_rate_pct": 25,
            },
        )
    assert result.status_code == 200
    payload = result.json()
    assert payload["primary_vendor_id"] == "cn-vendor"
    assert payload["secondary_vendor_id"] == "cn-linked"
    assert payload["route_reason"] == "multi_vendor_primary_with_same_region_failover"
    assert payload["max_concurrent_posts_within_budget"] == 2
    assert [(row["vendor_id"], row["role_in_chain"]) for row in payload["candidates"]] == [
        ("other-vendor", "INELIGIBLE"),
        ("cn-vendor", "PRIMARY"),
        ("cn-linked", "SECONDARY"),
    ]
    row = payload["candidates"][1]
    assert [
        row["single_post_raw_cost_cny"],
        row["single_post_net_cost_cny"],
        row["single_post_saved_cny"],
        row["ten_k_posts_net_cost_cny"],
        row["ten_k_posts_net_cost_usd"],
    ] == [2.88, 2.16, 0.72, 21600, 3000]
    assert "fixture-private-token" not in result.text
    assert "internal-fixture" not in result.text


def test_routing_simulation_uses_legacy_catalog_contract_when_no_vendors_exist(
    tmp_path: Path,
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setattr(MacOsSayTtsProvider, "is_available", _macos_unavailable)
    with TestClient(_app(tmp_path, NativeAudioCache(tmp_path))) as client:
        result = client.post("/v2/ops/routing/simulate", json={})
    assert result.status_code == 200
    payload = result.json()
    assert len(payload["candidates"]) == 7
    assert payload["primary_vendor_id"] == "ref_openai_speech"
    assert payload["secondary_vendor_id"] == "ref_elevenlabs"
