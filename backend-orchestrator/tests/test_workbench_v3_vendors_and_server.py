from __future__ import annotations

import json
import os
import socket
import stat
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient

from orchestrator.app import create_app
from orchestrator.server import (
    OrchestratorServerSettings,
    build_server_app,
    resolve_server_settings,
    run_server,
)


def _sample_billing_cny() -> dict[str, Any]:
    return {
        "currency": "CNY",
        "billing_mode": "PER_1M_TOKENS",
        "input_price_per_1m_tokens": 2.0,
        "cached_input_price_per_1m_tokens": 0.5,
        "output_price_per_1m_tokens": 8.0,
        "price_per_call": 0.0,
    }


def test_server_settings_env_resolution_and_runner_invocation(tmp_path: Path) -> None:
    custom_dir = tmp_path / "orch-data"
    legacy_file = tmp_path / "legacy.secrets.json"
    env_map = {
        "PCR_ORCHESTRATOR_HOST": "127.0.0.1",
        "PCR_ORCHESTRATOR_PORT": "0",
        "PCR_ORCHESTRATOR_DATA_DIR": str(custom_dir),
        "PCR_LEGACY_SECRETS_PATH": str(legacy_file),
    }
    settings = resolve_server_settings(env_map)
    assert settings.host == "127.0.0.1"
    assert settings.port == 0
    assert settings.data_dir == custom_dir
    assert settings.legacy_secrets_path == legacy_file

    empty_legacy = resolve_server_settings(
        {"PCR_ORCHESTRATOR_DATA_DIR": str(custom_dir), "PCR_LEGACY_SECRETS_PATH": "   "}
    )
    assert empty_legacy.legacy_secrets_path is None

    default_settings = resolve_server_settings({})
    assert default_settings.port == 8788
    assert default_settings.data_dir.name == ".runtime-data"

    captured_calls: list[tuple[str, int]] = []

    def fake_runner(_app: Any, *, host: str, port: int, log_level: str) -> None:
        assert log_level == "info"
        captured_calls.append((host, port))

    explicit = OrchestratorServerSettings(
        host="127.0.0.1",
        port=0,
        data_dir=custom_dir,
        legacy_secrets_path=None,
    )
    built = build_server_app(explicit)
    assert built.title.startswith("PCR AI")
    run_server(explicit, runner=fake_runner)
    assert captured_calls == [("127.0.0.1", 0)]


def test_legacy_secrets_migration_and_0600_persistence(tmp_path: Path) -> None:
    legacy_path = tmp_path / ".workbench.secrets.json"
    legacy_payload = {
        "llmVendors": [
            {
                "id": "deepseek-cn",
                "display_name": "DeepSeek V3 CN",
                "vendor_family": "deepseek",
                "region": "CN-Region",
                "protocol": "openai_compatible",
                "base_url": "https://api.deepseek.com/v1/",
                "api_key": "sk-legacy-ds-cn-9876",
                "model_id": "deepseek-chat",
                "enabled": True,
                "priority": 1,
                "timeout_sec": 18.0,
            },
            {
                "id": "qwen-empty",
                "display_name": "Qwen Empty Key",
                "vendor_family": "qwen",
                "region": "CN-Region",
                "protocol": "openai_compatible",
                "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "api_key": "   ",
                "model_id": "qwen-max",
                "enabled": True,
                "priority": 2,
            },
            {
                "id": "gemini-global",
                "display_name": "Gemini Global",
                "vendor_family": "gemini",
                "region": "Global-Region",
                "protocol": "gemini_native",
                "base_url": "https://generativelanguage.googleapis.com",
                "api_key": "AIza-legacy-gem-4321",
                "model_id": "gemini-2.5-flash",
                "enabled": True,
                "priority": 2,
            },
        ]
    }
    legacy_path.write_text(json.dumps(legacy_payload), encoding="utf-8")

    data_dir = tmp_path / "runtime-data"
    client = TestClient(create_app(data_dir=data_dir, legacy_secrets_path=legacy_path))

    vendors_file = data_dir / "llm_vendors.json"
    assert vendors_file.exists()
    assert stat.S_IMODE(vendors_file.stat().st_mode) == 0o600

    res = client.get("/internal/v2/vendors/llm")
    assert res.status_code == 200
    vendors = res.json()["vendors"]
    assert len(vendors) == 2

    by_id = {v["id"]: v for v in vendors}
    assert "qwen-empty" not in by_id
    ds = by_id["deepseek-cn"]
    assert ds["model_id"] == "deepseek-flash"
    assert ds["base_url"] == "https://api.deepseek.com"
    assert ds["has_api_key"] is True
    assert ds["masked_key_preview"] == "***9876"
    assert ds["billing"]["currency"] == "CNY"
    assert "sk-legacy-ds-cn-9876" not in res.text

    gem = by_id["gemini-global"]
    assert gem["model_id"] == "gemini-3.5-flash-lite"
    assert gem["billing"]["currency"] == "USD"

    # Reboot with modified legacy file: existing llm_vendors.json must take precedence
    legacy_path.write_text(json.dumps({"llmVendors": []}), encoding="utf-8")
    reboot_client = TestClient(create_app(data_dir=data_dir, legacy_secrets_path=legacy_path))
    reboot_vendors = reboot_client.get("/internal/v2/vendors/llm").json()["vendors"]
    assert len(reboot_vendors) == 2


