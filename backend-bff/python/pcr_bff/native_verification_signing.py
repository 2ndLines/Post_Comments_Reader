import hmac
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha256
from secrets import token_hex

import httpx


@dataclass(frozen=True, slots=True)
class VerificationSignature:
    endpoint: httpx.URL
    body: bytes = field(repr=False)
    key_id: str = field(repr=False)
    secret: str = field(repr=False)
    issued_at_epoch_ms: int

    @property
    def utc_date(self) -> datetime:
        return datetime.fromtimestamp(self.issued_at_epoch_ms / 1000, UTC)


def _digest(request: VerificationSignature, headers: Mapping[str, str]) -> tuple[str, str]:
    signed = dict(headers) | {"host": request.endpoint.netloc.decode()}
    canonical_headers = "".join(f"{name}:{signed[name]}\n" for name in sorted(signed))
    names = ";".join(sorted(signed))
    canonical_request = "\n".join(
        (
            "POST",
            request.endpoint.raw_path.decode(),
            "",
            canonical_headers,
            names,
            sha256(request.body).hexdigest(),
        )
    )
    return sha256(canonical_request.encode()).hexdigest(), names


def _signed_digest(key: bytes, message: str) -> bytes:
    return hmac.digest(key, message.encode(), "sha256")


def sign_ses(request: VerificationSignature, region: str) -> dict[str, str]:
    amz_date = request.utc_date.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = amz_date[:8]
    headers = {
        "content-type": "application/json",
        "x-amz-content-sha256": sha256(request.body).hexdigest(),
        "x-amz-date": amz_date,
    }
    canonical, names = _digest(request, headers)
    parts = (date_stamp, region, "ses", "aws4_request")
    scope = "/".join(parts)
    signing_key = f"AWS4{request.secret}".encode()
    for part in parts:
        signing_key = _signed_digest(signing_key, part)
    signature = _signed_digest(
        signing_key, f"AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{canonical}"
    ).hex()
    return headers | {
        "Authorization": (
            f"AWS4-HMAC-SHA256 Credential={request.key_id}/{scope}, SignedHeaders={names}, "
            f"Signature={signature}"
        )
    }


def sign_aliyun(request: VerificationSignature) -> dict[str, str]:
    headers = {
        "content-type": "application/x-www-form-urlencoded",
        "x-acs-action": "SendSms",
        "x-acs-content-sha256": sha256(request.body).hexdigest(),
        "x-acs-date": request.utc_date.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "x-acs-signature-nonce": token_hex(12),
        "x-acs-version": "2017-05-25",
    }
    canonical, names = _digest(request, headers)
    signature = _signed_digest(request.secret.encode(), f"ACS3-HMAC-SHA256\n{canonical}").hex()
    return headers | {
        "Authorization": (
            f"ACS3-HMAC-SHA256 Credential={request.key_id},SignedHeaders={names},"
            f"Signature={signature}"
        )
    }


def sign_tencent(request: VerificationSignature, region: str) -> dict[str, str]:
    timestamp_sec = str(request.issued_at_epoch_ms // 1000)
    date_stamp = request.utc_date.date().isoformat()
    content_type = "application/json; charset=utf-8"
    canonical, names = _digest(request, {"content-type": content_type})
    parts = (date_stamp, "sms", "tc3_request")
    scope = "/".join(parts)
    signing_key = f"TC3{request.secret}".encode()
    for part in parts:
        signing_key = _signed_digest(signing_key, part)
    signature = _signed_digest(
        signing_key, f"TC3-HMAC-SHA256\n{timestamp_sec}\n{scope}\n{canonical}"
    ).hex()
    return {
        "Content-Type": content_type,
        "X-TC-Action": "SendSms",
        "X-TC-Version": "2021-01-11",
        "X-TC-Region": region,
        "X-TC-Timestamp": timestamp_sec,
        "Authorization": (
            f"TC3-HMAC-SHA256 Credential={request.key_id}/{scope}, SignedHeaders={names}, "
            f"Signature={signature}"
        ),
    }
