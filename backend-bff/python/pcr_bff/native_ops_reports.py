from __future__ import annotations

import json
import math
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from secrets import token_hex
from threading import Lock
from typing import Annotated, Literal, get_args

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
)

from pcr_bff.native_auth import _auth_trace_id
from pcr_bff.native_auth_models import Region
from pcr_bff.quota import _atomic_write
from pcr_bff.security import GatewayError

_RUNS_PATH = "/v2/ops/reports/runs"
_MAX_RUNS = 200
_RunKind = Literal[
    "QUALITY_PIPELINE", "CONCURRENCY_LOAD", "SECURITY_REDLINES", "COST_SIMULATION", "BASELINE_SUITE"
]
_Verdict = Literal["PASS", "WARN", "FAIL"]
_Dimension = Literal[
    "FUNCTIONAL", "AI_ACOUSTIC_QUALITY", "SECURITY_REDLINES", "CONCURRENCY_CACHE", "FINOPS_COST"
]
_Tier = Literal["FREE", "PLUS", "PRO"]
_RunId = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[a-zA-Z0-9_-]{3,120}$")]
_ShortText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]
_RequiredShortText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
_Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
_PostId = Annotated[str, StringConstraints(strip_whitespace=True, max_length=160)]
_Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=600)]

_CREDENTIAL_KEYS = frozenset(
    {
        "api_key",
        "apikey",
        "password",
        "access_token",
        "accesstoken",
        "hmac_signing_key",
        "hmacsigningkey",
        "cookie",
        "secret",
        "authorization",
        "refresh_token",
        "refreshtoken",
    }
)
_SECRET_MARKER = re.compile(
    r"(?:^|[^a-z0-9])sk-[a-z0-9_-]{2,}|test123456|bearer\s+[a-z0-9._-]{8,}|"
    r"pcr_(?:cn|global)_(?:region_issuer|payload_hmac)_secret",
    re.IGNORECASE,
)


def _integral_json_number(value: object) -> object:
    return int(value) if isinstance(value, float) and value.is_integer() else value


_TimestampMs = Annotated[int, BeforeValidator(_integral_json_number), Field(gt=0)]


class _ReportModel(BaseModel):
    # Workbench sends extra rehearsal fields. Strip those before persistence.
    model_config = ConfigDict(extra="ignore", strict=True, hide_input_in_errors=True)


class _GateCheck(_ReportModel):
    dimension: _Dimension
    check_id: _RequiredShortText
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]
    status: _Verdict
    observed: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=400)]
    threshold: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)
    ]


class _VendorInput(_ReportModel):
    llm_vendor_id: _ShortText | None = None
    tts_vendor_id: _ShortText | None = None
    prompt_version_id: _ShortText | None = None


class _VendorSummary(_ReportModel):
    llm_vendor_id: _ShortText
    tts_vendor_id: _ShortText
    prompt_version_id: _ShortText


_GateChecks = Annotated[list[_GateCheck], Field(max_length=100)]


