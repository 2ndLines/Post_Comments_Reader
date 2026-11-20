from __future__ import annotations

import math
from collections import Counter
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

RegionCode = Literal["CN-Region", "Global-Region"]
UnitKind = Literal["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]
MediaOnlyType = Literal["NONE", "IMAGE"]
DensityTier = Literal["BRIEF", "STANDARD", "DEEP"]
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
