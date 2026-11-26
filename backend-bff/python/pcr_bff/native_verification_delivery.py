import base64
import hmac
import json
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from secrets import token_hex
from urllib.parse import quote, urlencode

import httpx

from pcr_bff.native_verification_signing import (
    VerificationSignature,
    sign_aliyun,
    sign_ses,
    sign_tencent,
)
from pcr_bff.native_verification_store import CHALLENGE_TTL_SEC, VerificationTarget
from pcr_bff.security import GatewayError


def _mapping(value: object) -> Mapping[str, object]:
    return value if isinstance(value, dict) else {}


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _configured_timeout_ms(value: object) -> int | None:
    try:
        if isinstance(value, (int, str)) and not isinstance(value, bool):
            timeout_ms = int(value)
            if 0 < timeout_ms <= 60_000:
                return timeout_ms
    except ValueError:
        pass
    return None


@dataclass(frozen=True, slots=True)
class VerificationDeliveryConfig:
    env: Mapping[str, str] = field(repr=False)
    data_dir: Path | None = None

    @classmethod
    def from_env(
        cls, env: Mapping[str, str] | None = None, *, data_dir: Path | None = None
    ) -> "VerificationDeliveryConfig":
        return cls(dict(os.environ if env is None else env), data_dir)

    def snapshot(self, trace_id: str) -> Mapping[str, object]:
        if self.data_dir is None:
            return {}
        path = self.data_dir / "verification_delivery.json"
        try:
            value: object = json.loads(path.read_bytes())
        except FileNotFoundError:
            return {}
        except (OSError, ValueError, RecursionError):
            raise _unavailable(trace_id) from None
        if not isinstance(value, dict) or value.get("version") != 1:
            raise _unavailable(trace_id)
        return value

    @property
    def allow_fixture_code(self) -> bool:
        return (
            self.env.get("NODE_ENV", "").strip().lower() != "production"
            and self.env.get("PCR_DEV_EXPOSE_EMAIL_CODE") == "1"
        )

    def allow_global_sms(self, snapshot: Mapping[str, object]) -> bool:
        override = snapshot.get("allow_global_sms")
        if isinstance(override, bool):
            return override
        return self.env.get("PCR_ALLOW_GLOBAL_SMS") == "1"

    def timeout_ms(self, snapshot: Mapping[str, object]) -> int:
        return (
            _configured_timeout_ms(snapshot.get("request_timeout_ms"))
            or _configured_timeout_ms(self.env.get("PCR_VERIFICATION_TIMEOUT_MS"))
            or 8000
        )

    def providers(self, target: VerificationTarget, snapshot: Mapping[str, object]) -> list[str]:
        is_global = target.region == "Global-Region"
        region_suffix = "GLOBAL" if is_global else "CN"
        channel_prefix = "EMAIL" if target.channel == "email" else "SMS"
        channel = target.channel
        saved_route = _mapping(_mapping(snapshot.get("regions")).get(target.region))
        configured_primary = _text(saved_route.get(f"{channel}_primary")) or _text(
            self.env.get(f"PCR_{channel_prefix}_PROVIDER_{region_suffix}")
        )
        if not configured_primary:
            config = _mapping(snapshot.get("resend"))
            resend = _text(config.get("api_key")) or self.env.get("PCR_RESEND_API_KEY", "")
            configured_primary = (
                "resend" if is_global and channel == "email" and resend else "dev_mock"
            )
        fallback_field = f"{channel}_fallback"
        fallback = _text(
            saved_route.get(
                fallback_field,
                self.env.get(f"PCR_{channel_prefix}_FALLBACK_PROVIDER_{region_suffix}"),
            )
        )
        return list(
            dict.fromkeys(provider for provider in [configured_primary, fallback] if provider)
        )


@dataclass(frozen=True, slots=True)
class _DeliveryRequest:
    url: str = field(repr=False)
    headers: dict[str, str] = field(repr=False)
    content: bytes = field(repr=False)
    check_receipt: Callable[[object], bool] | None = None