class _CreateRun(_ReportModel):
    run_id: _RunId | None = None
    created_at_ms: _TimestampMs = Field(default_factory=lambda: time.time_ns() // 1_000_000)
    run_kind: _RunKind
    title: _Title
    actor_account_id: _RequiredShortText = "usr_test_bench"
    region_code: Region = "Global-Region"
    subscription_tier: _Tier = "PRO"
    post_id: _PostId = "pub_espresso_maintenance_01"
    vendor_summary: _VendorInput = Field(default_factory=_VendorInput)
    gate_status: _Verdict
    summary_note: _Note = ""
    gate_checks: _GateChecks = Field(default_factory=list)
    metrics: dict[str, object] = Field(default_factory=dict)


class _ReportRun(_ReportModel):
    run_id: _RunId
    created_at_ms: _TimestampMs
    run_kind: _RunKind
    title: _Title
    actor_account_id: _RequiredShortText
    region_code: Region
    subscription_tier: _Tier
    post_id: _PostId
    vendor_summary: _VendorSummary
    gate_status: _Verdict
    summary_note: _Note
    gate_checks: _GateChecks
    metrics: dict[str, int | float]


@dataclass(frozen=True, slots=True)
class _MetricRule:
    default: int | float = 0
    decimals: int | None = 2
    maximum: int = 10_000_000
    exclusive_minimum: bool = False


_PCT = _MetricRule(maximum=100)
_COST = _MetricRule(decimals=6)
_METRICS = {
    "total_requests": _MetricRule(default=1, decimals=None, maximum=1_000_000),
    "success_rate_pct": _MetricRule(default=100, maximum=100),
    "p50_latency_ms": _MetricRule(),
    "p95_latency_ms": _MetricRule(),
    "p99_latency_ms": _MetricRule(),
    "rps": _MetricRule(),
    "cache_hit_rate_pct": _PCT,
    "singleflight_saved_requests": _MetricRule(decimals=None, maximum=1_000_000),
    "sanity_pass_rate_pct": _MetricRule(default=100, maximum=100),
    "quality_score": _PCT,
    "acoustic_score": _PCT,
    "llm_cost_cny": _COST,
    "tts_cost_cny": _COST,
    "total_net_cost_cny": _COST,
    "cache_saved_cost_cny": _COST,
    "usd_to_cny_rate": _MetricRule(default=7.2, decimals=4, maximum=100, exclusive_minimum=True),
    "estimated_single_post_cost_cny": _COST,
}


def _bounded_metric(value: object, rule: _MetricRule, persisted: bool) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("Invalid metric number.")
    if value < 0 or (rule.exclusive_minimum and value == 0):
        raise ValueError("Invalid metric range.")
    if (not persisted or rule.maximum == 100) and value > rule.maximum:
        raise ValueError("Invalid metric range.")
    if rule.decimals is None:
        if value % 1:
            raise ValueError("Invalid metric integer.")
        return int(value)
    if persisted:
        return value
    precision = Decimal(10) ** -rule.decimals
    return float(Decimal(float(value)).quantize(precision, rounding=ROUND_HALF_UP))


def _normalize_metrics(
    raw: Mapping[str, object], *, persisted: bool = False
) -> dict[str, int | float]:
    metrics = {key: _metric_value(raw, key, rule, persisted) for key, rule in _METRICS.items()}
    if not persisted:
        if raw.get("total_net_cost_cny") is None:
            metrics["total_net_cost_cny"] = _bounded_metric(
                metrics["llm_cost_cny"] + metrics["tts_cost_cny"],
                _MetricRule(decimals=6, maximum=20_000_000),
                False,
            )
        if raw.get("estimated_single_post_cost_cny") is None:
            metrics["estimated_single_post_cost_cny"] = metrics["total_net_cost_cny"]
    return metrics


def _metric_value(
    raw: Mapping[str, object], key: str, rule: _MetricRule, persisted: bool
) -> int | float:
    value = raw.get(key)
    return (
        rule.default if value is None and not persisted else _bounded_metric(value, rule, persisted)
    )


def _has_secret(payload: object) -> bool:
    pending: list[object] = [payload]
    while pending:
        value = pending.pop()
        if isinstance(value, str) and _SECRET_MARKER.search(value):
            return True
        if isinstance(value, list):
            pending.extend(value)
        if isinstance(value, dict):
            for key, entry in value.items():
                if key.lower() in _CREDENTIAL_KEYS and isinstance(entry, str) and entry.strip():
                    return True
                pending.append(entry)
    return False


def _read_input(body: bytes, trace_id: str) -> _ReportRun:
    try:
        payload: object = json.loads(body)
        if not isinstance(payload, dict):
            raise ValueError("Expected an object.")
        if _has_secret(payload):
            raise GatewayError(
                400, "INVALID_REPORT_RUN_PAYLOAD", "Report payload contains a credential.", trace_id
            )
        form = _CreateRun.model_validate(payload)
        if form.run_id is None and "run_id" in form.model_fields_set:
            raise ValueError("Invalid run ID.")
        summary = form.vendor_summary
        return _ReportRun.model_validate(
            {
                **form.model_dump(),
                "run_id": form.run_id or f"run_{form.created_at_ms}_{token_hex(3)}",
                "metrics": _normalize_metrics(form.metrics),
                "vendor_summary": {
                    "llm_vendor_id": summary.llm_vendor_id or "",
                    "tts_vendor_id": summary.tts_vendor_id or "",
                    "prompt_version_id": summary.prompt_version_id or "",
                },
            }
        )
    except (ValidationError, ValueError, OverflowError, RecursionError):
        raise GatewayError(
            400, "INVALID_REPORT_RUN_PAYLOAD", "Invalid report run payload.", trace_id
        ) from None


def _newest_first(records: list[_ReportRun]) -> list[_ReportRun]:
    return sorted(records, key=lambda run: run.created_at_ms, reverse=True)[:_MAX_RUNS]


def _storage_error(trace_id: str) -> GatewayError:
    return GatewayError(503, "REPORT_STORE_UNAVAILABLE", "Report storage is unavailable.", trace_id)


class _ReportStore:
    def __init__(self, data_dir: Path) -> None:
        self.path = data_dir / "test-reports" / "runs.json"
        self.lock = Lock()

    def _load(self, trace_id: str) -> list[_ReportRun]:
        try:
            payload: object = json.loads(self.path.read_bytes())
        except FileNotFoundError:
            return []
        except (OSError, ValueError, RecursionError):
            raise _storage_error(trace_id) from None
        rows = payload.get("runs") if isinstance(payload, dict) else None
        if not isinstance(rows, list):
            raise _storage_error(trace_id)
        valid: list[_ReportRun] = []
        for row in rows:
            try:
                if _has_secret(row):
                    continue
                run = _ReportRun.model_validate(row)
                run.metrics = _normalize_metrics(run.metrics, persisted=True)
                valid.append(run)
            except (ValidationError, ValueError, OverflowError):
                continue
        return _newest_first(valid)

    def _save(self, records: list[_ReportRun], trace_id: str) -> None:
        try:
            _atomic_write(self.path, {"version": 1, "runs": [run.model_dump() for run in records]})
        except OSError:
            raise _storage_error(trace_id) from None

    def list_runs(
        self, kind: str, actor: str, limit: int | None, trace_id: str
    ) -> list[_ReportRun]:
        with self.lock:
            records = self._load(trace_id)
        return [run for run in records if _matches(run, kind, actor)][:limit]

    def create(self, run: _ReportRun, trace_id: str) -> None:
        with self.lock:
            records = self._load(trace_id)
            retained = [prior for prior in records if prior.run_id != run.run_id]
            self._save(_newest_first([run, *retained]), trace_id)

    def delete(self, run_id: str, trace_id: str) -> None:
        with self.lock:
            records = self._load(trace_id)
            retained = [run for run in records if run.run_id != run_id]
            if len(records) == len(retained):
                raise GatewayError(
                    404, "REPORT_RUN_NOT_FOUND", "Test report run not found.", trace_id
                )
            self._save(retained, trace_id)

    def clear(self, actor: str, trace_id: str) -> int:
        with self.lock:
            records = self._load(trace_id)
            retained = [run for run in records if actor and run.actor_account_id != actor]
            removed = len(records) - len(retained)
            if removed or not actor:
                self._save(retained, trace_id)
        return removed


def _matches(run: _ReportRun, kind: str, actor: str) -> bool:
    return (not kind or run.run_kind == kind) and (not actor or run.actor_account_id == actor)


def _limit(request: Request) -> int | None:
    found = re.match(r"[+-]?[0-9]+", request.query_params.get("limit", "").lstrip())
    if found is None:
        return None
    try:
        limit = int(found.group())
    except ValueError:
        return None
    return min(limit, _MAX_RUNS) if limit > 0 else None


def _kind(request: Request, trace_id: str) -> str:
    kind = request.query_params.get("kind", "").strip()
    if not kind or kind == "ALL":
        return ""
    if kind not in get_args(_RunKind):
        raise GatewayError(
            400, "INVALID_REPORT_KIND_FILTER", "Unsupported report run kind filter.", trace_id
        )
    return kind


def _actor(request: Request) -> str:
    return request.query_params.get("actor_account_id", "").strip()


def register_ops_reports(app: FastAPI, data_dir: Path) -> None:
    store = _ReportStore(data_dir)

    @app.api_route(_RUNS_PATH, methods=["GET", "HEAD"])
    async def report_list(request: Request) -> dict[str, list[_ReportRun]]:
        trace_id = _auth_trace_id(request)
        runs = await run_in_threadpool(
            store.list_runs, _kind(request, trace_id), _actor(request), _limit(request), trace_id
        )
        return {"runs": runs}

    @app.post(_RUNS_PATH, status_code=201)
    async def report_create(request: Request) -> dict[str, _ReportRun]:
        trace_id = _auth_trace_id(request)
        run = _read_input(await request.body(), trace_id)
        await run_in_threadpool(store.create, run, trace_id)
        return {"run": run}

    @app.delete(f"{_RUNS_PATH}/{{run_id}}")
    async def report_delete(request: Request, run_id: str) -> dict[str, str | bool]:
        await run_in_threadpool(store.delete, run_id, _auth_trace_id(request))
        return {"deleted": True, "run_id": run_id}

    @app.delete(_RUNS_PATH)
    async def report_clear(request: Request) -> dict[str, int | bool]:
        count = await run_in_threadpool(store.clear, _actor(request), _auth_trace_id(request))
        return {"cleared": True, "cleared_count": count}
