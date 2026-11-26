from __future__ import annotations

import base64
import hmac
import json
import os
from collections.abc import Mapping, Sequence
from hashlib import pbkdf2_hmac
from pathlib import Path
from secrets import token_bytes, token_hex, token_urlsafe
from tempfile import NamedTemporaryFile
from threading import RLock
from time import time_ns

from pcr_bff.account_routes import _account_summary
from pcr_bff.native_auth_models import LoginUserRequest, RegisterUserRequest, default_account_prefs
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError, Principal, _account_scope_hash
from pcr_bff.settings import REGIONS, RuntimeSettings

_PASSWORD_ITERATIONS = 100_000
_PASSWORD_KEY_BYTES = 32
_SESSION_TTL_SEC = 30 * 86_400
_TIERS = ("FREE", "PLUS", "PRO")
_IDENTITY_DISPLAY_NAMES = {
    "apple": "Apple User",
    "google": "Google User",
    "x": "X User",
    "wechat": "WeChat User",
    "phone": "Phone User",
}


def _now_epoch_ms() -> int:
    return time_ns() // 1_000_000


def _storage_error(trace_id: str) -> GatewayError:
    return GatewayError(
        503, "ACCOUNT_STORE_UNAVAILABLE", "Account storage is unavailable.", trace_id
    )


def _read_records(path: Path, trace_id: str) -> list[object]:
    try:
        document: object = json.loads(path.read_bytes())
    except FileNotFoundError:
        return []
    except (OSError, ValueError, RecursionError):
        raise _storage_error(trace_id) from None
    records = document.get("users") if isinstance(document, dict) else None
    if not isinstance(records, list):
        raise _storage_error(trace_id)
    return records


def _save_records(path: Path, records: list[object], trace_id: str) -> None:
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
            temporary_path = Path(file.name)
            try:
                json.dump({"version": 1, "users": records}, file, ensure_ascii=True, indent=2)
                file.write("\n")
                file.flush()
                os.fsync(file.fileno())
                file.close()
                temporary_path.replace(path)
            finally:
                temporary_path.unlink(missing_ok=True)
    except (OSError, ValueError):
        raise _storage_error(trace_id) from None


def _active_record(records: Sequence[object], email: str) -> dict[str, object] | None:
    for record in records:
        if not isinstance(record, dict) or record.get("erased"):
            continue
        stored_email = record.get("email")
        if isinstance(stored_email, str) and stored_email.strip().lower() == email:
            return record
    return None


def _identity_error(trace_id: str, message: str) -> GatewayError:
    return GatewayError(401, "AUTH_REJECTED", message, trace_id)


def _bindings(record: Mapping[str, object]) -> list[object]:
    identities = record.get("identities")
    return list(identities) if isinstance(identities, list) else []


def _bound_subject(record: Mapping[str, object], provider: str) -> str | None:
    for binding in _bindings(record):
        if isinstance(binding, dict) and binding.get("provider") == provider:
            subject = binding.get("provider_sub_hash")
            if isinstance(subject, str):
                return subject
    legacy = record.get("apple_sub_hash")
    return legacy if provider == "apple" and isinstance(legacy, str) else None


def _by_identity(
    records: Sequence[object], provider: str, provider_sub_hash: str
) -> dict[str, object] | None:
    return next(
        (
            record
            for record in records
            if isinstance(record, dict)
            and not record.get("erased")
            and _bound_subject(record, provider) == provider_sub_hash
        ),
        None,
    )


def _bind_identity(record: dict[str, object], provider: str, subject: str, now_ms: int) -> None:
    bindings = _bindings(record)
    if not any(isinstance(item, dict) and item.get("provider") == provider for item in bindings):
        bindings.append({"provider": provider, "provider_sub_hash": subject, "bound_at_ms": now_ms})
    record.update(identities=bindings, updated_at_ms=now_ms)
    if provider == "apple":
        record["apple_sub_hash"] = subject


def _new_identity_email(provider: str, subject: str, email: str | None, exists: bool) -> str:
    if email is not None and not exists:
        return email
    suffix = "unverified.identity.local" if email else "oauth.identity.local"
    if email is None and provider == "apple":
        suffix = "privaterelay.appleid.local"
    return f"{provider}_{subject[:12]}@{suffix}"


def _record_by_id(records: Sequence[object], account_id: str) -> dict[str, object] | None:
    for record in records:
        if isinstance(record, dict) and record.get("account_id") == account_id:
            return record
    return None


