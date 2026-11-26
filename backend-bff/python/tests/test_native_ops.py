import gzip
from collections.abc import AsyncIterator

import httpx
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from pcr_bff.app import create_app
from pcr_bff.settings import RuntimeSettings


def test_workbench_proxy_forwards_only_registered_orchestrator_apis(
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setenv("NODE_ENV", "development")

    def upstream(request: httpx.Request) -> httpx.Response:
        assert request.url.raw_path == b"/internal/v2/vendors/llm?region=CN-Region"
        assert "authorization" not in request.headers
        assert "cookie" not in request.headers
        return httpx.Response(200, json={"vendors": []})

    app = create_app(
        RuntimeSettings(enable_ops_routes=True),
        orchestrator_transport=httpx.MockTransport(upstream),
    )
    with TestClient(app) as client:
        response = client.get(
            "/v2/ops/orchestrator/vendors/llm?region=CN-Region",
            headers={"Authorization": "fixture", "Cookie": "fixture=1"},
        )
        forbidden = client.post("/v2/ops/orchestrator/vendors/resolve-linked-key", json={})

    assert response.json() == {"vendors": []}
    assert forbidden.status_code == 403
    assert forbidden.json()["error_code"] == "FORBIDDEN_PROXY_PATH"


def test_workbench_proxy_is_absent_in_production_even_with_enable_flag(
    monkeypatch: MonkeyPatch,
) -> None:
    monkeypatch.setenv("NODE_ENV", "production")
    monkeypatch.setenv("PCR_ENABLE_OPS_ROUTES", "1")
    with TestClient(create_app(RuntimeSettings.from_env())) as client:
        response = client.get("/v2/ops/orchestrator/healthz")
    assert response.status_code == 404


class _CompressedJson(httpx.AsyncByteStream):
    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield gzip.compress(b'{"status":"ok"}')


def test_workbench_proxy_decodes_upstream_encoding_before_returning_json() -> None:
    response = httpx.Response(
        200,
        stream=_CompressedJson(),
        headers={
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
        },
    )
    app = create_app(
        RuntimeSettings(enable_ops_routes=True),
        orchestrator_transport=httpx.MockTransport(lambda _: response),
    )
    with TestClient(app) as client:
        forwarded = client.get("/v2/ops/orchestrator/healthz")
    assert forwarded.status_code == 200
    assert forwarded.json() == {"status": "ok"}
