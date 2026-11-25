from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from dataclasses import dataclass

from orchestrator.contracts import (
    ANONYMOUS_AUTHOR_SENTINELS,
    AnonymousOrchestrateRequest,
    CanonicalUnitModel,
    EmotionTag,
    GuardAuditMetrics,
    LanguageRoutingDecision,
    OrchestratorRuntimeParams,
    PlanCompletedEvent,
    PostAbortedEvent,
    SameLangLlmSelectionItem,
    SessionMetaEvent,
    StreamPlanResponse,
    VerifiedDraftEvent,
    load_runtime_params,
)
from orchestrator.language_router import LanguageRouter, enforce_tier_emotion
from orchestrator.offline_adapters import (
    DeterministicOfflineClusterSelector,
    DeterministicOfflineTranslator,
    DeterministicRegionalModerator,
    DeterministicSemanticEquivalenceVerifier,
)
from orchestrator.ports import (
    LlmClusterSelectorPort,
    RegionalModerationPort,
    SemanticEquivalenceVerifierPort,
    VerbatimTranslatorPort,
)
from orchestrator.reranker import rerank_comments
from orchestrator.sanity_guard import (
    DraftUtterance,
    GuardDecision,
    OnlineStreamingSanityGuard,
)
from orchestrator.security_boundary import build_isolated_prompt_envelope, generate_boundary_token

OrchestratorStreamEvent = (
    SessionMetaEvent | VerifiedDraftEvent | PostAbortedEvent | PlanCompletedEvent
)


@dataclass
class _LocalGuardCounters:
    dropped_unknown_unit_count: int = 0
    flattened_lineage_count: int = 0
    translation_retry_count: int = 0
    dropped_translation_risk_count: int = 0
    host_fallback_count: int = 0
    dropped_compliance_count: int = 0
    post_aborted_count: int = 0
    acoustic_sanitized_count: int = 0

    def record(self, decision: GuardDecision) -> None:
        if decision.lineage_flattened:
            self.flattened_lineage_count += 1
        if decision.retried_translation:
            self.translation_retry_count += 1
        if decision.host_fallback_used:
            self.host_fallback_count += 1
        if decision.acoustic_sanitized:
            self.acoustic_sanitized_count += 1
        if decision.status == "ABORT_POST":
            self.post_aborted_count += 1
            return
        if decision.status == "DROP":
            self._record_drop(decision.reason)

    def _record_drop(self, reason: str | None) -> None:
        if reason == "UNKNOWN_UNIT_ID_HALLUCINATION":
            self.dropped_unknown_unit_count += 1
        elif reason == "TRANSLATION_POLARITY_OR_SPAM_RISK":
            self.dropped_translation_risk_count += 1
        elif reason == "COMMENT_REGIONAL_COMPLIANCE_BLOCKED":
            self.dropped_compliance_count += 1

    def to_model(self) -> GuardAuditMetrics:
        return GuardAuditMetrics(
            dropped_unknown_unit_count=self.dropped_unknown_unit_count,
            flattened_lineage_count=self.flattened_lineage_count,
            translation_retry_count=self.translation_retry_count,
            dropped_translation_risk_count=self.dropped_translation_risk_count,
            host_fallback_count=self.host_fallback_count,
            dropped_compliance_count=self.dropped_compliance_count,
            post_aborted_count=self.post_aborted_count,
            acoustic_sanitized_count=self.acoustic_sanitized_count,
        )


@dataclass(frozen=True)
class _PreparedCommentTrack:
    selections: tuple[SameLangLlmSelectionItem, ...]
    translations: dict[str, str]
    rejected_selection_count: int = 0


def _is_anonymous(unit: CanonicalUnitModel) -> bool:
    return unit.is_anonymous or unit.author_id.strip().lower() in ANONYMOUS_AUTHOR_SENTINELS


