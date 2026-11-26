from __future__ import annotations

import json
import math
from collections.abc import Mapping
from pathlib import Path
from secrets import token_hex
from threading import RLock
from typing import Annotated, TypedDict

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import ConfigDict, Field, StringConstraints, TypeAdapter, ValidationError, with_config

from pcr_bff.native_audio import NativeAudioCache, now_epoch_ms
from pcr_bff.native_macos_tts import MacOsSayTtsProvider
from pcr_bff.native_routing_simulation import SimulationInput, simulate_routing
from pcr_bff.quota import _atomic_write
from pcr_bff.security import GatewayError, extract_sanitized_trace_id

_POLICY_DEFAULTS: dict[str, object] = {
    "t_hedge_ms": 650,
    "t_tts_timeout_ms": 12_000,
    "usd_to_cny_rate": 7.2,
    "max_run_budget_cny": 5.0,
    "free_tier_prefer_macos_offline": True,
    "public_domain_whitelist": [
        "www.reddit.com",
        "news.ycombinator.com",
        "v2ex.com",
        "public.samples.internal",
    ],
}
_Domains = Annotated[
    list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]],
    Field(max_length=200),
]


@with_config(ConfigDict(extra="forbid", strict=True, allow_inf_nan=False))
class _RoutingPatch(TypedDict, total=False):
    t_hedge_ms: Annotated[int, Field(ge=50, le=30_000)]
    t_tts_timeout_ms: Annotated[int, Field(ge=200, le=120_000)]
    usd_to_cny_rate: Annotated[float, Field(gt=0, le=100)]
    max_run_budget_cny: Annotated[float, Field(gt=0, le=100_000)]
    free_tier_prefer_macos_offline: bool
    public_domain_whitelist: _Domains
    public_whitelist_domains: _Domains


_PATCH = TypeAdapter(_RoutingPatch)
_SIMULATION = TypeAdapter(SimulationInput)


def _compatible_value(value: object, default: object) -> object:
    if isinstance(default, list):
        return (
            [item for item in value if isinstance(item, str)]
            if isinstance(value, list)
            else default
        )
    if isinstance(default, bool):
        return value if isinstance(value, bool) else default
    if type(value) in (float, int) and isinstance(value, int | float) and math.isfinite(value):
        return value
    return default


class RoutingPolicyStore:
    def __init__(self, data_dir: Path | None) -> None:
        self._path = data_dir / "routing_policy.json" if data_dir else None
        self._defaults: dict[str, object] = {**_POLICY_DEFAULTS, "updated_at_ms": now_epoch_ms()}
        self._policy = self._defaults.copy()
        self._lock = RLock()

    def _read(self) -> dict[str, object]:
        if self._path is None:
            return self._policy.copy()
        try:
            raw: object = json.loads(self._path.read_bytes())
        except FileNotFoundError:
            return self._defaults.copy()
        if not isinstance(raw, dict):
            raise ValueError("Invalid routing policy snapshot")
        return {
            key: _compatible_value(raw.get(key), default) for key, default in self._defaults.items()
        }

    def read(self) -> dict[str, object]:
        with self._lock:
            return self._read()

    def update(self, patch: _RoutingPatch) -> dict[str, object]:
        fields: dict[str, object] = dict(patch)
        alias = fields.pop("public_whitelist_domains", None)
        domains = fields.get("public_domain_whitelist", alias)
        if isinstance(domains, list):
            fields["public_domain_whitelist"] = list(
                dict.fromkeys(domain.lower() for domain in domains)
            )
        with self._lock:
            updated = {**self._read(), **fields, "updated_at_ms": now_epoch_ms()}
            if self._path is not None:
                _atomic_write(self._path, updated)
            self._policy = updated
            return updated.copy()


def _trace_id(request: Request) -> str:
    trace_id = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
    return f"trc_{token_hex(8)}" if trace_id == "invalid_trace_id" else trace_id


def _policy_response(policy: dict[str, object]) -> Mapping[str, object]:
    return {
        **policy,
        "public_whitelist_domains": policy["public_domain_whitelist"],
        "config": policy,
        "policy": policy,
    }


async def _parse_patch(request: Request, trace_id: str) -> _RoutingPatch:
    try:
        raw: object = await request.json()
        if isinstance(raw, dict):
            wrapped = raw.get("config")
            if wrapped is None:
                wrapped = raw.get("policy")
            if wrapped is not None:
                raw = wrapped
        return _PATCH.validate_python(raw)
    except (ValidationError, ValueError, RecursionError) as exc:
        raise GatewayError(
            400, "INVALID_ROUTING_CONFIG", "Invalid routing configuration.", trace_id
        ) from exc


def _cache_error(trace_id: str) -> GatewayError:
    return GatewayError(
        503, "PUBLIC_CACHE_UNAVAILABLE", "Public audio cache is unavailable.", trace_id
    )


def _policy_error(trace_id: str) -> GatewayError:
    return GatewayError(
        503, "ROUTING_CONFIG_UNAVAILABLE", "Routing configuration is unavailable.", trace_id
    )


def register_ops_config(app: FastAPI, data_dir: Path | None, cache: NativeAudioCache) -> None:
    store = RoutingPolicyStore(data_dir)
    macos = MacOsSayTtsProvider(enabled=True)

    @app.get("/v2/ops/routing/config")
    def routing_config(request: Request) -> Mapping[str, object]:
        try:
            return _policy_response(store.read())
        except (OSError, ValueError, OverflowError, RecursionError) as exc:
            raise _policy_error(_trace_id(request)) from exc

    @app.put("/v2/ops/routing/config")
    async def update_routing_config(request: Request) -> Mapping[str, object]:
        trace_id = _trace_id(request)
        patch = await _parse_patch(request, trace_id)
        try:
            return _policy_response(await run_in_threadpool(store.update, patch))
        except (OSError, ValueError, OverflowError, RecursionError) as exc:
            raise _policy_error(trace_id) from exc

    @app.get("/v2/ops/cache/public")
    def public_cache_stats(request: Request) -> Mapping[str, object]:
        try:
            return {"public_cache_stats": cache.public_cache_stats()}
        except OSError as exc:
            raise _cache_error(_trace_id(request)) from exc

    @app.delete("/v2/ops/cache/public")
    def clear_public_cache(request: Request) -> Mapping[str, object]:
        try:
            return cache.clear_public()
        except OSError as exc:
            raise _cache_error(_trace_id(request)) from exc

    @app.post("/v2/ops/routing/simulate")
    async def routing_simulation(request: Request) -> Mapping[str, object]:
        return await _simulate_request(request, store, data_dir, macos)


async def _simulate_request(
    request: Request,
    store: RoutingPolicyStore,
    data_dir: Path | None,
    macos: MacOsSayTtsProvider,
) -> Mapping[str, object]:
    trace_id = _trace_id(request)
    try:
        body: object = await request.json() if await request.body() else {}
        simulation = _SIMULATION.validate_python(body)
    except (ValidationError, ValueError, RecursionError) as exc:
        raise GatewayError(
            400, "INVALID_ROUTING_SIMULATION", "Invalid routing simulation input.", trace_id
        ) from exc
    try:
        policy = await run_in_threadpool(store.read)
        macos_available = await macos.is_available()
        return await run_in_threadpool(
            simulate_routing, simulation, policy, data_dir, macos_available
        )
    except (OSError, ValueError, OverflowError, RecursionError) as exc:
        raise _policy_error(trace_id) from exc
