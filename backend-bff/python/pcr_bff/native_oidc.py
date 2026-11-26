from __future__ import annotations

import asyncio
import base64
import json
import math
import os
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from hashlib import sha256
from typing import Annotated, Literal, cast

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError

from pcr_bff.native_auth import _auth_trace_id
from pcr_bff.native_auth_models import DisplayName, Region
from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.security import GatewayError

Provider = Literal["apple", "google"]
_Token = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8192)]
_Nonce = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]
_Code = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2048)]


class _IdentityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    nonce: _Nonce | None = None
    display_name: DisplayName | None = None
    home_region: Region | None = None


class _AppleRequest(_IdentityRequest):
    identity_token: _Token
    authorization_code: _Code


class _GoogleRequest(_IdentityRequest):
    id_token: _Token


def _audiences(source: str) -> tuple[str, ...]:
    return tuple(value for item in source.split(",") if (value := item.strip()))


@dataclass(frozen=True, slots=True)
class OidcConfig:
    apple_audiences: tuple[str, ...] = ()
    google_audiences: tuple[str, ...] = ()
    apple_jwks_url: str = "https://appleid.apple.com/auth/keys"
    google_jwks_url: str = "https://www.googleapis.com/oauth2/v3/certs"
    jwks_cache_ttl_ms: int = 3_600_000

    @classmethod
    def from_env(cls) -> OidcConfig:
        return cls(
            apple_audiences=_audiences(os.environ.get("PCR_APPLE_AUDIENCES", "")),
            google_audiences=_audiences(os.environ.get("PCR_GOOGLE_AUDIENCES", "")),
        )


@dataclass(frozen=True, slots=True)
class _Policy:
    issuers: tuple[str, ...]
    audiences: tuple[str, ...]
    jwks_url: str


@dataclass(frozen=True, slots=True)
class VerifiedOidcIdentity:
    provider_sub_hash: str
    email: str | None
    email_verified: bool
    display_name: str | None


@dataclass(frozen=True, slots=True)
class _JwksBucket:
    keys: dict[str, rsa.RSAPublicKey]
    expires_at_epoch_ms: int


def _auth_error(message: str, trace_id: str) -> GatewayError:
    return GatewayError(401, "AUTH_REJECTED", message, trace_id)


def _decode_b64(value: str) -> bytes:
    return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)


def _parts(raw: str, trace_id: str) -> tuple[str, str, str]:
    try:
        token = raw if "." in raw else _decode_b64(raw).decode().strip()
        header, payload, signature = token.split(".")
    except (ValueError, UnicodeError):
        raise _auth_error("Invalid identity token format.", trace_id) from None
    if not header or not payload or not signature:
        raise _auth_error("Invalid identity token format.", trace_id)
    return header, payload, signature


def _json_object(source: str, trace_id: str) -> dict[str, object]:
    try:
        value: object = json.loads(_decode_b64(source))
    except (ValueError, RecursionError):
        raise _auth_error("Invalid identity token payload.", trace_id) from None
    if not isinstance(value, dict):
        raise _auth_error("Invalid identity token payload.", trace_id)
    return value


def _audience_ok(value: object, expected: tuple[str, ...]) -> bool:
    if isinstance(value, str):
        return value in expected
    return isinstance(value, list) and any(
        isinstance(aud, str) and aud in expected for aud in value
    )


def _check_expiry(expiry: object, now_ms: int, trace_id: str) -> None:
    if not isinstance(expiry, (int, float)) or isinstance(expiry, bool):
        raise _auth_error("Missing identity token expiry.", trace_id)
    if (isinstance(expiry, float) and not math.isfinite(expiry)) or expiry <= now_ms / 1000:
        raise _auth_error("Identity token has expired.", trace_id)


