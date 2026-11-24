from __future__ import annotations

import json
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from orchestrator.app import create_app


def _add_vendor(
    client: TestClient,
    *,
    vendor_id: str,
    protocol: str,
    base_url: str,
    model_id: str,
    priority: int,
    roles: list[str],
    region: str = "Global-Region",
) -> None:
    resp = client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": vendor_id,
            "preset_vendor_key": "openai" if protocol == "openai_compatible" else "gemini",
            "display_name": f"Vendor {vendor_id}",
            "region": region,
            "protocol": protocol,
            "base_url": base_url,
            "model_id": model_id,
            "api_key": f"sk-test-{vendor_id}",
            "enabled": True,
            "priority": priority,
            "roles": roles,
            "timeout_ms": 5000,
            "billing": {
                "currency": "USD",
                "billing_mode": "PER_1M_TOKENS",
                "input_price_per_1m_tokens": 0.5,
                "output_price_per_1m_tokens": 1.5,
            },
        },
    )
    assert resp.status_code == 200


def test_standard_llm_router_api_failover_preferred_and_503(tmp_path: Path) -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        calls.append(url)
        if "primary.mock" in url:
            return httpx.Response(500, json={"error": {"message": "upstream overloaded"}})
        if "backup.mock" in url:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": json.dumps(
                                    {
                                        "title": "Clean Routed Title",
                                        "excerpt": "Concise routed summary without noise.",
                                    }
                                )
                            }
                        }
                    ],
                    "usage": {"prompt_tokens": 42, "completion_tokens": 18},
                },
            )
        if "preferred.mock" in url:
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "Preferred vendor reply"}}],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 5},
                },
            )
        return httpx.Response(503, json={"error": {"message": "down"}})

    transport = httpx.MockTransport(handler)
    app = create_app(data_dir=tmp_path, legacy_secrets_path=None, llm_transport=transport)
    client = TestClient(app)

    # 1. No vendors configured -> 503 LLM_NO_AVAILABLE_PROVIDER
    empty_res = client.post(
        "/internal/v2/llm/completions",
        json={
            "region_code": "Global-Region",
            "role_slot": "selector",
            "messages": [{"role": "user", "content": "Summarize this thread."}],
        },
    )
    assert empty_res.status_code == 503
    assert empty_res.json()["error_code"] == "LLM_NO_AVAILABLE_PROVIDER"

    # 2. Configure primary (fails 500) + cross-role backup (succeeds) + preferred vendor
    _add_vendor(
        client,
        vendor_id="primary-global",
        protocol="openai_compatible",
        base_url="https://primary.mock/v1",
        model_id="gpt-primary",
        priority=1,
        roles=["selector"],
    )
    _add_vendor(
        client,
        vendor_id="backup-global",
        protocol="openai_compatible",
        base_url="https://backup.mock/v1",
        model_id="gpt-backup",
        priority=2,
        roles=["translator"],
    )
    _add_vendor(
        client,
        vendor_id="preferred-global",
        protocol="openai_compatible",
        base_url="https://preferred.mock/v1",
        model_id="gpt-preferred",
        priority=3,
        roles=["selector"],
    )

    plan_res = client.get("/internal/v2/llm/route-plan", params={"region_code": "Global-Region"})
    assert plan_res.status_code == 200
    assert plan_res.json()["strict_region"] == "Global-Region"

    # Primary fails -> auto failover to next available provider
    routed_res = client.post(
        "/internal/v2/llm/completions",
        json={
            "ephemeral_task_id": "tsk_feed_summary_1",
            "region_code": "Global-Region",
            "role_slot": "selector",
            "response_format": "json_object",
            "messages": [
                {"role": "system", "content": "Return JSON with title and excerpt."},
                {"role": "assistant", "content": "Ready."},
                {"role": "user", "content": "Thread content here."},
            ],
        },
    )
    assert routed_res.status_code == 200
    routed = routed_res.json()
    assert routed["provider_id"] == "preferred-global"
    assert routed["fallback_used"] is True
    assert len(routed["attempts"]) == 2
    assert routed["attempts"][0]["ok"] is False
    assert routed["attempts"][1]["ok"] is True

    # Explicit preferred vendor via /v1/llm/completions alias
    pref_res = client.post(
        "/v1/llm/completions",
        json={
            "region_code": "Global-Region",
            "role_slot": "selector",
            "preferred_vendor_id": "backup-global",
            "response_format": "json_object",
            "messages": [{"role": "user", "content": "Summarize."}],
        },
    )
    assert pref_res.status_code == 200
    pref = pref_res.json()
    assert pref["provider_id"] == "backup-global"
    assert pref["fallback_used"] is False
    assert pref["route_reason"] == "preferred_vendor_explicit"
    assert pref["usage"]["input_tokens"] == 42

    # All providers fail when cross-role fallback disabled and only failing primary targeted
    fail_app = create_app(
        data_dir=tmp_path / "fail_all",
        legacy_secrets_path=None,
        llm_transport=httpx.MockTransport(lambda _: httpx.Response(503, text="unavailable")),
    )
    fail_client = TestClient(fail_app)
    _add_vendor(
        fail_client,
        vendor_id="only-failing",
        protocol="openai_compatible",
        base_url="https://down.mock/v1",
        model_id="down-model",
        priority=1,
        roles=["selector"],
    )
    all_fail = fail_client.post(
        "/internal/v2/llm/completions",
        json={
            "region_code": "Global-Region",
            "role_slot": "selector",
            "allow_cross_role_fallback": False,
            "messages": [{"role": "user", "content": "Hi"}],
        },
    )
    assert all_fail.status_code == 503
    assert all_fail.json()["error_code"] == "LLM_ALL_PROVIDERS_FAILED"
    assert len(all_fail.json()["attempts"]) == 1
    assert len(calls) >= 3
