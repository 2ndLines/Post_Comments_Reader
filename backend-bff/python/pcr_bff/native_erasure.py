from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool

from pcr_bff.native_auth_store import NativeAccountStore
from pcr_bff.quota import QuotaLedger, _atomic_write
from pcr_bff.security import GatewayError, Principal, SecurityGate, extract_sanitized_trace_id
from pcr_bff.settings import RuntimeSettings

_ERASURE_PATH = "/v2/account/erasure"


def _read_snapshot(path: Path) -> dict[str, object] | None:
    try:
        value: object = json.loads(path.read_bytes())
    except FileNotFoundError:
        return None
    if not isinstance(value, dict):
        raise ValueError("Invalid snapshot object.")
    return value


def _snapshot_map(snapshot: dict[str, object], field: str) -> dict[str, object]:
    value = snapshot.get(field)
    if not isinstance(value, dict):
        raise ValueError("Invalid snapshot collection.")
    return value


def _audio_segment(account_id: str) -> str:
    # Match the legacy path's one replacement per UTF-16 unit.
    value = re.sub(r"[\U00010000-\U0010FFFF]", "__", account_id)
    return re.sub(r"[^a-zA-Z0-9_-]", "_", value)[:64]


def _remove_account_audio(audio_root: Path, account_id: str, workspaces: dict[str, object]) -> None:
    segment = _audio_segment(account_id)
    if len(segment) < 2:
        if account_id in workspaces:
            raise ValueError("Legacy workspace uses an unresolved audio path.")
        return
    if any(other != account_id and _audio_segment(other) == segment for other in workspaces):
        raise ValueError("Workspaces share an audio path.")

    try:
        root_fd = os.open(audio_root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return
    try:
        shutil.rmtree(segment, dir_fd=root_fd)
    except FileNotFoundError:
        pass
    finally:
        os.close(root_fd)


def _erase_workspace(data_dir: Path, account_id: str) -> None:
    path = data_dir / "user_workspaces.json"
    snapshot = _read_snapshot(path)
    workspaces = _snapshot_map(snapshot, "workspaces") if snapshot is not None else {}
    _remove_account_audio(data_dir / "user-audio", account_id, workspaces)
    if snapshot is not None and account_id in workspaces:
        del workspaces[account_id]
        _atomic_write(path, snapshot)


def _erase_billing(data_dir: Path, account_scope_hash: str) -> None:
    path = data_dir / "billing_transactions.json"
    snapshot = _read_snapshot(path)
    if snapshot is None:
        return
    transactions = _snapshot_map(snapshot, "transactions")
    retained = {
        key: transaction
        for key, transaction in transactions.items()
        if not isinstance(transaction, dict)
        or transaction.get("account_scope_hash") != account_scope_hash
    }
    if len(retained) != len(transactions):
        _atomic_write(path, {**snapshot, "transactions": retained})


def _erase_persistent(
    data_dir: Path | None, principal: Principal, erase_billing: Callable[[str], int] | None
) -> None:
    if data_dir is not None:
        _erase_workspace(data_dir, principal.user_id)
    if erase_billing is not None:
        erase_billing(principal.account_scope_hash)
    elif data_dir is not None:
        _erase_billing(data_dir, principal.account_scope_hash)


def register_erasure_route(
    app: FastAPI,
    settings: RuntimeSettings,
    security: SecurityGate,
    ledger: QuotaLedger,
    erase_streams: Callable[[str], tuple[int, int]],
    *,
    account_store: NativeAccountStore | None = None,
    erase_billing: Callable[[str], int] | None = None,
) -> None:
    store = account_store or NativeAccountStore(settings, ledger)
    erasure_lock = asyncio.Lock()

    @app.delete(_ERASURE_PATH)
    async def erase_account(request: Request) -> dict[str, object]:
        principal = security.verify_signed(
            "DELETE", _ERASURE_PATH, request.headers, await request.body()
        )
        trace_id = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
        async with erasure_lock:
            try:
                user_erased = await run_in_threadpool(
                    store.erase_account, principal.user_id, trace_id
                )
                ledger_entries = await run_in_threadpool(
                    ledger.erase_user_ledger, principal.user_id
                )
                sessions, private_slices = erase_streams(principal.account_scope_hash)
                await run_in_threadpool(
                    _erase_persistent, settings.data_dir, principal, erase_billing
                )
            except (OSError, ValueError, RecursionError, GatewayError):
                raise GatewayError(
                    503, "ACCOUNT_ERASURE_UNAVAILABLE", "Account erasure is unavailable.", trace_id
                ) from None
        return {
            "erased": True,
            "wiped_ledger_entries": ledger_entries,
            "wiped_sessions": sessions,
            "wiped_private_slices": private_slices,
            "trace_id": trace_id,
            "user_erased": user_erased,
        }
