"""Bearer and signed-request validation for the regional gateway."""

import base64
import binascii
import hashlib
import heapq
import hmac
import json
import math
import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from threading import Lock

_REGIONS = ("CN-Region", "Global-Region")
_TIERS = ("FREE", "PLUS", "PRO")
_INVALID_TRACE_ID = "invalid_trace_id"
_SKEW_SEC = 300


@dataclass(frozen=True)
class Principal:
    user_id: str
    home_region: str
    subscription_tier: str
    account_scope_hash: str


class GatewayError(Exception):
    def __init__(self, status: int, error_code: str, message: str, trace_id: str):
        super().__init__(message)
        self.status = status
        self.error_code = error_code
        self.message = message
        self.trace_id = trace_id


def extract_sanitized_trace_id(header_value: str | None) -> str:
    trace_id = (header_value or "").strip()
    if re.fullmatch(r"[a-zA-Z0-9_-]{8,64}", trace_id):
        return trace_id
    return _INVALID_TRACE_ID


def _epoch_ms() -> int:
    return time.time_ns() // 1_000_000


def _normalize_headers(headers: Mapping[str, str]) -> dict[str, str]:
    return {name.lower(): value for name, value in headers.items()}


def _keys(secrets: Mapping[str, str] | None) -> dict[str, bytes]:
    return {region: secret.encode("utf-8") for region, secret in (secrets or {}).items() if secret}


def _parse_claims(payload_b64: str) -> tuple[str, str, str, int | float] | None:
    try:
        compact_b64 = re.sub(r"[\t\n\f\r ]", "", payload_b64)
        padded_b64 = compact_b64 + "=" * (-len(compact_b64) % 4)
        raw_bytes = base64.b64decode(padded_b64, altchars=b"-_", validate=True)
        claims = json.loads(raw_bytes.decode("utf-8-sig", errors="replace"))
    except (binascii.Error, ValueError, RecursionError):
        return None

    if not isinstance(claims, dict):
        return None
    subject: object = claims.get("sub")
    region: object = claims.get("home_region")
    tier: object = claims.get("tier")
    expiry_sec: object = claims.get("exp_sec")
    if not isinstance(subject, str) or not subject:
        return None
    if not isinstance(region, str) or region not in _REGIONS:
        return None
    if not isinstance(tier, str) or tier not in _TIERS:
        return None
    if not isinstance(expiry_sec, (int, float)) or isinstance(expiry_sec, bool):
        return None
    if isinstance(expiry_sec, float) and not math.isfinite(expiry_sec):
        return None
    return subject, region, tier, expiry_sec


def _match_hmac(key: bytes | None, body: bytes, signature_hex: str) -> bool:
    if key is None:
        return False
    expected = hmac.digest(key, body, "sha256")
    return hmac.compare_digest(expected, bytes.fromhex(signature_hex))


def _utf16_length(value: str) -> int:
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def _account_scope_hash(user_id: str) -> str:
    # Web TextEncoder replaces unpaired UTF-16 surrogates with U+FFFD.
    normalized_id = user_id.encode("utf-16-le", errors="surrogatepass").decode(
        "utf-16-le", errors="replace"
    )
    return hashlib.sha256(f"scope_v26||{normalized_id}".encode()).hexdigest()