def _resolve_post_author_id(request: AnonymousOrchestrateRequest) -> str | None:
    for kind in ("POST_BODY", "VIDEO_TRANSCRIPT"):
        for unit in request.units:
            if unit.unit_kind == kind and not _is_anonymous(unit):
                return unit.author_id
    return None


def _resolve_parent_author_entity(
    unit: CanonicalUnitModel,
    source_index: Mapping[str, CanonicalUnitModel],
    post_author_id: str | None,
) -> str | None:
    if unit.parent_id is None:
        return None
    parent = source_index.get(unit.parent_id)
    if parent is None:
        return None
    if parent.unit_kind in ("POST_BODY", "VIDEO_TRANSCRIPT"):
        return f"op_{parent.author_id}"
    if (
        not _is_anonymous(parent)
        and post_author_id is not None
        and parent.author_id == post_author_id
    ):
        return f"op_{parent.author_id}"
    if _is_anonymous(parent):
        return f"anon_{parent.unit_id}"
    return f"auth_{parent.author_id}"


def _localized_media_notice(target_lang: str) -> str:
    if target_lang.lower().startswith("zh"):
        return "该条内容包含图片，可在原文视图查阅原帖。"
    return "This item contains image content; please inspect the original post view."


def _safe_chapter_title(
    raw_title: str,
    target_lang: str,
    guard: OnlineStreamingSanityGuard,
    corpus: list[CanonicalUnitModel],
) -> str:
    if guard.host_auditor.verify_grounding_and_safety(raw_title, corpus):
        return raw_title
    return "社区讨论" if target_lang.lower().startswith("zh") else "Discussion"


