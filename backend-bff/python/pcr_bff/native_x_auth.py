from __future__ import annotations

import os
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Annotated, cast
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError, field_validator

from pcr_bff.native_auth import _auth_trace_id
from pcr_bff.native_auth_models import DisplayName, Region
from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.security import GatewayError

_TOKEN_URL = "https://api.x.com/2/oauth2/token"
_PROFILE_URL = "https://api.x.com/2/users/me"
_REQUEST_TIMEOUT_SEC = 8.0
_Code = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2048)]
_Verifier = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=16, max_length=256, pattern=r"^[a-zA-Z0-9_.~-]+$"
    ),
]
_RedirectUri = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=512)
]


class _XSignInRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    authorization_code: _Code
    code_verifier: _Verifier
    redirect_uri: _RedirectUri
    display_name: DisplayName | None = None
    home_region: Region | None = None

    @field_validator("redirect_uri")
    @classmethod
    def validate_uri(cls, value: str) -> str:
        parts = urlsplit(value)
        if not parts.scheme or not (parts.netloc or parts.path.startswith("/")):
            raise ValueError("Invalid redirect URI.")
        if parts.scheme in {"http", "https"} and not parts.hostname:
            raise ValueError("Invalid redirect URI.")
        if parts.fragment or parts.username is not None or any(ord(c) < 33 for c in value):
            raise ValueError("Invalid redirect URI.")
        return value


@dataclass(frozen=True, slots=True)
class XOAuthConfig:
    client_id: str = ""
    client_secret: str = field(default="", repr=False)
    redirect_uris: tuple[str, ...] = ()

    @classmethod
    def from_env(cls) -> XOAuthConfig:
        return cls(
            client_id=os.environ.get("PCR_X_CLIENT_ID", "").strip(),
            client_secret=os.environ.get("PCR_X_CLIENT_SECRET", "").strip(),
            redirect_uris=tuple(
                uri
                for item in os.environ.get("PCR_X_REDIRECT_URIS", "").split(",")
                if (uri := item.strip())
            ),
        )


def _auth_error(message: str, trace_id: str) -> GatewayError:
    return GatewayError(401, "AUTH_REJECTED", message, trace_id)


def _read_text(payload: object, field_name: str) -> str:
    value = payload.get(field_name) if isinstance(payload, dict) else None
    return value.strip() if isinstance(value, str) else ""


def _timeout() -> dict[str, object]:
    return {"timeout": httpx.Timeout(_REQUEST_TIMEOUT_SEC).as_dict()}


async def _exchange_code(
    client: httpx.AsyncClient, config: XOAuthConfig, data: _XSignInRequest, trace_id: str
) -> str:
    request = httpx.Request(
        "POST",
        _TOKEN_URL,
        headers={"Accept": "application/json"},
        extensions=_timeout(),
        data={
            "grant_type": "authorization_code",
            "code": data.authorization_code,
            "redirect_uri": data.redirect_uri,
            "code_verifier": data.code_verifier,
            "client_id": config.client_id,
        },
    )
    auth = httpx.BasicAuth(config.client_id, config.client_secret) if config.client_secret else None
    try:
        response = await client.send(request, auth=auth, follow_redirects=False)
        if not response.is_success:
            raise _auth_error("X token exchange rejected.", trace_id)
        token = _read_text(response.json(), "access_token")
    except (httpx.RequestError, ValueError, RecursionError):
        raise _auth_error("X token exchange failed.", trace_id) from None
    if not token or not token.isascii() or any(character.isspace() for character in token):
        raise _auth_error("X token response missing access token.", trace_id)
    return token


async def _lookup_identity(
    client: httpx.AsyncClient, token: str, trace_id: str
) -> tuple[str, str | None]:
    request = httpx.Request(
        "GET",
        _PROFILE_URL,
        extensions=_timeout(),
        headers={"Accept": "application/json", "Authorization": f"Bearer {token}"},
    )
    try:
        response = await client.send(request, auth=None, follow_redirects=False)
        if not response.is_success:
            raise _auth_error("X user profile lookup failed.", trace_id)
        payload: object = response.json()
        profile = payload.get("data") if isinstance(payload, dict) else None
        subject = _read_text(profile, "id")
        name = _read_text(profile, "name") or _read_text(profile, "username")
    except (httpx.RequestError, ValueError, RecursionError):
        raise _auth_error("X user lookup request failed.", trace_id) from None
    if not subject or not subject.isascii():
        raise _auth_error("X profile missing user id.", trace_id)
    return sha256(f"x:{subject}".encode()).hexdigest(), name[:80] or None


async def _sign_in(
    request: Request,
    store: NativeAccountStore,
    config: XOAuthConfig,
    vendor_client: httpx.AsyncClient | None,
) -> dict[str, object]:
    trace_id = _auth_trace_id(request)
    try:
        data = _XSignInRequest.model_validate_json(await request.body())
        if any(getattr(data, field) is None for field in data.model_fields_set):
            raise ValueError("Null sign-in field.")
    except (ValidationError, ValueError):
        raise _auth_error("Invalid X OAuth sign-in payload.", trace_id) from None
    settings = store.settings
    if data.home_region == "CN-Region" or (
        settings.deploy_region == "CN-Region" and not settings.dynamic_region_routing
    ):
        raise GatewayError(
            403,
            "PROVIDER_UNAVAILABLE_IN_REGION",
            "X sign-in is only supported in Global-Region.",
            trace_id,
        )
    if not config.client_id or not config.redirect_uris:
        raise GatewayError(
            503, "AUTH_PROVIDER_UNAVAILABLE", "X sign-in is not configured.", trace_id
        )
    if data.redirect_uri not in config.redirect_uris:
        raise _auth_error("X OAuth redirect URI is not configured.", trace_id)
    client = vendor_client or cast(httpx.AsyncClient, request.app.state.vendor_client)
    token = await _exchange_code(client, config, data, trace_id)
    subject_hash, name = await _lookup_identity(client, token, trace_id)
    return await run_in_threadpool(
        store.upsert_verified_identity,
        provider="x",
        provider_sub_hash=subject_hash,
        email=None,
        email_verified=False,
        display_name=data.display_name or name,
        home_region="Global-Region",
        trace_id=trace_id,
    )


def register_x_auth_route(
    app: FastAPI,
    store: NativeAccountStore,
    *,
    config: XOAuthConfig | None = None,
    client: httpx.AsyncClient | None = None,
) -> None:
    oauth = config or XOAuthConfig.from_env()

    @app.post("/v2/auth/x")
    async def sign_in(request: Request) -> dict[str, object]:
        return await _sign_in(request, store, oauth, client)
