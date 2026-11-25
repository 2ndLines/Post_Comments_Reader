import base64
import hashlib
import hmac
import json
import unittest
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from functools import partial

from pcr_bff.security import GatewayError, SecurityGate

GLOBAL_REGION = "Global-Region"
CN_REGION = "CN-Region"
NOW_MS = 1_800_000_000_123
PATH = "/v2/streams/orchestrate"
AUTH_KEYS = {GLOBAL_REGION: "fixture-auth-global", CN_REGION: "fixture-auth-cn"}
PAYLOAD_KEYS = {GLOBAL_REGION: "fixture-payload-global", CN_REGION: "fixture-payload-cn"}
BODY = '{"text":"你好 ☕"}  '.encode()


def bearer(region: str = GLOBAL_REGION, expiry_sec: int = NOW_MS // 1000 + 60) -> str:
    claims = {"sub": "fixture-account", "home_region": region, "tier": "PRO", "exp_sec": expiry_sec}
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=")
    signature = hmac.new(AUTH_KEYS[region].encode(), payload, hashlib.sha256).hexdigest()
    return f"Bearer {payload.decode()}.{signature}"


def signed_headers(
    region: str = GLOBAL_REGION, timestamp_sec: int = NOW_MS // 1000
) -> dict[str, str]:
    nonce = "nonce_fixture_0001"
    canonical = f"POST\n{PATH}\n{region}\n{timestamp_sec}\n{nonce}\n".encode() + BODY
    signature = hmac.new(PAYLOAD_KEYS[region].encode(), canonical, hashlib.sha256).hexdigest()
    return {
        "Authorization": bearer(region),
        "X-Trace-ID": "trace_fixture_0001",
        "X-Region-Code": region,
        "X-Device-Attest": "fixture-attestation",
        "X-Timestamp": str(timestamp_sec),
        "X-Nonce": nonce,
        "X-Payload-HMAC": signature,
    }


class SecurityGateTest(unittest.TestCase):
    def setUp(self) -> None:
        self.gate = self.make_gate()

    def make_gate(self, dynamic: bool = False) -> SecurityGate:
        return SecurityGate(GLOBAL_REGION, dynamic, AUTH_KEYS, PAYLOAD_KEYS, lambda: NOW_MS)

    def assert_gateway_error(
        self, status: int, code: str, action: Callable[[], object]
    ) -> GatewayError:
        with self.assertRaises(GatewayError) as caught:
            action()
        self.assertEqual((caught.exception.status, caught.exception.error_code), (status, code))
        return caught.exception

    def test_signed_request_and_bearer_yield_same_principal(self) -> None:
        headers = signed_headers()
        principal = self.gate.verify_signed("post", PATH, headers, BODY)
        self.assertEqual(principal, self.gate.authorize_bearer(headers))
        self.assertEqual(principal.user_id, "fixture-account")
        self.assertEqual(principal.home_region, GLOBAL_REGION)
        self.assertEqual(principal.subscription_tier, "PRO")
        self.assertEqual(
            principal.account_scope_hash, hashlib.sha256(b"scope_v26||fixture-account").hexdigest()
        )

    def test_bearer_is_bound_to_node_or_dynamic_header(self) -> None:
        cn_bearer = {"authorization": bearer(CN_REGION)}
        self.assert_gateway_error(
            403, "HOME_REGION_MISMATCH", lambda: self.gate.authorize_bearer(cn_bearer)
        )
        dynamic_gate = self.make_gate(dynamic=True)
        self.assertEqual(dynamic_gate.authorize_bearer(cn_bearer).home_region, CN_REGION)
        cn_bearer["x-region-code"] = GLOBAL_REGION
        self.assert_gateway_error(
            403, "REGION_TOKEN_MISMATCH", lambda: dynamic_gate.authorize_bearer(cn_bearer)
        )
        principal = dynamic_gate.verify_signed("POST", PATH, signed_headers(CN_REGION), BODY)
        self.assertEqual(principal.home_region, CN_REGION)

    def test_bearer_expiry_preserves_sanitized_trace(self) -> None:
        headers = {
            "Authorization": bearer(expiry_sec=NOW_MS // 1000),
            "x-trace-id": " trace_fixture_0001 ",
        }
        error = self.assert_gateway_error(
            401, "AUTH_TOKEN_EXPIRED", lambda: self.gate.authorize_bearer(headers)
        )
        self.assertEqual(error.trace_id, "trace_fixture_0001")

    def test_signed_gate_rejects_bad_trace_before_other_checks(self) -> None:
        error = self.assert_gateway_error(
            400, "INVALID_TRACE_ID", lambda: self.gate.verify_signed("POST", PATH, {}, BODY)
        )
        self.assertEqual(error.trace_id, "invalid_trace_id")

    def test_body_bytes_and_path_are_verified_before_consuming_nonce(self) -> None:
        headers = signed_headers()
        self.assert_gateway_error(
            401,
            "INVALID_PAYLOAD_HMAC",
            lambda: self.gate.verify_signed("POST", PATH, headers, BODY.rstrip()),
        )
        self.assert_gateway_error(
            401,
            "INVALID_PAYLOAD_HMAC",
            lambda: self.gate.verify_signed("POST", PATH + "/other", headers, BODY),
        )
        self.gate.verify_signed("POST", PATH, headers, BODY)

    def test_signed_header_errors_follow_gateway_order(self) -> None:
        for change, status, code in (
            ({"X-Region-Code": ""}, 400, "INVALID_REGION_HEADER"),
            ({"X-Region-Code": CN_REGION}, 403, "HOME_REGION_MISMATCH"),
            ({"X-Device-Attest": ""}, 401, "INVALID_DEVICE_ATTEST"),
            ({"X-Timestamp": "1.5"}, 400, "INVALID_TIMESTAMP"),
            ({"X-Timestamp": "9" * 5000}, 401, "TIMESTAMP_EXPIRED"),
            ({"X-Nonce": "short"}, 400, "INVALID_NONCE"),
            ({"X-Payload-HMAC": "A" * 64}, 401, "INVALID_PAYLOAD_HMAC"),
        ):
            with self.subTest(code=code):
                headers = signed_headers() | change
                self.assert_gateway_error(
                    status,
                    code,
                    partial(self.gate.verify_signed, "POST", PATH, headers, BODY),
                )

    def test_replay_check_is_atomic_and_region_scoped(self) -> None:
        gate = self.make_gate(dynamic=True)
        headers = signed_headers()

        def submit() -> str:
            try:
                gate.verify_signed("POST", PATH, headers, BODY)
            except GatewayError as error:
                return error.error_code
            return "accepted"

        with ThreadPoolExecutor(max_workers=4) as executor:
            results = list(executor.map(lambda _: submit(), range(8)))
        self.assertEqual(results.count("accepted"), 1)
        self.assertEqual(results.count("REPLAY_NONCE_DETECTED"), 7)
        gate.verify_signed("POST", PATH, signed_headers(CN_REGION), BODY)

    def test_future_timestamp_remains_reserved_through_last_valid_second(self) -> None:
        clock_ms = NOW_MS
        gate = SecurityGate(GLOBAL_REGION, False, AUTH_KEYS, PAYLOAD_KEYS, lambda: clock_ms)
        timestamp_sec = NOW_MS // 1000 + 300
        headers = signed_headers(timestamp_sec=timestamp_sec)
        headers["Authorization"] = bearer(expiry_sec=timestamp_sec + 600)
        gate.verify_signed("POST", PATH, headers, BODY)
        clock_ms = (timestamp_sec + 300) * 1000
        self.assert_gateway_error(
            401, "REPLAY_NONCE_DETECTED", lambda: gate.verify_signed("POST", PATH, headers, BODY)
        )
        clock_ms += 1000
        self.assert_gateway_error(
            401, "TIMESTAMP_EXPIRED", lambda: gate.verify_signed("POST", PATH, headers, BODY)
        )
        new_headers = signed_headers(timestamp_sec=clock_ms // 1000)
        new_headers["Authorization"] = bearer(expiry_sec=clock_ms // 1000 + 60)
        gate.verify_signed("POST", PATH, new_headers, BODY)

    def test_unconfigured_region_fails_closed(self) -> None:
        gate = SecurityGate(GLOBAL_REGION, now_epoch_ms=lambda: NOW_MS)
        self.assert_gateway_error(
            401, "INVALID_AUTH_TOKEN", lambda: gate.authorize_bearer(signed_headers())
        )
