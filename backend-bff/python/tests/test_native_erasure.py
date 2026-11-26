from __future__ import annotations

import base64
import hmac
import json
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from starlette.responses import JSONResponse

from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.native_erasure import register_erasure_route
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError, SecurityGate
from pcr_bff.settings import RuntimeSettings

_PATH = "/v2/account/erasure"
_REGION = "Global-Region"
_USER = "usr_erasure_fixture"
_OTHER = "usr_other_fixture"
_AUTH_KEY = "fixture auth key"
_HMAC_KEY = "fixture payload key"
_TIME_SEC = 1_800_000_000
_TRACE_ID = "trace_native_erasure"


def _scope(account_id: str) -> str:
    return sha256(f"scope_v26||{account_id}".encode()).hexdigest()


def _headers(nonce: str, body: bytes = b"") -> dict[str, str]:
    claims = {"sub": _USER, "home_region": _REGION, "tier": "FREE", "exp_sec": _TIME_SEC + 1000}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=")
    token_sig = hmac.digest(_AUTH_KEY.encode(), payload, "sha256").hex()
    canonical = f"DELETE\n{_PATH}\n{_REGION}\n{_TIME_SEC}\n{nonce}\n".encode() + body
    return {
        "Authorization": f"Bearer {payload.decode()}.{token_sig}",
        "X-Trace-ID": _TRACE_ID,
        "X-Region-Code": _REGION,
        "X-Device-Attest": "fixture-attestation",
        "X-Timestamp": str(_TIME_SEC),
        "X-Nonce": nonce,
        "X-Payload-HMAC": hmac.digest(_HMAC_KEY.encode(), canonical, "sha256").hex(),
    }


def _app(
    data_dir: Path | None,
    erase_streams: Callable[[str], tuple[int, int]],
    ledger: QuotaLedger,
    *,
    erase_billing: Callable[[str], int] | None = None,
) -> FastAPI:
    settings = RuntimeSettings(
        data_dir=data_dir, auth_secrets={_REGION: _AUTH_KEY}, hmac_secrets={_REGION: _HMAC_KEY}
    )
    security = SecurityGate(
        _REGION,
        auth_secrets=settings.auth_secrets,
        hmac_secrets=settings.hmac_secrets,
        now_epoch_ms=lambda: _TIME_SEC * 1000,
    )
    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def gateway_error(_request: Request, error: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": error.error_code, "trace_id": error.trace_id}, error.status
        )

    register_erasure_route(
        app,
        settings,
        security,
        ledger,
        erase_streams,
        account_store=NativeAccountStore(settings, ledger),
        erase_billing=erase_billing,
    )
    return app


def _write_snapshots(path: Path) -> None:
    users = [
        {"account_id": _USER, "password_hash_hex": "fixture digest", "erased": False},
        {"account_id": _OTHER, "password_hash_hex": "other digest", "erased": False},
    ]
    workspaces = {"version": 2, "retention_hours": 72, "workspaces": {_USER: [], _OTHER: []}}
    billing = {
        "version": 1,
        "transactions": {
            "transaction-1": {"account_scope_hash": _scope(_USER)},
            "transaction-2": {"account_scope_hash": _scope(_OTHER)},
        },
    }
    (path / "users.json").write_text(json.dumps({"version": 1, "users": users}))
    (path / "user_workspaces.json").write_text(json.dumps(workspaces))
    (path / "billing_transactions.json").write_text(json.dumps(billing))
    for user in (_USER, _OTHER):
        audio = path / "user-audio" / user
        audio.mkdir(parents=True)
        (audio / "clip.bin").write_bytes(b"synthetic test audio")


