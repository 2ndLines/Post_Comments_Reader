import json
from hashlib import sha256
from pathlib import Path
from stat import S_IMODE

from pcr_bff.quota import BillingReceiptRecord, QuotaLedger

DAY_MS = 86_400_000
START_MS = 1_762_560_000_000


def test_fup_resets_at_utc_day_change_without_refilling_monthly_balance() -> None:
    now_ms = START_MS
    ledger = QuotaLedger(now_epoch_ms=lambda: now_ms, params={"r_daily_fup": 2})

    first = ledger.precheck_and_increment_daily("alice", "FREE")
    assert (first.allowed, first.remaining_quota_ms, first.daily_remaining_calls) == (
        True,
        1_800_000,
        1,
    )
    assert ledger.deduct_synthesized_duration_ms("alice", 20.5) == 1_799_979
    assert ledger.precheck_and_increment_daily("alice", "FREE").allowed
    assert ledger.precheck_and_increment_daily("alice", "FREE").reject_code == "DAILY_FUP_EXCEEDED"

    now_ms += 31 * DAY_MS
    reset = ledger.get_account_usage_snapshot("alice", "FREE")
    assert (reset.remaining_quota_ms, reset.daily_calls_used, reset.daily_limit) == (
        1_799_979,
        0,
        2,
    )


def test_zero_quota_rejects_without_charging_a_daily_call() -> None:
    ledger = QuotaLedger()
    ledger.set_remaining_quota_ms("alice", -10)

    assert ledger.precheck_and_increment_daily("alice", "FREE").reject_code == "QUOTA_EXHAUSTED"
    assert ledger.get_account_usage_snapshot("alice", "FREE").daily_calls_used == 0


def test_storekit_grant_is_idempotent_after_restart_and_cannot_restore_erased_quota(
    tmp_path: Path,
) -> None:
    ledger = QuotaLedger(tmp_path)
    assert ledger.apply_storekit_grant_once("account-a", "PLUS", "grant-a") == 36_000_000
    assert ledger.deduct_synthesized_duration_ms("account-a", 2000) == 35_998_000

    restored = QuotaLedger(tmp_path)
    assert restored.apply_storekit_grant_once("account-a", "PLUS", "grant-a") == 35_998_000
    assert restored.erase_user_ledger("account-a") == 1
    assert restored.apply_storekit_grant_once("account-a", "PLUS", "grant-b") is None
    raw = (tmp_path / "quota_ledger.json").read_text(encoding="utf-8")
    assert "storekit_grants" not in raw
    assert "grant-a" not in raw


def test_persistent_ledger_reads_and_writes_typescript_records(tmp_path: Path) -> None:
    file = tmp_path / "quota_ledger.json"
    event = {
        "event": "metering_checkpoint",
        "billed_standard_duration_ms": 100,
        "remaining_quota_ms": 899,
    }
    receipt = {
        "billingReceiptKey": "receipt-a",
        "userId": "alice",
        "cacheDomain": "PUBLIC",
        "ephemeralTaskId": "task-sample-01",
        "publicCacheKeys": ["clip-a", 5],
        "utteranceIds": ["utterance-a"],
        "cachedEvents": [event, {"event": "unknown"}, {"event": "session_meta"}],
        "createdAtEpochMs": START_MS,
    }
    file.write_text(
        json.dumps(
            {
                "version": 1,
                "accounts": {
                    "alice": {"remaining_quota_ms": 999.5, "daily_calls_used": 1.5},
                    "bob": {"remaining_quota_ms": 100},
                },
                "receipts": {"receipt-a": receipt},
                "erased_account_hashes": [sha256(b"deleted-account").hexdigest()],
            }
        ),
        encoding="utf-8",
    )

    ledger = QuotaLedger(tmp_path, now_epoch_ms=lambda: START_MS)
    snapshot = ledger.get_account_usage_snapshot("alice", "FREE")
    assert (snapshot.remaining_quota_ms, snapshot.daily_calls_used) == (1000, 2)
    restored = ledger.get_billing_receipt("receipt-a")
    assert restored is not None
    assert restored.cached_events == (event,)
    assert restored.public_cache_keys == ("clip-a",)
    assert ledger.is_account_erased("deleted-account")
    assert ledger.deduct_synthesized_duration_ms("alice", 101) == 899

    saved = json.loads(file.read_text(encoding="utf-8"))
    assert saved["accounts"]["alice"]["remaining_quota_ms"] == 899
    assert saved["receipts"]["receipt-a"]["userId"] == "alice"
    assert S_IMODE(file.stat().st_mode) == 0o600


def test_erasure_removes_only_owned_receipts_and_survives_restart(tmp_path: Path) -> None:
    ledger = QuotaLedger(tmp_path)
    assert ledger.precheck_and_increment_daily("alice", "FREE").allowed
    for user_id in ("alice", "bob"):
        ledger.save_billing_receipt(
            BillingReceiptRecord(
                billing_receipt_key=f"receipt-{user_id}",
                user_id=user_id,
                cache_domain="PRIVATE",
                ephemeral_task_id="task-sample-02",
                public_cache_keys=(),
                utterance_ids=("utterance-a",),
                cached_events=(),
                created_at_epoch_ms=START_MS,
            )
        )
    assert ledger.erase_user_ledger("alice") == 2

    restarted = QuotaLedger(tmp_path)
    assert restarted.is_account_erased("alice")
    assert restarted.get_remaining_quota_ms("alice", "PRO") == 0
    assert restarted.precheck_and_increment_daily("alice", "PRO").reject_code == "QUOTA_EXHAUSTED"
    assert restarted.get_billing_receipt("receipt-alice") is None
    assert restarted.get_billing_receipt("receipt-bob") is not None


def test_tier_upgrade_floors_balance_and_daily_reset_preserves_it() -> None:
    ledger = QuotaLedger(params={"q_plus_standard_sec": 8, "r_daily_fup": 1})
    ledger.set_remaining_quota_ms("alice", 1500)
    assert ledger.precheck_and_increment_daily("alice", "FREE").allowed
    assert ledger.apply_tier_upgrade("alice", "PLUS") == 8000
    assert ledger.precheck_and_increment_daily("alice", "PLUS").reject_code == "DAILY_FUP_EXCEEDED"
    ledger.reset_daily_calls("alice", "PLUS")
    assert ledger.precheck_and_increment_daily("alice", "PLUS").remaining_quota_ms == 8000