@dataclass(frozen=True, slots=True)
class _Dispatch:
    target: VerificationTarget
    code: str = field(repr=False)
    locale: str | None
    config: VerificationDeliveryConfig
    snapshot: Mapping[str, object] = field(repr=False)
    issued_at_epoch_ms: int

    def env(self, name: str, default: str = "") -> str:
        return _text(self.config.env.get(name)) or default


def _unavailable(trace_id: str) -> GatewayError:
    return GatewayError(
        503, "VERIFICATION_PROVIDER_UNAVAILABLE", "Verification delivery is unavailable.", trace_id
    )


def _failed(trace_id: str) -> GatewayError:
    return GatewayError(
        502, "VERIFICATION_DELIVERY_FAILED", "Verification delivery failed.", trace_id
    )


def _json_bytes(fields: Mapping[str, object]) -> bytes:
    return json.dumps(fields, ensure_ascii=False, separators=(",", ":")).encode()


def _message(dispatch: _Dispatch) -> tuple[str, str]:
    if (dispatch.locale or "").lower().startswith("zh"):
        return (
            "Post&Comments Reader 登录验证码",
            f"您的登录验证码为：{dispatch.code}，有效期 5 分钟。如非本人操作请忽略。",
        )
    return (
        "Your Post&Comments Reader verification code",
        f"Your verification code is {dispatch.code}. It expires in 5 minutes.",
    )


def _resend(dispatch: _Dispatch) -> _DeliveryRequest | None:
    saved = _mapping(dispatch.snapshot.get("resend"))
    api_key = _text(saved.get("api_key")) or dispatch.env("PCR_RESEND_API_KEY")
    if not api_key:
        return None
    url = _text(saved.get("api_url")) or dispatch.env(
        "PCR_RESEND_API_URL", "https://api.resend.com/emails"
    )
    sender = _text(saved.get("from_address")) or dispatch.env(
        "PCR_RESEND_FROM", "Post&Comments Reader <onboarding@resend.dev>"
    )
    reply_to = _text(saved.get("reply_to", dispatch.config.env.get("PCR_RESEND_REPLY_TO")))
    subject, message = _message(dispatch)
    payload: dict[str, object] = {
        "from": sender,
        "to": [dispatch.target.destination],
        "subject": subject,
        "text": message,
        "html": f"<p>{message}</p>",
        "tags": [
            {"name": "channel", "value": "email_otp"},
            {"name": "region", "value": dispatch.target.region},
        ],
    }
    if reply_to:
        payload["reply_to"] = [reply_to]
    trace_id = dispatch.target.trace_id
    return _DeliveryRequest(
        url,
        {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Idempotency-Key": f"pcr-otp/{trace_id}/{token_hex(6)}",
            "X-Trace-ID": trace_id,
        },
        _json_bytes(payload),
    )


