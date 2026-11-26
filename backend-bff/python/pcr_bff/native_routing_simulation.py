from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Annotated, Literal, TypedDict

from pydantic import ConfigDict, Field, ValidationError, with_config

from pcr_bff.native_tts_cloud import CloudTtsConfig, _global_only, _load_json

_MACOS = "macos-native-say"
_FALLBACK = "deterministic-wav-fallback"
_LLM_PROTOCOLS = {"deepseek_tts", "gemini_tts", "dashscope_ws_tts", "dashscope_http_tts"}


@with_config(ConfigDict(extra="forbid", strict=True, allow_inf_nan=False))
class SimulationInput(TypedDict, total=False):
    region_code: Literal["CN-Region", "Global-Region"]
    subscription_tier: Literal["FREE", "PLUS", "PRO"]
    char_count: Annotated[float, Field(ge=1, le=500_000)]
    total_chars: Annotated[float, Field(ge=1, le=500_000)]
    slice_count: Annotated[int, Field(ge=1, le=2_000)]
    estimated_duration_sec: Annotated[float, Field(ge=1, le=36_000)]
    expected_cache_hit_rate_pct: Annotated[float, Field(ge=0, le=100)]


class _LegacyVendor(CloudTtsConfig):
    display_name: str
    vendor_category: Literal["NEURAL_TTS", "LLM_TTS"] | None = None


@dataclass(frozen=True, slots=True)
class _Candidate:
    vendor_id: str
    display_name: str
    category: str
    region: str
    currency: str
    billing_mode: str
    price_rate: float
    priority: int
    configured: bool = True
    enabled: bool = True
    global_only: bool = False


# Reference scenarios copied from the legacy Workbench catalog. They are project
# fixtures and carry no assertion about a vendor's current price or availability.
_REFERENCE_CATALOG = (
    ("volcengine", "字节火山豆包语音 TTS", "NEURAL_TTS", "CN-Region", "CNY", "PER_10K_CHARS", 4.5),
    ("minimax", "MiniMax 海螺语音 T2A v2", "NEURAL_TTS", "CN-Region", "CNY", "PER_10K_CHARS", 3.5),
    (
        "openai_speech",
        "OpenAI Audio Speech",
        "NEURAL_TTS",
        "Global-Region",
        "USD",
        "PER_10K_CHARS",
        0.15,
    ),
    (
        "elevenlabs",
        "ElevenLabs Flash v2.5",
        "NEURAL_TTS",
        "Global-Region",
        "USD",
        "PER_10K_CHARS",
        1.5,
    ),
    ("qwen", "阿里云百炼 / 千问 (Qwen)", "LLM_TTS", "CN-Region", "CNY", "PER_10K_CHARS", 1.4),
    (
        "deepseek_tts",
        "DeepSeek 官方语音 (TTS)",
        "LLM_TTS",
        "CN-Region",
        "USD",
        "PER_10K_CHARS",
        0.45,
    ),
    (
        "gemini_tts",
        "Google Gemini 3.8 TTS",
        "LLM_TTS",
        "Global-Region",
        "USD",
        "PER_1M_TOKENS",
        0.8,
    ),
)


def _reference_candidates() -> tuple[_Candidate, ...]:
    return tuple(
        _Candidate(
            f"ref_{vendor_id}",
            f"{name} (目录参考价)",
            category,
            region,
            currency,
            billing,
            price_rate,
            priority,
        )
        for priority, (
            vendor_id,
            name,
            category,
            region,
            currency,
            billing,
            price_rate,
        ) in enumerate(_REFERENCE_CATALOG, 1)
    )


