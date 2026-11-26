import hmac
from collections.abc import Callable
from dataclasses import dataclass, field
from secrets import randbelow, token_bytes
from threading import RLock
from typing import Literal

from pcr_bff.security import GatewayError

type VerificationChannel = Literal["email", "sms"]

RESEND_COOLDOWN_SEC = 120
CHALLENGE_TTL_SEC = 300
_RATE_WINDOW_MS = 900_000
_MAX_REQUESTS = 5
_MAX_ATTEMPTS = 5
_PRUNE_INTERVAL_MS = 60_000


@dataclass(slots=True, frozen=True)
class VerificationTarget:
    channel: VerificationChannel
    region: str
    destination: str = field(repr=False)
    trace_id: str

    @property
    def event_prefix(self) -> str:
        return "EMAIL" if self.channel == "email" else "PHONE"


@dataclass(slots=True, frozen=True)
class IssuedChallenge:
    code: str = field(repr=False)
    token: bytes = field(repr=False)
    issued_at_epoch_ms: int


@dataclass(slots=True)
class _Challenge:
    token: bytes
    digest: bytes
    region: str
    expires_at_epoch_ms: int
    issued_at_epoch_ms: int
    attempts: int = 0
    dispatched: bool = False


@dataclass(slots=True)
class _DestinationChallenge:
    issued_at_ms: list[int] = field(default_factory=list)
    challenge: _Challenge | None = None


class VerificationChallengeStore:
    """Track live verification challenges for one BFF worker."""

    def __init__(self, now_epoch_ms: Callable[[], int]) -> None:
        self._now_epoch_ms = now_epoch_ms
        self._key = token_bytes(32)
        self._lock = RLock()
        self._rows: dict[bytes, _DestinationChallenge] = {}
        self._prune_after_epoch_ms = 0

    def _key_for(self, target: VerificationTarget) -> bytes:
        return hmac.digest(self._key, f"{target.channel}:{target.destination}".encode(), "sha256")

    def _digest(self, code: str, token: bytes) -> bytes:
        return hmac.digest(self._key, token + code.encode(), "sha256")

    def _prune(self, now_ms: int) -> None:
        if now_ms < self._prune_after_epoch_ms:
            return
        oldest_ms = now_ms - _RATE_WINDOW_MS
        self._rows = {
            key: entry
            for key, entry in self._rows.items()
            if entry.issued_at_ms and entry.issued_at_ms[-1] > oldest_ms
        }
        self._prune_after_epoch_ms = now_ms + _PRUNE_INTERVAL_MS

    def issue(self, target: VerificationTarget) -> IssuedChallenge:
        key = self._key_for(target)
        with self._lock:
            now_ms = self._now_epoch_ms()
            self._prune(now_ms)
            row = self._rows.setdefault(key, _DestinationChallenge())
            challenge = row.challenge
            if challenge and now_ms - challenge.issued_at_epoch_ms < RESEND_COOLDOWN_SEC * 1000:
                raise GatewayError(
                    429,
                    "TOO_MANY_REQUESTS",
                    "Verification code requested too frequently; wait for cooldown.",
                    target.trace_id,
                )
            row.issued_at_ms = [ms for ms in row.issued_at_ms if ms > now_ms - _RATE_WINDOW_MS]
            if len(row.issued_at_ms) >= _MAX_REQUESTS:
                raise GatewayError(
                    429,
                    "TOO_MANY_REQUESTS",
                    "Verification code request rate limit exceeded.",
                    target.trace_id,
                )
            code = str(100_000 + randbelow(900_000))
            token = token_bytes(16)
            row.challenge = _Challenge(
                token,
                self._digest(code, token),
                target.region,
                now_ms + CHALLENGE_TTL_SEC * 1000,
                now_ms,
            )
            row.issued_at_ms.append(now_ms)
        return IssuedChallenge(code, token, now_ms)

    def settle(self, target: VerificationTarget, issued: IssuedChallenge, success: bool) -> None:
        with self._lock:
            row = self._rows.get(self._key_for(target))
            if row is None:
                return
            if row.challenge is not None and row.challenge.token == issued.token:
                if success:
                    row.challenge.dispatched = True
                else:
                    row.challenge = None
            if not success and issued.issued_at_epoch_ms in row.issued_at_ms:
                row.issued_at_ms.remove(issued.issued_at_epoch_ms)

    def consume(self, target: VerificationTarget, code: str) -> None:
        invalid_code = f"INVALID_{target.event_prefix}_CODE"
        if len(code) != 6 or not code.isascii() or not code.isdigit():
            raise GatewayError(
                400, invalid_code, "Verification code must be 6 digits.", target.trace_id
            )
        with self._lock:
            row = self._rows.get(self._key_for(target))
            if row is None or row.challenge is None:
                raise self._expired(target)
            self._consume_locked(row, target, code, invalid_code)

    def _consume_locked(
        self, row: _DestinationChallenge, target: VerificationTarget, code: str, invalid_code: str
    ) -> None:
        challenge = row.challenge
        if challenge is None or not challenge.dispatched:
            raise self._expired(target)
        if self._now_epoch_ms() >= challenge.expires_at_epoch_ms:
            row.challenge = None
            raise self._expired(target)
        if target.region != challenge.region:
            raise self._expired(target)
        if hmac.compare_digest(self._digest(code, challenge.token), challenge.digest):
            row.challenge = None
            return
        challenge.attempts += 1
        if challenge.attempts >= _MAX_ATTEMPTS:
            row.challenge = None
            raise GatewayError(
                429,
                "TOO_MANY_REQUESTS",
                "Too many incorrect verification attempts.",
                target.trace_id,
            )
        raise GatewayError(401, invalid_code, "Verification code is incorrect.", target.trace_id)

    @staticmethod
    def _expired(target: VerificationTarget) -> GatewayError:
        return GatewayError(
            410,
            f"{target.event_prefix}_CODE_EXPIRED",
            "Verification code is missing or has expired.",
            target.trace_id,
        )
