from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from pcr_bff.app import create_app
from pcr_bff.settings import RuntimeSettings


def test_health_reports_gateway_region() -> None:
    settings = RuntimeSettings(deploy_region="CN-Region", dynamic_region_routing=False)
    with TestClient(create_app(settings)) as client:
        response = client.get("/healthz")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "region": "CN-Region",
        "dynamic_region_routing": False,
    }


def test_compatibility_preserves_request_bytes_and_sse_response() -> None:
    body = b'{"a": 1, "b": 2}\n'
    frames = b'event: session_meta\ndata: {"example":true}\n\n'

    def legacy(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.raw_path == b"/v2/streams/orchestrate?mode=a%2Bb"
        assert request.read() == body
        assert request.headers["x-payload-hmac"] == "fixture-signature"
        assert request.headers["host"] == "mobile.example"
        return httpx.Response(
            200,
            content=frames,
            headers={"content-type": "text/event-stream", "x-accel-buffering": "no"},
        )

    settings = RuntimeSettings(legacy_upstream_url="http://127.0.0.1:8877")
    transport = httpx.MockTransport(legacy)
    with TestClient(create_app(settings, legacy_transport=transport)) as client:
        response = client.post(
            "/v2/streams/orchestrate?mode=a%2Bb",
            content=body,
            headers={"host": "mobile.example", "x-payload-hmac": "fixture-signature"},
        )

    assert response.status_code == 200
    assert response.headers["content-type"] == "text/event-stream"
    assert response.headers["x-accel-buffering"] == "no"
    assert response.content == frames


@pytest.mark.parametrize(
    ("origin", "allowed"),
    [("http://localhost:5179", True), ("http://localhost.example", False)],
)
def test_local_preflight_matches_legacy_cors(origin: str, allowed: bool) -> None:
    with TestClient(create_app(RuntimeSettings())) as client:
        response = client.options("/v2/streams/orchestrate", headers={"origin": origin})

    assert response.status_code == 204
    assert response.content == b""
    assert response.headers.get("access-control-allow-origin") == (origin if allowed else None)


@pytest.mark.parametrize("path", ["/v2/feed/recommended", "/v2/account/posts"])
def test_compatibility_reads_from_legacy_without_shared_directory(path: str) -> None:
    settings = RuntimeSettings(
        dynamic_region_routing=False,
        legacy_upstream_url="http://127.0.0.1:8877",
        auth_secrets={"Global-Region": "fixture-key"},
    )
    payload = {"items": [{"post_id": "existing_legacy_post"}]}
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json=payload))
    with TestClient(create_app(settings, legacy_transport=transport)) as client:
        response = client.get(path)

    assert response.status_code == 200
    assert response.json() == payload
