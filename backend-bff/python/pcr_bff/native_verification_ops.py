from collections.abc import Mapping
from pathlib import Path
from threading import RLock
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from pcr_bff.native_audio import now_epoch_ms
from pcr_bff.native_verification_delivery import VerificationDeliveryConfig
from pcr_bff.native_verification_store import VerificationTarget
from pcr_bff.quota import _atomic_write
from pcr_bff.security import GatewayError, extract_sanitized_trace_id

type _EmailProvider = Literal["dev_mock", "resend", "aws_ses", "http_webhook"]
type _SmsProvider = Literal["dev_mock", "aliyun_sms", "tencent_sms", "twilio_sms", "http_webhook"]
type _Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True, hide_input_in_errors=True)


class _Channel(_Strict):
    email_primary: _EmailProvider | None = None
    email_fallback: _EmailProvider | None = None
    sms_primary: _SmsProvider | None = None
    sms_fallback: _SmsProvider | None = None


class _Resend(_Strict):
    api_key: _Text | None = None
    from_address: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=160)]
        | None
    ) = None
    reply_to: Annotated[str, StringConstraints(strip_whitespace=True, max_length=160)] | None = None
    api_url: _Text | None = None


class _Patch(_Strict):
    allow_global_sms: bool | None = None
    request_timeout_ms: Annotated[int, Field(ge=500, le=60_000)] | None = None
    regions: dict[Literal["Global-Region", "CN-Region"], _Channel] | None = None
    resend: _Resend | None = None


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _map(value: object) -> dict[str, object]:
    return value if isinstance(value, dict) else {}


def _mask(value: str) -> str | None:
    if not value:
        return None
    return "****" if len(value) <= 8 else f"{value[:4]}***{value[-4:]}"


def _storage_error(trace: str) -> GatewayError:
    return GatewayError(
        503,
        "VERIFICATION_CONFIG_STORE_UNAVAILABLE",
        "Verification configuration is unavailable.",
        trace,
    )


def _credentials(
    config: VerificationDeliveryConfig, state: Mapping[str, object]
) -> dict[str, object]:
    env = config.env
    resend = _map(state.get("resend"))
    key = _text(resend.get("api_key")) or env.get("PCR_RESEND_API_KEY", "")
    return {
        "resend": {
            "configured": bool(key),
            "api_key_masked": _mask(key),
            "from_address": _text(resend.get("from_address"))
            or env.get("PCR_RESEND_FROM")
            or ("Post&Comments Reader <onboarding@resend.dev>" if key else None),
            "reply_to": resend.get("reply_to", env.get("PCR_RESEND_REPLY_TO")),
            "api_url": _text(resend.get("api_url"))
            or env.get("PCR_RESEND_API_URL")
            or "https://api.resend.com/emails",
        },
        "aws_ses_configured": bool(
            env.get("PCR_AWS_SES_ACCESS_KEY_ID") and env.get("PCR_AWS_SES_SECRET_ACCESS_KEY")
        ),
        "aliyun_sms_configured": bool(
            env.get("PCR_ALIYUN_SMS_ACCESS_KEY_ID") and env.get("PCR_ALIYUN_SMS_ACCESS_KEY_SECRET")
        ),
        "tencent_sms_configured": bool(
            env.get("PCR_TENCENT_SMS_SECRET_ID") and env.get("PCR_TENCENT_SMS_SECRET_KEY")
        ),
        "twilio_sms_configured": bool(
            env.get("PCR_TWILIO_ACCOUNT_SID")
            and env.get("PCR_TWILIO_AUTH_TOKEN")
            and (env.get("PCR_TWILIO_FROM_NUMBER") or env.get("PCR_TWILIO_MESSAGING_SERVICE_SID"))
        ),
        "http_webhook_email_configured": bool(env.get("PCR_OTP_EMAIL_WEBHOOK_URL")),
        "http_webhook_sms_configured": bool(env.get("PCR_OTP_SMS_WEBHOOK_URL")),
        "allow_global_sms": config.allow_global_sms(state),
        "request_timeout_ms": config.timeout_ms(state),
        "updated_at_ms": state.get("updated_at_ms", 0),
    }


