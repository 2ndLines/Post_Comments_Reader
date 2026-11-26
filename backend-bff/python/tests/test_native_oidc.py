from __future__ import annotations

import base64
import json
from hashlib import sha256
from pathlib import Path

import httpx
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.native_auth_models import RegisterUserRequest
from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.native_oidc import OidcConfig, OidcVerifier, register_oidc_routes
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError
from pcr_bff.settings import RuntimeSettings

NOW_SEC = 1_800_000_000
APPLE_ISS = "https://appleid.apple.com"
GOOGLE_ISS = "https://accounts.google.com"
AUDIENCE = "acceptance-ios-app"
KEY_ID = "acceptance-provider-key"


def _encoded(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _integer(value: int) -> str:
    return _encoded(value.to_bytes((value.bit_length() + 7) // 8, "big"))


@pytest.fixture(scope="module")
def key() -> rsa.RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _token(key: rsa.RSAPrivateKey, issuer: str, **claims: object) -> str:
    header = _encoded(json.dumps({"alg": "RS256", "kid": KEY_ID}).encode())
    payload = _encoded(
        json.dumps(
            {"iss": issuer, "aud": AUDIENCE, "sub": "subject-fixture", "exp": NOW_SEC + 30} | claims
        ).encode()
    )
    signed = f"{header}.{payload}"
    signature = key.sign(signed.encode(), padding.PKCS1v15(), hashes.SHA256())
    return f"{signed}.{_encoded(signature)}"


def _app(key: rsa.RSAPrivateKey, store: NativeAccountStore, fetches: list[str]) -> FastAPI:
    app = FastAPI()
    numbers = key.public_key().public_numbers()

    async def jwks(request: httpx.Request) -> httpx.Response:
        fetches.append(request.url.host or "")
        return httpx.Response(
            200,
            json={
                "keys": [
                    {
                        "kty": "RSA",
                        "kid": KEY_ID,
                        "alg": "RS256",
                        "use": "sig",
                        "n": _integer(numbers.n),
                        "e": _integer(numbers.e),
                    }
                ]
            },
        )

    @app.exception_handler(GatewayError)
    async def on_error(_request: Request, exc: GatewayError) -> JSONResponse:
        return JSONResponse({"error_code": exc.error_code, "message": exc.message}, exc.status)

    client = httpx.AsyncClient(transport=httpx.MockTransport(jwks), trust_env=False)
    verifier = OidcVerifier(
        client,
        OidcConfig(apple_audiences=(AUDIENCE,), google_audiences=(AUDIENCE,)),
        now_epoch_ms=lambda: NOW_SEC * 1000,
    )
    register_oidc_routes(app, store, verifier)
    return app


def _store(tmp_path: Path) -> NativeAccountStore:
    region = "Global-Region"
    settings = RuntimeSettings(
        data_dir=tmp_path,
        auth_secrets={region: "fixture-auth"},
        hmac_secrets={region: "fixture-hmac"},
    )
    return NativeAccountStore(settings, QuotaLedger(tmp_path))


def test_apple_verifies_rs256_and_nonce_with_wrapped_token_and_persists_account(
    key: rsa.RSAPrivateKey, tmp_path: Path
) -> None:
    fetches: list[str] = []
    app = _app(key, _store(tmp_path), fetches)
    nonce = "fixture-nonce"
    token = _token(key, APPLE_ISS, nonce=sha256(nonce.encode()).hexdigest())
    wrapped = base64.b64encode(token.encode()).decode()
    data = {"identity_token": wrapped, "authorization_code": "fixture-code", "nonce": nonce}
    with TestClient(app) as client:
        created = client.post("/v2/auth/apple", json=data)
        assert created.status_code == 200
        first = created.json()
        assert first["is_new_account"] is True
        assert first["account"]["tier"] == "FREE"
        assert first["account"]["email"].endswith("@privaterelay.appleid.local")
        denied = client.post("/v2/auth/apple", json=data | {"nonce": "wrong"})
        assert denied.status_code == 401
        assert denied.json()["error_code"] == "AUTH_REJECTED"
    assert fetches == ["appleid.apple.com"]
    with TestClient(_app(key, _store(tmp_path), [])) as restarted:
        existing = restarted.post("/v2/auth/apple", json=data).json()
    assert existing["account"]["account_id"] == first["account"]["account_id"]
    assert existing["is_new_account"] is False
    persisted = json.loads((tmp_path / "users.json").read_bytes())["users"][0]
    assert persisted["apple_sub_hash"] == sha256(b"apple:subject-fixture").hexdigest()
    assert token not in json.dumps(persisted)


def test_google_links_verified_email_only_and_blocks_cn(
    key: rsa.RSAPrivateKey, tmp_path: Path
) -> None:
    store = _store(tmp_path)
    email = "existing@example.org"
    existing = RegisterUserRequest(email=email)
    outcome = store.register(existing, "trace_fixture")
    stored = json.loads((tmp_path / "users.json").read_bytes())["users"][0]
    assert "user" in outcome
    fetches: list[str] = []
    token = _token(key, GOOGLE_ISS, email=email, email_verified=True)
    other = _token(key, GOOGLE_ISS, sub="other-subject", email=email, email_verified=False)
    with TestClient(_app(key, store, fetches)) as client:
        blocked = client.post(
            "/v2/auth/google", json={"id_token": token, "home_region": "CN-Region"}
        )
        assert blocked.status_code == 403
        assert not fetches
        linked = client.post("/v2/auth/google", json={"id_token": token})
        assert linked.status_code == 200
        assert linked.json()["account"]["account_id"] == stored["account_id"]
        assert linked.json()["is_new_account"] is False
        isolated = client.post("/v2/auth/google", json={"id_token": other})
        assert isolated.status_code == 200
        assert isolated.json()["account"]["account_id"] != stored["account_id"]
        assert isolated.json()["account"]["email"].endswith("@unverified.identity.local")
    assert fetches == ["www.googleapis.com"]


@pytest.mark.parametrize(
    "claim", [{"aud": "another-application"}, {"exp": NOW_SEC}, {"iss": "https://issuer.invalid"}]
)
def test_signed_token_with_wrong_claim_is_rejected_before_provisioning(
    key: rsa.RSAPrivateKey, tmp_path: Path, claim: dict[str, object]
) -> None:
    token = _token(key, GOOGLE_ISS, **claim)
    with TestClient(_app(key, _store(tmp_path), [])) as client:
        response = client.post("/v2/auth/google", json={"id_token": token})
        assert response.status_code == 401
        assert response.json()["error_code"] == "AUTH_REJECTED"
        assert token not in response.text
    assert not (tmp_path / "users.json").exists()


def test_token_signed_by_an_unrelated_key_does_not_provision_account(
    key: rsa.RSAPrivateKey, tmp_path: Path
) -> None:
    unrelated = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    with TestClient(_app(key, _store(tmp_path), [])) as client:
        response = client.post("/v2/auth/google", json={"id_token": _token(unrelated, GOOGLE_ISS)})
    assert response.status_code == 401
    assert not (tmp_path / "users.json").exists()
