from __future__ import annotations

import json
import math
import os
import re
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import RLock
from time import time_ns
from typing import Literal, cast
from urllib.parse import urlsplit

_CONTRACTS_DIR = Path(__file__).resolve().parents[3] / "contracts"
_TIER_PARAM = {
    "FREE": "q_free_standard_sec",
    "PLUS": "q_plus_standard_sec",
    "PRO": "q_pro_standard_sec",
}
_COMMERCIAL_PARAMS = (*_TIER_PARAM.values(), "r_daily_fup")

type _JsonObject = dict[str, object]
type _Check = Callable[[object], bool]
type QuotaRejectCode = Literal["QUOTA_EXHAUSTED", "DAILY_FUP_EXCEEDED"]


@dataclass(frozen=True, slots=True)
class AccountUsageSnapshot:
    remaining_quota_ms: int
    daily_calls_used: int
    daily_limit: int


@dataclass(frozen=True, slots=True)
class QuotaCheckOutcome:
    allowed: bool
    remaining_quota_ms: int
    daily_remaining_calls: int
    reject_code: QuotaRejectCode | None = None


@dataclass(frozen=True, slots=True)
class BillingReceiptRecord:
    billing_receipt_key: str
    user_id: str
    cache_domain: str
    ephemeral_task_id: str
    public_cache_keys: tuple[str, ...]
    utterance_ids: tuple[str, ...]
    cached_events: tuple[Mapping[str, object], ...]
    created_at_epoch_ms: int | float


@dataclass(slots=True)
class _AccountState:
    remaining_quota_ms: int
    daily_date_key: str
    daily_calls_used: int


def _as_object(value: object) -> _JsonObject | None:
    if isinstance(value, dict) and all(isinstance(key, str) for key in value):
        return cast(_JsonObject, value)
    return None


def _as_number(value: object) -> int | float | None:
    if type(value) is int or (type(value) is float and math.isfinite(value)):
        return value
    return None


def _non_negative_rounded(value: int | float) -> int:
    if not math.isfinite(value) or value <= 0:
        return 0
    integer = int(value)
    return integer + int(value - integer >= 0.5)


def _string_entries(value: object) -> tuple[str, ...]:
    if isinstance(value, list):
        return tuple(entry for entry in value if isinstance(entry, str))
    return ()


def _text(value: object) -> bool:
    return isinstance(value, str)


def _bool(value: object) -> bool:
    return isinstance(value, bool)


def _texts(*options: str) -> _Check:
    return lambda value: value in options


def _nullable(check: _Check) -> _Check:
    return lambda value: value is None or check(value)


def _length(minimum: int, maximum: int | None = None) -> _Check:
    def check(value: object) -> bool:
        if not isinstance(value, str):
            return False
        length = len(value.encode("utf-16-le", errors="surrogatepass")) // 2
        return length >= minimum and (maximum is None or length <= maximum)

    return check


def _integer(minimum: int) -> _Check:
    def check(value: object) -> bool:
        number = _as_number(value)
        return number is not None and number >= minimum and number % 1 == 0

    return check


