from __future__ import annotations

import json
from collections.abc import AsyncGenerator, AsyncIterator
from typing import Annotated, Literal

import httpx
from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    JsonValue,
    ValidationError,
    field_validator,
)

RegionCode = Literal["CN-Region", "Global-Region"]
CacheDomain = Literal["PUBLIC", "PRIVATE"]
DensityTier = Literal["BRIEF", "STANDARD", "DEEP"]
DirectorMode = Literal["SOLO_RADIO", "ROUNDTABLE", "FIRESIDE", "RAPID_FIRE", "CROWDSOURCED_LIST"]
TargetLanguageCode = Literal[
    "zh-CN",
    "zh-TW",
    "en-US",
    "en-GB",
    "ja-JP",
    "ko-KR",
    "es-ES",
    "fr-FR",
    "de-DE",
    "pt-BR",
    "it-IT",
    "ru-RU",
    "id-ID",
    "th-TH",
    "vi-VN",
    "ar-SA",
]
PerPostOverride = Literal["AUTO", "TRANSLATED_ONLY", "ORIGINAL_AUDIO"]
VideoChapterMode = Literal["NONE", "SKIP_BGM", "NATIVE_TRACK", "LOCAL_ASR_TRANSLATE"]
UtteranceKind = Literal[
    "HOST_TRANSITION", "SAME_LANG_VERBATIM", "CROSS_LANG_TRANSLATED", "MEDIA_NOTICE"
]
EmotionTag = Literal[
    "NEUTRAL", "EMPHATIC", "SARCASTIC", "LAUGHING", "DOUBTFUL", "SOLEMN", "EXCITED", "WHISPER"
]
OverrideRejectedReason = Literal["SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO"]

_PLAN_PATH = "/internal/v2/streams/plan"
_UNIT_FIELDS = {
    "unit_id",
    "unit_kind",
    "author_id",
    "is_anonymous",
    "parent_id",
    "lineage_degraded",
    "media_only_type",
    "upvotes",
    "published_offset_hours",
    "clean_text",
    "text_sha256",
}


def _integral_number(value: object) -> object:
    # JSON and JavaScript treat 1 and 1.0 as the same integer-valued number.
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def _reject_explicit_null(value: object) -> object:
    if value is None:
        raise ValueError("Omit the optional field instead of providing null.")
    return value


JsonInteger = Annotated[int, BeforeValidator(_integral_number)]
UnitId = Annotated[str, Field(min_length=1, max_length=128)]
Sha256Hex = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class _WireModel(BaseModel):
    model_config = ConfigDict(
        extra="forbid", strict=True, allow_inf_nan=False, hide_input_in_errors=True
    )


class DirectorPrefs(_WireModel):
    mode: DirectorMode
    density_tier: DensityTier
    op_must_read: bool
    pitfall_boost: bool
    filter_low_info: bool


class LanguagePrefs(_WireModel):
    target_lang: TargetLanguageCode
    passthrough_langs: list[TargetLanguageCode] = Field(max_length=16)
    per_post_override: PerPostOverride


class VideoChapter(_WireModel):
    has_video: bool
    video_chapter_mode: VideoChapterMode
    detected_audio_lang: Annotated[str, Field(max_length=16)] | None


class ResumeCursor(_WireModel):
    ephemeral_task_id: Annotated[str, Field(max_length=64)] | None
    last_ack_utterance_seq: JsonInteger = Field(ge=0)