def test_vendor_catalog_mandatory_billing_crud_and_region_isolated_key_resolve(
    tmp_path: Path,
) -> None:
    data_dir = tmp_path / "crud-data"
    client = TestClient(create_app(data_dir=data_dir, legacy_secrets_path=None))

    cat_res = client.get("/internal/v2/catalog/llm-vendors")
    assert cat_res.status_code == 200
    preset_keys = {p["vendor_key"] for p in cat_res.json()["presets"]}
    assert {"deepseek", "gemini", "openai", "qwen", "zhipu", "anthropic", "custom"} <= preset_keys

    # Missing billing -> 422
    no_billing = client.post(
        "/internal/v2/vendors/llm",
        json={
            "display_name": "Custom Missing Billing",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-test-1234",
            "model_id": "deepseek-flash",
        },
    )
    assert no_billing.status_code == 422

    # PER_1M_TOKENS missing output_price_per_1m_tokens -> 422
    incomplete_billing = client.post(
        "/internal/v2/vendors/llm",
        json={
            "display_name": "Incomplete Billing",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-test-1234",
            "model_id": "deepseek-flash",
            "billing": {
                "currency": "CNY",
                "billing_mode": "PER_1M_TOKENS",
                "input_price_per_1m_tokens": 2.0,
            },
        },
    )
    assert incomplete_billing.status_code == 422

    # Valid create with PER_1M_TOKENS
    created = client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "llm_ds_cn_01",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek CN Prod",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-secret-cn-0e2f",
            "model_id": "deepseek-flash",
            "priority": 1,
            "billing": _sample_billing_cny(),
            "inference_params": {
                "temperature": 0.15,
                "top_p": 0.9,
                "max_tokens": 1024,
                "thinking_mode": "disabled",
                "thinking_budget_tokens": 0,
                "seed": 42,
            },
        },
    )
    assert created.status_code == 200
    v_obj = created.json()["vendor"]
    assert v_obj["has_api_key"] is True
    assert v_obj["masked_key_preview"] == "***0e2f"

    # Update priority with blank api_key preserves original key
    updated = client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "llm_ds_cn_01",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek CN Updated",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "",
            "model_id": "deepseek-flash",
            "priority": 2,
            "billing": {
                "currency": "CNY",
                "billing_mode": "PER_CALL",
                "price_per_call": 0.015,
            },
        },
    )
    assert updated.status_code == 200
    assert updated.json()["vendor"]["has_api_key"] is True
    assert updated.json()["vendor"]["billing"]["billing_mode"] == "PER_CALL"

    # Resolve linked key: same region 200, cross region 403 REGION_ISOLATION_MISMATCH
    ok_key = client.post(
        "/internal/v2/vendors/resolve-linked-key",
        json={"llm_vendor_id": "llm_ds_cn_01", "expected_region": "CN-Region"},
    )
    assert ok_key.status_code == 200
    assert ok_key.json() == {
        "ok": True,
        "api_key": "sk-secret-cn-0e2f",
        "base_url": "https://api.deepseek.com",
    }

    cross_key = client.post(
        "/internal/v2/vendors/resolve-linked-key",
        json={"llm_vendor_id": "llm_ds_cn_01", "expected_region": "Global-Region"},
    )
    assert cross_key.status_code == 403
    assert "REGION_ISOLATION_MISMATCH" in cross_key.text

    missing_key = client.post(
        "/internal/v2/vendors/resolve-linked-key",
        json={"llm_vendor_id": "nonexistent", "expected_region": "CN-Region"},
    )
    assert missing_key.status_code == 404

    # Delete vendor and verify persistence
    del_res = client.delete("/internal/v2/vendors/llm/llm_ds_cn_01")
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] is True
    assert client.delete("/internal/v2/vendors/llm/llm_ds_cn_01").status_code == 404