class SecurityGate:
    def __init__(
        self,
        deploy_region: str,
        dynamic_region_routing: bool = False,
        auth_secrets: Mapping[str, str] | None = None,
        hmac_secrets: Mapping[str, str] | None = None,
        now_epoch_ms: Callable[[], int] | None = None,
    ):
        if deploy_region not in _REGIONS:
            raise ValueError("Unsupported gateway deployment region.")
        self._deploy_region = deploy_region
        self._dynamic_region_routing = dynamic_region_routing
        self._auth_keys = _keys(auth_secrets)
        self._hmac_keys = _keys(hmac_secrets)
        self._now_epoch_ms = now_epoch_ms or _epoch_ms
        self._nonce_lock = Lock()
        self._seen_nonces: set[tuple[str, str]] = set()
        self._nonce_expiries: list[tuple[int, tuple[str, str]]] = []

    def authorize_bearer(self, headers: Mapping[str, str]) -> Principal:
        headers = _normalize_headers(headers)
        trace_id = extract_sanitized_trace_id(headers.get("x-trace-id"))
        principal = self._verify_bearer(
            headers.get("authorization"), trace_id, self._now_epoch_ms()
        )
        if self._dynamic_region_routing:
            header_region = headers.get("x-region-code", "").strip()
            if header_region and header_region != principal.home_region:
                raise GatewayError(
                    403,
                    "REGION_TOKEN_MISMATCH",
                    "Account home_region does not match X-Region-Code header.",
                    trace_id,
                )
        else:
            self._check_principal_region(
                principal, self._deploy_region, "HOME_REGION_MISMATCH", trace_id
            )
        return principal

    def verify_signed(
        self, method: str, path: str, headers: Mapping[str, str], raw_body: bytes
    ) -> Principal:
        headers = _normalize_headers(headers)
        trace_id = extract_sanitized_trace_id(headers.get("x-trace-id"))
        if trace_id == _INVALID_TRACE_ID:
            raise GatewayError(
                400, "INVALID_TRACE_ID", "X-Trace-ID header is missing or malformed.", trace_id
            )

        region, mismatch_code = self._resolve_signed_region(headers.get("x-region-code"), trace_id)
        now_ms = self._now_epoch_ms()
        principal = self._verify_bearer(headers.get("authorization"), trace_id, now_ms)
        self._check_principal_region(principal, region, mismatch_code, trace_id)

        attest = headers.get("x-device-attest", "").strip()
        if _utf16_length(attest) < 8:
            raise GatewayError(
                401, "INVALID_DEVICE_ATTEST", "Missing or invalid X-Device-Attest header.", trace_id
            )

        timestamp_sec, nonce = self._verify_payload(
            method, path, region, headers, raw_body, now_ms, trace_id
        )
        self._consume_nonce(region, nonce, timestamp_sec, now_ms, trace_id)
        return principal

    def _resolve_signed_region(self, region: str | None, trace_id: str) -> tuple[str, str]:
        if region is None or region not in _REGIONS:
            raise GatewayError(
                400,
                "INVALID_REGION_HEADER",
                "X-Region-Code header is missing or invalid.",
                trace_id,
            )
        if self._dynamic_region_routing:
            return region, "REGION_TOKEN_MISMATCH"
        if region != self._deploy_region:
            raise GatewayError(
                403,
                "HOME_REGION_MISMATCH",
                "Account home_region must route to its bound regional gateway.",
                trace_id,
            )
        return region, "HOME_REGION_MISMATCH"

    @staticmethod
    def _check_principal_region(
        principal: Principal, region: str, mismatch_code: str, trace_id: str
    ) -> None:
        if principal.home_region != region:
            raise GatewayError(
                403,
                mismatch_code,
                "Account home_region does not match this regional gateway.",
                trace_id,
            )

    def _verify_bearer(self, authorization: str | None, trace_id: str, now_ms: int) -> Principal:
        if not authorization or not authorization.startswith("Bearer "):
            raise GatewayError(401, "INVALID_AUTH_TOKEN", "Missing Bearer token.", trace_id)
        payload_b64, separator, signature_hex = authorization[7:].strip().partition(".")
        if not payload_b64 or not separator:
            raise GatewayError(401, "INVALID_AUTH_TOKEN", "Malformed Bearer token.", trace_id)
        claims = _parse_claims(payload_b64)
        if claims is None:
            raise GatewayError(401, "INVALID_AUTH_TOKEN", "Invalid token claims.", trace_id)
        user_id, region, tier, expiry_sec = claims
        if not re.fullmatch(r"[0-9a-fA-F]{64}", signature_hex) or not _match_hmac(
            self._auth_keys.get(region), payload_b64.encode(), signature_hex
        ):
            raise GatewayError(401, "INVALID_AUTH_TOKEN", "Invalid token signature.", trace_id)
        if expiry_sec * 1000 <= now_ms:
            raise GatewayError(401, "AUTH_TOKEN_EXPIRED", "Access token has expired.", trace_id)
        return Principal(user_id, region, tier, _account_scope_hash(user_id))

    def _verify_payload(
        self,
        method: str,
        path: str,
        region: str,
        headers: Mapping[str, str],
        raw_body: bytes,
        now_ms: int,
        trace_id: str,
    ) -> tuple[int, str]:
        timestamp_sec = _parse_signed_timestamp(headers.get("x-timestamp", ""), now_ms, trace_id)
        nonce = headers.get("x-nonce", "").strip()
        if not 16 <= _utf16_length(nonce) <= 64:
            raise GatewayError(
                400, "INVALID_NONCE", "X-Nonce length must be 16..64 chars.", trace_id
            )

        signature_hex = headers.get("x-payload-hmac", "").strip()
        if not re.fullmatch(r"[0-9a-f]{64}", signature_hex):
            raise GatewayError(
                401, "INVALID_PAYLOAD_HMAC", "X-Payload-HMAC format invalid.", trace_id
            )
        prefix = "\n".join((method.upper(), path, region, str(timestamp_sec), nonce, "")).encode()
        if not _match_hmac(self._hmac_keys.get(region), prefix + raw_body, signature_hex):
            raise GatewayError(
                401, "INVALID_PAYLOAD_HMAC", "X-Payload-HMAC signature mismatch.", trace_id
            )
        return timestamp_sec, nonce

    def _consume_nonce(
        self, region: str, nonce: str, timestamp_sec: int, now_ms: int, trace_id: str
    ) -> None:
        key = (region, nonce)
        with self._nonce_lock:
            while self._nonce_expiries and self._nonce_expiries[0][0] <= now_ms:
                _, expired_key = heapq.heappop(self._nonce_expiries)
                self._seen_nonces.remove(expired_key)
            if key in self._seen_nonces:
                raise GatewayError(
                    401,
                    "REPLAY_NONCE_DETECTED",
                    "Nonce already used within active replay protection window.",
                    trace_id,
                )
            expiry_ms = max(
                now_ms + _SKEW_SEC * 1000,
                (timestamp_sec + _SKEW_SEC + 1) * 1000,
            )
            self._seen_nonces.add(key)
            heapq.heappush(self._nonce_expiries, (expiry_ms, key))


def _parse_signed_timestamp(header_value: str, now_ms: int, trace_id: str) -> int:
    raw_timestamp = header_value.strip()
    if not re.fullmatch(r"[0-9]+", raw_timestamp):
        raise GatewayError(400, "INVALID_TIMESTAMP", "X-Timestamp must be an integer.", trace_id)

    digits = raw_timestamp.lstrip("0") or "0"
    expired = GatewayError(
        401, "TIMESTAMP_EXPIRED", "Request timestamp outside allowed window.", trace_id
    )
    if len(digits) > 16:
        raise expired
    timestamp_sec = int(digits)
    if abs(now_ms // 1000 - timestamp_sec) > _SKEW_SEC:
        raise expired
    return timestamp_sec