class CanonicalUnit(_WireModel):
    unit_id: UnitId
    unit_kind: Literal["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]
    author_id: UnitId
    is_anonymous: bool
    parent_id: Annotated[str, Field(max_length=128)] | None
    dom_confidence: Annotated[float, Field(ge=0, le=1)] | None = None
    lineage_degraded: bool
    media_only_type: Literal["NONE", "IMAGE"]
    upvotes: JsonInteger
    published_offset_hours: float = Field(ge=0)
    clean_text: str = Field(max_length=32768)
    text_sha256: Sha256Hex

    @field_validator("dom_confidence", mode="before")
    @classmethod
    def _check_dom_confidence(cls, value: object) -> object:
        return _reject_explicit_null(value)


class OrchestrateRequest(_WireModel):
    post_id: str = Field(min_length=1, max_length=128)
    source_domain: str = Field(min_length=1, max_length=255)
    client_cache_domain: CacheDomain
    language_prefs: LanguagePrefs
    director_prefs: DirectorPrefs
    video_chapter: VideoChapter
    resume_cursor: ResumeCursor | None = None
    start_unit_id: UnitId | None = None
    units: list[CanonicalUnit] = Field(min_length=1, max_length=200)

    @field_validator("resume_cursor", "start_unit_id", mode="before")
    @classmethod
    def _check_optional(cls, value: object) -> object:
        return _reject_explicit_null(value)


class SessionMeta(_WireModel):
    event: Literal["session_meta"] = "session_meta"
    ephemeral_task_id: str
    region_code: RegionCode
    detected_source_lang: str
    effective_target_lang: TargetLanguageCode
    need_translation: bool
    override_rejected_reason: OverrideRejectedReason | None
    suppress_emotions_to_neutral: bool


class Draft(_WireModel):
    event: Literal["verified_draft"] = "verified_draft"
    ephemeral_task_id: str
    utterance_seq: JsonInteger = Field(ge=1)
    chapter_id: str
    chapter_title: str
    utterance_kind: UtteranceKind
    unit_id: str
    author_id: str
    is_anonymous: bool
    is_op: bool
    parent_author_entity_id: str | None
    emotion: EmotionTag
    pause_before_ms: JsonInteger = Field(ge=0)
    text_sha256: str
    synthesized_text: str


class PostAborted(_WireModel):
    model_config = ConfigDict(extra="ignore")

    event: Literal["post_aborted"] = "post_aborted"
    ephemeral_task_id: str | None = None
    reason: str
    aborted_unit_id: str | None = None


class PlanCompleted(_WireModel):
    model_config = ConfigDict(extra="ignore")

    event: Literal["plan_completed"] = "plan_completed"
    ephemeral_task_id: str | None = None
    emitted_count: JsonInteger | None = Field(default=None, ge=0)
    guard_metrics: dict[str, JsonValue] | None = None


PlanEvent = SessionMeta | Draft | PostAborted | PlanCompleted
_EVENT_MODELS: dict[str, type[PlanEvent]] = {
    "session_meta": SessionMeta,
    "verified_draft": Draft,
    "post_aborted": PostAborted,
    "plan_completed": PlanCompleted,
}


class _PlanResponse(_WireModel):
    ephemeral_task_id: str
    status: Literal["COMPLETED", "ABORTED"]
    abort_reason: str | None
    session_meta: SessionMeta
    events: list[Draft]
    guard_metrics: dict[str, JsonValue]


class OrchestratorError(RuntimeError):
    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


def _anonymous_payload(
    ephemeral_task_id: str, region_code: str, request: OrchestrateRequest
) -> dict[str, object]:
    language = request.language_prefs
    director = request.director_prefs
    return {
        "ephemeral_task_id": ephemeral_task_id,
        "region_code": region_code,
        "post_id": request.post_id,
        "target_lang": language.target_lang,
        "passthrough_langs": language.passthrough_langs,
        "per_post_override": language.per_post_override,
        "director_mode": director.mode,
        "density_tier": director.density_tier,
        "op_must_read": director.op_must_read,
        "pitfall_boost": director.pitfall_boost,
        "filter_low_info": director.filter_low_info,
        "units": [unit.model_dump(include=_UNIT_FIELDS) for unit in request.units],
    }


def _check_identity(event: PlanEvent, ephemeral_task_id: str, region_code: str) -> None:
    if event.ephemeral_task_id is not None and event.ephemeral_task_id != ephemeral_task_id:
        raise OrchestratorError("Orchestrator returned a different task identifier.")
    if isinstance(event, SessionMeta) and event.region_code != region_code:
        raise OrchestratorError("Orchestrator returned a different region.")


def _normalize_draft(draft: Draft, *, suppress_emotions: bool) -> Draft:
    return draft.model_copy(
        update={
            "parent_author_entity_id": draft.parent_author_entity_id or None,
            "emotion": "NEUTRAL" if suppress_emotions else draft.emotion,
        }
    )


def _decode_event(line: str) -> PlanEvent | None:
    value: object = json.loads(line)
    tag = value.get("event") if isinstance(value, dict) else None
    model = _EVENT_MODELS.get(tag) if isinstance(tag, str) else None
    return model.model_validate(value) if model is not None else None


async def _stream_ndjson(
    response: httpx.Response, ephemeral_task_id: str, region_code: str
) -> AsyncIterator[PlanEvent]:
    suppress_emotions = False
    async for raw_line in response.aiter_lines():
        line = raw_line.strip()
        event = _decode_event(line) if line else None
        if event is None:
            continue
        _check_identity(event, ephemeral_task_id, region_code)
        if isinstance(event, SessionMeta):
            suppress_emotions = event.suppress_emotions_to_neutral
        if isinstance(event, Draft):
            event = _normalize_draft(event, suppress_emotions=suppress_emotions)
        yield event
        if isinstance(event, (PostAborted, PlanCompleted)):
            return
    raise OrchestratorError("Orchestrator stream ended before a terminal event.")


async def _stream_json(
    response: httpx.Response, ephemeral_task_id: str, region_code: str
) -> AsyncIterator[PlanEvent]:
    plan = _PlanResponse.model_validate_json(await response.aread())
    if plan.ephemeral_task_id != ephemeral_task_id:
        raise OrchestratorError("Orchestrator returned a different task identifier.")
    _check_identity(plan.session_meta, ephemeral_task_id, region_code)
    yield plan.session_meta
    if plan.status == "ABORTED":
        yield PostAborted(
            ephemeral_task_id=ephemeral_task_id,
            reason=plan.abort_reason or "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
        )
        return
    for draft in plan.events:
        _check_identity(draft, ephemeral_task_id, region_code)
        yield _normalize_draft(
            draft, suppress_emotions=plan.session_meta.suppress_emotions_to_neutral
        )
    yield PlanCompleted(
        ephemeral_task_id=ephemeral_task_id,
        emitted_count=len(plan.events),
        guard_metrics=plan.guard_metrics,
    )


class HttpOrchestrator:
    def __init__(self, client: httpx.AsyncClient, base_url: str) -> None:
        self._client = client
        self._plan_url = f"{base_url.rstrip('/')}{_PLAN_PATH}"

    async def stream(
        self, ephemeral_task_id: str, region_code: str, request: OrchestrateRequest
    ) -> AsyncGenerator[PlanEvent]:
        payload = _anonymous_payload(ephemeral_task_id, region_code, request)
        try:
            async with self._client.stream(
                "POST",
                self._plan_url,
                json=payload,
                headers={"Accept": "application/x-ndjson"},
                follow_redirects=False,
            ) as response:
                if not response.is_success:
                    raise OrchestratorError(
                        f"Orchestrator bridge returned HTTP {response.status_code}.",
                        status_code=response.status_code,
                    )
                parse = (
                    _stream_ndjson
                    if "ndjson" in response.headers.get("content-type", "").lower()
                    else _stream_json
                )
                async for event in parse(response, ephemeral_task_id, region_code):
                    yield event
        except httpx.HTTPError:
            raise OrchestratorError("Orchestrator transport failed.") from None
        except (json.JSONDecodeError, ValidationError):
            raise OrchestratorError("Orchestrator returned an invalid plan event.") from None
