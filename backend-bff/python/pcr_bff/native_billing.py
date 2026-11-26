from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from pathlib import Path
from threading import RLock
from time import time_ns
from typing import Annotated, Literal

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError

from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.native_billing_verify import (
    StoreKitVerificationConfig,
    VerifiedStoreKitTransaction,
    verify_signed_transaction,
)
from pcr_bff.native_billing_verify import storekit_app_account_token as storekit_app_account_token
from pcr_bff.quota import _atomic_write
from pcr_bff.security import GatewayError, Principal, SecurityGate, extract_sanitized_trace_id
from pcr_bff.settings import RuntimeSettings

_PATH = "/v2/billing/apple/verify"


class _VerifyRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    signed_transaction_jws: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=16_384)
    ]
    expected_product_id: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
        | None
    ) = None


class _TransactionRecord(BaseModel):
    model_config = ConfigDict(strict=True, allow_inf_nan=False, frozen=True)

    transaction_id: str
    original_transaction_id: str
    account_scope_hash: str
    product_id: str
    tier: Literal["FREE", "PLUS", "PRO"]
    expires_at_epoch_ms: int | float | None
    verified_at_epoch_ms: int | float
    grant_pending: bool = False


def _storage_error(trace_id: str) -> GatewayError:
    return GatewayError(
        503, "BILLING_STORE_UNAVAILABLE", "Billing persistence is unavailable.", trace_id
    )


def _read_transactions(path: Path, trace_id: str) -> dict[str, _TransactionRecord]:
    try:
        document: object = json.loads(path.read_bytes())
        records = document.get("transactions") if isinstance(document, dict) else None
        if not isinstance(records, dict):
            raise ValueError("Billing snapshot is invalid")
        return {key: _TransactionRecord.model_validate(value) for key, value in records.items()}
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, RecursionError):
        raise _storage_error(trace_id) from None


def _save_transactions(
    path: Path, records: Mapping[str, _TransactionRecord], trace_id: str
) -> None:
    try:
        _atomic_write(
            path,
            {
                "version": 1,
                "transactions": {
                    key: value.model_dump(mode="json", exclude_defaults=True)
                    for key, value in records.items()
                },
            },
        )
    except (OSError, ValueError):
        raise _storage_error(trace_id) from None


def _already_claimed(trace_id: str) -> GatewayError:
    return GatewayError(
        409,
        "TRANSACTION_ALREADY_CLAIMED",
        "Transaction is already bound to another account.",
        trace_id,
    )


def _claim_record(
    records: Mapping[str, _TransactionRecord],
    transaction: VerifiedStoreKitTransaction,
    scope_hash: str,
    now_ms: int,
    trace_id: str,
) -> _TransactionRecord:
    for record in records.values():
        same_chain = record.original_transaction_id == transaction.original_transaction_id
        if same_chain and record.account_scope_hash != scope_hash:
            raise _already_claimed(trace_id)
    return _TransactionRecord.model_validate(
        {
            "transaction_id": transaction.transaction_id,
            "original_transaction_id": transaction.original_transaction_id,
            "account_scope_hash": scope_hash,
            "product_id": transaction.product_id,
            "tier": transaction.tier,
            "expires_at_epoch_ms": transaction.expires_at_epoch_ms,
            "verified_at_epoch_ms": now_ms,
            "grant_pending": True,
        }
    )


class BillingTransactionStore:
    """Recover claims across users, transaction storage and the shared quota ledger."""

    def __init__(self, data_dir: Path | None) -> None:
        self._path = data_dir / "billing_transactions.json" if data_dir is not None else None
        self._lock = RLock()

    def require_persistence(self, trace_id: str) -> Path:
        if self._path is None:
            raise _storage_error(trace_id)
        return self._path

    def apply_transaction(
        self,
        transaction: VerifiedStoreKitTransaction,
        principal: Principal,
        accounts: NativeAccountStore,
        now_ms: int,
        trace_id: str,
    ) -> dict[str, object]:
        path = self.require_persistence(trace_id)
        with self._lock:
            records = _read_transactions(path, trace_id)
            record = records.get(transaction.transaction_id)
            if record is not None and record.account_scope_hash != principal.account_scope_hash:
                raise _already_claimed(trace_id)
            replay = record is not None and not record.grant_pending
            if record is None:
                accounts.billing_quota(principal, principal.subscription_tier, trace_id)
                record = _claim_record(
                    records, transaction, principal.account_scope_hash, now_ms, trace_id
                )
                records[record.transaction_id] = record
                _save_transactions(path, records, trace_id)
            if replay:
                remaining_ms = accounts.billing_quota(principal, record.tier, trace_id)
            else:
                remaining_ms = accounts.apply_storekit_grant(
                    principal, record.tier, record.transaction_id, trace_id
                )
                records[record.transaction_id] = record.model_copy(update={"grant_pending": False})
                _save_transactions(path, records, trace_id)
            return {
                "upgraded": True,
                "idempotent_replay": replay,
                "tier": record.tier,
                "remaining_quota_ms": remaining_ms,
                "monthly_quota_ms": accounts.ledger.monthly_quota_ms(record.tier),
                "transaction_id": record.transaction_id,
                "product_id": record.product_id,
            }

    def erase_for_account_scope(self, account_scope_hash: str) -> int:
        if self._path is None:
            return 0
        with self._lock:
            trace_id = "invalid_trace_id"
            records = _read_transactions(self._path, trace_id)
            remaining = {
                key: record
                for key, record in records.items()
                if record.account_scope_hash != account_scope_hash
            }
            removed = len(records) - len(remaining)
            if removed:
                _save_transactions(self._path, remaining, trace_id)
            return removed


def _parse_request(body: bytes, trace_id: str) -> _VerifyRequest:
    try:
        parsed = _VerifyRequest.model_validate_json(body)
    except ValidationError:
        raise _invalid_billing_payload(trace_id) from None
    if "expected_product_id" in parsed.model_fields_set and parsed.expected_product_id is None:
        raise _invalid_billing_payload(trace_id)
    return parsed


def _invalid_billing_payload(trace_id: str) -> GatewayError:
    return GatewayError(400, "INVALID_BILLING_PAYLOAD", "Invalid billing request fields.", trace_id)


def register_native_billing(
    app: FastAPI,
    settings: RuntimeSettings,
    security: SecurityGate,
    accounts: NativeAccountStore,
    *,
    now_epoch_ms: Callable[[], int] | None = None,
) -> BillingTransactionStore:
    config = StoreKitVerificationConfig.from_env()
    transactions = BillingTransactionStore(settings.data_dir)
    clock_ms = now_epoch_ms or (lambda: time_ns() // 1_000_000)

    @app.post(_PATH)
    async def verify(request: Request) -> dict[str, object]:
        body = await request.body()
        principal = security.verify_signed("POST", _PATH, request.headers, body)
        trace_id = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
        transactions.require_persistence(trace_id)
        parsed = _parse_request(body, trace_id)
        now_ms = clock_ms()
        transaction = await run_in_threadpool(
            verify_signed_transaction,
            parsed.signed_transaction_jws,
            parsed.expected_product_id,
            principal,
            config,
            now_ms,
            trace_id,
        )
        return await run_in_threadpool(
            transactions.apply_transaction,
            transaction,
            principal,
            accounts,
            now_ms,
            trace_id,
        )

    return transactions
