from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

from orchestrator.cloud_adapters import LlmVendorConfig, mask_secret_preview
from orchestrator.contracts import RegionCode
from orchestrator.workbench_models import (
    ALL_LLM_ROLES,
    LlmBillingConfig,
    LlmCatalogModelEntry,
    LlmCostEstimate,
    LlmInferenceParams,
    LlmProtocolKind,
    LlmRoleSlot,
    LlmUsageMetrics,
    LlmVendorInstance,
    LlmVendorPreset,
    LlmVendorRecord,
    VendorRegionScope,
)


def _token_billing(
    currency: str,
    in_price: float,
    cached_price: float,
    out_price: float,
) -> LlmBillingConfig:
    return LlmBillingConfig.model_validate(
        {
            "currency": currency,
            "billing_mode": "PER_1M_TOKENS",
            "input_price_per_1m_tokens": in_price,
            "cached_input_price_per_1m_tokens": cached_price,
            "output_price_per_1m_tokens": out_price,
            "price_per_call": 0.0,
        }
    )


_CATALOG_PRESETS: tuple[LlmVendorPreset, ...] = (
    LlmVendorPreset(
        vendor_key="deepseek",
        display_name="DeepSeek (深度求索)",
        default_region="CN-Region",
        protocol="openai_compatible",
        default_base_url="https://api.deepseek.com",
        models=(
            LlmCatalogModelEntry(
                model_id="deepseek-flash",
                label="DeepSeek V4 Flash",
                default_billing=_token_billing("CNY", 2.16, 0.043, 8.64),
            ),
            LlmCatalogModelEntry(
                model_id="deepseek-v4-pro",
                label="DeepSeek V4 Pro",
                default_billing=_token_billing("CNY", 9.50, 0.32, 28.50),
            ),
        ),
    ),
    LlmVendorPreset(
        vendor_key="gemini",
        display_name="Google Gemini",
        default_region="Global-Region",
        protocol="gemini_native",
        default_base_url="https://generativelanguage.googleapis.com",
        models=(
            LlmCatalogModelEntry(
                model_id="gemini-3.5-flash-lite",
                label="Gemini 3.5 Flash-Lite",
                default_billing=_token_billing("USD", 0.30, 0.075, 2.50),
            ),
            LlmCatalogModelEntry(
                model_id="gemini-3.6-flash",
                label="Gemini 3.6 Flash",
                default_billing=_token_billing("USD", 1.50, 0.375, 7.50),
            ),
            LlmCatalogModelEntry(
                model_id="gemini-2.5-flash",
                label="Gemini 2.5 Flash",
                default_billing=_token_billing("USD", 0.15, 0.04, 0.60),
            ),
        ),
    ),
    LlmVendorPreset(
        vendor_key="openai",
        display_name="OpenAI",
        default_region="Global-Region",
        protocol="openai_compatible",
        default_base_url="https://api.openai.com/v1",
        models=(
            LlmCatalogModelEntry(
                model_id="gpt-4o-mini",
                label="GPT-4o Mini",
                default_billing=_token_billing("USD", 0.15, 0.075, 0.60),
            ),
            LlmCatalogModelEntry(
                model_id="gpt-4o",
                label="GPT-4o",
                default_billing=_token_billing("USD", 2.50, 1.25, 10.00),
            ),
        ),
    ),
    LlmVendorPreset(
        vendor_key="qwen",
        display_name="阿里云百炼 (通义千问 Qwen)",
        default_region="CN-Region",
        protocol="openai_compatible",
        default_base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
        models=(
            LlmCatalogModelEntry(
                model_id="qwen-plus",
                label="Qwen Plus",
                default_billing=_token_billing("CNY", 0.80, 0.20, 2.00),
            ),
            LlmCatalogModelEntry(
                model_id="qwen-max",
                label="Qwen Max",
                default_billing=_token_billing("CNY", 2.40, 0.60, 9.60),
            ),
        ),
    ),
    LlmVendorPreset(
        vendor_key="zhipu",
        display_name="智谱清言 (GLM)",
        default_region="CN-Region",
        protocol="openai_compatible",
        default_base_url="https://open.bigmodel.cn/api/paas/v4",
        models=(
            LlmCatalogModelEntry(
                model_id="glm-4-flash",
                label="GLM-4 Flash",
                default_billing=_token_billing("CNY", 0.10, 0.05, 0.10),
            ),
            LlmCatalogModelEntry(
                model_id="glm-4-plus",
                label="GLM-4 Plus",
                default_billing=_token_billing("CNY", 5.00, 1.25, 5.00),
            ),
        ),
    ),
    LlmVendorPreset(
        vendor_key="anthropic",
        display_name="Anthropic Claude",
        default_region="Global-Region",
        protocol="anthropic_native",
        default_base_url="https://api.anthropic.com",
        models=(
            LlmCatalogModelEntry(
                model_id="claude-haiku-5-5",
                label="Claude Haiku 5.5",
                default_billing=_token_billing("USD", 0.10, 0.01, 0.50),
            ),
            LlmCatalogModelEntry(
                model_id="claude-sonnet-5-5",
                label="Claude Sonnet 5.5",
                default_billing=_token_billing("USD", 2.00, 0.10, 10.00),
            ),
        ),
    ),
    LlmVendorPreset(
        vendor_key="custom",
        display_name="自定义厂商 (Custom Endpoint)",
        default_region="Global-Region",
        protocol="openai_compatible",
        default_base_url="",
        models=(),
    ),
)