class OrchestrationPipeline:
    """Concurrent main-post fast track & 5-gate streaming safety pipeline."""

    def __init__(
        self,
        *,
        cluster_selector: LlmClusterSelectorPort | None = None,
        translator: VerbatimTranslatorPort | None = None,
        semantic_verifier: SemanticEquivalenceVerifierPort | None = None,
        regional_moderator: RegionalModerationPort | None = None,
        language_router: LanguageRouter | None = None,
        runtime_params: OrchestratorRuntimeParams | None = None,
    ) -> None:
        self.cluster_selector: LlmClusterSelectorPort = (
            cluster_selector or DeterministicOfflineClusterSelector()
        )
        self.translator: VerbatimTranslatorPort = translator or DeterministicOfflineTranslator()
        self.semantic_verifier: SemanticEquivalenceVerifierPort = (
            semantic_verifier or DeterministicSemanticEquivalenceVerifier()
        )
        self.regional_moderator: RegionalModerationPort = (
            regional_moderator or DeterministicRegionalModerator()
        )
        self.language_router = language_router or LanguageRouter()
        self.runtime_params = runtime_params or load_runtime_params()
        self.sanity_guard = OnlineStreamingSanityGuard(
            semantic_verifier=self.semantic_verifier,
            regional_moderator=self.regional_moderator,
            safety_params=self.runtime_params.synthesis,
        )

    async def _translate_one(
        self,
        ephemeral_task_id: str,
        unit: CanonicalUnitModel,
        routing: LanguageRoutingDecision,
    ) -> str:
        return await self.translator.translate_unit_text(
            ephemeral_task_id=ephemeral_task_id,
            source_text=unit.clean_text,
            source_lang=routing.detected_source_lang,
            target_lang=routing.effective_target_lang,
        )

    def _build_retry_callback(
        self,
        ephemeral_task_id: str,
        unit: CanonicalUnitModel,
        routing: LanguageRoutingDecision,
    ) -> Callable[[], Awaitable[str]]:
        async def _retry() -> str:
            return await self._translate_one(ephemeral_task_id, unit, routing)

        return _retry

    def _make_unit_draft(
        self,
        *,
        unit: CanonicalUnitModel,
        chapter_id: str,
        chapter_title: str,
        emotion: EmotionTag,
        pause_before_ms: int,
        routing: LanguageRoutingDecision,
        post_author_id: str | None,
        source_index: Mapping[str, CanonicalUnitModel],
        translated_text: str | None = None,
    ) -> DraftUtterance:
        is_op = unit.unit_kind in ("POST_BODY", "VIDEO_TRANSCRIPT") or (
            not _is_anonymous(unit)
            and post_author_id is not None
            and unit.author_id == post_author_id
        )
        parent_entity = _resolve_parent_author_entity(unit, source_index, post_author_id)

        if unit.media_only_type == "IMAGE" and not unit.clean_text.strip():
            return DraftUtterance(
                utterance_kind="MEDIA_NOTICE",
                unit_id=unit.unit_id,
                chapter_id=chapter_id,
                chapter_title=chapter_title,
                author_id=unit.author_id,
                is_anonymous=unit.is_anonymous,
                is_op=is_op,
                parent_author_entity_id=parent_entity,
                emotion=enforce_tier_emotion("NEUTRAL", routing),
                pause_before_ms=pause_before_ms,
                text_sha256=unit.text_sha256,
                draft_text=_localized_media_notice(routing.effective_target_lang),
            )

        if routing.need_translation:
            return DraftUtterance(
                utterance_kind="CROSS_LANG_TRANSLATED",
                unit_id=unit.unit_id,
                chapter_id=chapter_id,
                chapter_title=chapter_title,
                author_id=unit.author_id,
                is_anonymous=unit.is_anonymous,
                is_op=is_op,
                parent_author_entity_id=parent_entity,
                emotion=enforce_tier_emotion(emotion, routing),
                pause_before_ms=pause_before_ms,
                text_sha256=unit.text_sha256,
                draft_text=translated_text if translated_text is not None else unit.clean_text,
            )

        return DraftUtterance(
            utterance_kind="SAME_LANG_VERBATIM",
            unit_id=unit.unit_id,
            chapter_id=chapter_id,
            chapter_title=chapter_title,
            author_id=unit.author_id,
            is_anonymous=unit.is_anonymous,
            is_op=is_op,
            parent_author_entity_id=parent_entity,
            emotion=enforce_tier_emotion(emotion, routing),
            pause_before_ms=pause_before_ms,
            text_sha256=unit.text_sha256,
            draft_text="",
        )

    async def _verify_main_unit(
        self,
        *,
        request: AnonymousOrchestrateRequest,
        unit: CanonicalUnitModel,
        routing: LanguageRoutingDecision,
        post_author_id: str | None,
        source_index: Mapping[str, CanonicalUnitModel],
    ) -> GuardDecision:
        is_video = unit.unit_kind == "VIDEO_TRANSCRIPT"
        chapter_id = "ch_00" if is_video else "ch_01"
        is_zh = routing.effective_target_lang.lower().startswith("zh")
        chapter_title = (
            ("视频口播" if is_zh else "Video Transcript")
            if is_video
            else ("主帖正文" if is_zh else "Main Post")
        )
        translated_text: str | None = None
        retry_cb: Callable[[], Awaitable[str]] | None = None
        if routing.need_translation and not (
            unit.media_only_type == "IMAGE" and not unit.clean_text.strip()
        ):
            translated_text = await self._translate_one(request.ephemeral_task_id, unit, routing)
            retry_cb = self._build_retry_callback(request.ephemeral_task_id, unit, routing)

        draft = self._make_unit_draft(
            unit=unit,
            chapter_id=chapter_id,
            chapter_title=chapter_title,
            emotion="NEUTRAL",
            pause_before_ms=self.runtime_params.synthesis.pause_narrative_ms,
            routing=routing,
            post_author_id=post_author_id,
            source_index=source_index,
            translated_text=translated_text,
        )
        return await self.sanity_guard.verify_utterance(
            utterance=draft,
            source_index=source_index,
            region_code=request.region_code,
            target_lang=routing.effective_target_lang,
            ephemeral_task_id=request.ephemeral_task_id,
            utterance_seq=1,
            retry_translator=retry_cb,
        )

    async def _prepare_comment_track(
        self,
        *,
        request: AnonymousOrchestrateRequest,
        boundary_token: str,
        routing: LanguageRoutingDecision,
        post_author_id: str | None,
    ) -> _PreparedCommentTrack:
        reranked = rerank_comments(
            comments=request.units,
            post_author_id=post_author_id,
            density_tier=request.density_tier,
            op_must_read=request.op_must_read,
            pitfall_boost=request.pitfall_boost,
            filter_low_info=request.filter_low_info,
            reranker_params=self.runtime_params.reranker,
            selection_params=self.runtime_params.selection,
        )
        if not reranked.selected:
            return _PreparedCommentTrack(selections=(), translations={})

        candidates = {item.unit.unit_id: item.unit for item in reranked.selected}
        main_units = [u for u in request.units if u.unit_kind in ("POST_BODY", "VIDEO_TRANSCRIPT")]
        filtered_units = (*main_units, *candidates.values())
        build_isolated_prompt_envelope(request, filtered_units, boundary_token=boundary_token)
        filtered_request = request.model_copy(update={"units": filtered_units})

        selections = await self.cluster_selector.select_ordered_units(
            ephemeral_task_id=request.ephemeral_task_id,
            boundary_token=boundary_token,
            request=filtered_request,
        )

        accepted: dict[str, SameLangLlmSelectionItem] = {}
        rejected_selection_count = 0
        for selection in selections:
            if selection.unit_id in candidates:
                accepted.setdefault(selection.unit_id, selection)
            else:
                rejected_selection_count += 1

        translations: dict[str, str] = {}
        if routing.need_translation:
            to_translate = [
                unit
                for unit in (candidates[unit_id] for unit_id in accepted)
                if unit.media_only_type != "IMAGE" or unit.clean_text.strip()
            ]

            if to_translate:
                translated_list = await asyncio.gather(
                    *(
                        self._translate_one(request.ephemeral_task_id, u, routing)
                        for u in to_translate
                    )
                )
                translations = {
                    u.unit_id: txt for u, txt in zip(to_translate, translated_list, strict=True)
                }

        return _PreparedCommentTrack(
            tuple(accepted.values()), translations, rejected_selection_count
        )

    async def _guard_comment_item(
        self,
        *,
        request: AnonymousOrchestrateRequest,
        sel: SameLangLlmSelectionItem,
        chapter_idx: int,
        routing: LanguageRoutingDecision,
        post_author_id: str | None,
        source_index: Mapping[str, CanonicalUnitModel],
        translations: Mapping[str, str],
    ) -> list[GuardDecision]:
        decisions: list[GuardDecision] = []
        corpus = list(source_index.values())
        chapter_id = f"ch_{chapter_idx:02d}"
        chapter_title = _safe_chapter_title(
            sel.chapter_title, routing.effective_target_lang, self.sanity_guard, corpus
        )

        unit = source_index.get(sel.unit_id)
        if unit is None:
            unknown_draft = DraftUtterance(
                utterance_kind=(
                    "CROSS_LANG_TRANSLATED" if routing.need_translation else "SAME_LANG_VERBATIM"
                ),
                unit_id=sel.unit_id,
                chapter_id=chapter_id,
                chapter_title=chapter_title,
                author_id="unknown_author",
                is_anonymous=True,
                is_op=False,
                parent_author_entity_id=None,
                emotion=enforce_tier_emotion(sel.emotion, routing),
                pause_before_ms=self.runtime_params.synthesis.pause_turn_ms,
                text_sha256="0" * 64,
                draft_text="",
            )
            decisions.append(
                await self.sanity_guard.verify_utterance(
                    utterance=unknown_draft,
                    source_index=source_index,
                    region_code=request.region_code,
                    target_lang=routing.effective_target_lang,
                    ephemeral_task_id=request.ephemeral_task_id,
                    utterance_seq=1,
                )
            )
            return decisions

        unit_draft = self._make_unit_draft(
            unit=unit,
            chapter_id=chapter_id,
            chapter_title=chapter_title,
            emotion=sel.emotion,
            pause_before_ms=self.runtime_params.synthesis.pause_turn_ms,
            routing=routing,
            post_author_id=post_author_id,
            source_index=source_index,
            translated_text=translations.get(unit.unit_id),
        )
        retry_cb = (
            self._build_retry_callback(request.ephemeral_task_id, unit, routing)
            if routing.need_translation and unit_draft.utterance_kind == "CROSS_LANG_TRANSLATED"
            else None
        )
        unit_decision = await self.sanity_guard.verify_utterance(
            utterance=unit_draft,
            source_index=source_index,
            region_code=request.region_code,
            target_lang=routing.effective_target_lang,
            ephemeral_task_id=request.ephemeral_task_id,
            utterance_seq=1,
            retry_translator=retry_cb,
        )
        if unit_decision.status != "ALLOW":
            decisions.append(unit_decision)
            return decisions

        if sel.host_transition_before:
            host_draft = DraftUtterance(
                utterance_kind="HOST_TRANSITION",
                unit_id="",
                chapter_id=chapter_id,
                chapter_title=chapter_title,
                author_id="host_primary",
                is_anonymous=False,
                is_op=False,
                parent_author_entity_id=None,
                emotion=enforce_tier_emotion("NEUTRAL", routing),
                pause_before_ms=self.runtime_params.synthesis.pause_topic_ms,
                text_sha256="",
                draft_text=sel.host_transition_before,
                chapter_role="TOPIC_SWITCH",
            )
            decisions.append(
                await self.sanity_guard.verify_utterance(
                    utterance=host_draft,
                    source_index=source_index,
                    region_code=request.region_code,
                    target_lang=routing.effective_target_lang,
                    ephemeral_task_id=request.ephemeral_task_id,
                    utterance_seq=1,
                )
            )

        decisions.append(unit_decision)
        return decisions

    async def _run_fast_track(
        self,
        *,
        request: AnonymousOrchestrateRequest,
        routing: LanguageRoutingDecision,
        post_author_id: str | None,
        source_index: Mapping[str, CanonicalUnitModel],
        counters: _LocalGuardCounters,
    ) -> tuple[PostAbortedEvent | None, list[VerifiedDraftEvent]]:
        fast_units = [
            *(u for u in request.units if u.unit_kind == "VIDEO_TRANSCRIPT"),
            *(u for u in request.units if u.unit_kind == "POST_BODY"),
        ]
        if not fast_units:
            return None, []

        fast_decisions = await asyncio.gather(
            *(
                self._verify_main_unit(
                    request=request,
                    unit=unit,
                    routing=routing,
                    post_author_id=post_author_id,
                    source_index=source_index,
                )
                for unit in fast_units
            )
        )
        for unit, dec in zip(fast_units, fast_decisions, strict=True):
            counters.record(dec)
            if dec.status == "ABORT_POST":
                abort_ev = PostAbortedEvent(
                    ephemeral_task_id=request.ephemeral_task_id,
                    reason=dec.reason or "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
                    aborted_unit_id=unit.unit_id,
                )
                return abort_ev, []

        verified = [
            dec.utterance
            for dec in fast_decisions
            if dec.status == "ALLOW" and dec.utterance is not None
        ]
        return None, verified

    async def _guard_all_comments(
        self,
        *,
        request: AnonymousOrchestrateRequest,
        comment_track: _PreparedCommentTrack,
        routing: LanguageRoutingDecision,
        post_author_id: str | None,
        source_index: Mapping[str, CanonicalUnitModel],
        counters: _LocalGuardCounters,
    ) -> list[VerifiedDraftEvent]:
        verified: list[VerifiedDraftEvent] = []
        chapter_idx = 2
        last_title: str | None = None
        for sel in comment_track.selections:
            if last_title is not None and sel.chapter_title != last_title:
                chapter_idx += 1
            last_title = sel.chapter_title
            item_decisions = await self._guard_comment_item(
                request=request,
                sel=sel,
                chapter_idx=chapter_idx,
                routing=routing,
                post_author_id=post_author_id,
                source_index=source_index,
                translations=comment_track.translations,
            )
            for dec in item_decisions:
                counters.record(dec)
                if dec.status == "ALLOW" and dec.utterance is not None:
                    verified.append(dec.utterance)
        return verified

    async def stream_plan(
        self,
        request: AnonymousOrchestrateRequest,
    ) -> AsyncIterator[OrchestratorStreamEvent]:
        """Fork background comment orchestration and immediately fast-track main post units."""
        routing = self.language_router.route(request)
        boundary_token = generate_boundary_token()
        yield SessionMetaEvent(
            ephemeral_task_id=request.ephemeral_task_id,
            region_code=request.region_code,
            detected_source_lang=routing.detected_source_lang,
            effective_target_lang=routing.effective_target_lang,
            need_translation=routing.need_translation,
            override_rejected_reason=routing.override_rejected_reason,
            suppress_emotions_to_neutral=routing.suppress_emotions_to_neutral,
        )

        source_index = {unit.unit_id: unit for unit in request.units}
        post_author_id = _resolve_post_author_id(request)
        counters = _LocalGuardCounters()

        comment_task = asyncio.create_task(
            self._prepare_comment_track(
                request=request,
                boundary_token=boundary_token,
                routing=routing,
                post_author_id=post_author_id,
            )
        )

        seq_counter = 0
        try:
            abort_ev, fast_events = await self._run_fast_track(
                request=request,
                routing=routing,
                post_author_id=post_author_id,
                source_index=source_index,
                counters=counters,
            )
            if abort_ev is not None:
                comment_task.cancel()
                yield abort_ev
                return

            for ev in fast_events:
                seq_counter += 1
                yield ev.model_copy(update={"utterance_seq": seq_counter})

            comment_track = await comment_task
            counters.dropped_unknown_unit_count += comment_track.rejected_selection_count
            comment_events = await self._guard_all_comments(
                request=request,
                comment_track=comment_track,
                routing=routing,
                post_author_id=post_author_id,
                source_index=source_index,
                counters=counters,
            )
            for ev in comment_events:
                seq_counter += 1
                yield ev.model_copy(update={"utterance_seq": seq_counter})

            yield PlanCompletedEvent(
                ephemeral_task_id=request.ephemeral_task_id,
                emitted_count=seq_counter,
                guard_metrics=counters.to_model(),
            )
        finally:
            if not comment_task.done():
                comment_task.cancel()
            await asyncio.gather(comment_task, return_exceptions=True)

    async def plan(self, request: AnonymousOrchestrateRequest) -> StreamPlanResponse:
        """Collect full orchestrated plan response for non-streaming callers."""
        session_meta: SessionMetaEvent | None = None
        events: list[VerifiedDraftEvent] = []
        abort_reason: str | None = None
        guard_metrics = GuardAuditMetrics()

        async for item in self.stream_plan(request):
            if isinstance(item, SessionMetaEvent):
                session_meta = item
            elif isinstance(item, VerifiedDraftEvent):
                events.append(item)
            elif isinstance(item, PostAbortedEvent):
                abort_reason = item.reason
                guard_metrics = guard_metrics.model_copy(
                    update={"post_aborted_count": guard_metrics.post_aborted_count + 1}
                )
            elif isinstance(item, PlanCompletedEvent):
                guard_metrics = item.guard_metrics

        assert session_meta is not None
        return StreamPlanResponse(
            ephemeral_task_id=request.ephemeral_task_id,
            status="ABORTED" if abort_reason is not None else "COMPLETED",
            abort_reason=abort_reason,
            session_meta=session_meta,
            events=tuple(events),
            guard_metrics=guard_metrics,
        )