def _hex_digest(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _url(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        parsed = urlsplit(value)
        return bool(parsed.scheme and (parsed.netloc or parsed.path))
    except ValueError:
        return False


def _shape(spec: Mapping[str, _Check]) -> _Check:
    def check(value: object) -> bool:
        row = _as_object(value)
        return (
            row is not None
            and row.keys() == spec.keys()
            and all(predicate(row[field]) for field, predicate in spec.items())
        )

    return check


_TARGET_LANG = _texts(
    "zh-CN",
    "zh-TW",
    "en-US",
    "en-GB",
    "ja-JP",
    "ko-KR",
    "es-ES",
    "fr-FR",
    "de-DE",
    "pt-BR",
    "it-IT",
    "ru-RU",
    "id-ID",
    "th-TH",
    "vi-VN",
    "ar-SA",
)
_AUDIO_DESCRIPTOR = _shape(
    {"stream_url": _url, "duration_ms": _integer(1), "audio_sha256": _hex_digest}
)
_UTTERANCE_FIELDS: dict[str, _Check] = {
    "event": _texts("utterance_ready"),
    "utterance_seq": _integer(1),
    "utterance_id": _text,
    "chapter_id": _text,
    "voice_slot": _text,
    "emotion": _texts(
        "NEUTRAL", "EMPHATIC", "SARCASTIC", "LAUGHING", "DOUBTFUL", "SOLEMN", "EXCITED", "WHISPER"
    ),
    "pause_before_ms": _integer(0),
    "audio_descriptor": _AUDIO_DESCRIPTOR,
}
_UTTERANCE_SHAPES = {
    "SAME_LANG_VERBATIM": _shape(
        {
            **_UTTERANCE_FIELDS,
            "utterance_kind": _texts("SAME_LANG_VERBATIM"),
            "unit_id": _text,
            "text_sha256": _hex_digest,
        }
    ),
    "CROSS_LANG_TRANSLATED": _shape(
        {
            **_UTTERANCE_FIELDS,
            "utterance_kind": _texts("CROSS_LANG_TRANSLATED"),
            "unit_id": _text,
            "source_text_sha256": _hex_digest,
            "translated_tts_text": _length(1),
        }
    ),
    "HOST_TRANSITION": _shape(
        {
            **_UTTERANCE_FIELDS,
            "utterance_kind": _texts("HOST_TRANSITION"),
            "host_text": _length(1, 300),
        }
    ),
    "MEDIA_NOTICE": _shape(
        {
            **_UTTERANCE_FIELDS,
            "utterance_kind": _texts("MEDIA_NOTICE"),
            "unit_id": _text,
            "notice_text": _text,
        }
    ),
}
_HANDOVER_UNIT = _shape(
    {
        "unit_id": _text,
        "utterance_kind": _texts("SAME_LANG_VERBATIM", "CROSS_LANG_TRANSLATED"),
        "text_sha256": _hex_digest,
        "translated_tts_text": _nullable(_text),
    }
)


def _handover_units(value: object) -> bool:
    if not isinstance(value, list):
        return False
    for item in value:
        row = _as_object(item)
        if row is None or not _HANDOVER_UNIT(row):
            return False
        if row["utterance_kind"] == "SAME_LANG_VERBATIM" and row["translated_tts_text"] is not None:
            return False
    return True


_EVENT_SHAPES = {
    "session_meta": _shape(
        {
            "event": _texts("session_meta"),
            "ephemeral_task_id": _length(8, 64),
            "detected_source_lang": _length(2, 16),
            "effective_target_lang": _TARGET_LANG,
            "need_translation": _bool,
            "effective_cache_domain": _texts("PUBLIC", "PRIVATE"),
            "compliance_flags": _shape(
                {"ai_generated_disclosure": _bool, "deep_synthesis_watermark": _bool}
            ),
            "override_rejected_reason": _nullable(
                _texts("SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO")
            ),
        }
    ),
    "video_chapter_directive": _shape(
        {
            "event": _texts("video_chapter_directive"),
            "chapter_id": _text,
            "directive": _texts("NONE", "SKIP_BGM", "PLAY_NATIVE_TRACK", "LOCAL_ASR_TRANSLATE"),
            "fallback_notice": _nullable(_text),
        }
    ),
    "chapter_open": _shape(
        {
            "event": _texts("chapter_open"),
            "chapter_id": _text,
            "chapter_index": _integer(0),
            "title": _length(1, 120),
            "earcon_cue": _texts(
                "TOPIC_SWITCH", "MAIN_POST_OPEN", "DEPTH_SHIFT", "OFFLINE_FALLBACK"
            ),
        }
    ),
    "metering_checkpoint": _shape(
        {
            "event": _texts("metering_checkpoint"),
            "billed_standard_duration_ms": _integer(0),
            "remaining_quota_ms": _integer(0),
        }
    ),
    "quota_exhausted_handover": _shape(
        {
            "event": _texts("quota_exhausted_handover"),
            "completed_utterance_seq": _integer(0),
            "remaining_quota_ms": lambda value: _as_number(value) == 0,
            "handover_units": _handover_units,
        }
    ),
}


def _read_cached_events(value: object) -> tuple[Mapping[str, object], ...]:
    if not isinstance(value, list):
        return ()
    events: list[Mapping[str, object]] = []
    for item in value:
        row = _as_object(item)
        if row is None:
            continue
        name = row.get("event")
        kind = row.get("utterance_kind")
        if name == "utterance_ready" and isinstance(kind, str):
            check = _UTTERANCE_SHAPES.get(kind)
        else:
            check = _EVENT_SHAPES.get(name) if isinstance(name, str) else None
        if check is not None and check(row):
            events.append(row)
    return tuple(events)


def _read_receipt(raw: object) -> BillingReceiptRecord | None:
    record = _as_object(raw)
    if record is None:
        return None
    key = record.get("billingReceiptKey")
    user_id = record.get("userId")
    cache_domain = record.get("cacheDomain")
    task_id = record.get("ephemeralTaskId")
    created_at_epoch_ms = _as_number(record.get("createdAtEpochMs"))
    if (
        not isinstance(key, str)
        or not isinstance(user_id, str)
        or not isinstance(cache_domain, str)
        or cache_domain not in ("PUBLIC", "PRIVATE")
        or not isinstance(task_id, str)
        or created_at_epoch_ms is None
    ):
        return None
    return BillingReceiptRecord(
        billing_receipt_key=key,
        user_id=user_id,
        cache_domain=cache_domain,
        ephemeral_task_id=task_id,
        public_cache_keys=_string_entries(record.get("publicCacheKeys")),
        utterance_ids=_string_entries(record.get("utteranceIds")),
        cached_events=_read_cached_events(record.get("cachedEvents")),
        created_at_epoch_ms=created_at_epoch_ms,
    )


def _serialize_receipt(record: BillingReceiptRecord) -> _JsonObject:
    return {
        "billingReceiptKey": record.billing_receipt_key,
        "userId": record.user_id,
        "cacheDomain": record.cache_domain,
        "ephemeralTaskId": record.ephemeral_task_id,
        "publicCacheKeys": record.public_cache_keys,
        "utteranceIds": record.utterance_ids,
        "cachedEvents": [dict(event) for event in record.cached_events],
        "createdAtEpochMs": record.created_at_epoch_ms,
    }


def _read_account(raw: object, today: str) -> _AccountState | None:
    row = _as_object(raw)
    if row is None:
        return None
    remaining_quota_ms = _as_number(row.get("remaining_quota_ms"))
    if remaining_quota_ms is None:
        return None
    date_key = row.get("daily_date_key")
    return _AccountState(
        remaining_quota_ms=_non_negative_rounded(remaining_quota_ms),
        daily_date_key=date_key if isinstance(date_key, str) else today,
        daily_calls_used=_non_negative_rounded(_as_number(row.get("daily_calls_used")) or 0),
    )


def _read_params(overrides: Mapping[str, int] | None) -> dict[str, int]:
    defaults = _as_object(
        json.loads((_CONTRACTS_DIR / "runtime_params.default.json").read_text(encoding="utf-8"))
    )
    commercial = _as_object(defaults.get("commercial")) if defaults is not None else None
    if commercial is None:
        raise ValueError("Runtime parameters have no commercial section")
    params: dict[str, int] = {}
    for name in _COMMERCIAL_PARAMS:
        value = (
            commercial.get(name) if overrides is None else overrides.get(name, commercial.get(name))
        )
        if type(value) is not int or value < 0:
            raise ValueError(f"Invalid commercial runtime parameter: {name}")
        params[name] = value
    return params


def _atomic_write(path: Path, payload: _JsonObject) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        temporary_path = Path(file.name)
        try:
            json.dump(payload, file, ensure_ascii=False, indent=2)
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
            file.close()
            temporary_path.replace(path)
        finally:
            temporary_path.unlink(missing_ok=True)


def _account_hash(user_id: str) -> str:
    return sha256(user_id.encode("utf-8")).hexdigest()


class QuotaLedger:
    """Per-process ledger with optional persistence in the TypeScript v1 file format."""

    def __init__(
        self,
        data_dir: Path | None = None,
        *,
        now_epoch_ms: Callable[[], int] | None = None,
        params: Mapping[str, int] | None = None,
    ) -> None:
        self._path = data_dir / "quota_ledger.json" if data_dir is not None else None
        self._now_epoch_ms = now_epoch_ms or (lambda: time_ns() // 1_000_000)
        self._params = _read_params(params)
        self._lock = RLock()
        self._accounts: dict[str, _AccountState] = {}
        self._receipts: dict[str, BillingReceiptRecord] = {}
        self._erased_hashes: set[str] = set()
        self._storekit_grants: dict[str, set[str]] = {}
        if self._path is not None:
            self._restore(self._path)

    def _today(self) -> str:
        return datetime.fromtimestamp(self._now_epoch_ms() / 1000, tz=UTC).date().isoformat()

    def _restore(self, path: Path) -> None:
        try:
            document = _as_object(json.loads(path.read_text(encoding="utf-8")))
        except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
            document = None
        if document is None:
            self._persist()
            return

        today = self._today()
        for user_id, record in (_as_object(document.get("accounts")) or {}).items():
            account = _read_account(record, today)
            if account is not None:
                self._accounts[user_id] = account
        for key, record in (_as_object(document.get("receipts")) or {}).items():
            receipt = _read_receipt(record)
            if receipt is not None:
                self._receipts[key] = receipt
        self._erased_hashes.update(
            value for value in _string_entries(document.get("erased_account_hashes")) if value
        )
        for account_hash, value in (_as_object(document.get("storekit_grants")) or {}).items():
            grant_ids = {item for item in _string_entries(value) if _hex_digest(item)}
            if grant_ids and account_hash not in self._erased_hashes and _hex_digest(account_hash):
                self._storekit_grants[account_hash] = grant_ids

    def _persist(self) -> None:
        if self._path is None:
            return
        document: _JsonObject = {
            "version": 1,
            "accounts": {user_id: asdict(state) for user_id, state in self._accounts.items()},
            "receipts": {
                key: _serialize_receipt(receipt) for key, receipt in self._receipts.items()
            },
        }
        if self._erased_hashes:
            document["erased_account_hashes"] = sorted(self._erased_hashes)
        if self._storekit_grants:
            document["storekit_grants"] = {
                account_hash: sorted(grants)
                for account_hash, grants in self._storekit_grants.items()
            }
        _atomic_write(self._path, document)

    def _ensure_account(self, user_id: str, tier: str) -> tuple[_AccountState, bool]:
        today = self._today()
        account = self._accounts.get(user_id)
        if account is None:
            account = _AccountState(self.monthly_quota_ms(tier), today, 0)
            self._accounts[user_id] = account
            return account, True
        if account.daily_date_key != today:
            account.daily_date_key = today
            account.daily_calls_used = 0
            return account, True
        return account, False

    def monthly_quota_ms(self, tier: str) -> int:
        return self._params[_TIER_PARAM[tier]] * 1000

    def ensure_account_initialized(self, user_id: str, tier: str) -> None:
        with self._lock:
            _, changed = self._ensure_account(user_id, tier)
            if changed:
                self._persist()

    def is_account_erased(self, user_id: str) -> bool:
        with self._lock:
            return _account_hash(user_id) in self._erased_hashes

    def get_account_usage_snapshot(self, user_id: str, tier: str) -> AccountUsageSnapshot:
        with self._lock:
            limit = self._params["r_daily_fup"]
            if self.is_account_erased(user_id):
                return AccountUsageSnapshot(0, 0, limit)
            account, changed = self._ensure_account(user_id, tier)
            if changed:
                self._persist()
            return AccountUsageSnapshot(account.remaining_quota_ms, account.daily_calls_used, limit)

    def precheck_and_increment_daily(self, user_id: str, tier: str) -> QuotaCheckOutcome:
        with self._lock:
            if self.is_account_erased(user_id):
                return QuotaCheckOutcome(False, 0, 0, "QUOTA_EXHAUSTED")
            account, changed = self._ensure_account(user_id, tier)
            daily_calls_left = self._params["r_daily_fup"] - account.daily_calls_used
            if daily_calls_left <= 0:
                if changed:
                    self._persist()
                return QuotaCheckOutcome(False, account.remaining_quota_ms, 0, "DAILY_FUP_EXCEEDED")
            if account.remaining_quota_ms <= 0:
                if changed:
                    self._persist()
                return QuotaCheckOutcome(False, 0, daily_calls_left, "QUOTA_EXHAUSTED")
            account.daily_calls_used += 1
            self._persist()
            return QuotaCheckOutcome(True, account.remaining_quota_ms, daily_calls_left - 1)

    def deduct_synthesized_duration_ms(self, user_id: str, billed_duration_ms: int | float) -> int:
        with self._lock:
            account = self._accounts.get(user_id)
            if account is None:
                return 0
            safe_deduction_ms = _non_negative_rounded(billed_duration_ms)
            account.remaining_quota_ms = max(0, account.remaining_quota_ms - safe_deduction_ms)
            self._persist()
            return account.remaining_quota_ms

    def get_remaining_quota_ms(self, user_id: str, tier: str) -> int:
        return self.get_account_usage_snapshot(user_id, tier).remaining_quota_ms

    def get_billing_receipt(self, billing_receipt_key: str) -> BillingReceiptRecord | None:
        with self._lock:
            return self._receipts.get(billing_receipt_key)

    def save_billing_receipt(self, record: BillingReceiptRecord) -> None:
        with self._lock:
            self._receipts[record.billing_receipt_key] = record
            self._persist()

    def erase_user_ledger(self, user_id: str) -> int:
        with self._lock:
            erased = int(self._accounts.pop(user_id, None) is not None)
            keys = [key for key, receipt in self._receipts.items() if receipt.user_id == user_id]
            for key in keys:
                del self._receipts[key]
            account_hash = _account_hash(user_id)
            self._storekit_grants.pop(account_hash, None)
            self._erased_hashes.add(account_hash)
            self._persist()
            return erased + len(keys)

    def set_remaining_quota_ms(
        self, user_id: str, remaining_quota_ms: int | float, tier: str = "FREE"
    ) -> None:
        with self._lock:
            self._erased_hashes.discard(_account_hash(user_id))
            account, _ = self._ensure_account(user_id, tier)
            account.remaining_quota_ms = _non_negative_rounded(remaining_quota_ms)
            self._persist()

    def apply_tier_upgrade(self, user_id: str, new_tier: str) -> int:
        with self._lock:
            self._erased_hashes.discard(_account_hash(user_id))
            account, _ = self._ensure_account(user_id, new_tier)
            account.remaining_quota_ms = max(
                account.remaining_quota_ms, self.monthly_quota_ms(new_tier)
            )
            self._persist()
            return account.remaining_quota_ms

    def apply_storekit_grant_once(self, user_id: str, tier: str, grant_id: str) -> int | None:
        """Persist the quota floor and receipt marker in the same atomic write."""
        account_hash = _account_hash(user_id)
        grant_hash = sha256(grant_id.encode("utf-8")).hexdigest()
        with self._lock:
            if account_hash in self._erased_hashes:
                return None
            grants = self._storekit_grants.setdefault(account_hash, set())
            if grant_hash in grants:
                return self.get_remaining_quota_ms(user_id, tier)

            existing = self._accounts.get(user_id)
            previous = replace(existing) if existing is not None else None
            account, _ = self._ensure_account(user_id, tier)
            account.remaining_quota_ms = max(
                account.remaining_quota_ms, self.monthly_quota_ms(tier)
            )
            grants.add(grant_hash)
            try:
                self._persist()
            except OSError:
                grants.remove(grant_hash)
                if not grants:
                    self._storekit_grants.pop(account_hash)
                if previous is None:
                    self._accounts.pop(user_id)
                else:
                    self._accounts[user_id] = previous
                raise
            return account.remaining_quota_ms

    def reset_daily_calls(self, user_id: str, tier: str) -> None:
        with self._lock:
            account, _ = self._ensure_account(user_id, tier)
            account.daily_calls_used = 0
            self._persist()
