from __future__ import annotations

import json
import stat
from concurrent.futures import ThreadPoolExecutor
from hashlib import pbkdf2_hmac
from pathlib import Path

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError, SecurityGate
from pcr_bff.settings import RuntimeSettings

_REGION = "Global-Region"
_AUTH_KEY = "auth-fixture-only"
_HMAC_KEY = "signing-fixture-only"
_PASSWORD = "fixture-password-for-hash"


@pytest.fixture(autouse=True)
def local_runtime(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NODE_ENV", "development")


def _gate(settings: RuntimeSettings) -> SecurityGate:
    return SecurityGate(
        settings.deploy_region,
        settings.dynamic_region_routing,
        settings.auth_secrets,
        settings.hmac_secrets,
    )


def _client(settings: RuntimeSettings, ledger: QuotaLedger | None = None) -> TestClient:
    from pcr_bff.native_auth import register_native_auth

    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def handle_error(_request: Request, exc: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": exc.error_code, "message": exc.message, "trace_id": exc.trace_id},
            status_code=exc.status,
        )

    register_native_auth(app, settings, _gate(settings), ledger)
    return TestClient(app)


def _settings(data_dir: Path, *, dynamic: bool = True) -> RuntimeSettings:
    return RuntimeSettings(
        data_dir=data_dir,
        dynamic_region_routing=dynamic,
        auth_secrets={_REGION: _AUTH_KEY, "CN-Region": _AUTH_KEY},
        hmac_secrets={_REGION: _HMAC_KEY, "CN-Region": _HMAC_KEY},
    )


def _register(client: TestClient) -> tuple[dict[str, object], dict[str, str]]:
    response = client.post(
        "/v2/auth/register",
        json={
            "email": " Demo@Example.org ",
            "username": " Listener ",
            "password": _PASSWORD,
            "home_region": _REGION,
            "subscription_tier": "PLUS",
        },
    )
    assert response.status_code == 201
    body = response.json()
    return body["user"], body["session"]


def test_register_and_restart_login_use_existing_wire_and_store(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    with _client(settings) as client:
        user, session = _register(client)
        assert user["email"] == "demo@example.org"
        assert user["username"] == "Listener"
        assert user["subscription_tier"] == "PLUS"
        assert user["remaining_quota_ms"] == 36_000_000
        assert user["session"] == session
        assert session["hmac_signing_key"] == _HMAC_KEY
        principal = _gate(settings).authorize_bearer(
            {"Authorization": f"Bearer {session['access_token']}"}
        )
        assert principal.user_id == user["account_id"]

    path = tmp_path / "users.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    raw = path.read_text(encoding="utf-8")
    assert _PASSWORD not in raw
    stored = json.loads(raw)["users"][0]
    assert stored["password_iterations"] == 100_000
    assert (
        stored["password_hash_hex"]
        == pbkdf2_hmac(
            "sha256", _PASSWORD.encode(), bytes.fromhex(stored["password_salt_hex"]), 100_000
        ).hex()
    )

    with _client(settings) as restarted:
        logged_in = restarted.post(
            "/v2/auth/login", json={"email": "Demo@example.org", "password": _PASSWORD}
        )
        assert logged_in.status_code == 200
        assert logged_in.json()["user"]["account_id"] == user["account_id"]
        denied = restarted.post(
            "/v2/auth/login", json={"email": "Demo@example.org", "password": "incorrect"}
        )
        assert denied.status_code == 401
        assert denied.json()["error_code"] == "INVALID_CREDENTIALS"


def test_legacy_password_store_login_and_erased_record(tmp_path: Path) -> None:
    salt = bytes.fromhex("000102030405060708090a0b0c0d0e0f")
    user = {
        "account_id": "usr_fixture",
        "email": "legacy@example.org",
        "username": "Legacy",
        "home_region": _REGION,
        "subscription_tier": "FREE",
        "password_salt_hex": salt.hex(),
        "password_hash_hex": pbkdf2_hmac("sha256", _PASSWORD.encode(), salt, 100_000).hex(),
        "password_iterations": 100_000,
        "erased": False,
    }
    user_file = tmp_path / "users.json"
    user_file.write_text(json.dumps({"version": 1, "users": [user]}), encoding="utf-8")
    request = {"email": "legacy@example.org", "password": _PASSWORD}
    with _client(_settings(tmp_path)) as client:
        accepted = client.post("/v2/auth/login", json=request)
        assert accepted.status_code == 200
        assert accepted.json()["user"]["account_id"] == "usr_fixture"
        user["erased"] = True
        user_file.write_text(json.dumps({"version": 1, "users": [user]}), encoding="utf-8")
        denied = client.post("/v2/auth/login", json=request)
        assert denied.status_code == 401


def test_duplicate_and_missing_key_do_not_write_new_accounts(tmp_path: Path) -> None:
    with _client(_settings(tmp_path)) as client:
        _register(client)
        duplicate = client.post(
            "/v2/auth/register", json={"email": "DEMO@example.org", "password": _PASSWORD}
        )
        assert duplicate.status_code == 409
        assert duplicate.json()["error_code"] == "EMAIL_ALREADY_REGISTERED"

    stored_path = tmp_path / "users.json"
    before = stored_path.read_bytes()
    with _client(RuntimeSettings(data_dir=tmp_path)) as client:
        result = client.post(
            "/v2/auth/register", json={"email": "new@example.org", "password": _PASSWORD}
        )
        assert result.status_code == 503
    assert stored_path.read_bytes() == before


def test_fixed_region_and_invalid_lookup_do_not_write_an_account(tmp_path: Path) -> None:
    with _client(_settings(tmp_path, dynamic=False)) as client:
        cross_region = client.post(
            "/v2/auth/register",
            json={"email": "demo@example.org", "password": _PASSWORD, "home_region": "CN-Region"},
        )
        assert cross_region.status_code == 403
        assert cross_region.json()["error_code"] == "HOME_REGION_MISMATCH"
        rejected = client.post(
            "/v2/auth/register", json={"email": "invalid", "password": _PASSWORD}
        )
        assert rejected.status_code == 400
        assert rejected.json()["error_code"] == "INVALID_REGISTER_PAYLOAD"
    assert not (tmp_path / "users.json").exists()


def test_concurrent_registration_cannot_allocate_two_accounts_for_one_email(tmp_path: Path) -> None:
    with _client(_settings(tmp_path)) as client, ThreadPoolExecutor(max_workers=2) as pool:

        def request() -> int:
            response = client.post(
                "/v2/auth/register", json={"email": "demo@example.org", "password": _PASSWORD}
            )
            return int(response.status_code)

        pending = [pool.submit(request) for _ in range(2)]
        assert sorted(result.result() for result in pending) == [201, 409]


def test_preferences_use_signed_principal_and_share_quota(tmp_path: Path) -> None:
    ledger = QuotaLedger(tmp_path)
    with _client(_settings(tmp_path), ledger) as client:
        user, session = _register(client)
        account_id = user["account_id"]
        assert isinstance(account_id, str)
        ledger.deduct_synthesized_duration_ms(account_id, 2_000)
        authorization = {"Authorization": f"Bearer {session['access_token']}"}
        updated = client.patch(
            "/v2/account/preferences",
            json={"default_cache_domain": "PRIVATE", "tau_lineage": 0.5},
            headers=authorization,
        )
        assert updated.status_code == 200
        body = updated.json()
        assert body["account"]["remaining_quota_ms"] == 35_998_000
        assert body["ios_prefs"]["default_cache_domain"] == "PRIVATE"
        assert body["ios_prefs"]["c_batch_comments"] == 70
        invalid = client.patch(
            "/v2/account/preferences",
            json={"default_cache_domain": "PRIVATE", "prompt": "invalid"},
            headers=authorization,
        )
        assert invalid.status_code == 400
        assert invalid.json()["error_code"] == "INVALID_PREFERENCES_PAYLOAD"

    with _client(_settings(tmp_path)) as restarted:
        updated = restarted.patch(
            "/v2/account/preferences", json={"c_batch_comments": 80}, headers=authorization
        )
        assert updated.status_code == 200
        assert updated.json()["ios_prefs"]["default_cache_domain"] == "PRIVATE"


def test_logout_acknowledgement_and_production_password_gate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("NODE_ENV", "production")
    with _client(_settings(tmp_path)) as client:
        body = {"email": "demo@example.org", "password": _PASSWORD}
        assert client.post("/v2/auth/register", json=body).status_code == 404
        assert client.post("/v2/auth/login", json=body).status_code == 404
        logged_out = client.post("/v2/auth/logout", json={"account_id": "  usr_fixture  "})
        assert logged_out.json() == {"logged_out": True, "account_id": "usr_fixture"}
        assert client.post("/v2/auth/logout").json() == {"logged_out": True, "account_id": None}


def test_account_erasure_clears_authentication_material_without_debiting_quota(
    tmp_path: Path,
) -> None:
    from pcr_bff.native_auth_store import NativeAccountStore

    settings = _settings(tmp_path)
    ledger = QuotaLedger(tmp_path)
    with _client(settings, ledger) as client:
        user, _ = _register(client)
        account_id = user["account_id"]
        assert isinstance(account_id, str)
        store = NativeAccountStore(settings, ledger)
        assert store.erase_account(account_id)
        assert not store.erase_account("absent")
        denied = client.post(
            "/v2/auth/login", json={"email": "demo@example.org", "password": _PASSWORD}
        )
        assert denied.status_code == 401
        assert ledger.get_remaining_quota_ms(account_id, "PLUS") == 36_000_000

    record = json.loads((tmp_path / "users.json").read_text(encoding="utf-8"))["users"][0]
    assert record["erased"] is True
    assert record["updated_at_ms"] == record["erased_at_ms"]
    assert record["password_hash_hex"] == record["password_salt_hex"] == ""
    assert record["identities"] == []
    assert record["apple_sub_hash"] is None