def _view(config: VerificationDeliveryConfig, state: Mapping[str, object]) -> dict[str, object]:
    providers: list[dict[str, object]] = []
    for region in ("Global-Region", "CN-Region"):
        row: dict[str, object] = {"region_code": region}
        for channel in ("email", "sms"):
            routes = config.providers(VerificationTarget(channel, region, "", ""), state)
            row[f"{channel}_primary"] = routes[0]
            row[f"{channel}_fallback"] = routes[1] if len(routes) > 1 else None
        row["disallow_dev_mock_in_production"] = (
            config.env.get("NODE_ENV", "").lower() == "production"
        )
        providers.append(row)
    return {"providers": providers, "credentials": _credentials(config, state)}


def _validated(raw: bytes, trace: str) -> _Patch:
    try:
        patch = _Patch.model_validate_json(raw)
        _check_patch(patch)
    except (ValidationError, ValueError):
        raise GatewayError(
            400,
            "INVALID_VERIFICATION_CONFIG_PAYLOAD",
            "Verification configuration failed validation.",
            trace,
        ) from None
    return patch


def _check_patch(patch: _Patch) -> None:
    for key in ("allow_global_sms", "request_timeout_ms", "regions", "resend"):
        if key in patch.model_fields_set and getattr(patch, key) is None:
            raise ValueError("Null configuration field")
    for region in (patch.regions or {}).values():
        for key in ("email_primary", "sms_primary"):
            if key in region.model_fields_set and getattr(region, key) is None:
                raise ValueError("Null primary provider")
    if patch.resend is None:
        return
    for key in ("api_key", "from_address", "api_url"):
        if key in patch.resend.model_fields_set and getattr(patch.resend, key) is None:
            raise ValueError("Null credentials field")
    _check_url(patch.resend.api_url)


def _check_url(url: str | None) -> None:
    if url:
        parsed = urlsplit(url)
        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or parsed.username
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("Invalid delivery origin")


class _Store:
    def __init__(self, data_dir: Path) -> None:
        self.config = VerificationDeliveryConfig.from_env(data_dir=data_dir)
        self.path = data_dir / "verification_delivery.json"
        self.lock = RLock()

    def read(self, trace: str) -> dict[str, object]:
        with self.lock:
            return _view(self.config, self.config.snapshot(trace))

    def update(self, patch: _Patch, trace: str) -> dict[str, object]:
        with self.lock:
            state = dict(self.config.snapshot(trace))
            state.update(version=1, updated_at_ms=now_epoch_ms())
            values = patch.model_dump(exclude_unset=True)
            for key in ("allow_global_sms", "request_timeout_ms"):
                if key in values:
                    state[key] = values[key]
            regions = _map(state.get("regions"))
            for name, fields in _map(values.get("regions")).items():
                regions[name] = {**_map(regions.get(name)), **_map(fields)}
            state["regions"] = regions
            resend = {**_map(state.get("resend")), **_map(values.get("resend"))}
            incoming = _map(values.get("resend")).get("api_key")
            if "***" in _text(incoming):
                original = _map(state.get("resend")).get("api_key")
                resend.pop("api_key", None)
                if original is not None:
                    resend["api_key"] = original
            state["resend"] = resend or None
            try:
                _atomic_write(self.path, state)
            except OSError:
                raise _storage_error(trace) from None
            return _view(self.config, state)


def register_verification_ops(app: FastAPI, data_dir: Path) -> None:
    store = _Store(data_dir)
    path = "/v2/ops/verification/providers"

    @app.api_route(path, methods=["GET", "HEAD"])
    async def get_config(request: Request) -> dict[str, object]:
        trace = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
        return await run_in_threadpool(store.read, trace)

    @app.put(path)
    async def update_config(request: Request) -> dict[str, object]:
        trace = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
        patch = _validated(await request.body(), trace)
        return await run_in_threadpool(store.update, patch, trace)
