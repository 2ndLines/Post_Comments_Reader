import hmac
import json
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.native_verification import register_verification_routes
from pcr_bff.native_verification_delivery import VerificationDeliveryConfig
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError
from pcr_bff.settings import RuntimeSettings

_GLOBAL = "Global-Region"
_CN = "CN-Region"
_EMAIL_PATH = "/v2/auth/email-code"
_PHONE_PATH = "/v2/auth/phone-code"
_EMAIL = "reader@example.org"


def _fixture(
    tmp_path: Path,
    env: dict[str, str],
    transport: httpx.MockTransport,
    *,
    now_epoch_ms: Callable[[], int] = lambda: 1_800_000_000_000,
) -> TestClient:
    settings = RuntimeSettings(
        data_dir=tmp_path,
        auth_secrets={_GLOBAL: "fixture-auth-global", _CN: "fixture-auth-cn"},
        hmac_secrets={_GLOBAL: "fixture-hmac-global", _CN: "fixture-hmac-cn"},
    )
    store = NativeAccountStore(settings, QuotaLedger(tmp_path))
    app = FastAPI()

    @app.exception_handler(GatewayError)
    async def failure(_request: Request, error: GatewayError) -> JSONResponse:
        return JSONResponse({"error_code": error.error_code}, status_code=error.status)

    register_verification_routes(
        app,
        store,
        client=httpx.AsyncClient(transport=transport),
        config=VerificationDeliveryConfig.from_env(env, data_dir=tmp_path),
        now_epoch_ms=now_epoch_ms,
    )
    return TestClient(app)


def _no_remote(_request: httpx.Request) -> httpx.Response:
    pytest.fail("No network transport should be used")


def test_successful_email_code_is_normalized_and_consumed(tmp_path: Path) -> None:
    with _fixture(
        tmp_path, {"PCR_DEV_EXPOSE_EMAIL_CODE": "1"}, httpx.MockTransport(_no_remote)
    ) as client:
        request = {"email": " Reader@EXAMPLE.ORG ", "home_region": _GLOBAL}
        issued = client.post(f"{_EMAIL_PATH}/send", json=request)
        assert issued.status_code == 200
        data = issued.json()
        assert data["resend_cooldown_sec"] == 120
        assert data["expires_in_sec"] == 300
        assert data["issued_at_epoch_ms"] == 1_800_000_000_000
        assert client.post(f"{_EMAIL_PATH}/send", json=request).status_code == 429
        verify = {"email": _EMAIL, "code": data["dev_preview_code"], "home_region": _CN}
        assert client.post(f"{_EMAIL_PATH}/verify", json=verify).status_code == 410
        verify["home_region"] = _GLOBAL
        result = client.post(f"{_EMAIL_PATH}/verify", json=verify)
        assert result.status_code == 200
        assert result.json()["is_new_account"] is True
        assert result.json()["account"]["email"] == _EMAIL
        assert result.json()["account"]["tier"] == "FREE"
        assert client.post(f"{_EMAIL_PATH}/verify", json=verify).status_code == 410


def test_phone_code_attempt_limit_and_global_policy(tmp_path: Path) -> None:
    with _fixture(
        tmp_path, {"PCR_DEV_EXPOSE_EMAIL_CODE": "1"}, httpx.MockTransport(_no_remote)
    ) as client:
        fixture_phone = "138 0013 8000"
        assert client.post(f"{_PHONE_PATH}/send", json={"phone": fixture_phone}).status_code == 403
        request = {"phone": fixture_phone, "home_region": _CN}
        issued = client.post(f"{_PHONE_PATH}/send", json=request)
        assert issued.status_code == 200
        code = issued.json()["dev_preview_code"]
        invalid_code = "000000" if code != "000000" else "111111"
        verify = {"phone": "+8613800138000", "code": invalid_code, "home_region": _CN}
        for _ in range(4):
            assert client.post(f"{_PHONE_PATH}/verify", json=verify).status_code == 401
        assert client.post(f"{_PHONE_PATH}/verify", json=verify).status_code == 429
        assert client.post(f"{_PHONE_PATH}/verify", json=verify | {"code": code}).status_code == 410


@pytest.mark.parametrize(
    "environment", [{}, {"NODE_ENV": "production", "PCR_DEV_EXPOSE_EMAIL_CODE": "1"}]
)
def test_without_delivery_no_code_can_be_created(
    tmp_path: Path, environment: dict[str, str]
) -> None:
    with _fixture(tmp_path, environment, httpx.MockTransport(_no_remote)) as client:
        for _ in range(2):
            response = client.post(f"{_EMAIL_PATH}/send", json={"email": _EMAIL})
            assert response.status_code == 503
            assert "dev_preview_code" not in response.json()
        assert (
            client.post(
                f"{_EMAIL_PATH}/verify", json={"email": _EMAIL, "code": "123456"}
            ).status_code
            == 410
        )


