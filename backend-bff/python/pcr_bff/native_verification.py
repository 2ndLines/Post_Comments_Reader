import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from hashlib import sha256
from time import time_ns
from typing import Annotated, cast

import httpx
from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError

from pcr_bff.native_auth import _auth_trace_id
from pcr_bff.native_auth_models import Region
from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.native_verification_delivery import (
    VerificationDeliveryConfig,
    dispatch_verification_code,
)
from pcr_bff.native_verification_store import (
    CHALLENGE_TTL_SEC,
    RESEND_COOLDOWN_SEC,
    VerificationChallengeStore,
    VerificationChannel,
    VerificationTarget,
)
from pcr_bff.security import GatewayError

_Email = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
_Phone = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)]
_Locale = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=16)]
_Code = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=16)]
_EMAIL_PATTERN = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
_E164_PATTERN = re.compile(r"\+[1-9][0-9]{6,14}")
_CN_MOBILE_PATTERN = re.compile(r"1[3-9][0-9]{9}")


class _Request(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    home_region: Region | None = None


class _SendEmail(_Request):
    email: _Email
    locale: _Locale | None = None


class _SendPhone(_Request):
    phone: _Phone
    locale: _Locale | None = None


class _VerifyEmail(_Request):
    email: _Email
    code: _Code


class _VerifyPhone(_Request):
    phone: _Phone
    code: _Code


@dataclass(frozen=True, slots=True)
class _VerificationRuntime:
    accounts: NativeAccountStore
    config: VerificationDeliveryConfig
    challenges: VerificationChallengeStore
    client: httpx.AsyncClient | None


def _epoch_ms() -> int:
    return time_ns() // 1_000_000


async def _parse[Body: _Request](
    request: Request,
    model: type[Body],
    field: str,
    trace_id: str,
    *,
    verifying: bool = False,
) -> Body:
    error_field = field.upper()
    try:
        body = model.model_validate_json(await request.body())
    except ValidationError as error:
        details = error.errors(include_input=False, include_context=False)
        field_related = any(item["loc"][:1] == (field,) for item in details)
        reason = error_field if not verifying or field_related else f"{error_field}_CODE"
        raise GatewayError(
            400, f"INVALID_{reason}", "Invalid verification fields.", trace_id
        ) from None
    if any(getattr(body, key) is None for key in body.model_fields_set):
        reason = f"{error_field}_CODE" if verifying else error_field
        raise GatewayError(400, f"INVALID_{reason}", "Invalid verification fields.", trace_id)
    return body


def _normalize_email(email: str, trace_id: str) -> str:
    normalized = email.lower()
    if len(normalized) > 160 or _EMAIL_PATTERN.fullmatch(normalized) is None:
        raise GatewayError(400, "INVALID_EMAIL", "Email format is invalid.", trace_id)
    return normalized


def _normalize_phone(phone: str, trace_id: str) -> str:
    normalized = re.sub(r"[\s()-]", "", phone)
    if _CN_MOBILE_PATTERN.fullmatch(normalized):
        return f"+86{normalized}"
    if not _E164_PATTERN.fullmatch(normalized):
        raise GatewayError(400, "INVALID_PHONE", "Phone number format is invalid.", trace_id)
    return normalized


def _target(
    runtime: _VerificationRuntime,
    channel: VerificationChannel,
    destination: str,
    region: Region | None,
    trace_id: str,
) -> VerificationTarget:
    settings = runtime.accounts.settings
    region_code = region or settings.deploy_region
    if not settings.dynamic_region_routing and region_code != settings.deploy_region:
        raise GatewayError(
            403,
            "HOME_REGION_MISMATCH",
            "Account home_region does not match this regional gateway.",
            trace_id,
        )
    return VerificationTarget(channel, region_code, destination, trace_id)


def _check_channel(
    runtime: _VerificationRuntime,
    target: VerificationTarget,
    snapshot: Mapping[str, object],
) -> None:
    if (
        target.channel == "sms"
        and target.region == "Global-Region"
        and not runtime.config.allow_global_sms(snapshot)
    ):
        raise GatewayError(
            403,
            "PROVIDER_UNAVAILABLE_IN_REGION",
            "Phone code sign-in is not enabled in Global-Region.",
            target.trace_id,
        )


async def _issue(
    runtime: _VerificationRuntime,
    request: Request,
    target: VerificationTarget,
    locale: str | None,
) -> dict[str, object]:
    snapshot = runtime.config.snapshot(target.trace_id)
    _check_channel(runtime, target, snapshot)
    client = runtime.client or cast(httpx.AsyncClient, request.app.state.vendor_client)
    challenge = runtime.challenges.issue(target)
    delivered = False
    try:
        preview = await dispatch_verification_code(
            client,
            runtime.config,
            snapshot,
            target,
            challenge.code,
            locale,
            challenge.issued_at_epoch_ms,
        )
        delivered = True
    finally:
        runtime.challenges.settle(target, challenge, delivered)
    response: dict[str, object] = {
        "resend_cooldown_sec": RESEND_COOLDOWN_SEC,
        "issued_at_epoch_ms": challenge.issued_at_epoch_ms,
        "expires_in_sec": CHALLENGE_TTL_SEC,
    }
    if preview:
        response["dev_preview_code"] = challenge.code
    return response


async def _send_email(runtime: _VerificationRuntime, request: Request) -> dict[str, object]:
    trace = _auth_trace_id(request)
    body = await _parse(request, _SendEmail, "email", trace)
    target = _target(runtime, "email", _normalize_email(body.email, trace), body.home_region, trace)
    return await _issue(runtime, request, target, body.locale)


async def _send_phone(runtime: _VerificationRuntime, request: Request) -> dict[str, object]:
    trace = _auth_trace_id(request)
    body = await _parse(request, _SendPhone, "phone", trace)
    target = _target(runtime, "sms", _normalize_phone(body.phone, trace), body.home_region, trace)
    return await _issue(runtime, request, target, body.locale)


async def _verify_email(runtime: _VerificationRuntime, request: Request) -> dict[str, object]:
    trace = _auth_trace_id(request)
    body = await _parse(request, _VerifyEmail, "email", trace, verifying=True)
    email = _normalize_email(body.email, trace)
    target = _target(runtime, "email", email, body.home_region, trace)
    runtime.challenges.consume(target, body.code)
    return await run_in_threadpool(
        runtime.accounts.login_or_register_verified_email,
        email,
        target.region,
        trace,
    )


async def _verify_phone(runtime: _VerificationRuntime, request: Request) -> dict[str, object]:
    trace = _auth_trace_id(request)
    body = await _parse(request, _VerifyPhone, "phone", trace, verifying=True)
    phone = _normalize_phone(body.phone, trace)
    target = _target(runtime, "sms", phone, body.home_region, trace)
    _check_channel(runtime, target, runtime.config.snapshot(trace))
    runtime.challenges.consume(target, body.code)
    return await run_in_threadpool(
        runtime.accounts.upsert_verified_identity,
        provider="phone",
        provider_sub_hash=sha256(f"phone:{phone}".encode()).hexdigest(),
        email=None,
        email_verified=False,
        display_name=None,
        home_region=target.region,
        trace_id=trace,
    )


def register_verification_routes(
    app: FastAPI,
    account_store: NativeAccountStore,
    *,
    client: httpx.AsyncClient | None = None,
    config: VerificationDeliveryConfig | None = None,
    now_epoch_ms: Callable[[], int] = _epoch_ms,
) -> None:
    effective = config or VerificationDeliveryConfig.from_env(
        data_dir=account_store.settings.data_dir
    )
    if account_store.settings.production_mode and effective.allow_fixture_code:
        effective = VerificationDeliveryConfig(
            dict(effective.env) | {"NODE_ENV": "production"},
            effective.data_dir,
        )
    runtime = _VerificationRuntime(
        account_store, effective, VerificationChallengeStore(now_epoch_ms), client
    )

    @app.post("/v2/auth/email-code/send")
    async def send_email(request: Request) -> dict[str, object]:
        return await _send_email(runtime, request)

    @app.post("/v2/auth/email-code/verify")
    async def verify_email(request: Request) -> dict[str, object]:
        return await _verify_email(runtime, request)

    @app.post("/v2/auth/phone-code/send")
    async def send_phone(request: Request) -> dict[str, object]:
        return await _send_phone(runtime, request)

    @app.post("/v2/auth/phone-code/verify")
    async def verify_phone(request: Request) -> dict[str, object]:
        return await _verify_phone(runtime, request)