def _configured_candidate(raw: object) -> _Candidate | None:
    try:
        vendor = _LegacyVendor.model_validate(raw, strict=True)
    except ValidationError:
        return None
    billing = vendor.billing
    if billing is None or billing.price_rate > 1_000_000:
        return None
    category = vendor.vendor_category or (
        "LLM_TTS" if vendor.protocol in _LLM_PROTOCOLS else "NEURAL_TTS"
    )
    return _Candidate(
        vendor.id,
        vendor.display_name,
        category,
        vendor.region,
        billing.currency,
        billing.billing_mode,
        billing.price_rate,
        vendor.priority,
        bool(vendor.api_key.get_secret_value().strip() or vendor.linked_llm_vendor_id),
        vendor.enabled,
        _global_only(vendor),
    )


def _load_candidates(data_dir: Path | None) -> tuple[_Candidate, ...]:
    if data_dir is None:
        return _reference_candidates()
    snapshot = _load_json(data_dir / "tts_vendors.json")
    rows = snapshot.get("vendors") if isinstance(snapshot, dict) else None
    if not isinstance(rows, list) or not rows:
        return _reference_candidates()
    candidates = {}
    for raw in rows:
        if candidate := _configured_candidate(raw):
            candidates[candidate.vendor_id] = candidate
    return tuple(sorted(candidates.values(), key=lambda row: (row.priority, row.vendor_id)))


def _positive_number(policy: Mapping[str, object], key: str, default: float) -> float:
    value = policy.get(key)
    if isinstance(value, int | float) and not isinstance(value, bool) and value > 0:
        return float(value)
    return default


@dataclass(frozen=True, slots=True)
class _Scenario:
    region: str
    tier: str
    char_count: float
    estimated_duration_ms: float
    cache_hit_pct: float
    usd_to_cny_rate: float
    budget_cny: float
    macos_available: bool
    prefer_macos: bool

    @classmethod
    def from_input(
        cls,
        values: SimulationInput,
        policy: Mapping[str, object],
        macos_available: bool,
    ) -> _Scenario:
        char_count = values.get("char_count", values.get("total_chars", 1800))
        duration_sec = values.get("estimated_duration_sec")
        duration_ms = (
            math.floor(duration_sec * 1_000 + 0.5)
            if duration_sec is not None
            else max(values.get("slice_count", 12) * 800, char_count * 135)
        )
        return cls(
            values.get("region_code", "Global-Region"),
            values.get("subscription_tier", "PRO"),
            char_count,
            duration_ms,
            values.get("expected_cache_hit_rate_pct", 50),
            _positive_number(policy, "usd_to_cny_rate", 7.2),
            _positive_number(policy, "max_run_budget_cny", 5.0),
            macos_available,
            policy.get("free_tier_prefer_macos_offline") is True,
        )


def _eligibility(candidate: _Candidate, region: str) -> tuple[bool, str]:
    if candidate.region not in {region, "ALL-Regions"} or (
        region == "CN-Region" and candidate.global_only
    ):
        return False, f"region_mismatch:{candidate.region}!={region}"
    if not candidate.enabled:
        return False, "disabled"
    if not candidate.configured:
        return False, "missing_api_key"
    return True, "eligible_same_region"


def _chain(scenario: _Scenario, cloud_ids: Sequence[str]) -> tuple[str, str, str]:
    local = _MACOS if scenario.macos_available else _FALLBACK
    if scenario.tier == "FREE" and scenario.prefer_macos and scenario.macos_available:
        return _MACOS, cloud_ids[0] if cloud_ids else _FALLBACK, "free_tier_host_os_preferred"
    if len(cloud_ids) > 1:
        return cloud_ids[0], cloud_ids[1], "multi_vendor_primary_with_same_region_failover"
    if cloud_ids:
        return cloud_ids[0], local, "single_vendor_with_local_fallback"
    reason = (
        "no_cloud_key_os_fallback"
        if scenario.macos_available
        else "no_cloud_key_deterministic_fallback"
    )
    return local, _FALLBACK, reason


def _role(vendor_id: str, eligible: bool, primary: str, secondary: str) -> str:
    if not eligible:
        return "INELIGIBLE"
    if vendor_id == primary:
        return "PRIMARY"
    if vendor_id == secondary:
        return "SECONDARY"
    return "STANDBY"


