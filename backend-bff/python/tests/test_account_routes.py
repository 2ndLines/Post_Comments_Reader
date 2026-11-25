import base64
import hmac
import json
from pathlib import Path

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.account_routes import register_account_routes
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError, SecurityGate
from pcr_bff.settings import RuntimeSettings

_NOW_MS = 1_800_000_000_000
_REGION = "Global-Region"
_KEY = "account-route-fixture-key"
_ACCOUNT_ID = "account-route-test-id"
_PATH = "/v2/account/me"


def _headers() -> dict[str, str]:
    claims = {"sub": _ACCOUNT_ID, "home_region": _REGION, "tier": "FREE", "exp_sec": 1_800_000_300}
    encoded = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=")
    signature = hmac.digest(_KEY.encode(), encoded, "sha256").hex()
    return {"Authorization": f"Bearer {encoded.decode()}.{signature}", "X-Trace-ID": "trace-test"}


def _client(data_dir: Path | None = None) -> TestClient:
    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def gateway_error(_request: Request, exc: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": exc.error_code, "message": exc.message, "trace_id": exc.trace_id},
            status_code=exc.status,
        )

    settings = RuntimeSettings(data_dir=data_dir, dynamic_region_routing=True)
    gate = SecurityGate(_REGION, True, auth_secrets={_REGION: _KEY}, now_epoch_ms=lambda: _NOW_MS)
    register_account_routes(app, settings, gate)
    return TestClient(app)


def _write_users(data_dir: Path, *users: dict[str, object]) -> None:
    (data_dir / "users.json").write_text(
        json.dumps({"version": 1, "users": users}), encoding="utf-8"
    )


def test_me_uses_persisted_metadata_and_account_usage(tmp_path: Path) -> None:
    ios_prefs: dict[str, object] = {
        "language_prefs": {
            "target_lang": "en-US",
            "passthrough_langs": ["en-US"],
            "per_post_override": "AUTO",
        },
        "default_cache_domain": "PRIVATE",
    }
    _write_users(
        tmp_path,
        {"account_id": "other-test-account", "email": "other@local.invalid", "erased": True},
        {
            "account_id": _ACCOUNT_ID,
            "email": "account-test@local.invalid",
            "username": "Test Listener",
            "home_region": "CN-Region",
            "subscription_tier": "PLUS",
            "erased": False,
            "ios_prefs": ios_prefs,
            "password_hash_hex": "fixture-hash-field",
        },
    )
    ledger = QuotaLedger(tmp_path)
    ledger.set_remaining_quota_ms(_ACCOUNT_ID, 2100, "PLUS")
    assert ledger.precheck_and_increment_daily(_ACCOUNT_ID, "PLUS").allowed

    with _client(tmp_path) as client:
        response = client.get(_PATH, headers=_headers())
        assert response.status_code == 200
        assert response.json() == {
            "account": {
                "account_id": _ACCOUNT_ID,
                "display_name": "Test Listener",
                "email": "account-test@local.invalid",
                "home_region": "CN-Region",
                "tier": "PLUS",
                "remaining_quota_ms": 2100,
                "monthly_quota_ms": 36_000_000,
                "daily_calls_used": 1,
                "daily_limit": 60,
                "erased": False,
            },
            "ios_prefs": ios_prefs,
        }
        assert client.get(_PATH, headers=_headers()).json() == response.json()


def test_me_without_user_record_uses_token_and_default_profile() -> None:
    with _client() as client:
        response = client.get(_PATH, headers=_headers())
        assert response.status_code == 200
        assert response.json() == {
            "account": {
                "account_id": _ACCOUNT_ID,
                "display_name": "Listener",
                "email": f"{_ACCOUNT_ID}@local.invalid",
                "home_region": _REGION,
                "tier": "FREE",
                "remaining_quota_ms": 1_800_000,
                "monthly_quota_ms": 1_800_000,
                "daily_calls_used": 0,
                "daily_limit": 60,
                "erased": False,
            }
        }


@pytest.mark.parametrize("from_ledger", [True, False])
def test_me_denies_erased_accounts(tmp_path: Path, from_ledger: bool) -> None:
    if from_ledger:
        QuotaLedger(tmp_path).erase_user_ledger(_ACCOUNT_ID)
    else:
        _write_users(
            tmp_path,
            {"account_id": _ACCOUNT_ID, "email": "account-test@local.invalid", "erased": True},
        )
    with _client(tmp_path) as client:
        response = client.get(_PATH, headers=_headers())
        assert response.status_code == 401
        assert response.json() == {
            "error_code": "ACCOUNT_ERASED",
            "message": "Account has been erased.",
            "trace_id": "trace-test",
        }


def test_me_preserves_gateway_authentication_errors() -> None:
    with _client() as client:
        unauthenticated = client.get(_PATH)
        assert unauthenticated.status_code == 401
        assert unauthenticated.json()["error_code"] == "INVALID_AUTH_TOKEN"
        wrong_region = client.get(_PATH, headers={**_headers(), "X-Region-Code": "CN-Region"})
        assert wrong_region.status_code == 403
        assert wrong_region.json()["error_code"] == "REGION_TOKEN_MISMATCH"