def _check_claims(
    claims: dict[str, object], policy: _Policy, nonce: str | None, now_ms: int, trace_id: str
) -> str:
    subject = claims.get("sub")
    if not isinstance(subject, str) or not subject.strip():
        raise _auth_error("Missing identity subject claim.", trace_id)
    _check_expiry(claims.get("exp"), now_ms, trace_id)
    if claims.get("iss") not in policy.issuers:
        raise _auth_error("Identity token issuer mismatch.", trace_id)
    if not _audience_ok(claims.get("aud"), policy.audiences):
        raise _auth_error("Identity token audience mismatch.", trace_id)
    if nonce and claims.get("nonce") not in (nonce, sha256(nonce.encode()).hexdigest()):
        raise _auth_error("Identity token nonce mismatch.", trace_id)
    return subject.strip()


def _identity(provider: Provider, subject: str, claims: dict[str, object]) -> VerifiedOidcIdentity:
    value = claims.get("email")
    email = value.strip().lower() if isinstance(value, str) else ""
    if len(email) > 160 or re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email) is None:
        email = ""
    verified = claims.get("email_verified")
    name = claims.get("name")
    return VerifiedOidcIdentity(
        provider_sub_hash=sha256(f"{provider}:{subject}".encode()).hexdigest(),
        email=email or None,
        email_verified=verified is True or verified == "true",
        display_name=(name.strip()[:80] or None) if isinstance(name, str) else None,
    )


def _rsa_key(entry: object) -> tuple[str, rsa.RSAPublicKey] | None:
    if not isinstance(entry, dict) or entry.get("kty") != "RSA":
        return None
    if entry.get("alg") not in (None, "RS256") or entry.get("use") not in (None, "sig"):
        return None
    kid, modulus, exponent = (entry.get(field) for field in ("kid", "n", "e"))
    if not isinstance(kid, str) or not isinstance(modulus, str) or not isinstance(exponent, str):
        return None
    if not kid or len(modulus) > 1400 or len(exponent) > 12:
        return None
    try:
        n = int.from_bytes(_decode_b64(modulus), "big")
        e = int.from_bytes(_decode_b64(exponent), "big")
        if n.bit_length() < 2048:
            return None
        return (kid, rsa.RSAPublicNumbers(e, n).public_key())
    except ValueError:
        return None