def _account_erased(trace_id: str) -> GatewayError:
    return GatewayError(401, "ACCOUNT_ERASED", "Account has been erased.", trace_id)


def _assert_verified_region(record: Mapping[str, object], region: str, trace_id: str) -> None:
    if record.get("home_region") != region:
        raise GatewayError(
            403,
            "HOME_REGION_MISMATCH",
            "Account home_region does not match this regional gateway.",
            trace_id,
        )


def _digest_password(password: str, salt: bytes, iterations: int) -> bytes:
    # The legacy runtime encodes malformed surrogate pairs as U+FFFD.
    value = password.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")
    return pbkdf2_hmac("sha256", value.encode(), salt, iterations, _PASSWORD_KEY_BYTES)


def _password_matches(record: Mapping[str, object], password: str) -> bool:
    salt_hex = record.get("password_salt_hex")
    hash_hex = record.get("password_hash_hex")
    iterations = record.get("password_iterations")
    if not isinstance(salt_hex, str) or not isinstance(hash_hex, str):
        return False
    if type(iterations) is not int or not 1_000 <= iterations <= 2_000_000:
        return False
    try:
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
    except ValueError:
        return False
    return (
        bool(salt)
        and len(expected) == _PASSWORD_KEY_BYTES
        and hmac.compare_digest(_digest_password(password, salt, iterations), expected)
    )


def _new_record(
    data: RegisterUserRequest, region: str, tier: str, now_ms: int
) -> dict[str, object]:
    salt = token_bytes(16)
    password = data.password if data.password is not None else token_urlsafe(32)
    return {
        "account_id": f"usr_{token_hex(6)}",
        "email": data.email,
        "username": data.username or data.email.split("@", 1)[0],
        "home_region": region,
        "subscription_tier": tier,
        "password_salt_hex": salt.hex(),
        "password_hash_hex": _digest_password(password, salt, _PASSWORD_ITERATIONS).hex(),
        "password_iterations": _PASSWORD_ITERATIONS,
        "erased": False,
        "erased_at_ms": None,
        "ios_prefs": default_account_prefs(),
        "mounted_task": {
            "workflow_kind": "TTS_SYNTHESIZE_PUBLIC",
            "sample_pack_id": "pack_zh_espresso",
            "target_cache_domain": "PUBLIC",
        },
        "created_at_ms": now_ms,
        "updated_at_ms": now_ms,
    }


def _credentials_error(trace_id: str) -> GatewayError:
    return GatewayError(401, "INVALID_CREDENTIALS", "Invalid email or password.", trace_id)


def _account_fields(record: Mapping[str, object], trace_id: str) -> tuple[str, str, str]:
    account_id = record.get("account_id")
    region = record.get("home_region")
    tier = record.get("subscription_tier")
    if not isinstance(account_id, str) or not account_id:
        raise _credentials_error(trace_id)
    if not isinstance(region, str) or region not in REGIONS:
        raise _credentials_error(trace_id)
    if not isinstance(tier, str) or tier not in _TIERS:
        raise _credentials_error(trace_id)
    return account_id, region, tier


def _session(
    account_id: str, region: str, tier: str, auth_key: str, hmac_key: str
) -> dict[str, str]:
    claims = {
        "sub": account_id,
        "home_region": region,
        "tier": tier,
        "exp_sec": _now_epoch_ms() // 1000 + _SESSION_TTL_SEC,
    }
    raw_claims = json.dumps(claims, ensure_ascii=False, separators=(",", ":")).encode()
    encoded = base64.urlsafe_b64encode(raw_claims).rstrip(b"=")
    signature = hmac.digest(auth_key.encode(), encoded, "sha256").hex()
    return {
        "access_token": f"{encoded.decode()}.{signature}",
        "home_region": region,
        "hmac_signing_key": hmac_key,
    }


_PUBLIC_FIELDS = (
    "account_id",
    "email",
    "username",
    "home_region",
    "subscription_tier",
    "erased",
    "created_at_ms",
    "updated_at_ms",
    "erased_at_ms",
    "ios_prefs",
    "mounted_task",
)