def _round_amount(value: float, digits: int = 6) -> float:
    if value <= 0 or not math.isfinite(value):
        return 0
    return float(Decimal.from_float(value).quantize(Decimal(1).scaleb(-digits), ROUND_HALF_UP))


def _cost_cny(candidate: _Candidate, scenario: _Scenario) -> float:
    if candidate.billing_mode == "PER_10K_CHARS":
        units = scenario.char_count / 10_000
    elif candidate.billing_mode == "PER_MINUTE_AUDIO":
        units = scenario.estimated_duration_ms / 60_000
    else:
        token_count = math.ceil(
            scenario.char_count * 1.5 + scenario.estimated_duration_ms / 1000 * 25
        )
        units = max(1, token_count) / 1_000_000
    exchange = scenario.usd_to_cny_rate if candidate.currency == "USD" else 1
    return _round_amount(units * candidate.price_rate * exchange)


def _row(
    candidate: _Candidate,
    scenario: _Scenario,
    selected: tuple[str, str, str],
    eligibility: tuple[bool, str],
) -> dict[str, object]:
    eligible, reason = eligibility
    unadjusted_cny = _cost_cny(candidate, scenario)
    net_cny = unadjusted_cny * (1 - scenario.cache_hit_pct / 100)
    ten_k_cny = net_cny * 10_000
    return {
        "vendor_id": candidate.vendor_id,
        "display_name": candidate.display_name,
        "vendor_category": candidate.category,
        "region": candidate.region,
        "eligible": eligible,
        "role_in_chain": _role(candidate.vendor_id, eligible, selected[0], selected[1]),
        "reason": reason,
        "single_post_raw_cost_cny": unadjusted_cny,
        "single_post_net_cost_cny": _round_amount(net_cny),
        "single_post_saved_cny": _round_amount(unadjusted_cny - net_cny),
        "ten_k_posts_net_cost_cny": _round_amount(ten_k_cny, 4),
        "ten_k_posts_net_cost_usd": _round_amount(ten_k_cny / scenario.usd_to_cny_rate, 4),
    }


def simulate_routing(
    values: SimulationInput,
    policy: Mapping[str, object],
    data_dir: Path | None,
    macos_available: bool,
) -> Mapping[str, object]:
    scenario = _Scenario.from_input(values, policy, macos_available)
    candidates = [
        (candidate, _eligibility(candidate, scenario.region))
        for candidate in _load_candidates(data_dir)
    ]
    chain = _chain(scenario, [candidate.vendor_id for candidate, check in candidates if check[0]])
    primary_id, secondary_id, reason = chain
    if macos_available:
        native = _Candidate(
            _MACOS,
            "macOS Native Speech (本机离线零成本底座)",
            "HOST_OS_OFFLINE",
            scenario.region,
            "CNY",
            "PER_10K_CHARS",
            0,
            0,
        )
        note = (
            "free_tier_host_os_preferred"
            if scenario.tier == "FREE" and scenario.prefer_macos
            else "local_zero_cost_standby"
        )
        candidates.insert(0, (native, (True, note)))
    rows = [_row(candidate, scenario, chain, check) for candidate, check in candidates]
    primary_cost_cny = next(
        (row["single_post_net_cost_cny"] for row in rows if row["vendor_id"] == primary_id), 0
    )
    max_posts = (
        math.floor(scenario.budget_cny / primary_cost_cny)
        if isinstance(primary_cost_cny, int | float) and primary_cost_cny > 0
        else 100_000
    )
    return {
        "region_code": scenario.region,
        "subscription_tier": scenario.tier,
        "expected_cache_hit_rate_pct": scenario.cache_hit_pct,
        "usd_to_cny_rate": scenario.usd_to_cny_rate,
        "max_run_budget_cny": scenario.budget_cny,
        "primary_vendor_id": primary_id,
        "secondary_vendor_id": secondary_id,
        "route_reason": reason,
        "max_concurrent_posts_within_budget": max_posts,
        "candidates": rows,
    }