class OidcVerifier:
    def __init__(
        self,
        client: httpx.AsyncClient,
        config: OidcConfig | None = None,
        *,
        now_epoch_ms: Callable[[], int] | None = None,
    ) -> None:
        config = config or OidcConfig.from_env()
        self._client = client
        self._now_ms = now_epoch_ms or (lambda: time.time_ns() // 1_000_000)
        self._cache_ttl_ms = config.jwks_cache_ttl_ms
        self._policies: dict[Provider, _Policy] = {
            "apple": _Policy(
                ("https://appleid.apple.com",), config.apple_audiences, config.apple_jwks_url
            ),
            "google": _Policy(
                ("https://accounts.google.com", "accounts.google.com"),
                config.google_audiences,
                config.google_jwks_url,
            ),
        }
        self._cache: dict[Provider, _JwksBucket] = {}
        self._locks = {provider: asyncio.Lock() for provider in self._policies}

    async def _fetch(self, url: str) -> dict[str, rsa.RSAPublicKey]:
        try:
            response = await self._client.get(
                url, headers={"Accept": "application/json"}, timeout=5, follow_redirects=False
            )
            response.raise_for_status()
            parsed: object = response.json()
        except (httpx.HTTPError, ValueError, RecursionError):
            return {}
        keys = parsed.get("keys") if isinstance(parsed, dict) else None
        if not isinstance(keys, list):
            return {}
        return dict(key for entry in keys if (key := _rsa_key(entry)) is not None)

    async def _key(self, provider: Provider, kid: str) -> rsa.RSAPublicKey | None:
        seen = self._cache.get(provider)
        async with self._locks[provider]:
            latest = self._cache.get(provider)
            now_ms = self._now_ms()
            if latest is not None and latest.expires_at_epoch_ms > now_ms:
                if kid in latest.keys or seen is not latest:
                    return latest.keys.get(kid)
            fresh = await self._fetch(self._policies[provider].jwks_url)
            if fresh:
                self._cache[provider] = _JwksBucket(fresh, now_ms + self._cache_ttl_ms)
            return fresh.get(kid)

    async def verify(
        self, provider: Provider, raw: str, nonce: str | None, trace_id: str
    ) -> VerifiedOidcIdentity:
        header_b64, payload_b64, signature_b64 = _parts(raw, trace_id)
        header = _json_object(header_b64, trace_id)
        claims = _json_object(payload_b64, trace_id)
        kid = header.get("kid")
        if (
            header.get("alg") != "RS256"
            or not isinstance(kid, str)
            or not kid
            or header.get("crit")
        ):
            raise _auth_error("Unsupported OIDC token algorithm.", trace_id)
        if not self._policies[provider].audiences:
            raise _auth_error("Identity token audience mismatch.", trace_id)
        key = await self._key(provider, kid)
        if key is None:
            raise _auth_error("OIDC signing key not found.", trace_id)
        self._verify_signature(key, f"{header_b64}.{payload_b64}", signature_b64, trace_id)
        subject = _check_claims(claims, self._policies[provider], nonce, self._now_ms(), trace_id)
        return _identity(provider, subject, claims)

    @staticmethod
    def _verify_signature(
        key: rsa.RSAPublicKey, signed: str, signature_b64: str, trace_id: str
    ) -> None:
        try:
            signature = _decode_b64(signature_b64)
        except ValueError:
            raise _auth_error("Malformed OIDC signature.", trace_id) from None
        try:
            key.verify(signature, signed.encode("ascii"), padding.PKCS1v15(), hashes.SHA256())
        except (ValueError, InvalidSignature):
            raise _auth_error("OIDC signature verification failed.", trace_id) from None


async def _handle_identity(
    request: Request,
    provider: Provider,
    store: NativeAccountStore,
    verifier: OidcVerifier | None,
) -> dict[str, object]:
    trace_id = _auth_trace_id(request)
    model = _AppleRequest if provider == "apple" else _GoogleRequest
    try:
        data = model.model_validate_json(await request.body())
        if any(getattr(data, field) is None for field in data.model_fields_set):
            raise ValueError("Null credential field")
    except (ValidationError, ValueError):
        raise _auth_error(
            f"Invalid {provider.title()} sign-in credential payload.", trace_id
        ) from None
    if provider == "google" and (data.home_region == "CN-Region" or _china_gateway(store)):
        raise GatewayError(
            403,
            "PROVIDER_UNAVAILABLE_IN_REGION",
            "Google sign-in is only supported in Global-Region.",
            trace_id,
        )
    verifier = verifier or cast(OidcVerifier, request.app.state.oidc_verifier)
    token = data.identity_token if isinstance(data, _AppleRequest) else data.id_token
    identity = await verifier.verify(provider, token, data.nonce, trace_id)
    return await run_in_threadpool(
        store.upsert_verified_identity,
        provider=provider,
        provider_sub_hash=identity.provider_sub_hash,
        email=identity.email,
        email_verified=identity.email_verified,
        display_name=data.display_name or identity.display_name,
        home_region="Global-Region" if provider == "google" else data.home_region,
        trace_id=trace_id,
    )


def _china_gateway(store: NativeAccountStore) -> bool:
    return store.settings.deploy_region == "CN-Region" and not store.settings.dynamic_region_routing


def register_oidc_routes(
    app: FastAPI, store: NativeAccountStore, verifier: OidcVerifier | None = None
) -> None:
    @app.post("/v2/auth/apple")
    async def apple(request: Request) -> dict[str, object]:
        return await _handle_identity(request, "apple", store, verifier)

    @app.post("/v2/auth/google")
    async def google(request: Request) -> dict[str, object]:
        return await _handle_identity(request, "google", store, verifier)
