from __future__ import annotations

import os
from secrets import token_hex

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ValidationError

from pcr_bff.native_auth_models import AccountPrefsPatch, LoginUserRequest, RegisterUserRequest
from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError, SecurityGate, extract_sanitized_trace_id
from pcr_bff.settings import RuntimeSettings


def _parse[Model: BaseModel](
    model: type[Model], raw: bytes, error_code: str, trace_id: str
) -> Model:
    try:
        parsed = model.model_validate_json(raw)
    except ValidationError as error:
        malformed_json = any(
            entry["type"] == "json_invalid"
            for entry in error.errors(include_context=False, include_input=False)
        )
        message = (
            "Request body must be valid JSON." if malformed_json else "Invalid request fields."
        )
        raise GatewayError(400, error_code, message, trace_id) from None
    if any(getattr(parsed, field) is None for field in parsed.model_fields_set):
        raise GatewayError(400, error_code, "Invalid request fields.", trace_id)
    return parsed


def _auth_trace_id(request: Request) -> str:
    trace_id = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
    return f"trc_{token_hex(8)}" if trace_id == "invalid_trace_id" else trace_id


def _register_password_routes(app: FastAPI, store: NativeAccountStore) -> None:
    @app.post("/v2/auth/register", status_code=201)
    async def register(request: Request) -> dict[str, object]:
        trace_id = _auth_trace_id(request)
        data = _parse(
            RegisterUserRequest, await request.body(), "INVALID_REGISTER_PAYLOAD", trace_id
        )
        return await run_in_threadpool(store.register, data, trace_id)

    @app.post("/v2/auth/login")
    async def login(request: Request) -> dict[str, object]:
        trace_id = _auth_trace_id(request)
        data = _parse(LoginUserRequest, await request.body(), "INVALID_LOGIN_PAYLOAD", trace_id)
        return await run_in_threadpool(store.login, data, trace_id)


async def _logout(request: Request) -> dict[str, object]:
    try:
        raw: object = await request.json()
    except (ValueError, RecursionError):
        raw = None
    account_id: object = raw.get("account_id") if isinstance(raw, dict) else None
    normalized = account_id.strip() if isinstance(account_id, str) else ""
    return {"logged_out": True, "account_id": normalized or None}


def register_native_auth(
    app: FastAPI,
    settings: RuntimeSettings,
    security: SecurityGate,
    ledger: QuotaLedger | None = None,
) -> NativeAccountStore:
    store = NativeAccountStore(settings, ledger or QuotaLedger(settings.data_dir))
    if (
        settings.data_dir is not None
        and os.environ.get("NODE_ENV", "").strip().lower() != "production"
    ):
        _register_password_routes(app, store)
    app.post("/v2/auth/logout")(_logout)

    @app.patch("/v2/account/preferences")
    async def update_preferences(request: Request) -> dict[str, object]:
        principal = security.authorize_bearer(request.headers)
        trace_id = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
        data = _parse(
            AccountPrefsPatch, await request.body(), "INVALID_PREFERENCES_PAYLOAD", trace_id
        )
        return await run_in_threadpool(
            store.patch_preferences,
            principal,
            data.model_dump(mode="json", exclude_unset=True),
            trace_id,
        )

    return store
