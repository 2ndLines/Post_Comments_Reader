from __future__ import annotations

import base64
import hmac
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.x509.oid import NameOID, ObjectIdentifier
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError, Principal, SecurityGate
from pcr_bff.settings import RuntimeSettings

_NOW_MS = 1_800_000_000_000
_NOW = datetime.fromtimestamp(_NOW_MS / 1_000, tz=UTC)
_AUTH = b"fixture-storekit-bearer-key"
_HMAC = b"fixture-storekit-request-key"
_REGION = "Global-Region"
_PRODUCT = "com.pcr.global.plus.monthly"
_BUNDLE = "com.pcr.app"
_PATH = "/v2/billing/apple/verify"
_TRANSACTION = "fixture-transaction"


def _b64(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def _token(claims: dict[str, object], key: ec.EllipticCurvePrivateKey, **headers: object) -> str:
    header = _b64(json.dumps({"alg": "ES256"} | headers).encode())
    payload = _b64(json.dumps(claims).encode())
    signature_der = key.sign(f"{header}.{payload}".encode(), ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(signature_der)
    return f"{header}.{payload}.{_b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"


def _claims(**changes: object) -> dict[str, object]:
    defaults: dict[str, object] = {
        "transactionId": _TRANSACTION,
        "originalTransactionId": "fixture-chain",
        "bundleId": _BUNDLE,
        "productId": _PRODUCT,
        "purchaseDate": _NOW_MS - 1_000,
        "expiresDate": _NOW_MS + 7_200_000,
        "environment": "Sandbox",
    }
    return defaults | changes


def _write_users(data_dir: Path, *account_ids: str) -> None:
    users = [
        {
            "account_id": account_id,
            "email": f"{account_id}@example.org",
            "username": "Fixture user",
            "home_region": _REGION,
            "subscription_tier": "FREE",
            "erased": False,
        }
        for account_id in account_ids
    ]
    (data_dir / "users.json").write_text(
        json.dumps({"version": 1, "users": users}), encoding="utf-8"
    )


def _signed_payload(token: str, account_id: str, nonce: str) -> tuple[bytes, dict[str, str]]:
    payload = json.dumps({"signed_transaction_jws": token, "expected_product_id": _PRODUCT})
    claims = {
        "sub": account_id,
        "home_region": _REGION,
        "tier": "FREE",
        "exp_sec": _NOW_MS // 1000 + 86_400,
    }
    encoded = _b64(json.dumps(claims).encode())
    signature = hmac.digest(_AUTH, encoded.encode(), "sha256").hex()
    raw_body = payload.encode()
    timestamp = str(_NOW_MS // 1000)
    prefix = "\n".join(("POST", _PATH, _REGION, timestamp, nonce, "")).encode()
    return raw_body, {
        "Authorization": f"Bearer {encoded}.{signature}",
        "X-Trace-ID": "test-billing-trace",
        "X-Region-Code": _REGION,
        "X-Timestamp": timestamp,
        "X-Nonce": nonce,
        "X-Device-Attest": "test-device-attestation",
        "X-Payload-HMAC": hmac.digest(_HMAC, prefix + raw_body, "sha256").hex(),
    }


def _client(data_dir: Path, ledger: QuotaLedger) -> TestClient:
    from pcr_bff.native_billing import register_native_billing

    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def handle_error(_request: Request, exc: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": exc.error_code, "message": exc.message, "trace_id": exc.trace_id},
            status_code=exc.status,
        )

    settings = RuntimeSettings(data_dir=data_dir)
    gate = SecurityGate(
        _REGION, True, {_REGION: _AUTH.decode()}, {_REGION: _HMAC.decode()}, lambda: _NOW_MS
    )
    register_native_billing(
        app, settings, gate, NativeAccountStore(settings, ledger), now_epoch_ms=lambda: _NOW_MS
    )
    return TestClient(app)


def _pin_key(monkeypatch: pytest.MonkeyPatch) -> ec.EllipticCurvePrivateKey:
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    monkeypatch.setenv("NODE_ENV", "development")
    monkeypatch.setenv("PCR_STOREKIT_JWS_VERIFY", "1")
    monkeypatch.setenv("PCR_STOREKIT_PUBLIC_KEY_PEM", pem.decode())
    monkeypatch.delenv("PCR_STOREKIT_TRUSTED_ROOTS_PEM", raising=False)
    return key


def test_signed_transaction_is_idempotent_after_restart_and_bound_to_account(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    private_key = _pin_key(monkeypatch)
    _write_users(tmp_path, "fixture-a", "fixture-b")
    jws = _token(_claims(), private_key)
    ledger = QuotaLedger(tmp_path)
    with _client(tmp_path, ledger) as client:
        body, headers = _signed_payload(jws, "fixture-a", "fixture-nonce-first")
        granted = client.post(_PATH, content=body, headers=headers)
        assert granted.status_code == 200
        assert granted.json() == {
            "upgraded": True,
            "idempotent_replay": False,
            "tier": "PLUS",
            "remaining_quota_ms": 36_000_000,
            "monthly_quota_ms": 36_000_000,
            "transaction_id": _TRANSACTION,
            "product_id": _PRODUCT,
        }
    users = json.loads((tmp_path / "users.json").read_text(encoding="utf-8"))["users"]
    assert [record["subscription_tier"] for record in users] == ["PLUS", "FREE"]
    filename = tmp_path / "billing_transactions.json"
    original_disk = filename.read_bytes()
    assert jws.encode() not in original_disk
    assert b"fixture-a" not in original_disk
    assert ledger.deduct_synthesized_duration_ms("fixture-a", 2000) == 35_998_000

    with _client(tmp_path, QuotaLedger(tmp_path)) as restarted:
        body, headers = _signed_payload(jws, "fixture-a", "fixture-nonce-replay")
        replay = restarted.post(_PATH, content=body, headers=headers)
        assert replay.status_code == 200
        assert replay.json()["idempotent_replay"] is True
        assert replay.json()["remaining_quota_ms"] == 35_998_000
        renewal = _token(_claims(transactionId="fixture-renewal"), private_key)
        body, headers = _signed_payload(renewal, "fixture-b", "fixture-nonce-other")
        conflict = restarted.post(_PATH, content=body, headers=headers)
        assert conflict.status_code == 409
        assert conflict.json()["error_code"] == "TRANSACTION_ALREADY_CLAIMED"
    assert filename.read_bytes() == original_disk


def test_revoked_subscription_is_rejected_without_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    signing_key = _pin_key(monkeypatch)
    _write_users(tmp_path, "fixture-a")
    ledger = QuotaLedger(tmp_path)
    jws = _token(_claims(revocationDate=_NOW_MS), signing_key)
    with _client(tmp_path, ledger) as client:
        body, headers = _signed_payload(jws, "fixture-a", "fixture-nonce-revoke")
        refused = client.post(_PATH, content=body, headers=headers)
        assert refused.status_code == 403
        assert refused.json()["error_code"] == "STOREKIT_TRANSACTION_REVOKED"
    assert not (tmp_path / "billing_transactions.json").exists()


def _certificate(
    name: str,
    key: ec.EllipticCurvePrivateKey,
    issuer: x509.Certificate | None,
    issuer_key: ec.EllipticCurvePrivateKey,
    *,
    ca: bool,
    oid: str | None = None,
) -> x509.Certificate:
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer.subject if issuer is not None else subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(_NOW - timedelta(days=1))
        .not_valid_after(_NOW + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(not ca, False, False, False, False, ca, ca, False, False), critical=True
        )
    )
    if oid is not None:
        extension = x509.UnrecognizedExtension(ObjectIdentifier(oid), b"\x05\x00")
        certificate = certificate.add_extension(extension, critical=False)
    return certificate.sign(issuer_key, hashes.SHA256())


def test_production_chain_requires_configured_root_and_bound_apple_account(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from pcr_bff.native_billing import storekit_app_account_token

    monkeypatch.setenv("NODE_ENV", "production")
    monkeypatch.setenv("PCR_STOREKIT_JWS_VERIFY", "0")
    monkeypatch.delenv("PCR_STOREKIT_PUBLIC_KEY_PEM", raising=False)
    monkeypatch.delenv("PCR_STOREKIT_TRUSTED_ROOTS_PEM", raising=False)
    _write_users(tmp_path, "fixture-a")

    root_key = ec.generate_private_key(ec.SECP256R1())
    root = _certificate("offline fixture root", root_key, None, root_key, ca=True)
    issuer_key = ec.generate_private_key(ec.SECP256R1())
    issuer = _certificate(
        "offline fixture issuer",
        issuer_key,
        root,
        root_key,
        ca=True,
        oid="1.2.840.113635.100.6.2.1",
    )
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    leaf = _certificate(
        "offline fixture leaf",
        leaf_key,
        issuer,
        issuer_key,
        ca=False,
        oid="1.2.840.113635.100.6.11.1",
    )
    chain = [
        base64.b64encode(cert.public_bytes(serialization.Encoding.DER)).decode()
        for cert in (leaf, issuer, root)
    ]
    principal = Principal("fixture-a", _REGION, "FREE", "fixture-hash")
    bound = storekit_app_account_token(principal)
    token = _token(_claims(environment="Production", appAccountToken=bound), leaf_key, x5c=chain)
    with _client(tmp_path, QuotaLedger(tmp_path)) as client:
        body, headers = _signed_payload(token, "fixture-a", "fixture-no-trust-root")
        assert client.post(_PATH, content=body, headers=headers).status_code == 401

    monkeypatch.setenv(
        "PCR_STOREKIT_TRUSTED_ROOTS_PEM", root.public_bytes(serialization.Encoding.PEM).decode()
    )
    with _client(tmp_path, QuotaLedger(tmp_path)) as client:
        token_without_binding = _token(_claims(environment="Production"), leaf_key, x5c=chain)
        body, headers = _signed_payload(token_without_binding, "fixture-a", "fixture-no-binding")
        missing = client.post(_PATH, content=body, headers=headers)
        assert missing.status_code == 403
        assert missing.json()["error_code"] == "STOREKIT_ACCOUNT_MISMATCH"
        body, headers = _signed_payload(token, "fixture-a", "fixture-trusted-binding")
        assert client.post(_PATH, content=body, headers=headers).status_code == 200
