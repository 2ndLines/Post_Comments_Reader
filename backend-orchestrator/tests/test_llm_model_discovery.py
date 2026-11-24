from __future__ import annotations

from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from orchestrator.app import create_app


def _add_saved_vendor(
    client: TestClient,
    *,
    vendor_id: str,
    protocol: str,
    base_url: str,
    api_key: str,
) -> None:
    resp = client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": vendor_id,
            "preset_vendor_key": "custom",
            "display_name": f"Saved {vendor_id}",
            "region": "Global-Region",
            "protocol": protocol,
            "base_url": base_url,
            "model_id": "placeholder-model",
            "api_key": api_key,
            "enabled": True,
            "priority": 1,
            "roles": ["selector", "translator"],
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


def test_discover_openai_gemini_and_anthropic_models(tmp_path: Path) -> None:
    seen_requests: list[tuple[str, str | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "maas.qianwenaiapi.com" in url:
            seen_requests.append((url, request.headers.get("authorization")))
            assert url == "https://maas.qianwenaiapi.com/compatible-mode/v1/models"
            assert request.headers.get("authorization") == "Bearer sk-qwen-secret-123"
            return httpx.Response(
                200,
                json={
                    "object": "list",
                    "data": [
                        {"id": "qwen-plus", "owned_by": "alibaba"},
                        {"id": "qwen-max", "owned_by": "alibaba"},
                        {"id": "qwen-plus", "owned_by": "alibaba"},
                        {"id": "qwen-image-3.0-pro", "owned_by": "alibaba"},
                        {"id": "fun-asr-flash-2026-06-15", "owned_by": "alibaba"},
                        {"id": "qwen3.7-text-embedding", "owned_by": "alibaba"},
                        {"id": "qwen3.7-text-rerank", "owned_by": "alibaba"},
                        {"id": "qwen-vl-ocr", "owned_by": "alibaba"},
                        {"id": "qwen3.5-omni-plus-realtime", "owned_by": "alibaba"},
                        {"id": "gui-plus", "owned_by": "alibaba"},
                        {"id": "qwen3-tts-flash", "owned_by": "alibaba"},
                    ],
                },
            )
        if "api.rootonly.example" in url:
            seen_requests.append((url, request.headers.get("authorization")))
            if url.endswith("/v1/models"):
                return httpx.Response(
                    200,
                    json={"data": [{"id": "gpt-5-mini", "owned_by": "openai"}]},
                )
            return httpx.Response(404, json={"error": {"message": "not found"}})
        if "generativelanguage.googleapis.com" in url:
            seen_requests.append((url, request.headers.get("x-goog-api-key")))
            assert request.headers.get("x-goog-api-key") == "AIza-test-gemini-key"
            return httpx.Response(
                200,
                json={
                    "models": [
                        {
                            "name": "models/gemini-2.5-flash",
                            "displayName": "Gemini 2.5 Flash",
                            "supportedGenerationMethods": ["generateContent"],
                        },
                        {
                            "name": "models/text-embedding-004",
                            "displayName": "Text Embedding",
                            "supportedGenerationMethods": ["embedContent"],
                        },
                    ]
                },
            )
        if "api.anthropic.com" in url:
            seen_requests.append((url, request.headers.get("x-api-key")))
            assert request.headers.get("x-api-key") == "sk-ant-test-key"
            assert request.headers.get("anthropic-version") == "2023-06-01"
            return httpx.Response(
                200,
                json={
                    "data": [
                        {"id": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5"},
                        {"id": "claude-haiku-4-5", "display_name": "Claude Haiku 4.5"},
                    ]
                },
            )
        return httpx.Response(500, json={"error": "unexpected"})

    app = create_app(data_dir=tmp_path, llm_transport=httpx.MockTransport(handler))
    client = TestClient(app)

    # 1. OpenAI compatible (e.g. Qwen compatible-mode/v1)
    r_qwen = client.post(
        "/internal/v2/vendors/llm/models",
        json={
            "protocol": "openai_compatible",
            "base_url": "https://maas.qianwenaiapi.com/compatible-mode/v1",
            "api_key": "sk-qwen-secret-123",
        },
    )
    assert r_qwen.status_code == 200
    body_qwen = r_qwen.json()
    assert body_qwen["ok"] is True
    assert [m["model_id"] for m in body_qwen["models"]] == ["qwen-max", "qwen-plus"]

    r_qwen_with_tts = client.post(
        "/internal/v2/vendors/llm/models",
        json={
            "protocol": "openai_compatible",
            "base_url": "https://maas.qianwenaiapi.com/compatible-mode/v1",
            "api_key": "sk-qwen-secret-123",
            "include_tts": True,
        },
    )
    assert r_qwen_with_tts.status_code == 200
    assert [m["model_id"] for m in r_qwen_with_tts.json()["models"]] == [
        "qwen-max",
        "qwen-plus",
        "qwen3-tts-flash",
    ]

    # 2. OpenAI root-only URL falls back to /v1/models when /models returns 404
    r_root = client.post(
        "/internal/v2/vendors/llm/models",
        json={
            "protocol": "openai_compatible",
            "base_url": "https://api.rootonly.example",
            "api_key": "sk-root-key",
        },
    )
    assert r_root.status_code == 200
    assert [m["model_id"] for m in r_root.json()["models"]] == ["gpt-5-mini"]

    # 3. Gemini native filters out embedding-only models
    r_gem = client.post(
        "/internal/v2/vendors/llm/models",
        json={
            "protocol": "gemini_native",
            "base_url": "https://generativelanguage.googleapis.com",
            "api_key": "AIza-test-gemini-key",
        },
    )
    assert r_gem.status_code == 200
    assert [m["model_id"] for m in r_gem.json()["models"]] == ["gemini-2.5-flash"]

    # 4. Anthropic native
    r_ant = client.post(
        "/internal/v2/vendors/llm/models",
        json={
            "protocol": "anthropic_native",
            "base_url": "https://api.anthropic.com",
            "api_key": "sk-ant-test-key",
        },
    )
    assert r_ant.status_code == 200
    assert [m["model_id"] for m in r_ant.json()["models"]] == [
        "claude-haiku-4-5",
        "claude-sonnet-4-5",
    ]
    assert len(seen_requests) == 6


def test_discover_models_saved_key_ssrf_and_404_handling(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "saved.vendor.example" in url:
            assert request.headers.get("authorization") == "Bearer sk-stored-secret-999"
            return httpx.Response(200, json={"data": [{"id": "deepseek-chat"}]})
        if "no-models.example" in url:
            return httpx.Response(404, json={"error": {"message": "endpoint disabled"}})
        return httpx.Response(500)

    app = create_app(data_dir=tmp_path, llm_transport=httpx.MockTransport(handler))
    client = TestClient(app)

    _add_saved_vendor(
        client,
        vendor_id="saved_v1",
        protocol="openai_compatible",
        base_url="https://saved.vendor.example/v1",
        api_key="sk-stored-secret-999",
    )

    # Reuses saved API key when api_key is omitted
    r_saved = client.post(
        "/internal/v2/vendors/llm/models",
        json={"vendor_id": "saved_v1"},
    )
    assert r_saved.status_code == 200
    assert r_saved.json()["ok"] is True
    assert [m["model_id"] for m in r_saved.json()["models"]] == ["deepseek-chat"]

    # Blocks private/loopback hosts
    r_ssrf = client.post(
        "/internal/v2/vendors/llm/models",
        json={
            "protocol": "openai_compatible",
            "base_url": "http://127.0.0.1:8080/v1",
            "api_key": "sk-any",
        },
    )
    assert r_ssrf.status_code == 200
    assert r_ssrf.json()["ok"] is False
    assert r_ssrf.json()["error"] == "invalid_base_url"

    # Friendly 404 diagnostic when /models is not exposed
    r_404 = client.post(
        "/internal/v2/vendors/llm/models",
        json={
            "protocol": "openai_compatible",
            "base_url": "https://no-models.example/v1",
            "api_key": "sk-secret-never-echoed",
        },
    )
    assert r_404.status_code == 200
    body_404 = r_404.json()
    assert body_404["ok"] is False
    assert body_404["error"] == "HTTP_404_MODELS_UNSUPPORTED"
    assert "sk-secret-never-echoed" not in body_404["error_detail"]