def test_probe_saved_and_unsaved_drafts_with_usage_cost_and_inference_params(
    tmp_path: Path,
) -> None:
    captured_bodies: list[tuple[str, dict[str, Any]]] = []

    def mock_handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        body = json.loads(request.content.decode("utf-8"))
        captured_bodies.append((url, body))
        if "api.deepseek.com" in url:
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "OK"}}],
                    "usage": {
                        "prompt_tokens": 12,
                        "prompt_cache_hit_tokens": 0,
                        "completion_tokens": 4,
                    },
                },
            )
        if "generativelanguage.googleapis.com" in url:
            return httpx.Response(
                200,
                json={
                    "steps": [
                        {"type": "model_output", "content": [{"type": "text", "text": "OK"}]}
                    ],
                    "usage": {"input_tokens": 20, "cached_tokens": 5, "output_tokens": 6},
                },
            )
        if "api.anthropic.com" in url:
            return httpx.Response(
                200,
                json={
                    "content": [{"type": "text", "text": "OK"}],
                    "usage": {
                        "input_tokens": 15,
                        "cache_read_input_tokens": 5,
                        "output_tokens": 5,
                    },
                },
            )
        return httpx.Response(401, json={"error": {"message": "Unauthorized"}})

    app = create_app(
        data_dir=tmp_path / "probe-data",
        legacy_secrets_path=None,
        llm_transport=httpx.MockTransport(mock_handler),
    )
    client = TestClient(app)

    # Save DeepSeek vendor and probe by vendor_id
    client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "ds_probe_01",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek Probe",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-ds-probe-key",
            "model_id": "deepseek-flash",
            "billing": _sample_billing_cny(),
            "inference_params": {
                "temperature": 0.3,
                "top_p": 0.85,
                "max_tokens": 512,
                "thinking_mode": "enabled",
                "thinking_budget_tokens": 1024,
                "seed": 7,
            },
        },
    )
    p1 = client.post("/internal/v2/vendors/llm/probe", json={"vendor_id": "ds_probe_01"})
    assert p1.status_code == 200
    d1 = p1.json()
    assert d1["ok"] is True
    assert d1["usage"] == {
        "input_tokens": 12,
        "cached_input_tokens": 0,
        "output_tokens": 4,
        "is_estimated": False,
    }
    assert d1["estimated_cost"] == {"currency": "CNY", "amount": 0.000056}
    assert captured_bodies[0][1]["temperature"] == 0.3
    assert captured_bodies[0][1]["seed"] == 7
    assert captured_bodies[0][1]["thinking"] == {"type": "enabled", "budget_tokens": 1024}

    # Unsaved Gemini draft probe
    p2 = client.post(
        "/internal/v2/vendors/llm/probe",
        json={
            "protocol": "gemini_native",
            "base_url": "https://generativelanguage.googleapis.com",
            "api_key": "AIza-draft-key",
            "model_id": "gemini-3.5-flash-lite",
            "inference_params": {
                "temperature": 0.1,
                "top_p": 0.9,
                "max_tokens": 256,
                "thinking_mode": "disabled",
                "thinking_budget_tokens": 0,
                "seed": 99,
            },
        },
    )
    assert p2.status_code == 200
    assert p2.json()["ok"] is True
    assert p2.json()["usage"]["cached_input_tokens"] == 5
    assert "generation_config" in captured_bodies[1][1]
    assert "temperature" not in captured_bodies[1][1]

    # Unsaved Anthropic draft probe with thinking enabled
    p3 = client.post(
        "/internal/v2/vendors/llm/probe",
        json={
            "protocol": "anthropic_native",
            "base_url": "https://api.anthropic.com",
            "api_key": "sk-ant-draft-key",
            "model_id": "claude-3-7-sonnet-latest",
            "inference_params": {
                "temperature": 0.2,
                "top_p": 0.9,
                "max_tokens": 4096,
                "thinking_mode": "enabled",
                "thinking_budget_tokens": 1024,
            },
        },
    )
    assert p3.status_code == 200
    assert p3.json()["ok"] is True
    assert p3.json()["usage"]["input_tokens"] == 20

    # Error branches: unknown vendor, missing key, 401 upstream, incomplete draft
    p_not_found = client.post("/internal/v2/vendors/llm/probe", json={"vendor_id": "missing_v"})
    assert p_not_found.json()["ok"] is False
    assert p_not_found.json()["error"] == "vendor_not_found"

    p_no_key = client.post(
        "/internal/v2/vendors/llm/probe",
        json={
            "protocol": "openai_compatible",
            "base_url": "https://example.org/v1",
            "api_key": "",
            "model_id": "m1",
        },
    )
    assert p_no_key.json()["error"] == "missing_api_key"

    p_401 = client.post(
        "/internal/v2/vendors/llm/probe",
        json={
            "protocol": "openai_compatible",
            "base_url": "https://bad.example.org/v1",
            "api_key": "sk-bad-key",
            "model_id": "m1",
        },
    )
    assert p_401.json()["ok"] is False
    assert p_401.json()["error"] == "HTTP_401_UNAUTHORIZED"

    p_invalid_draft = client.post("/internal/v2/vendors/llm/probe", json={"api_key": "sk-only"})
    assert p_invalid_draft.status_code == 422

    # Env var data_dir resolution in create_app()
    env_dir = tmp_path / "env-driven-dir"
    old_dir = os.environ.get("PCR_ORCHESTRATOR_DATA_DIR")
    old_leg = os.environ.get("PCR_LEGACY_SECRETS_PATH")
    try:
        os.environ["PCR_ORCHESTRATOR_DATA_DIR"] = str(env_dir)
        os.environ["PCR_LEGACY_SECRETS_PATH"] = ""
        env_client = TestClient(create_app())
        assert env_client.get("/internal/v2/vendors/llm").json()["vendors"] == []
        assert (env_dir / "llm_vendors.json").exists()
    finally:
        if old_dir is None:
            os.environ.pop("PCR_ORCHESTRATOR_DATA_DIR", None)
        else:
            os.environ["PCR_ORCHESTRATOR_DATA_DIR"] = old_dir
        if old_leg is None:
            os.environ.pop("PCR_LEGACY_SECRETS_PATH", None)
        else:
            os.environ["PCR_LEGACY_SECRETS_PATH"] = old_leg