def test_signed_erasure_clears_only_signed_account_and_persists_tombstone(tmp_path: Path) -> None:
    _write_snapshots(tmp_path)
    ledger = QuotaLedger(tmp_path)
    ledger.ensure_account_initialized(_USER, "FREE")
    ledger.ensure_account_initialized(_OTHER, "FREE")
    revoked: list[str] = []

    def erase_streams(account_scope_hash: str) -> tuple[int, int]:
        revoked.append(account_scope_hash)
        return (1, 2) if len(revoked) == 1 else (0, 0)

    raw_body = b'{"name":"not interpreted"}\n'
    with TestClient(_app(tmp_path, erase_streams, ledger)) as client:
        response = client.request(
            "DELETE", _PATH, headers=_headers("nonce_erasure_first", raw_body), content=raw_body
        )
        assert response.status_code == 200
        assert response.json() == {
            "erased": True,
            "wiped_ledger_entries": 1,
            "wiped_sessions": 1,
            "wiped_private_slices": 2,
            "trace_id": _TRACE_ID,
            "user_erased": True,
        }
        second = client.delete(_PATH, headers=_headers("nonce_erasure_second"))
        assert second.status_code == 200
        assert second.json()["wiped_ledger_entries"] == 0

    assert revoked == [_scope(_USER), _scope(_USER)]
    assert QuotaLedger(tmp_path).is_account_erased(_USER)
    assert not QuotaLedger(tmp_path).is_account_erased(_OTHER)
    users = json.loads((tmp_path / "users.json").read_bytes())["users"]
    assert users[0]["erased"]
    assert users[0]["password_hash_hex"] == ""
    assert not users[1]["erased"]
    workspace = json.loads((tmp_path / "user_workspaces.json").read_bytes())
    assert workspace == {"version": 2, "retention_hours": 72, "workspaces": {_OTHER: []}}
    billing = json.loads((tmp_path / "billing_transactions.json").read_bytes())
    assert billing["transactions"] == {"transaction-2": {"account_scope_hash": _scope(_OTHER)}}
    assert not (tmp_path / "user-audio" / _USER).exists()
    assert (tmp_path / "user-audio" / _OTHER / "clip.bin").exists()


def test_rejected_signature_does_not_erase_account() -> None:
    ledger = QuotaLedger()
    ledger.ensure_account_initialized(_USER, "FREE")

    def unexpected_erase(_account_scope_hash: str) -> tuple[int, int]:
        raise AssertionError("Stream erasure must not run on authentication failure")

    with TestClient(_app(None, unexpected_erase, ledger)) as client:
        response = client.delete(_PATH, headers=_headers("nonce_erasure_invalid", b"wrong body"))
    assert response.status_code == 401
    assert not ledger.is_account_erased(_USER)


def test_shared_billing_store_is_called_after_account_revocation(tmp_path: Path) -> None:
    _write_snapshots(tmp_path)
    ledger = QuotaLedger(tmp_path)
    calls: list[str] = []

    def erase_billing(account_scope_hash: str) -> int:
        calls.append(account_scope_hash)
        users = json.loads((tmp_path / "users.json").read_bytes())["users"]
        assert users[0]["erased"]
        assert ledger.is_account_erased(_USER)
        return 1

    with TestClient(
        _app(tmp_path, lambda _scope: (0, 0), ledger, erase_billing=erase_billing)
    ) as client:
        result = client.delete(_PATH, headers=_headers("nonce_shared_billing"))
    assert result.status_code == 200
    assert calls == [_scope(_USER)]


def test_corrupt_snapshot_reports_storage_failure_and_allows_retry(tmp_path: Path) -> None:
    _write_snapshots(tmp_path)
    workspace = tmp_path / "user_workspaces.json"
    original = workspace.read_bytes()
    corrupt = b"private fixture unavailable for logging"
    workspace.write_bytes(corrupt)
    ledger = QuotaLedger(tmp_path)
    with TestClient(_app(tmp_path, lambda _scope: (0, 0), ledger)) as client:
        failed = client.delete(_PATH, headers=_headers("nonce_erasure_failure"))
        assert failed.status_code == 503
        assert failed.json()["error_code"] == "ACCOUNT_ERASURE_UNAVAILABLE"
        assert corrupt not in failed.content
        assert workspace.read_bytes() == corrupt
        workspace.write_bytes(original)
        retried = client.delete(_PATH, headers=_headers("nonce_erasure_retry"))
        assert retried.status_code == 200
        assert retried.json()["user_erased"]
