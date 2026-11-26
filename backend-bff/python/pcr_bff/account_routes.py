from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path

from fastapi import FastAPI, Request

from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError, Principal, SecurityGate, extract_sanitized_trace_id
from pcr_bff.settings import REGIONS, RuntimeSettings

_TIERS = ("FREE", "PLUS", "PRO")


def _read_user(data_dir: Path | None, account_id: str) -> Mapping[str, object]:
    if data_dir is None:
        return {}
    try:
        snapshot: object = json.loads((data_dir / "users.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return {}

    records = snapshot.get("users") if isinstance(snapshot, dict) else None
    if not isinstance(records, list):
        return {}
    for record in reversed(records):
        if (
            isinstance(record, dict)
            and record.get("account_id") == account_id
            and isinstance(record.get("email"), str)
        ):
            return record
    return {}


def _string_property(record: Mapping[str, object], field: str, fallback: str) -> str:
    value = record.get(field)
    return value if isinstance(value, str) else fallback


def _account_summary(
    principal: Principal, stored: Mapping[str, object], ledger: QuotaLedger
) -> dict[str, object]:
    account_id = principal.user_id
    tier = _string_property(stored, "subscription_tier", principal.subscription_tier)
    if tier not in _TIERS:
        tier = principal.subscription_tier
    region = _string_property(stored, "home_region", principal.home_region)
    if region not in REGIONS:
        region = principal.home_region
    usage = ledger.get_account_usage_snapshot(account_id, tier)

    return {
        "account_id": account_id,
        "display_name": _string_property(stored, "username", "Listener"),
        "email": _string_property(stored, "email", f"{account_id}@local.invalid"),
        "home_region": region,
        "tier": tier,
        "remaining_quota_ms": usage.remaining_quota_ms,
        "monthly_quota_ms": ledger.monthly_quota_ms(tier),
        "daily_calls_used": usage.daily_calls_used,
        "daily_limit": usage.daily_limit,
        "erased": False,
    }


def register_account_routes(
    app: FastAPI,
    settings: RuntimeSettings,
    security: SecurityGate,
    ledger: QuotaLedger | None = None,
) -> None:
    quota = ledger or QuotaLedger(settings.data_dir)

    @app.api_route("/v2/account/me", methods=["GET", "HEAD"])
    def account_me(request: Request) -> dict[str, object]:
        principal = security.authorize_bearer(request.headers)
        stored = _read_user(settings.data_dir, principal.user_id)
        if stored.get("erased") or quota.is_account_erased(principal.user_id):
            raise GatewayError(
                401,
                "ACCOUNT_ERASED",
                "Account has been erased.",
                extract_sanitized_trace_id(request.headers.get("x-trace-id")),
            )

        response: dict[str, object] = {"account": _account_summary(principal, stored, quota)}
        if "ios_prefs" in stored:
            response["ios_prefs"] = stored["ios_prefs"]
        return response