def get_llm_vendor_catalog() -> tuple[LlmVendorPreset, ...]:
    """Return built-in preset vendor catalog with default models and reference billing."""
    return _CATALOG_PRESETS


def resolve_reference_billing(
    preset_vendor_key: str,
    model_id: str,
    region: VendorRegionScope,
) -> LlmBillingConfig:
    """Resolve official reference billing for migrated legacy vendors."""
    for preset in _CATALOG_PRESETS:
        if preset.vendor_key == preset_vendor_key:
            for model in preset.models:
                if model.model_id == model_id:
                    return model.default_billing
            if preset.models:
                return preset.models[0].default_billing
    if region in ("CN-Region", "ALL-Regions"):
        return _token_billing("CNY", 2.0, 0.5, 8.0)
    return _token_billing("USD", 0.15, 0.075, 0.60)


def compute_llm_call_cost(
    usage: LlmUsageMetrics,
    billing: LlmBillingConfig,
) -> LlmCostEstimate:
    """Compute single-call or per-1M-token cost in the vendor's native currency."""
    if billing.billing_mode == "PER_CALL":
        return LlmCostEstimate(
            currency=billing.currency,
            amount=round(float(billing.price_per_call), 6),
        )
    cached_tokens = min(usage.cached_input_tokens, usage.input_tokens)
    uncached_input = max(0, usage.input_tokens - cached_tokens)
    raw_cost = (
        uncached_input * billing.input_price_per_1m_tokens
        + cached_tokens * billing.cached_input_price_per_1m_tokens
        + usage.output_tokens * billing.output_price_per_1m_tokens
    ) / 1_000_000.0
    return LlmCostEstimate(currency=billing.currency, amount=round(raw_cost, 6))


def merge_llm_usage(items: Sequence[LlmUsageMetrics]) -> LlmUsageMetrics:
    if not items:
        return LlmUsageMetrics()
    return LlmUsageMetrics(
        input_tokens=sum(x.input_tokens for x in items),
        cached_input_tokens=sum(x.cached_input_tokens for x in items),
        output_tokens=sum(x.output_tokens for x in items),
        is_estimated=any(x.is_estimated for x in items),
    )


def to_vendor_instance(record: LlmVendorRecord) -> LlmVendorInstance:
    return LlmVendorInstance(
        id=record.id,
        provider_id=record.provider_id,
        preset_vendor_key=record.preset_vendor_key,
        display_name=record.display_name,
        region=record.region,
        protocol=record.protocol,
        base_url=record.base_url,
        model_id=record.model_id,
        enabled=record.enabled,
        priority=record.priority,
        roles=record.roles,
        timeout_ms=record.timeout_ms,
        billing=record.billing,
        inference_params=record.inference_params,
        supported_languages=record.supported_languages,
        has_api_key=bool(record.api_key.strip()),
        masked_key_preview=mask_secret_preview(record.api_key),
    )


def to_vendor_config(record: LlmVendorRecord) -> LlmVendorConfig:
    return LlmVendorConfig(
        id=record.id,
        display_name=record.display_name,
        vendor_family=record.preset_vendor_key,
        region=record.region,
        protocol=record.protocol,
        base_url=record.base_url,
        api_key=record.api_key,
        model_id=record.model_id,
        enabled=record.enabled,
        priority=record.priority,
        supported_roles=record.roles,
        timeout_sec=max(0.5, record.timeout_ms / 1000.0),
        billing=record.billing,
        inference_params=record.inference_params,
    )


def _infer_preset_key(entry: dict[str, Any]) -> str:
    raw_key = str(entry.get("preset_vendor_key") or entry.get("vendor_family") or "").strip()
    if raw_key in {"deepseek", "gemini", "openai", "qwen", "zhipu", "anthropic", "custom"}:
        return raw_key
    vid = str(entry.get("id") or "").lower()
    for known in ("deepseek", "gemini", "openai", "qwen", "zhipu", "anthropic"):
        if known in vid:
            return known
    if "claude" in vid:
        return "anthropic"
    return "custom"