def test_webhook_delivery_uses_persisted_policy_and_rolls_back_failure(tmp_path: Path) -> None:
    (tmp_path / "verification_delivery.json").write_text(
        json.dumps({"version": 1, "regions": {_CN: {"sms_primary": "http_webhook"}}})
    )
    calls: list[httpx.Request] = []

    def webhook(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(502 if len(calls) == 1 else 200)

    env = {
        "PCR_OTP_SMS_WEBHOOK_URL": "https://sms.fixture.invalid/deliver",
        "PCR_OTP_WEBHOOK_HMAC_SECRET": "fixture-webhook-key",
        "PCR_DEV_EXPOSE_EMAIL_CODE": "1",
    }
    with _fixture(tmp_path, env, httpx.MockTransport(webhook)) as client:
        body = {"phone": "138 0013 8000", "home_region": _CN}
        assert client.post(f"{_PHONE_PATH}/send", json=body).status_code == 502
        issued = client.post(f"{_PHONE_PATH}/send", json=body)
        assert issued.status_code == 200
        assert "dev_preview_code" not in issued.json()
        payload = json.loads(calls[-1].content)
        assert payload["destination"] == "+8613800138000"
        assert payload["region_code"] == _CN
        signature = hmac.digest(b"fixture-webhook-key", calls[-1].content, "sha256").hex()
        assert calls[-1].headers["X-Webhook-Signature"] == f"sha256={signature}"
        verified = client.post(f"{_PHONE_PATH}/verify", json=body | {"code": payload["code"]})
        assert verified.status_code == 200
        assert verified.json()["account"]["home_region"] == _CN
        assert verified.json()["account"]["email"].startswith("phone_")


def _canonical(request: httpx.Request, signed_headers: str) -> str:
    headers = "".join(f"{name}:{request.headers[name]}\n" for name in signed_headers.split(";"))
    return "\n".join(
        ("POST", request.url.path, "", headers, signed_headers, sha256(request.content).hexdigest())
    )


def _hmac(key: bytes, value: str) -> bytes:
    return hmac.digest(key, value.encode(), "sha256")


def test_ses_delivery_sends_signed_v2_email(tmp_path: Path) -> None:
    def ses(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v2/email/outbound-emails"
        assert json.loads(request.content)["Destination"]["ToAddresses"] == [_EMAIL]
        headers = "content-type;host;x-amz-content-sha256;x-amz-date"
        date = request.headers["X-Amz-Date"]
        day = date[:8]
        scope = f"{day}/us-east-1/ses/aws4_request"
        key = _hmac(
            _hmac(_hmac(_hmac(b"AWS4fixture-secret", day), "us-east-1"), "ses"), "aws4_request"
        )
        canonical = sha256(_canonical(request, headers).encode()).hexdigest()
        signature = _hmac(key, f"AWS4-HMAC-SHA256\n{date}\n{scope}\n{canonical}").hex()
        assert request.headers["authorization"] == (
            f"AWS4-HMAC-SHA256 Credential=fixture-key/{scope}, SignedHeaders={headers}, "
            f"Signature={signature}"
        )
        return httpx.Response(200, json={"MessageId": "fixture-message"})

    env = {
        "NODE_ENV": "production",
        "PCR_EMAIL_PROVIDER_GLOBAL": "aws_ses",
        "PCR_AWS_SES_ACCESS_KEY_ID": "fixture-key",
        "PCR_AWS_SES_SECRET_ACCESS_KEY": "fixture-secret",
    }
    with _fixture(tmp_path, env, httpx.MockTransport(ses)) as client:
        issued = client.post(f"{_EMAIL_PATH}/send", json={"email": _EMAIL})
        assert issued.status_code == 200
        assert "dev_preview_code" not in issued.json()


def test_aliyun_delivery_signs_form_without_recipient_in_url(tmp_path: Path) -> None:
    def aliyun(request: httpx.Request) -> httpx.Response:
        assert request.url.query == b""
        form = parse_qs(request.content.decode())
        assert form["PhoneNumbers"] == ["+8613800138000"]
        assert "code" in json.loads(form["TemplateParam"][0])
        headers = (
            "content-type;host;x-acs-action;x-acs-content-sha256;x-acs-date;"
            "x-acs-signature-nonce;x-acs-version"
        )
        canonical = sha256(_canonical(request, headers).encode()).hexdigest()
        signature = _hmac(b"fixture-secret", f"ACS3-HMAC-SHA256\n{canonical}").hex()
        assert request.headers["authorization"] == (
            f"ACS3-HMAC-SHA256 Credential=fixture-key,SignedHeaders={headers},Signature={signature}"
        )
        return httpx.Response(200, json={"Code": "OK", "BizId": "fixture-message"})

    env = {
        "PCR_SMS_PROVIDER_CN": "aliyun_sms",
        "PCR_ALIYUN_SMS_ACCESS_KEY_ID": "fixture-key",
        "PCR_ALIYUN_SMS_ACCESS_KEY_SECRET": "fixture-secret",
    }
    with _fixture(tmp_path, env, httpx.MockTransport(aliyun)) as client:
        issued = client.post(
            f"{_PHONE_PATH}/send", json={"phone": "13800138000", "home_region": _CN}
        )
        assert issued.status_code == 200


def test_tencent_delivery_rejects_failed_recipient_status(tmp_path: Path) -> None:
    count = 0

    def tencent(request: httpx.Request) -> httpx.Response:
        nonlocal count
        count += 1
        assert json.loads(request.content)["PhoneNumberSet"] == ["+8613800138000"]
        headers = "content-type;host"
        canonical = sha256(_canonical(request, headers).encode()).hexdigest()
        timestamp = request.headers["X-TC-Timestamp"]
        assert timestamp == "1800000000"
        day = "2027-01-15"
        scope = f"{day}/sms/tc3_request"
        key = _hmac(_hmac(_hmac(b"TC3fixture-secret", day), "sms"), "tc3_request")
        signature = _hmac(key, f"TC3-HMAC-SHA256\n{timestamp}\n{scope}\n{canonical}").hex()
        assert request.headers["authorization"] == (
            f"TC3-HMAC-SHA256 Credential=fixture-key/{scope}, SignedHeaders={headers}, "
            f"Signature={signature}"
        )
        status = "FailedOperation" if count == 1 else "Ok"
        return httpx.Response(200, json={"Response": {"SendStatusSet": [{"Code": status}]}})

    env = {
        "PCR_SMS_PROVIDER_CN": "tencent_sms",
        "PCR_TENCENT_SMS_SECRET_ID": "fixture-key",
        "PCR_TENCENT_SMS_SECRET_KEY": "fixture-secret",
    }
    with _fixture(tmp_path, env, httpx.MockTransport(tencent)) as client:
        data = {"phone": "13800138000", "home_region": _CN}
        assert client.post(f"{_PHONE_PATH}/send", json=data).status_code == 502
        assert client.post(f"{_PHONE_PATH}/send", json=data).status_code == 200


def test_code_expiry_and_sliding_request_window(tmp_path: Path) -> None:
    issued_at_ms = now_ms = 1_800_000_000_000
    transport = httpx.MockTransport(_no_remote)
    with _fixture(
        tmp_path,
        {"PCR_DEV_EXPOSE_EMAIL_CODE": "1"},
        transport,
        now_epoch_ms=lambda: now_ms,
    ) as client:
        email = {"email": _EMAIL}
        for _ in range(5):
            issued = client.post(f"{_EMAIL_PATH}/send", json=email)
            assert issued.status_code == 200
            now_ms += 120_000
        assert client.post(f"{_EMAIL_PATH}/send", json=email).status_code == 429
        now_ms = issued_at_ms + 900_000
        issued = client.post(f"{_EMAIL_PATH}/send", json=email)
        assert issued.status_code == 200
        code = issued.json()["dev_preview_code"]
        now_ms += 300_000
        expired = client.post(f"{_EMAIL_PATH}/verify", json=email | {"code": code})
        assert expired.status_code == 410


def test_persisted_resend_overrides_and_twilio_use_real_delivery_shape(tmp_path: Path) -> None:
    (tmp_path / "verification_delivery.json").write_text(
        json.dumps(
            {
                "version": 1,
                "allow_global_sms": True,
                "resend": {
                    "api_key": "fixture-persisted-resend",
                    "from_address": "mail@example.org",
                },
            }
        )
    )
    called: list[str] = []

    def delivery(request: httpx.Request) -> httpx.Response:
        called.append(request.url.host)
        if request.url.host == "api.resend.com":
            assert request.headers["Authorization"] == "Bearer fixture-persisted-resend"
            assert json.loads(request.content)["from"] == "mail@example.org"
        else:
            assert request.url.path == "/2010-04-01/Accounts/fixture-sid/Messages.json"
            form = parse_qs(request.content.decode())
            assert form["MessagingServiceSid"] == ["fixture-service"]
            assert form["To"] == ["+16505550100"]
            assert "From" not in form
        return httpx.Response(201)

    env = {
        "PCR_SMS_PROVIDER_GLOBAL": "twilio_sms",
        "PCR_TWILIO_ACCOUNT_SID": "fixture-sid",
        "PCR_TWILIO_AUTH_TOKEN": "fixture-token",
        "PCR_TWILIO_MESSAGING_SERVICE_SID": "fixture-service",
    }
    with _fixture(tmp_path, env, httpx.MockTransport(delivery)) as client:
        assert client.post(f"{_EMAIL_PATH}/send", json={"email": _EMAIL}).status_code == 200
        issued = client.post(f"{_PHONE_PATH}/send", json={"phone": "+1 (650) 555-0100"})
        assert issued.status_code == 200
        assert "dev_preview_code" not in issued.json()
    assert called == ["api.resend.com", "api.twilio.com"]