def _pick_free_ephemeral_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def test_real_uvicorn_daemon_ephemeral_port_boot_and_restart_persistence(
    tmp_path: Path,
) -> None:
    port = _pick_free_ephemeral_port()
    data_dir = tmp_path / "daemon-data"
    env = dict(os.environ)
    env["PCR_ORCHESTRATOR_HOST"] = "127.0.0.1"
    env["PCR_ORCHESTRATOR_PORT"] = str(port)
    env["PCR_ORCHESTRATOR_DATA_DIR"] = str(data_dir)
    env["PCR_LEGACY_SECRETS_PATH"] = ""

    base_url = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen(
        [sys.executable, "-m", "orchestrator.server"],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        ready = False
        deadline_sec = time.monotonic() + 8.0
        while time.monotonic() < deadline_sec:
            try:
                r = httpx.get(f"{base_url}/healthz", timeout=0.5)
                if r.status_code == 200:
                    ready = True
                    break
            except httpx.HTTPError:
                time.sleep(0.08)
        assert ready is True

        add_res = httpx.post(
            f"{base_url}/internal/v2/vendors/llm",
            json={
                "id": "daemon_v1",
                "preset_vendor_key": "deepseek",
                "display_name": "Daemon Vendor",
                "region": "CN-Region",
                "protocol": "openai_compatible",
                "base_url": "https://api.deepseek.com",
                "api_key": "sk-daemon-persist-7788",
                "model_id": "deepseek-flash",
                "billing": _sample_billing_cny(),
            },
            timeout=2.0,
        )
        assert add_res.status_code == 200
    finally:
        proc.terminate()
        proc.wait(timeout=5.0)

    # Verify persisted state survives process termination
    reloaded = TestClient(create_app(data_dir=data_dir)).get("/internal/v2/vendors/llm").json()
    assert len(reloaded["vendors"]) == 1
    assert reloaded["vendors"][0]["id"] == "daemon_v1"
    assert reloaded["vendors"][0]["masked_key_preview"] == "***7788"


def test_all_regions_vendor_routing_and_overseas_compliance_guard(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "orch_all_regions")
    client = TestClient(app)

    # Overseas vendor (OpenAI / Gemini) MUST be rejected when configured as ALL-Regions or CN-Region
    bad_openai = client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "illegal_openai_all",
            "preset_vendor_key": "openai",
            "display_name": "Illegal OpenAI ALL",
            "region": "ALL-Regions",
            "protocol": "openai_compatible",
            "base_url": "https://api.openai.com/v1",
            "api_key": "sk-oa-bad-1111",
            "model_id": "gpt-4o-mini",
            "billing": {
                "currency": "USD",
                "billing_mode": "PER_1M_TOKENS",
                "input_price_per_1m_tokens": 0.15,
                "output_price_per_1m_tokens": 0.60,
            },
        },
    )
    assert bad_openai.status_code == 422

    # CN-compliant vendor (Qwen) CAN be configured as ALL-Regions and serves BOTH CN and Global
    ok_qwen = client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "qwen_all_01",
            "preset_vendor_key": "qwen",
            "display_name": "Qwen ALL Regions",
            "region": "ALL-Regions",
            "protocol": "openai_compatible",
            "base_url": "https://maas.qianwenaiapi.com/compatible-mode/v1",
            "api_key": "sk-qwen-all-8888",
            "model_id": "qwen-plus",
            "priority": 1,
            "billing": _sample_billing_cny(),
        },
    )
    assert ok_qwen.status_code == 200
    assert ok_qwen.json()["vendor"]["region"] == "ALL-Regions"

    cn_plan = client.get("/internal/v2/llm/route-plan?region_code=CN-Region").json()
    global_plan = client.get("/internal/v2/llm/route-plan?region_code=Global-Region").json()
    assert cn_plan["roles"][0]["vendor_id"] == "qwen_all_01"
    assert global_plan["roles"][0]["vendor_id"] == "qwen_all_01"