def _twilio(dispatch: _Dispatch) -> _DeliveryRequest | None:
    sid = dispatch.env("PCR_TWILIO_ACCOUNT_SID")
    api_token = dispatch.env("PCR_TWILIO_AUTH_TOKEN")
    service = dispatch.env("PCR_TWILIO_MESSAGING_SERVICE_SID")
    sender = dispatch.env("PCR_TWILIO_FROM_NUMBER")
    if not sid or not api_token or not (service or sender):
        return None
    origin = dispatch.env("PCR_TWILIO_ENDPOINT", "https://api.twilio.com").rstrip("/")
    url = f"{origin}/2010-04-01/Accounts/{quote(sid, safe='')}/Messages.json"
    credential = base64.b64encode(f"{sid}:{api_token}".encode()).decode()
    _, message = _message(dispatch)
    body = {"To": dispatch.target.destination, "Body": message}
    if service:
        body["MessagingServiceSid"] = service
    else:
        body["From"] = sender
    return _DeliveryRequest(
        url,
        {
            "Authorization": f"Basic {credential}",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        urlencode(body).encode(),
    )


def _webhook(dispatch: _Dispatch) -> _DeliveryRequest | None:
    channel = dispatch.target.channel
    url = dispatch.env(f"PCR_OTP_{channel.upper()}_WEBHOOK_URL")
    if not url:
        return None
    body: dict[str, object] = {
        "channel": channel,
        "region_code": dispatch.target.region,
        "destination": dispatch.target.destination,
        "code": dispatch.code,
        "ttl_sec": CHALLENGE_TTL_SEC,
        "trace_id": dispatch.target.trace_id,
    }
    if dispatch.locale is not None:
        body["locale"] = dispatch.locale
    content = _json_bytes(body)
    headers = {"Content-Type": "application/json", "X-Trace-ID": dispatch.target.trace_id}
    bearer = dispatch.env("PCR_OTP_WEBHOOK_TOKEN")
    secret = dispatch.env("PCR_OTP_WEBHOOK_HMAC_SECRET")
    if bearer:
        headers["Authorization"] = f"Bearer {bearer}"
    if secret:
        headers["X-Webhook-Signature"] = (
            f"sha256={hmac.digest(secret.encode(), content, 'sha256').hex()}"
        )
    return _DeliveryRequest(url, headers, content)


def _signed_endpoint(raw: str) -> httpx.URL:
    url = httpx.URL(raw)
    if url.query:
        raise ValueError("Signed verification endpoint must not contain a query.")
    return url


def _ses(dispatch: _Dispatch) -> _DeliveryRequest | None:
    key_id = dispatch.env("PCR_AWS_SES_ACCESS_KEY_ID")
    secret = dispatch.env("PCR_AWS_SES_SECRET_ACCESS_KEY")
    if not key_id or not secret:
        return None
    region = dispatch.env("PCR_AWS_SES_REGION", "us-east-1")
    origin = dispatch.env("PCR_AWS_SES_ENDPOINT", f"https://email.{region}.amazonaws.com")
    url = _signed_endpoint(f"{origin.rstrip('/')}/v2/email/outbound-emails")
    subject, text = _message(dispatch)
    body = _json_bytes(
        {
            "FromEmailAddress": dispatch.env("PCR_AWS_SES_FROM", "no-reply@postcomments.app"),
            "Destination": {"ToAddresses": [dispatch.target.destination]},
            "Content": {
                "Simple": {
                    "Subject": {"Data": subject, "Charset": "UTF-8"},
                    "Body": {"Text": {"Data": text, "Charset": "UTF-8"}},
                }
            },
        }
    )
    inputs = VerificationSignature(url, body, key_id, secret, dispatch.issued_at_epoch_ms)
    return _DeliveryRequest(str(url), sign_ses(inputs, region), body)


def _aliyun_ok(payload: object) -> bool:
    return _mapping(payload).get("Code") == "OK"


def _aliyun(dispatch: _Dispatch) -> _DeliveryRequest | None:
    key_id = dispatch.env("PCR_ALIYUN_SMS_ACCESS_KEY_ID")
    secret = dispatch.env("PCR_ALIYUN_SMS_ACCESS_KEY_SECRET")
    if not key_id or not secret:
        return None
    origin = dispatch.env("PCR_ALIYUN_SMS_ENDPOINT", "https://dysmsapi.aliyuncs.com")
    url = _signed_endpoint(f"{origin.rstrip('/')}/")
    body = urlencode(
        {
            "PhoneNumbers": dispatch.target.destination,
            "SignName": dispatch.env("PCR_ALIYUN_SMS_SIGN_NAME", "PostCommentsReader"),
            "TemplateCode": dispatch.env("PCR_ALIYUN_SMS_TEMPLATE_CODE", "SMS_000001"),
            "TemplateParam": _json_bytes({"code": dispatch.code}).decode(),
        }
    ).encode()
    inputs = VerificationSignature(url, body, key_id, secret, dispatch.issued_at_epoch_ms)
    return _DeliveryRequest(str(url), sign_aliyun(inputs), body, _aliyun_ok)


def _tencent_ok(payload: object) -> bool:
    response = _mapping(_mapping(payload).get("Response"))
    statuses = response.get("SendStatusSet")
    return (
        "Error" not in response
        and isinstance(statuses, list)
        and len(statuses) == 1
        and _mapping(statuses[0]).get("Code") == "Ok"
    )


def _tencent(dispatch: _Dispatch) -> _DeliveryRequest | None:
    key_id = dispatch.env("PCR_TENCENT_SMS_SECRET_ID")
    secret = dispatch.env("PCR_TENCENT_SMS_SECRET_KEY")
    if not key_id or not secret:
        return None
    url = _signed_endpoint(
        dispatch.env("PCR_TENCENT_SMS_ENDPOINT", "https://sms.tencentcloudapi.com")
    )
    body = _json_bytes(
        {
            "PhoneNumberSet": [dispatch.target.destination],
            "SmsSdkAppId": dispatch.env("PCR_TENCENT_SMS_SDK_APP_ID", "1400000000"),
            "SignName": dispatch.env("PCR_TENCENT_SMS_SIGN_NAME", "PostCommentsReader"),
            "TemplateId": dispatch.env("PCR_TENCENT_SMS_TEMPLATE_ID", "100001"),
            "TemplateParamSet": [dispatch.code, str(CHALLENGE_TTL_SEC // 60)],
        }
    )
    inputs = VerificationSignature(url, body, key_id, secret, dispatch.issued_at_epoch_ms)
    region = dispatch.env("PCR_TENCENT_SMS_REGION", "ap-guangzhou")
    return _DeliveryRequest(str(url), sign_tencent(inputs, region), body, _tencent_ok)


def _provider_request(provider: str, dispatch: _Dispatch) -> _DeliveryRequest | None:
    match provider, dispatch.target.channel:
        case "resend", "email":
            return _resend(dispatch)
        case "twilio_sms", "sms":
            return _twilio(dispatch)
        case "aws_ses", "email":
            return _ses(dispatch)
        case "aliyun_sms", "sms":
            return _aliyun(dispatch)
        case "tencent_sms", "sms":
            return _tencent(dispatch)
        case "http_webhook", _:
            return _webhook(dispatch)
        case _:
            return None


async def _send(
    client: httpx.AsyncClient, request: _DeliveryRequest, timeout_ms: int, trace_id: str
) -> None:
    try:
        url = httpx.URL(request.url)
        if url.scheme != "https" or not url.host or url.userinfo or url.fragment:
            raise _unavailable(trace_id)
        async with client.stream(
            "POST",
            url,
            content=request.content,
            headers=request.headers,
            follow_redirects=False,
            timeout=timeout_ms / 1000,
        ) as response:
            if not response.is_success:
                raise _failed(trace_id)
            if request.check_receipt is not None:
                receipt = await _read_receipt(response, trace_id)
                if not request.check_receipt(receipt):
                    raise _failed(trace_id)
    except (httpx.HTTPError, httpx.InvalidURL, ValueError):
        raise _failed(trace_id) from None


async def _read_receipt(response: httpx.Response, trace_id: str) -> object:
    data = bytearray()
    async for part in response.aiter_bytes(8192):
        if len(data) + len(part) > 65_536:
            raise _failed(trace_id)
        data.extend(part)
    try:
        receipt: object = json.loads(data)
    except (ValueError, RecursionError):
        raise _failed(trace_id) from None
    return receipt


async def dispatch_verification_code(
    client: httpx.AsyncClient,
    config: VerificationDeliveryConfig,
    snapshot: Mapping[str, object],
    target: VerificationTarget,
    code: str,
    locale: str | None,
    issued_at_epoch_ms: int,
) -> bool:
    dispatch = _Dispatch(target, code, locale, config, snapshot, issued_at_epoch_ms)
    last_error = _unavailable(target.trace_id)
    for provider in config.providers(target, snapshot):
        if provider == "dev_mock" and config.allow_fixture_code:
            return True
        try:
            request = _provider_request(provider, dispatch)
            if request is None:
                continue
            await _send(client, request, config.timeout_ms(snapshot), target.trace_id)
        except (httpx.InvalidURL, ValueError):
            last_error = _unavailable(target.trace_id)
        except GatewayError as error:
            last_error = error
        else:
            return False
    raise last_error
