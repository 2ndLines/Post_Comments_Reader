from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from hashlib import sha256
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.native_x_auth import XOAuthConfig, register_x_auth_route
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError
from pcr_bff.settings import RuntimeSettings

_REDIRECT_URI = "pcr://oauth/x"
_CODE = "fixture-x-code"
_VERIFIER = "verifier_1234567890_abcdef"
_VENDOR_TOKEN = "isolated-provider-token"
_VENDOR_SUBJECT = "fixture-subject"
_CONFIG = XOAuthConfig(client_id="fixture-client", redirect_uris=(_REDIRECT_URI,))


def _client(
    data_dir: Path,
    handler: Callable[[httpx.Request], httpx.Response],
    config: XOAuthConfig = _CONFIG,
) -> TestClient:
    settings = RuntimeSettings(
        data_dir=data_dir,
        auth_secrets={"Global-Region": "fixture-bff-auth"},
        hmac_secrets={"Global-Region": "fixture-bff-hmac"},
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as vendor_client:
            app.state.vendor_client = vendor_client
            yield

    app = FastAPI(lifespan=lifespan)

    @app.exception_handler(GatewayError)
    async def error(_request: Request, exc: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": exc.error_code, "message": exc.message, "trace_id": exc.trace_id},
            status_code=exc.status,
        )

    register_x_auth_route(app, NativeAccountStore(settings, QuotaLedger(data_dir)), config=config)
    return TestClient(app)


def _payload() -> dict[str, str]:
    return {"authorization_code": _CODE, "code_verifier": _VERIFIER, "redirect_uri": _REDIRECT_URI}


def test_x_performs_pkce_then_reuses_the_persisted_account_without_vendor_credentials(
    tmp_path: Path,
) -> None:
    def vendor(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.x.com"
        if request.url.path == "/2/oauth2/token":
            assert request.method == "POST"
            assert parse_qs(request.content.decode()) == {
                "grant_type": ["authorization_code"],
                "code": [_CODE],
                "redirect_uri": [_REDIRECT_URI],
                "code_verifier": [_VERIFIER],
                "client_id": ["fixture-client"],
            }
            assert "authorization" not in request.headers
            return httpx.Response(200, json={"access_token": _VENDOR_TOKEN})
        assert request.url.path == "/2/users/me"
        assert request.headers["authorization"] == f"Bearer {_VENDOR_TOKEN}"
        return httpx.Response(200, json={"data": {"id": _VENDOR_SUBJECT, "name": "X Listener"}})

    with _client(tmp_path, vendor) as client:
        first = client.post("/v2/auth/x", json=_payload())
    with _client(tmp_path, vendor) as client:
        second = client.post("/v2/auth/x", json=_payload())

    assert first.status_code == second.status_code == 200
    assert first.json()["is_new_account"] is True
    assert second.json()["is_new_account"] is False
    assert first.json()["account"]["account_id"] == second.json()["account"]["account_id"]
    assert first.json()["account"]["display_name"] == "X Listener"
    assert first.json()["account"]["home_region"] == "Global-Region"
    assert first.json()["account"]["tier"] == "FREE"
    stored = (tmp_path / "users.json").read_text()
    assert all(
        credential not in stored + first.text for credential in (_CODE, _VERIFIER, _VENDOR_TOKEN)
    )
    assert (
        json.loads(stored)["users"][0]["identities"][0]["provider_sub_hash"]
        == sha256(f"x:{_VENDOR_SUBJECT}".encode()).hexdigest()
    )


@pytest.mark.parametrize(
    ("overrides", "expected_status", "error_code"),
    [
        ({"home_region": "CN-Region"}, 403, "PROVIDER_UNAVAILABLE_IN_REGION"),
        ({"redirect_uri": "pcr://oauth/other"}, 401, "AUTH_REJECTED"),
        ({"code_verifier": "short"}, 401, "AUTH_REJECTED"),
        ({"custom_prompt": "unexpected"}, 401, "AUTH_REJECTED"),
    ],
)
def test_x_rejects_invalid_inputs_before_vendor_contact(
    tmp_path: Path, overrides: dict[str, str], expected_status: int, error_code: str
) -> None:
    def vendor(_request: httpx.Request) -> httpx.Response:
        pytest.fail("Rejected input contacted X")

    with _client(tmp_path, vendor) as client:
        response = client.post("/v2/auth/x", json=_payload() | overrides)
    assert response.status_code == expected_status
    assert response.json()["error_code"] == error_code
    assert not (tmp_path / "users.json").exists()


def test_x_fails_closed_without_redirect_configuration(tmp_path: Path) -> None:
    def vendor(_request: httpx.Request) -> httpx.Response:
        pytest.fail("Incomplete configuration contacted X")

    with _client(tmp_path, vendor, XOAuthConfig(client_id="fixture-client")) as client:
        response = client.post("/v2/auth/x", json=_payload())
    assert response.status_code == 503
    assert not (tmp_path / "users.json").exists()


def test_x_masks_upstream_rejection_and_does_not_follow_redirects(tmp_path: Path) -> None:
    def vendor(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.x.com"
        return httpx.Response(
            302, headers={"Location": "https://other.invalid/"}, text=_VENDOR_TOKEN
        )

    with _client(tmp_path, vendor) as client:
        response = client.post("/v2/auth/x", json=_payload())
    assert response.status_code == 401
    assert response.json()["error_code"] == "AUTH_REJECTED"
    assert _VENDOR_TOKEN not in response.text