class NativeAccountStore:
    """Standalone runtime access to the v1 account snapshot."""

    def __init__(self, settings: RuntimeSettings, ledger: QuotaLedger) -> None:
        self.settings = settings
        self.ledger = ledger
        self.path = settings.data_dir / "users.json" if settings.data_dir is not None else None
        self._lock = RLock()

    def _session_keys(self, region: str, trace_id: str) -> tuple[str, str]:
        if not self.settings.dynamic_region_routing and region != self.settings.deploy_region:
            raise GatewayError(
                403,
                "HOME_REGION_MISMATCH",
                "Account home_region does not match this regional gateway.",
                trace_id,
            )
        auth_key = (self.settings.auth_secrets or {}).get(region)
        signing_key = (self.settings.hmac_secrets or {}).get(region)
        if not auth_key or not signing_key:
            raise GatewayError(
                503, "ACCOUNT_AUTH_UNAVAILABLE", "Account authentication is unavailable.", trace_id
            )
        return auth_key, signing_key

    def _login_outcome(
        self, record: Mapping[str, object], trace_id: str, *, is_new_account: bool | None = None
    ) -> dict[str, object]:
        account_id, region, tier = _account_fields(record, trace_id)
        if self.ledger.is_account_erased(account_id):
            raise _credentials_error(trace_id)
        auth_key, hmac_key = self._session_keys(region, trace_id)
        session = _session(account_id, region, tier, auth_key, hmac_key)
        usage = self.ledger.get_account_usage_snapshot(account_id, tier)
        view = {field: record[field] for field in _PUBLIC_FIELDS if field in record}
        view.update(
            remaining_quota_ms=usage.remaining_quota_ms,
            daily_calls_used=usage.daily_calls_used,
            daily_limit=usage.daily_limit,
            session=session,
        )
        outcome: dict[str, object] = {"user": view, "session": session}
        if is_new_account is not None:
            principal = Principal(account_id, region, tier, _account_scope_hash(account_id))
            outcome.update(
                account=_account_summary(principal, record, self.ledger),
                is_new_account=is_new_account,
            )
        return outcome

    def register(self, data: RegisterUserRequest, trace_id: str) -> dict[str, object]:
        if self.path is None:
            raise _storage_error(trace_id)
        region = data.home_region or self.settings.deploy_region
        tier = data.subscription_tier or "PRO"
        with self._lock:
            records = _read_records(self.path, trace_id)
            if _active_record(records, data.email) is not None:
                raise GatewayError(
                    409,
                    "EMAIL_ALREADY_REGISTERED",
                    "Email is already registered.",
                    trace_id,
                )
            self._session_keys(region, trace_id)
            created = _new_record(data, region, tier, _now_epoch_ms())
            _save_records(self.path, [*records, created], trace_id)
            # Legacy quota initializes from tier on the first read, including after restart.
            return self._login_outcome(created, trace_id)

    def login(self, data: LoginUserRequest, trace_id: str) -> dict[str, object]:
        if self.path is None:
            raise _storage_error(trace_id)
        with self._lock:
            record = _active_record(_read_records(self.path, trace_id), data.email)
            if record is None or not _password_matches(record, data.password):
                raise _credentials_error(trace_id)
            return self._login_outcome(record, trace_id)

    def login_or_register_verified_email(
        self, email: str, region: str, trace_id: str
    ) -> dict[str, object]:
        path = self.path
        if path is None:
            raise _storage_error(trace_id)
        with self._lock:
            records = _read_records(path, trace_id)
            existing = _active_record(records, email)
            if existing is not None:
                _assert_verified_region(existing, region, trace_id)
                return self._login_outcome(existing, trace_id, is_new_account=False)
            self._session_keys(region, trace_id)
            registration = RegisterUserRequest.model_construct(email=email)
            created = _new_record(registration, region, "FREE", _now_epoch_ms())
            _save_records(path, [*records, created], trace_id)
            return self._login_outcome(created, trace_id, is_new_account=True)

    def upsert_verified_identity(
        self,
        *,
        provider: str,
        provider_sub_hash: str,
        email: str | None,
        email_verified: bool,
        display_name: str | None,
        home_region: str | None,
        trace_id: str,
    ) -> dict[str, object]:
        path = self.path
        if path is None:
            raise _storage_error(trace_id)
        with self._lock:
            records = _read_records(path, trace_id)
            identity = _by_identity(records, provider, provider_sub_hash)
            if identity is not None:
                if provider == "phone" and home_region is not None:
                    _assert_verified_region(identity, home_region, trace_id)
                return self._login_outcome(identity, trace_id, is_new_account=False)
            existing = _active_record(records, email) if email else None
            if existing is not None and email_verified:
                self._validate_identity_link(
                    existing, provider, provider_sub_hash, home_region, trace_id
                )
                _bind_identity(existing, provider, provider_sub_hash, _now_epoch_ms())
                _save_records(path, records, trace_id)
                return self._login_outcome(existing, trace_id, is_new_account=False)

            region = home_region or "Global-Region"
            self._session_keys(region, trace_id)
            account_email = _new_identity_email(
                provider, provider_sub_hash, email, existing is not None
            )
            name = display_name or _IDENTITY_DISPLAY_NAMES[provider]
            registration = RegisterUserRequest.model_construct(email=account_email, username=name)
            now_ms = _now_epoch_ms()
            created = _new_record(registration, region, "FREE", now_ms)
            _bind_identity(created, provider, provider_sub_hash, now_ms)
            _save_records(path, [*records, created], trace_id)
            return self._login_outcome(created, trace_id, is_new_account=True)

    def _validate_identity_link(
        self,
        record: Mapping[str, object],
        provider: str,
        subject: str,
        home_region: str | None,
        trace_id: str,
    ) -> None:
        account_id, region, _ = _account_fields(record, trace_id)
        if home_region is not None and home_region != region:
            raise _identity_error(
                trace_id, "Existing email account belongs to a different service region."
            )
        bound = _bound_subject(record, provider)
        if bound is not None and bound != subject:
            raise _identity_error(trace_id, "External identity mismatch for existing email.")
        if self.ledger.is_account_erased(account_id):
            raise _credentials_error(trace_id)
        self._session_keys(region, trace_id)

    def patch_preferences(
        self, principal: Principal, patch: dict[str, object], trace_id: str
    ) -> dict[str, object]:
        if self.path is None:
            return {"ios_prefs": patch}
        with self._lock:
            return self._patch_locked(self.path, principal, patch, trace_id)

    def _patch_locked(
        self, path: Path, principal: Principal, patch: dict[str, object], trace_id: str
    ) -> dict[str, object]:
        records = _read_records(path, trace_id)
        record = self._authorized_record(records, principal, trace_id)
        current = record.get("ios_prefs")
        prefs = {**(current if isinstance(current, dict) else default_account_prefs()), **patch}
        record["ios_prefs"] = prefs
        record["updated_at_ms"] = _now_epoch_ms()
        _save_records(path, records, trace_id)
        return {"account": _account_summary(principal, record, self.ledger), "ios_prefs": prefs}

    def _authorized_record(
        self, records: Sequence[object], principal: Principal, trace_id: str
    ) -> dict[str, object]:
        record = _record_by_id(records, principal.user_id)
        if record is None:
            raise GatewayError(404, "USER_NOT_FOUND", "Account not found.", trace_id)
        if record.get("erased") or self.ledger.is_account_erased(principal.user_id):
            raise _account_erased(trace_id)
        stored_region = record.get("home_region")
        if stored_region != principal.home_region:
            raise GatewayError(
                403,
                "HOME_REGION_MISMATCH",
                "Account home_region does not match this regional gateway.",
                trace_id,
            )
        return record

    def billing_quota(self, principal: Principal, tier: str, trace_id: str) -> int:
        if self.path is None:
            raise _storage_error(trace_id)
        with self._lock:
            self._authorized_record(_read_records(self.path, trace_id), principal, trace_id)
            return self.ledger.get_remaining_quota_ms(principal.user_id, tier)

    def apply_storekit_grant(
        self, principal: Principal, tier: str, grant_id: str, trace_id: str
    ) -> int:
        if self.path is None:
            raise _storage_error(trace_id)
        with self._lock:
            records = _read_records(self.path, trace_id)
            record = self._authorized_record(records, principal, trace_id)
            try:
                remaining_ms = self.ledger.apply_storekit_grant_once(
                    principal.user_id, tier, grant_id
                )
            except OSError:
                raise _storage_error(trace_id) from None
            if remaining_ms is None:
                raise _account_erased(trace_id)
            if record.get("subscription_tier") != tier:
                record["subscription_tier"] = tier
                record["updated_at_ms"] = _now_epoch_ms()
                _save_records(self.path, records, trace_id)
            return remaining_ms

    def erase_account(self, account_id: str, trace_id: str = "invalid_trace_id") -> bool:
        if self.path is None:
            return False
        with self._lock:
            records = _read_records(self.path, trace_id)
            record = _record_by_id(records, account_id)
            if record is None:
                return False
            now_ms = _now_epoch_ms()
            record.update(
                erased=True,
                erased_at_ms=now_ms,
                updated_at_ms=now_ms,
                password_salt_hex="",
                password_hash_hex="",
                apple_sub_hash=None,
                identities=[],
            )
            _save_records(self.path, records, trace_id)
            return True
