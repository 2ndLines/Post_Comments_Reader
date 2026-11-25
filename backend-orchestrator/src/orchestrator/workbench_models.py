from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from orchestrator.contracts import (
    CanonicalUnitModel,
    DensityTier,
    DirectorMode,
    EmotionTag,
    GuardAuditMetrics,
    MediaOnlyType,
    OverrideRejectedReason,
    RegionCode,
    UnitKind,
    UtteranceKind,
)

BillingCurrency = Literal["CNY", "USD"]
VendorRegionScope = Literal["CN-Region", "Global-Region", "ALL-Regions"]
LlmBillingMode = Literal["PER_1M_TOKENS", "PER_CALL"]
ThinkingMode = Literal["disabled", "enabled", "auto"]
LlmProtocolKind = Literal["openai_compatible", "gemini_native", "anthropic_native"]
LlmRoleSlot = Literal["selector", "translator", "verifier", "moderator"]
PromptTarget = Literal["director", "translator"]
PromptSourceKind = Literal["seed", "manual", "evolved"]
VoiceSlot = Literal[
    "HOST_PRIMARY",
    "OP_DEDICATED",
    "NETIZEN_SLOT_0",
    "NETIZEN_SLOT_1",
    "NETIZEN_SLOT_2",
    "NETIZEN_SLOT_3",
]

ALL_LLM_ROLES: tuple[LlmRoleSlot, ...] = ("selector", "translator", "verifier", "moderator")
GLOBAL_ONLY_LLM_VENDOR_KEYS: frozenset[str] = frozenset({"openai", "gemini", "anthropic"})
GLOBAL_ONLY_LLM_PROTOCOLS: frozenset[str] = frozenset({"gemini_native", "anthropic_native"})
GLOBAL_ONLY_LLM_HOST_MARKERS: tuple[str, ...] = (
    "api.openai.com",
    "api.anthropic.com",
    "generativelanguage.googleapis.com",
)


def is_global_only_llm_vendor(
    vendor_key: str,
    protocol: str = "",
    base_url: str = "",
) -> bool:
    """Return True when the vendor/protocol/endpoint is restricted to Global-Region only."""
    if vendor_key.strip().lower() in GLOBAL_ONLY_LLM_VENDOR_KEYS:
        return True
    if protocol in GLOBAL_ONLY_LLM_PROTOCOLS:
        return True
    url_lower = base_url.strip().lower()
    return any(marker in url_lower for marker in GLOBAL_ONLY_LLM_HOST_MARKERS)


def llm_vendor_region_matches(
    vendor_region: VendorRegionScope,
    target_region: RegionCode,
    *,
    vendor_key: str = "",
    protocol: str = "",
    base_url: str = "",
) -> bool:
    """Check whether a configured LLM vendor may legally serve the target user region."""
    if target_region == "CN-Region" and is_global_only_llm_vendor(
        vendor_key, protocol, base_url
    ):
        return False
    return vendor_region == target_region or vendor_region == "ALL-Regions"


def _require_non_neg_float(raw: dict[str, Any], key: str) -> float:
    val = raw.get(key)
    if val is None or isinstance(val, bool):
        raise ValueError(f"{key} is required for selected billing_mode")
    num = float(val)
    if num < 0.0:
        raise ValueError(f"{key} must be >= 0")
    return num


def _optional_non_neg_float(raw: dict[str, Any], key: str) -> float:
    val = raw.get(key)
    if val is None:
        return 0.0
    if isinstance(val, bool):
        raise ValueError(f"{key} must be numeric")
    num = float(val)
    if num < 0.0:
        raise ValueError(f"{key} must be >= 0")
    return num


class LlmBillingConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    currency: BillingCurrency
    billing_mode: LlmBillingMode
    input_price_per_1m_tokens: float = Field(ge=0.0)
    cached_input_price_per_1m_tokens: float = Field(default=0.0, ge=0.0)
    output_price_per_1m_tokens: float = Field(ge=0.0)
    price_per_call: float = Field(default=0.0, ge=0.0)

    @model_validator(mode="before")
    @classmethod
    def _validate_billing_mode_fields(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            raise ValueError("billing must be an object")
        mode = data.get("billing_mode")
        normalized = dict(data)
        if mode == "PER_1M_TOKENS":
            normalized["input_price_per_1m_tokens"] = _require_non_neg_float(
                data, "input_price_per_1m_tokens"
            )
            normalized["output_price_per_1m_tokens"] = _require_non_neg_float(
                data, "output_price_per_1m_tokens"
            )
            normalized["cached_input_price_per_1m_tokens"] = _optional_non_neg_float(
                data, "cached_input_price_per_1m_tokens"
            )
            normalized["price_per_call"] = _optional_non_neg_float(data, "price_per_call")
        elif mode == "PER_CALL":
            normalized["price_per_call"] = _require_non_neg_float(data, "price_per_call")
            normalized["input_price_per_1m_tokens"] = _optional_non_neg_float(
                data, "input_price_per_1m_tokens"
            )
            normalized["cached_input_price_per_1m_tokens"] = _optional_non_neg_float(
                data, "cached_input_price_per_1m_tokens"
            )
            normalized["output_price_per_1m_tokens"] = _optional_non_neg_float(
                data, "output_price_per_1m_tokens"
            )
        return normalized


class LlmInferenceParams(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    top_p: float = Field(default=0.95, gt=0.0, le=1.0)
    max_tokens: int = Field(default=2048, ge=1, le=65536)
    thinking_mode: ThinkingMode = "disabled"
    thinking_budget_tokens: int = Field(default=0, ge=0, le=65536)
    seed: int | None = None


class LlmUsageMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    input_tokens: int = Field(default=0, ge=0)
    cached_input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
    is_estimated: bool = False


class LlmCostEstimate(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    currency: BillingCurrency = "CNY"
    amount: float = Field(default=0.0, ge=0.0)


class LlmCatalogModelEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    model_id: str = Field(min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=120)
    default_billing: LlmBillingConfig


class LlmVendorPreset(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    vendor_key: str = Field(min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=120)
    default_region: RegionCode
    protocol: LlmProtocolKind
    default_base_url: str = Field(max_length=256)
    models: tuple[LlmCatalogModelEntry, ...] = ()


class LlmVendorRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str = Field(min_length=1, max_length=64)
    provider_id: str | None = Field(default=None, max_length=80)
    preset_vendor_key: str = Field(default="custom", min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=120)
    region: VendorRegionScope
    protocol: LlmProtocolKind
    base_url: str = Field(min_length=8, max_length=256)
    api_key: str = ""
    model_id: str = Field(min_length=1, max_length=128)
    enabled: bool = True
    priority: int = Field(default=1, ge=1)
    roles: tuple[LlmRoleSlot, ...] = ALL_LLM_ROLES
    timeout_ms: int = Field(default=20000, ge=500, le=180000)
    billing: LlmBillingConfig
    inference_params: LlmInferenceParams = Field(default_factory=LlmInferenceParams)
    supported_languages: tuple[str, ...] = ()


class LlmVendorInstance(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    provider_id: str | None = None
    preset_vendor_key: str
    display_name: str
    region: VendorRegionScope
    protocol: LlmProtocolKind
    base_url: str
    model_id: str
    enabled: bool
    priority: int
    roles: tuple[LlmRoleSlot, ...]
    timeout_ms: int
    billing: LlmBillingConfig
    inference_params: LlmInferenceParams
    supported_languages: tuple[str, ...] = ()
    has_api_key: bool
    masked_key_preview: str


class UpsertLlmVendorRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str | None = Field(default=None, max_length=64)
    provider_id: str | None = Field(default=None, max_length=80)
    preset_vendor_key: str = Field(default="custom", min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=120)
    region: VendorRegionScope
    protocol: LlmProtocolKind
    base_url: str = Field(min_length=8, max_length=256)
    api_key: str | None = None
    model_id: str = Field(min_length=1, max_length=128)
    enabled: bool = True
    priority: int = Field(default=1, ge=1)
    roles: tuple[LlmRoleSlot, ...] = ALL_LLM_ROLES
    timeout_ms: int = Field(default=20000, ge=500, le=180000)
    billing: LlmBillingConfig
    inference_params: LlmInferenceParams = Field(default_factory=LlmInferenceParams)
    supported_languages: tuple[str, ...] = ()

    @model_validator(mode="after")
    def _validate_region_compliance(self) -> UpsertLlmVendorRequest:
        if (
            is_global_only_llm_vendor(self.preset_vendor_key, self.protocol, self.base_url)
            and self.region != "Global-Region"
        ):
            raise ValueError(
                "海外厂商（OpenAI / Gemini / Anthropic）仅允许配置为「海外通用 (Global-Region)」"
            )
        return self


class SyncProviderLlmCredentialsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    provider_id: str = Field(min_length=1, max_length=80)
    region: VendorRegionScope
    api_key: str | None = None


class LlmProbeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    vendor_id: str | None = Field(default=None, max_length=64)
    region: VendorRegionScope | None = None
    preset_vendor_key: str | None = Field(default=None, max_length=64)
    protocol: LlmProtocolKind | None = None
    base_url: str | None = Field(default=None, max_length=256)
    api_key: str | None = None
    model_id: str | None = Field(default=None, max_length=128)
    timeout_ms: int = Field(default=20000, ge=500, le=180000)
    billing: LlmBillingConfig | None = None
    inference_params: LlmInferenceParams | None = None


class LlmProbeResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    ok: bool
    vendor_id: str | None = None
    latency_ms: int = Field(ge=0)
    model_id: str
    sample_reply: str = ""
    usage: LlmUsageMetrics
    estimated_cost: LlmCostEstimate
    error: str = ""
    error_detail: str = ""


class DiscoveredLlmModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    model_id: str = Field(min_length=1, max_length=200)
    display_name: str = ""
    owned_by: str = ""


class LlmModelDiscoveryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    vendor_id: str | None = Field(default=None, max_length=64)
    protocol: LlmProtocolKind | None = None
    base_url: str | None = Field(default=None, max_length=256)
    api_key: str | None = None
    timeout_ms: int = Field(default=15000, ge=500, le=60000)
    include_tts: bool = False


class LlmModelDiscoveryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    ok: bool
    latency_ms: int = Field(ge=0)
    protocol: LlmProtocolKind
    models: tuple[DiscoveredLlmModel, ...] = ()
    error: str = ""
    error_detail: str = ""


class ResolveLinkedKeyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    llm_vendor_id: str = Field(min_length=1, max_length=64)
    expected_region: VendorRegionScope


class PromptVersionRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    version_id: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=120)
    system_prompt_body: str = Field(min_length=1, max_length=32768)
    created_at_ms: int = Field(ge=0)
    source: PromptSourceKind = "manual"
    parent_version_id: str | None = Field(default=None, max_length=64)
    change_summary: str = Field(default="", max_length=500)


class PromptTrackState(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    active_version_id: str = Field(min_length=1, max_length=64)
    protocol_suffix_readonly: str = Field(min_length=1, max_length=8192)
    versions: tuple[PromptVersionRecord, ...] = Field(min_length=1)


class ScriptLine(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    line_seq: int = Field(ge=1)
    utterance_id: str = Field(min_length=1, max_length=64)
    chapter_id: str = Field(min_length=1, max_length=32)
    chapter_title: str = Field(min_length=1, max_length=120)
    utterance_kind: UtteranceKind
    unit_id: str = Field(default="", max_length=128)
    author_id: str = Field(min_length=1, max_length=128)
    is_op: bool = False
    voice_slot: VoiceSlot
    emotion: EmotionTag = "NEUTRAL"
    pause_before_ms: int = Field(default=200, ge=0, le=5000)
    display_text: str = Field(max_length=32768)
    source_clean_text: str = Field(default="", max_length=32768)
    text_sha256: str = Field(default="", max_length=64)
    editable_text: bool


class RawCleanItemInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    unit_id: str | None = Field(default=None, max_length=128)
    unit_kind: UnitKind = "COMMENT"
    author_id: str | None = Field(default=None, max_length=128)
    is_anonymous: bool = False
    parent_id: str | None = Field(default=None, max_length=128)
    dom_confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    lineage_degraded: bool = False
    has_image: bool = False
    media_only_type: MediaOnlyType | None = None
    upvotes: int = 0
    published_offset_hours: float = Field(default=0.0, ge=0.0)
    raw_text: str | None = Field(default=None, max_length=65536)
    clean_text: str | None = Field(default=None, max_length=32768)
    text_sha256: str | None = Field(default=None, max_length=64)


class BenchmarkCaseInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    case_id: str | None = Field(default=None, max_length=64)
    title: str = Field(min_length=1, max_length=200)
    post_id: str = Field(min_length=1, max_length=128)
    units: tuple[RawCleanItemInput, ...] = ()
    reference_script: tuple[ScriptLine, ...] = Field(min_length=1)
    human_score: int = Field(ge=1, le=5)
    notes: str = Field(default="", max_length=2000)


class BenchmarkCaseRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    case_id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=200)
    post_id: str = Field(min_length=1, max_length=128)
    units: tuple[CanonicalUnitModel, ...] = ()
    reference_script: tuple[ScriptLine, ...] = ()
    human_score: int = Field(ge=1, le=5)
    notes: str = Field(default="", max_length=2000)
    created_at_ms: int = Field(ge=0)


class PromptsStoreState(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    director: PromptTrackState
    translator: PromptTrackState
    benchmark_cases: tuple[BenchmarkCaseRecord, ...] = ()


class PromptMutationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    target: PromptTarget
    action: Literal["create", "activate", "rollback"]
    version_id: str | None = Field(default=None, max_length=64)
    label: str | None = Field(default=None, max_length=120)
    system_prompt_body: str | None = Field(default=None, max_length=32768)
    activate: bool = True
    source: PromptSourceKind = "manual"
    parent_version_id: str | None = Field(default=None, max_length=64)
    change_summary: str | None = Field(default=None, max_length=500)


class CleanTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    raw_items: tuple[RawCleanItemInput, ...] = Field(min_length=1, max_length=5000)
    tau_lineage: float = Field(default=0.85, ge=0.0, le=1.0)


class UnitCleaningReport(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    unit_id: str
    stripped_html_or_ctrl: bool
    lineage_degraded: bool
    media_only_type: MediaOnlyType
    char_count_before: int = Field(ge=0)
    char_count_after: int = Field(ge=0)


class CleanTestResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    cleaned_units: tuple[CanonicalUnitModel, ...]
    cleaning_report: tuple[UnitCleaningReport, ...]


class TranslateItemInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    unit_id: str = Field(min_length=1, max_length=128)
    clean_text: str = Field(max_length=32768)


class TranslateTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    post_id: str | None = Field(default=None, max_length=128)
    region_code: RegionCode = "Global-Region"
    vendor_id: str | None = Field(default=None, max_length=64)
    source_lang: str = Field(default="en-US", min_length=2, max_length=16)
    target_lang: str = Field(default="zh-CN", min_length=2, max_length=16)
    items: tuple[TranslateItemInput, ...] = Field(min_length=1, max_length=200)
    custom_system_prompt: str | None = Field(default=None, max_length=32768)
    inference_params: LlmInferenceParams | None = None
    use_cache: bool = True
    force_refresh: bool = False


class TranslateItemResult(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    unit_id: str
    source_text: str
    translated_text: str
    sanity_passed: bool
    guard_reason: str | None = None


class TranslateTestResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    results: tuple[TranslateItemResult, ...]
    vendor_used: str
    latency_ms: int = Field(ge=0)
    usage: LlmUsageMetrics
    cost: LlmCostEstimate
    cache_hit: bool = False
    cached_at_ms: int | None = None
    expires_at_ms: int | None = None


class DirectorPrefsInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    mode: DirectorMode = "ROUNDTABLE"
    density_tier: DensityTier = "STANDARD"
    op_must_read: bool = True
    pitfall_boost: bool = True
    filter_low_info: bool = True


class CreateDirectorSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    session_id: str | None = Field(default=None, max_length=64)
    post_id: str = Field(min_length=1, max_length=128)
    source_domain: str = Field(default="local.workbench", min_length=1, max_length=255)
    detected_source_lang: str | None = Field(default=None, max_length=16)
    tau_lineage: float = Field(default=0.85, ge=0.0, le=1.0)
    initial_units: tuple[RawCleanItemInput, ...] = Field(default=(), max_length=5000)


class AppendDirectorBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    raw_items: tuple[RawCleanItemInput, ...] = Field(default=(), max_length=5000)
    units: tuple[RawCleanItemInput, ...] = Field(default=(), max_length=5000)
    tau_lineage: float = Field(default=0.85, ge=0.0, le=1.0)


class DirectorSessionRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    session_id: str = Field(min_length=1, max_length=64)
    post_id: str = Field(min_length=1, max_length=128)
    source_domain: str = Field(min_length=1, max_length=255)
    detected_source_lang: str | None = None
    batch_count: int = Field(default=0, ge=0)
    total_units: int = Field(default=0, ge=0)
    covered_topics: tuple[str, ...] = ()
    created_at_ms: int = Field(ge=0)
    updated_at_ms: int = Field(ge=0)
    units: tuple[CanonicalUnitModel, ...] = ()


class GenerateScriptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    region_code: RegionCode = "Global-Region"
    vendor_id: str | None = Field(default=None, max_length=64)
    target_lang: str = Field(default="zh-CN", min_length=2, max_length=16)
    passthrough_langs: tuple[str, ...] = ()
    per_post_override: Literal["AUTO", "TRANSLATED_ONLY", "ORIGINAL_AUDIO"] = "AUTO"
    director_prefs: DirectorPrefsInput = Field(default_factory=DirectorPrefsInput)
    prompt_version_id: str | None = Field(default=None, max_length=64)
    system_prompt_override: str | None = Field(default=None, max_length=32768)
    inference_params_override: LlmInferenceParams | None = None
    use_cache: bool = False
    force_refresh: bool = False


class GeneratedScriptResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    script_id: str
    session_id: str
    detected_source_lang: str
    effective_target_lang: str
    need_translation: bool
    override_rejected_reason: OverrideRejectedReason | None = None
    llm_vendor_used: str
    fallback_to_offline: bool
    fallback_reason: str | None = None
    prompt_version_id: str
    latency_ms: int = Field(ge=0)
    usage: LlmUsageMetrics
    cost: LlmCostEstimate
    guard_metrics: GuardAuditMetrics
    lines: tuple[ScriptLine, ...]
    cache_hit: bool = False
    cached_at_ms: int | None = None
    expires_at_ms: int | None = None


class EvolvePromptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    region_code: RegionCode = "Global-Region"
    vendor_id: str | None = Field(default=None, max_length=64)
    current_system_prompt: str = Field(min_length=1, max_length=32768)
    current_inference_params: LlmInferenceParams = Field(default_factory=LlmInferenceParams)
    original_lines: tuple[ScriptLine, ...] = Field(min_length=1)
    revised_lines: tuple[ScriptLine, ...] = Field(min_length=1)
    human_score: int = Field(ge=1, le=5)
    critique_notes: str = Field(default="", max_length=4000)


class EvolvePromptResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    analysis_summary: str
    detected_deltas: tuple[str, ...]
    candidate_system_prompt: str
    recommended_inference_params: LlmInferenceParams
    vendor_used: str
    latency_ms: int = Field(ge=0)
    usage: LlmUsageMetrics
    cost: LlmCostEstimate


DEFAULT_TEXT_CACHE_TTL_HOURS = 168


class TextCachePolicyState(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    translation_ttl_hours: int = Field(default=DEFAULT_TEXT_CACHE_TTL_HOURS, ge=1, le=8760)
    script_ttl_hours: int = Field(default=DEFAULT_TEXT_CACHE_TTL_HOURS, ge=1, le=8760)
    default_ttl_hours: int = DEFAULT_TEXT_CACHE_TTL_HOURS
    updated_at_ms: int = Field(default=0, ge=0)
    translation_entry_count: int = Field(default=0, ge=0)
    script_entry_count: int = Field(default=0, ge=0)


class UpdateTextCachePolicyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    translation_ttl_hours: int | None = Field(default=None, ge=1, le=8760)
    script_ttl_hours: int | None = Field(default=None, ge=1, le=8760)


class UpdateTextCachePolicyResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    policy: TextCachePolicyState
    pruned_translations: int = Field(default=0, ge=0)
    pruned_scripts: int = Field(default=0, ge=0)


class PostCacheAssociationsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    post_id: str
    target_lang: str
    translation: TranslateTestResponse | None = None
    scripts: tuple[GeneratedScriptResponse, ...] = ()
    translation_ttl_hours: int = Field(default=DEFAULT_TEXT_CACHE_TTL_HOURS, ge=1, le=8760)
    script_ttl_hours: int = Field(default=DEFAULT_TEXT_CACHE_TTL_HOURS, ge=1, le=8760)


LlmMessageRole = Literal["system", "user", "assistant"]
LlmResponseFormat = Literal["text", "json_object"]


class StandardLlmMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    role: LlmMessageRole
    content: str = Field(min_length=1, max_length=64_000)


class StandardLlmAttempt(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    vendor_id: str
    vendor_family: str
    model_id: str
    protocol: LlmProtocolKind
    ok: bool
    error_code: str | None = None
    latency_ms: int = Field(default=0, ge=0)


class StandardLlmCompletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    ephemeral_task_id: str = Field(default="tsk_llm_route", min_length=1, max_length=128)
    region_code: RegionCode = "Global-Region"
    role_slot: LlmRoleSlot = "selector"
    messages: tuple[StandardLlmMessage, ...] = Field(min_length=1, max_length=32)
    response_format: LlmResponseFormat = "text"
    preferred_vendor_id: str | None = Field(default=None, max_length=128)
    allow_cross_role_fallback: bool = True
    inference_params: LlmInferenceParams | None = None


class StandardLlmCompletionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    content: str
    provider_id: str
    vendor_family: str
    model_id: str
    protocol: LlmProtocolKind
    region_code: RegionCode
    role_slot: LlmRoleSlot
    route_reason: str
    fallback_used: bool
    latency_ms: int = Field(default=0, ge=0)
    usage: LlmUsageMetrics
    attempts: tuple[StandardLlmAttempt, ...] = ()


class DetectLanguageUnitInput(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    unit_id: str = Field(min_length=1, max_length=128)
    unit_kind: Literal["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"] = "COMMENT"
    text: str = Field(max_length=32768)


class DetectLanguageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    units: tuple[DetectLanguageUnitInput, ...] = Field(min_length=1, max_length=500)
    fallback_lang: str = Field(default="en-US", min_length=2, max_length=16)


class DetectedUnitLanguageResult(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    unit_id: str
    unit_kind: Literal["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]
    detected_lang: str
    confidence: float = Field(ge=0.0, le=1.0)
    detector: Literal["lingua_local", "script_local", "heuristic_local", "context_fallback_local"]


class DetectLanguageResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    primary_lang: str
    unit_languages: tuple[DetectedUnitLanguageResult, ...]
    detector_engine: Literal["lingua_local"] = "lingua_local"
