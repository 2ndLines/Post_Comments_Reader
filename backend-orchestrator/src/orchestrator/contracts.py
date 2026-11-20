from __future__ import annotations

import json
import math
from collections import Counter
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

RegionCode = Literal["CN-Region", "Global-Region"]
UnitKind = Literal["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]
MediaOnlyType = Literal["NONE", "IMAGE"]
DensityTier = Literal["BRIEF", "STANDARD", "DEEP"]
LanguageTier = Literal["TIER_1", "TIER_2", "TIER_3"]
OverrideRejectedReason = Literal["SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO"]
DirectorMode = Literal[
    "SOLO_RADIO",
    "ROUNDTABLE",
    "FIRESIDE",
    "RAPID_FIRE",
    "CROWDSOURCED_LIST",
]
EmotionTag = Literal[
    "NEUTRAL",
    "EMPHATIC",
    "SARCASTIC",
    "LAUGHING",
    "DOUBTFUL",
    "SOLEMN",
    "EXCITED",
    "WHISPER",
]
UtteranceKind = Literal[
    "HOST_TRANSITION",
    "SAME_LANG_VERBATIM",
    "CROSS_LANG_TRANSLATED",
    "MEDIA_NOTICE",
]

ANONYMOUS_AUTHOR_SENTINELS: frozenset[str] = frozenset(
    {"anonymous", "anon", "unknown", "[deleted]", "deleted", "匿名用户"}
)


class CanonicalUnitModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    unit_id: str = Field(min_length=1, max_length=128)
    unit_kind: UnitKind
    author_id: str = Field(min_length=1, max_length=128)
    is_anonymous: bool
    parent_id: str | None = Field(default=None, max_length=128)
    lineage_degraded: bool
    media_only_type: MediaOnlyType
    upvotes: int
    published_offset_hours: float = Field(ge=0.0)
    clean_text: str = Field(max_length=32768)
    text_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class AnonymousOrchestrateRequest(BaseModel):
    """ZDR-decoupled internal request — strictly forbids real account identifiers."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    ephemeral_task_id: str = Field(min_length=8, max_length=64)
    region_code: RegionCode
    post_id: str = Field(min_length=1, max_length=128)
    target_lang: str = Field(min_length=2, max_length=16)
    passthrough_langs: tuple[str, ...] = ()
    per_post_override: Literal["AUTO", "TRANSLATED_ONLY", "ORIGINAL_AUDIO"] = "AUTO"
    director_mode: DirectorMode = "ROUNDTABLE"
    density_tier: DensityTier = "STANDARD"
    op_must_read: bool = True
    pitfall_boost: bool = True
    filter_low_info: bool = True
    units: tuple[CanonicalUnitModel, ...] = Field(min_length=1, max_length=200)


class SameLangLlmSelectionItem(BaseModel):
    """Physical schema lock: LLM output for same-lang NEVER contains comment text."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    unit_id: str = Field(min_length=1, max_length=128)
    emotion: EmotionTag
    chapter_title: str = Field(min_length=1, max_length=60)
    host_transition_before: str | None = Field(default=None, max_length=200)


class SelectionParams(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    n_brief: int = Field(default=3, ge=1)
    n_min: int = Field(default=8, ge=1)
    n_max: int = Field(default=12, ge=1)
    n_deep: int = Field(default=20, ge=2)


class RerankerParams(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    w_u: float = Field(default=0.35, ge=0.0)
    w_d: float = Field(default=0.35, ge=0.0)
    w_s: float = Field(default=0.20, ge=0.0)
    w_t: float = Field(default=0.10, ge=0.0)
    l_sat: int = Field(default=60, ge=1)
    theta_brief: float = Field(default=0.45, gt=0.0, lt=1.0)
    theta_junk: float = Field(default=0.15, gt=0.0, lt=1.0)
    beta_op: float = Field(default=1.5, gt=1.0)
    beta_warn: float = Field(default=1.35, gt=1.0)
    t_half_hours: float = Field(default=72.0, gt=0.0)
    deep_w_u: float = Field(default=0.15, ge=0.0)
    deep_w_d: float = Field(default=0.45, ge=0.0)
    deep_w_s: float = Field(default=0.35, ge=0.0)
    deep_w_t: float = Field(default=0.05, ge=0.0)


class SynthesisSafetyParams(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    k_voice: int = Field(default=4, ge=4)
    t_utt_max_sec: int = Field(default=45, ge=5)
    t_sil_max_ms: int = Field(default=1200, ge=200)
    pause_turn_ms: int = Field(default=200, ge=50)
    pause_topic_ms: int = Field(default=350, ge=50)
    pause_narrative_ms: int = Field(default=550, ge=50)


class OrchestratorRuntimeParams(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    selection: SelectionParams = SelectionParams()
    reranker: RerankerParams = RerankerParams()
    synthesis: SynthesisSafetyParams = SynthesisSafetyParams()


class LanguageRoutingDecision(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    detected_source_lang: str = Field(min_length=2, max_length=16)
    source_tier: LanguageTier
    effective_target_lang: str = Field(min_length=2, max_length=16)
    target_tier: LanguageTier
    need_translation: bool
    override_rejected_reason: OverrideRejectedReason | None = None
    suppress_emotions_to_neutral: bool


class VerifiedDraftEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    event: Literal["verified_draft"] = "verified_draft"
    ephemeral_task_id: str = Field(min_length=8, max_length=64)
    utterance_seq: int = Field(ge=1)
    chapter_id: str = Field(min_length=1, max_length=32)
    chapter_title: str = Field(min_length=1, max_length=120)
    utterance_kind: UtteranceKind
    unit_id: str = Field(max_length=128)
    author_id: str = Field(min_length=1, max_length=128)
    is_anonymous: bool
    is_op: bool
    parent_author_entity_id: str | None = Field(default=None, max_length=160)
    emotion: EmotionTag
    pause_before_ms: int = Field(ge=0)
    text_sha256: str = Field(max_length=64)
    synthesized_text: str = Field(min_length=1, max_length=32768)


class SessionMetaEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    event: Literal["session_meta"] = "session_meta"
    ephemeral_task_id: str = Field(min_length=8, max_length=64)
    region_code: RegionCode
    detected_source_lang: str = Field(min_length=2, max_length=16)
    effective_target_lang: str = Field(min_length=2, max_length=16)
    need_translation: bool
    override_rejected_reason: OverrideRejectedReason | None = None
    suppress_emotions_to_neutral: bool


class PostAbortedEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    event: Literal["post_aborted"] = "post_aborted"
    ephemeral_task_id: str = Field(min_length=8, max_length=64)
    reason: str = Field(min_length=1, max_length=128)
    aborted_unit_id: str = Field(min_length=1, max_length=128)


class GuardAuditMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    dropped_unknown_unit_count: int = Field(default=0, ge=0)
    flattened_lineage_count: int = Field(default=0, ge=0)
    translation_retry_count: int = Field(default=0, ge=0)
    dropped_translation_risk_count: int = Field(default=0, ge=0)
    host_fallback_count: int = Field(default=0, ge=0)
    dropped_compliance_count: int = Field(default=0, ge=0)
    post_aborted_count: int = Field(default=0, ge=0)
    acoustic_sanitized_count: int = Field(default=0, ge=0)


class PlanCompletedEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    event: Literal["plan_completed"] = "plan_completed"
    ephemeral_task_id: str = Field(min_length=8, max_length=64)
    emitted_count: int = Field(ge=0)
    guard_metrics: GuardAuditMetrics


class StreamPlanResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    ephemeral_task_id: str = Field(min_length=8, max_length=64)
    status: Literal["COMPLETED", "ABORTED"]
    abort_reason: str | None = None
    session_meta: SessionMetaEvent
    events: tuple[VerifiedDraftEvent, ...]
    guard_metrics: GuardAuditMetrics


def _resolve_repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def load_runtime_params(config_path: Path | None = None) -> OrchestratorRuntimeParams:
    """Load parameterized runtime thresholds from contracts/runtime_params.default.json."""
    target = config_path or (_resolve_repo_root() / "contracts" / "runtime_params.default.json")
    if not target.exists():
        return OrchestratorRuntimeParams()
    raw: dict[str, Any] = json.loads(target.read_text(encoding="utf-8"))
    sel_raw = raw.get("selection", {})
    rer_raw = raw.get("reranker", {})
    syn_raw = raw.get("synthesis", {})
    return OrchestratorRuntimeParams(
        selection=SelectionParams.model_validate(sel_raw),
        reranker=RerankerParams.model_validate(rer_raw),
        synthesis=SynthesisSafetyParams(
            k_voice=int(syn_raw.get("k_voice", 4)),
            t_utt_max_sec=int(syn_raw.get("t_utt_max_sec", 45)),
            t_sil_max_ms=int(syn_raw.get("t_sil_max_ms", 1200)),
            pause_turn_ms=int(syn_raw.get("pause_turn_ms", 200)),
            pause_topic_ms=int(syn_raw.get("pause_topic_ms", 350)),
            pause_narrative_ms=int(syn_raw.get("pause_narrative_ms", 550)),
        ),
    )


def compute_normalized_char_entropy_density(clean_text: str, l_sat: int) -> float:
    """SDD v2.6 Section 5.2 language-agnostic normalized entropy density D_i in [0, 1]."""
    if l_sat <= 0:
        raise ValueError("l_sat must be positive")
    visible_chars = [ch for ch in clean_text if not ch.isspace()]
    n_g = len(visible_chars)
    if n_g < 2:
        return 0.0
    counts = Counter(visible_chars)
    entropy = -sum((cnt / n_g) * math.log(cnt / n_g) for cnt in counts.values())
    normalized_entropy = entropy / math.log(n_g)
    saturation = min(1.0, n_g / float(l_sat))
    return max(0.0, min(1.0, normalized_entropy * saturation))