def _upgrade_legacy_endpoint_and_model(
    preset_key: str, base_url: str, model_id: str
) -> tuple[str, str]:
    trimmed_url = base_url.strip().rstrip("/")
    trimmed_model = model_id.strip()
    is_ds = preset_key == "deepseek" or "api.deepseek.com" in trimmed_url.lower()
    if is_ds:
        if trimmed_url.lower() == "https://api.deepseek.com/v1":
            trimmed_url = "https://api.deepseek.com"
        if trimmed_model in {"deepseek-chat", "deepseek-reasoner", "deepseek-v4-flash"}:
            trimmed_model = "deepseek-flash"
    elif preset_key == "gemini" and trimmed_model == "gemini-2.5-flash":
        trimmed_model = "gemini-3.5-flash-lite"
    return trimmed_url, trimmed_model


def _parse_legacy_roles(entry: dict[str, Any]) -> tuple[LlmRoleSlot, ...]:
    raw_roles = entry.get("roles") or entry.get("supported_roles")
    if not isinstance(raw_roles, list):
        return ALL_LLM_ROLES
    valid = [r for r in raw_roles if r in ALL_LLM_ROLES]
    return tuple(cast(list[LlmRoleSlot], valid)) if valid else ALL_LLM_ROLES


def _convert_legacy_entry(entry: dict[str, Any]) -> LlmVendorRecord | None:
    api_key = str(entry.get("api_key") or "").strip()
    if not api_key:
        return None
    vid = str(entry.get("id") or "").strip()
    base_url = str(entry.get("base_url") or "").strip()
    model_id = str(entry.get("model_id") or "").strip()
    if not vid or not base_url or not model_id:
        return None

    preset_key = _infer_preset_key(entry)
    upgraded_url, upgraded_model = _upgrade_legacy_endpoint_and_model(
        preset_key, base_url, model_id
    )
    raw_region = str(entry.get("region") or "Global-Region")
    region: RegionCode = "CN-Region" if raw_region == "CN-Region" else "Global-Region"
    raw_proto = str(entry.get("protocol") or "openai_compatible")
    protocol: LlmProtocolKind = (
        cast(LlmProtocolKind, raw_proto)
        if raw_proto in {"openai_compatible", "gemini_native", "anthropic_native"}
        else "openai_compatible"
    )
    raw_timeout_sec = float(entry.get("timeout_sec") or 20.0)
    timeout_ms = int(entry.get("timeout_ms") or round(raw_timeout_sec * 1000))
    timeout_ms = max(500, min(180000, timeout_ms))

    raw_billing = entry.get("billing")
    billing = (
        LlmBillingConfig.model_validate(raw_billing)
        if isinstance(raw_billing, dict)
        else resolve_reference_billing(preset_key, upgraded_model, region)
    )
    display_name = str(entry.get("display_name") or vid).strip()
    if preset_key == "deepseek" and upgraded_model == "deepseek-flash" and "V3" in display_name:
        display_name = display_name.replace("V3", "V4.1 Flash")

    return LlmVendorRecord(
        id=vid,
        preset_vendor_key=preset_key,
        display_name=display_name,
        region=region,
        protocol=protocol,
        base_url=upgraded_url,
        api_key=api_key,
        model_id=upgraded_model,
        enabled=bool(entry.get("enabled", True)),
        priority=max(1, int(entry.get("priority") or 1)),
        roles=_parse_legacy_roles(entry),
        timeout_ms=timeout_ms,
        billing=billing,
        inference_params=LlmInferenceParams(),
    )


def migrate_legacy_llm_vendors(legacy_secrets_path: Path | None) -> list[LlmVendorRecord]:
    """Migrate ONLY entries with non-empty api_key from .workbench.secrets.json."""
    if legacy_secrets_path is None or not legacy_secrets_path.exists():
        return []
    try:
        raw_json = json.loads(legacy_secrets_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []

    raw_list: Any = (
        raw_json
        if isinstance(raw_json, list)
        else (raw_json.get("llmVendors") or raw_json.get("llm_vendors") or [])
        if isinstance(raw_json, dict)
        else []
    )
    if not isinstance(raw_list, list):
        return []

    migrated: list[LlmVendorRecord] = []
    for item in raw_list:
        if isinstance(item, dict):
            converted = _convert_legacy_entry(item)
            if converted is not None:
                migrated.append(converted)
    return migrated
