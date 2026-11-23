from __future__ import annotations

import hashlib
import json
import secrets
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass

import httpx

from orchestrator.cleaning import compute_unit_sha256
from orchestrator.cloud_adapters import (
    LlmVendorConfig,
    MultiVendorLlmRouter,
    extract_json_object,
    format_probe_exception,
)
from orchestrator.contracts import (
    ANONYMOUS_AUTHOR_SENTINELS,
    AnonymousOrchestrateRequest,
    CanonicalUnitModel,
    EmotionTag,
    GuardAuditMetrics,
    LanguageRoutingDecision,
    OrchestratorRuntimeParams,
    OverrideRejectedReason,
    RegionCode,
    SameLangLlmSelectionItem,
    SelectionParams,
    VerifiedDraftEvent,
    load_runtime_params,
)
from orchestrator.language_router import (
    canonicalize_lang_code,
    classify_language_tier,
    detect_post_source_language,
    enforce_tier_emotion,
)
from orchestrator.offline_adapters import (
    DeterministicOfflineClusterSelector,
    DeterministicOfflineTranslator,
    DeterministicRegionalModerator,
    DeterministicSemanticEquivalenceVerifier,
)
from orchestrator.reranker import rerank_comments
from orchestrator.runtime_store import OrchestratorRuntimeStore
from orchestrator.sanity_guard import (
    DraftUtterance,
    GuardDecision,
    OnlineStreamingSanityGuard,
    select_host_safe_template,
)
from orchestrator.security_boundary import build_isolated_prompt_envelope, generate_boundary_token
from orchestrator.text_cache_store import compute_canonical_sha256
from orchestrator.vendor_catalog import compute_llm_call_cost, merge_llm_usage, to_vendor_config
from orchestrator.workbench_models import (
    EvolvePromptRequest,
    EvolvePromptResponse,
    GeneratedScriptResponse,
    GenerateScriptRequest,
    LlmCostEstimate,
    LlmInferenceParams,
    LlmRoleSlot,
    LlmUsageMetrics,
    LlmVendorRecord,
    ScriptLine,
    TranslateItemResult,
    TranslateTestRequest,
    TranslateTestResponse,
    VoiceSlot,
)

_NETIZEN_SLOTS: tuple[VoiceSlot, ...] = (
    "NETIZEN_SLOT_0",
    "NETIZEN_SLOT_1",
    "NETIZEN_SLOT_2",
    "NETIZEN_SLOT_3",
)


class DirectorDomainError(Exception):
    """Structured HTTP domain error carrying status_code and machine-readable code."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.status_code = status_code
        self.code = code
        self.message = message


def resolve_region_vendor_record(
    store: OrchestratorRuntimeStore,
    region_code: RegionCode,
    role: LlmRoleSlot,
    explicit_vendor_id: str | None = None,
) -> LlmVendorRecord | None:
    if explicit_vendor_id and explicit_vendor_id.strip():
        rec = store.get_vendor_record(explicit_vendor_id.strip())
        if rec is None:
            raise DirectorDomainError(404, "LLM_VENDOR_NOT_FOUND", "指定的大模型供应商不存在")
        if rec.region != region_code:
            raise DirectorDomainError(
                403, "REGION_ISOLATION_MISMATCH", "禁止跨区域调用大模型供应商实例"
            )
        return rec
    candidates = [
        v
        for v in store.list_vendor_records()
        if v.region == region_code and v.enabled and bool(v.api_key.strip()) and role in v.roles
    ]
    return candidates[0] if candidates else None


def _build_router_from_store(
    store: OrchestratorRuntimeStore,
    region_code: RegionCode,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    director_prompt: str | None = None,
    translator_prompt: str | None = None,
) -> MultiVendorLlmRouter:
    configs = [to_vendor_config(v) for v in store.list_vendor_records()]
    return MultiVendorLlmRouter(
        configs,
        default_region=region_code,
        transport=transport,
        director_system_prompt=director_prompt,
        translator_system_prompt=translator_prompt,
    )


async def _translate_single_test_item(
    router: MultiVendorLlmRouter,
    vendor_cfg: LlmVendorConfig | None,
    offline_translator: DeterministicOfflineTranslator,
    region_code: RegionCode,
    source_lang: str,
    target_lang: str,
    system_prompt: str,
    unit_id: str,
    source_text: str,
    inference_params: LlmInferenceParams | None,
) -> tuple[TranslateItemResult, LlmUsageMetrics, bool]:
    used_cloud = False
    usage = LlmUsageMetrics()
    translated = ""
    if vendor_cfg is not None and bool(vendor_cfg.api_key.strip()):
        prompt_user = f"Translate from {source_lang} to {target_lang}:\n{source_text}"
        try:
            comp = await router.run_completion_with_usage(
                vendor_cfg,
                system_prompt,
                prompt_user,
                expect_json=False,
                inference_params=inference_params,
            )
            translated = comp.text.strip()
            usage = comp.usage
            used_cloud = True
        except Exception:
            translated = ""
    if not translated:
        translated = await offline_translator.translate_unit_text(
            "tsk_trans_test", source_text, source_lang, target_lang
        )

    eq_ok = await router.verify_equivalence_for_region(region_code, source_text, translated)
    comp_ok = await router.check_pre_tts_compliance(region_code, translated)
    reason: str | None = None
    if not eq_ok:
        reason = "TRANSLATION_POLARITY_OR_SPAM_RISK"
    elif not comp_ok:
        reason = "REGIONAL_COMPLIANCE_BLOCKED"
    result = TranslateItemResult(
        unit_id=unit_id,
        source_text=source_text,
        translated_text=translated,
        sanity_passed=(reason is None),
        guard_reason=reason,
    )
    return result, usage, used_cloud


async def run_translation_test(
    store: OrchestratorRuntimeStore,
    req: TranslateTestRequest,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> TranslateTestResponse:
    vendor_rec = resolve_region_vendor_record(
        store, req.region_code, "translator", req.vendor_id
    )
    _, combined_prompt = store.resolve_effective_prompt(
        "translator", override_body=req.custom_system_prompt
    )
    resolved_vendor_id = vendor_rec.id if vendor_rec is not None else "deterministic-offline"
    cache_key = compute_canonical_sha256(
        {
            "post_id": req.post_id or "",
            "region_code": req.region_code,
            "vendor_id": resolved_vendor_id,
            "source_lang": canonicalize_lang_code(req.source_lang),
            "target_lang": canonicalize_lang_code(req.target_lang),
            "prompt_sha256": compute_canonical_sha256(combined_prompt),
            "inference_params": (
                req.inference_params.model_dump() if req.inference_params is not None else None
            ),
            "items": [(item.unit_id, item.clean_text) for item in req.items],
        }
    )
    if req.use_cache and not req.force_refresh:
        cached = store.get_cached_translation(cache_key)
        if cached is not None:
            return cached

    router = _build_router_from_store(
        store, req.region_code, transport=transport, translator_prompt=combined_prompt
    )
    vendor_cfg = to_vendor_config(vendor_rec) if vendor_rec is not None else None
    offline_translator = DeterministicOfflineTranslator()

    started_sec = time.monotonic()
    results: list[TranslateItemResult] = []
    usages: list[LlmUsageMetrics] = []
    any_cloud = False
    all_cloud = bool(req.items)
    for item in req.items:
        res_item, item_usage, used_cloud = await _translate_single_test_item(
            router,
            vendor_cfg,
            offline_translator,
            req.region_code,
            req.source_lang,
            req.target_lang,
            combined_prompt,
            item.unit_id,
            item.clean_text,
            req.inference_params,
        )
        results.append(res_item)
        if used_cloud:
            usages.append(item_usage)
            any_cloud = True
        else:
            all_cloud = False

    latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
    merged_usage = merge_llm_usage(usages)
    cost = (
        compute_llm_call_cost(merged_usage, vendor_rec.billing)
        if (any_cloud and vendor_rec is not None)
        else LlmCostEstimate(currency="CNY", amount=0.0)
    )
    vendor_used = (
        vendor_rec.id if (all_cloud and vendor_rec is not None) else "deterministic-offline"
    )
    response = TranslateTestResponse(
        results=tuple(results),
        vendor_used=vendor_used,
        latency_ms=latency_ms,
        usage=merged_usage,
        cost=cost,
    )
    if vendor_rec is not None and not all_cloud:
        return response
    return store.put_cached_translation(
        cache_key=cache_key,
        post_id=req.post_id,
        source_lang=req.source_lang,
        target_lang=req.target_lang,
        response=response,
    )


def _route_session_language(
    units: Sequence[CanonicalUnitModel],
    hinted_source_lang: str | None,
    req: GenerateScriptRequest,
) -> LanguageRoutingDecision:
    target_lang = canonicalize_lang_code(req.target_lang)
    if classify_language_tier(target_lang) == "TIER_3":
        raise DirectorDomainError(
            422, "UNSUPPORTED_TARGET_LANG", f"不支持的目标语言档位: {target_lang}"
        )
    detected = detect_post_source_language(units, fallback_lang=hinted_source_lang or target_lang)
    source_tier = classify_language_tier(detected)
    passthrough = {canonicalize_lang_code(code) for code in req.passthrough_langs}

    rejected: OverrideRejectedReason | None = None
    if source_tier == "TIER_3":
        if req.per_post_override == "ORIGINAL_AUDIO":
            rejected = "SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO"
        need_translation = True
        effective_target = target_lang
    elif req.per_post_override == "ORIGINAL_AUDIO":
        need_translation = False
        effective_target = detected
    elif req.per_post_override == "TRANSLATED_ONLY":
        need_translation = detected != target_lang
        effective_target = detected if not need_translation else target_lang
    elif detected == target_lang or detected in passthrough:
        need_translation = False
        effective_target = detected
    else:
        need_translation = True
        effective_target = target_lang

    target_tier = classify_language_tier(effective_target)
    return LanguageRoutingDecision(
        detected_source_lang=detected,
        source_tier=source_tier,
        effective_target_lang=effective_target,
        target_tier=target_tier,
        need_translation=need_translation,
        override_rejected_reason=rejected,
        suppress_emotions_to_neutral=(target_tier == "TIER_2"),
    )


def _is_anon_unit(unit: CanonicalUnitModel) -> bool:
    return unit.is_anonymous or unit.author_id.strip().lower() in ANONYMOUS_AUTHOR_SENTINELS


def _rerank_large_comment_pool(
    comments: Sequence[CanonicalUnitModel],
    post_author_id: str | None,
    req: GenerateScriptRequest,
    runtime_params: OrchestratorRuntimeParams,
) -> tuple[CanonicalUnitModel, ...]:
    prefs = req.director_prefs
    if len(comments) <= 160:
        outcome = rerank_comments(
            comments=comments,
            post_author_id=post_author_id,
            density_tier=prefs.density_tier,
            op_must_read=prefs.op_must_read,
            pitfall_boost=prefs.pitfall_boost,
            filter_low_info=prefs.filter_low_info,
            reranker_params=runtime_params.reranker,
            selection_params=runtime_params.selection,
        )
        return tuple(item.unit for item in outcome.selected)

    wide_selection = SelectionParams(n_brief=20, n_min=20, n_max=35, n_deep=45)
    pooled: list[CanonicalUnitModel] = []
    chunk_size = 150
    for offset in range(0, len(comments), chunk_size):
        chunk = comments[offset : offset + chunk_size]
        stage_out = rerank_comments(
            comments=chunk,
            post_author_id=post_author_id,
            density_tier=prefs.density_tier,
            op_must_read=prefs.op_must_read,
            pitfall_boost=prefs.pitfall_boost,
            filter_low_info=prefs.filter_low_info,
            reranker_params=runtime_params.reranker,
            selection_params=wide_selection,
        )
        pooled.extend(item.unit for item in stage_out.selected)

    final_out = rerank_comments(
        comments=pooled,
        post_author_id=post_author_id,
        density_tier=prefs.density_tier,
        op_must_read=prefs.op_must_read,
        pitfall_boost=prefs.pitfall_boost,
        filter_low_info=prefs.filter_low_info,
        reranker_params=runtime_params.reranker,
        selection_params=runtime_params.selection,
    )
    return tuple(item.unit for item in final_out.selected)


class _VoiceSlotAssigner:
    """Assigns deterministic speaker voice slots while guaranteeing zero adjacent collisions."""

    def __init__(self) -> None:
        self._author_slot_map: dict[str, int] = {}
        self._last_netizen_slot: int | None = None
        self._last_speaker_key: str | None = None

    def assign(
        self,
        *,
        utterance_kind: str,
        author_id: str,
        is_op: bool,
        is_anon: bool,
        uid: str,
    ) -> VoiceSlot:
        if utterance_kind == "HOST_TRANSITION":
            return "HOST_PRIMARY"
        if is_op:
            self._last_netizen_slot = None
            self._last_speaker_key = f"op:{author_id}"
            return "OP_DEDICATED"

        speaker_key = f"anon:{uid}" if is_anon else f"auth:{author_id}"
        if speaker_key in self._author_slot_map:
            slot_idx = self._author_slot_map[speaker_key]
        else:
            digest = hashlib.sha256(speaker_key.encode("utf-8")).digest()
            slot_idx = digest[0] % len(_NETIZEN_SLOTS)
            if self._last_netizen_slot is not None and slot_idx == self._last_netizen_slot:
                slot_idx = (slot_idx + 1) % len(_NETIZEN_SLOTS)
            self._author_slot_map[speaker_key] = slot_idx

        self._last_netizen_slot = slot_idx
        self._last_speaker_key = speaker_key
        return _NETIZEN_SLOTS[slot_idx]


@dataclass
class _ScriptGuardAccumulator:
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
        elif decision.status == "DROP":
            if decision.reason == "UNKNOWN_UNIT_ID_HALLUCINATION":
                self.dropped_unknown_unit_count += 1
            elif decision.reason == "TRANSLATION_POLARITY_OR_SPAM_RISK":
                self.dropped_translation_risk_count += 1
            elif decision.reason == "COMMENT_REGIONAL_COMPLIANCE_BLOCKED":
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


async def _select_comments_with_fallback(
    router: MultiVendorLlmRouter,
    vendor_cfg: LlmVendorConfig | None,
    orch_req: AnonymousOrchestrateRequest,
    combined_director_prompt: str,
    inference_params: LlmInferenceParams | None,
) -> tuple[list[SameLangLlmSelectionItem], list[LlmUsageMetrics], bool, str | None, str]:
    offline_selector = DeterministicOfflineClusterSelector()
    boundary_token = generate_boundary_token()
    comments = [u for u in orch_req.units if u.unit_kind == "COMMENT"]
    if not comments:
        has_cloud = vendor_cfg is not None and bool(vendor_cfg.api_key.strip())
        return (
            [],
            [],
            not has_cloud,
            None if has_cloud else "NO_ACTIVE_CLOUD_VENDOR_FOR_REGION",
            vendor_cfg.id if (has_cloud and vendor_cfg is not None) else "deterministic-offline",
        )
    if vendor_cfg is None or not vendor_cfg.api_key.strip():
        items = await offline_selector.select_ordered_units(
            orch_req.ephemeral_task_id, boundary_token, orch_req
        )
        return items, [], True, "NO_ACTIVE_CLOUD_VENDOR_FOR_REGION", "deterministic-offline"

    envelope = build_isolated_prompt_envelope(orch_req, comments, boundary_token)
    prompt = (
        f"{combined_director_prompt}\n\n{envelope.system_instruction}\n"
        "Output strictly valid JSON: "
        '{"selections":[{"unit_id":"...","emotion":"NEUTRAL","chapter_title":"...",'
        '"host_transition_before":null}]}.'
    )
    try:
        comp = await router.run_completion_with_usage(
            vendor_cfg,
            prompt,
            envelope.wrapped_corpus,
            expect_json=True,
            inference_params=inference_params,
        )
        parsed = extract_json_object(comp.text)
        rows = parsed.get("selections")
        if not isinstance(rows, list) or not rows:
            raise ValueError("Missing non-empty selections list")
        validated = [SameLangLlmSelectionItem.model_validate(r) for r in rows]
        return validated, [comp.usage], False, None, vendor_cfg.id
    except Exception as exc:
        err_code, _ = format_probe_exception(exc)
        items = await offline_selector.select_ordered_units(
            orch_req.ephemeral_task_id, boundary_token, orch_req
        )
        return (
            items,
            [],
            True,
            f"CLOUD_SELECTION_FALLBACK:{err_code}",
            "deterministic-offline",
        )


async def _translate_unit_for_script(
    router: MultiVendorLlmRouter,
    vendor_cfg: LlmVendorConfig | None,
    translator_prompt: str,
    source_text: str,
    source_lang: str,
    target_lang: str,
    inference_params: LlmInferenceParams | None,
) -> tuple[str, LlmUsageMetrics | None, str | None]:
    offline_translator = DeterministicOfflineTranslator()
    if vendor_cfg is None or not vendor_cfg.api_key.strip():
        txt = await offline_translator.translate_unit_text(
            "tsk_script_trans", source_text, source_lang, target_lang
        )
        return txt, None, "NO_ACTIVE_CLOUD_VENDOR_FOR_REGION"
    user_prompt = f"Translate verbatim from {source_lang} to {target_lang}:\n{source_text}"
    try:
        comp = await router.run_completion_with_usage(
            vendor_cfg,
            translator_prompt,
            user_prompt,
            expect_json=False,
            inference_params=inference_params,
        )
        return comp.text.strip() or source_text, comp.usage, None
    except Exception as exc:
        err_code, _ = format_probe_exception(exc)
        txt = await offline_translator.translate_unit_text(
            "tsk_script_trans", source_text, source_lang, target_lang
        )
        return txt, None, f"CLOUD_TRANSLATION_FALLBACK:{err_code}"


def _event_to_script_line(
    ev: VerifiedDraftEvent,
    line_seq: int,
    source_index: Mapping[str, CanonicalUnitModel],
    slot_assigner: _VoiceSlotAssigner,
) -> ScriptLine:
    src_unit = source_index.get(ev.unit_id) if ev.unit_id else None
    voice_slot = slot_assigner.assign(
        utterance_kind=ev.utterance_kind,
        author_id=ev.author_id,
        is_op=ev.is_op,
        is_anon=ev.is_anonymous,
        uid=ev.unit_id or f"host_{line_seq}",
    )
    if ev.utterance_kind == "SAME_LANG_VERBATIM":
        assert src_unit is not None
        return ScriptLine(
            line_seq=line_seq,
            utterance_id=f"utt_{line_seq:02d}",
            chapter_id=ev.chapter_id,
            chapter_title=ev.chapter_title,
            utterance_kind="SAME_LANG_VERBATIM",
            unit_id=src_unit.unit_id,
            author_id=src_unit.author_id,
            is_op=ev.is_op,
            voice_slot=voice_slot,
            emotion=ev.emotion,
            pause_before_ms=ev.pause_before_ms,
            display_text=src_unit.clean_text,
            source_clean_text=src_unit.clean_text,
            text_sha256=src_unit.text_sha256,
            editable_text=False,
        )
    if ev.utterance_kind == "HOST_TRANSITION":
        return ScriptLine(
            line_seq=line_seq,
            utterance_id=f"utt_{line_seq:02d}",
            chapter_id=ev.chapter_id,
            chapter_title=ev.chapter_title,
            utterance_kind="HOST_TRANSITION",
            unit_id="",
            author_id="host_primary",
            is_op=False,
            voice_slot="HOST_PRIMARY",
            emotion=ev.emotion,
            pause_before_ms=ev.pause_before_ms,
            display_text=ev.synthesized_text,
            source_clean_text="",
            text_sha256="",
            editable_text=True,
        )
    editable = ev.utterance_kind == "CROSS_LANG_TRANSLATED"
    return ScriptLine(
        line_seq=line_seq,
        utterance_id=f"utt_{line_seq:02d}",
        chapter_id=ev.chapter_id,
        chapter_title=ev.chapter_title,
        utterance_kind=ev.utterance_kind,
        unit_id=ev.unit_id,
        author_id=ev.author_id,
        is_op=ev.is_op,
        voice_slot=voice_slot,
        emotion=ev.emotion,
        pause_before_ms=ev.pause_before_ms,
        display_text=ev.synthesized_text,
        source_clean_text=src_unit.clean_text if src_unit else "",
        text_sha256=src_unit.text_sha256 if src_unit else ev.text_sha256,
        editable_text=editable,
    )


def _build_unit_draft_for_script(
    unit: CanonicalUnitModel,
    chapter_id: str,
    chapter_title: str,
    emotion: EmotionTag,
    pause_before_ms: int,
    routing: LanguageRoutingDecision,
    post_author_id: str | None,
    translated_text: str | None,
) -> DraftUtterance:
    is_op = unit.unit_kind in ("POST_BODY", "VIDEO_TRANSCRIPT") or (
        not _is_anon_unit(unit) and post_author_id is not None and unit.author_id == post_author_id
    )
    if unit.media_only_type == "IMAGE" and not unit.clean_text.strip():
        notice = (
            "该条内容包含图片，可在原文视图查阅原帖。"
            if routing.effective_target_lang.lower().startswith("zh")
            else "This item contains image content; please inspect the original post view."
        )
        return DraftUtterance(
            utterance_kind="MEDIA_NOTICE",
            unit_id=unit.unit_id,
            chapter_id=chapter_id,
            chapter_title=chapter_title,
            author_id=unit.author_id,
            is_anonymous=unit.is_anonymous,
            is_op=is_op,
            emotion=enforce_tier_emotion("NEUTRAL", routing),
            pause_before_ms=pause_before_ms,
            text_sha256=unit.text_sha256,
            draft_text=notice,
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
        emotion=enforce_tier_emotion(emotion, routing),
        pause_before_ms=pause_before_ms,
        text_sha256=unit.text_sha256,
        draft_text="",
    )


@dataclass
class _ScriptBuildContext:
    router: MultiVendorLlmRouter
    vendor_cfg: LlmVendorConfig | None
    translator_prompt: str
    guard: OnlineStreamingSanityGuard
    runtime_params: OrchestratorRuntimeParams
    routing: LanguageRoutingDecision
    req: GenerateScriptRequest
    post_author_id: str | None
    source_index: Mapping[str, CanonicalUnitModel]
    task_id: str


async def _verify_unit_with_optional_translation(
    ctx: _ScriptBuildContext,
    unit: CanonicalUnitModel,
    chapter_id: str,
    chapter_title: str,
    emotion: EmotionTag,
    pause_before_ms: int,
) -> tuple[GuardDecision, list[LlmUsageMetrics], str | None]:
    usages: list[LlmUsageMetrics] = []
    fb_reason: str | None = None
    trans_txt: str | None = None
    retry_cb: Callable[[], Awaitable[str]] | None = None
    is_pure_img = unit.media_only_type == "IMAGE" and not unit.clean_text.strip()
    if ctx.routing.need_translation and not is_pure_img:
        trans_txt, u_metric, fb_reason = await _translate_unit_for_script(
            ctx.router,
            ctx.vendor_cfg,
            ctx.translator_prompt,
            unit.clean_text,
            ctx.routing.detected_source_lang,
            ctx.routing.effective_target_lang,
            ctx.req.inference_params_override,
        )
        if u_metric is not None:
            usages.append(u_metric)

        async def _retry_fn() -> str:
            r_txt, r_u, _ = await _translate_unit_for_script(
                ctx.router,
                ctx.vendor_cfg,
                ctx.translator_prompt,
                unit.clean_text,
                ctx.routing.detected_source_lang,
                ctx.routing.effective_target_lang,
                ctx.req.inference_params_override,
            )
            if r_u is not None:
                usages.append(r_u)
            return r_txt

        retry_cb = _retry_fn

    draft = _build_unit_draft_for_script(
        unit,
        chapter_id,
        chapter_title,
        emotion,
        pause_before_ms,
        ctx.routing,
        ctx.post_author_id,
        trans_txt,
    )
    dec = await ctx.guard.verify_utterance(
        utterance=draft,
        source_index=ctx.source_index,
        region_code=ctx.req.region_code,
        target_lang=ctx.routing.effective_target_lang,
        ephemeral_task_id=ctx.task_id,
        utterance_seq=1,
        retry_translator=retry_cb,
    )
    return dec, usages, fb_reason


async def _collect_verified_script_events(
    ctx: _ScriptBuildContext,
    main_units: Sequence[CanonicalUnitModel],
    selections: Sequence[SameLangLlmSelectionItem],
    counters: _ScriptGuardAccumulator,
) -> tuple[list[VerifiedDraftEvent], list[LlmUsageMetrics], str | None]:
    events: list[VerifiedDraftEvent] = []
    usages: list[LlmUsageMetrics] = []
    fb_reason: str | None = None
    is_zh = ctx.routing.effective_target_lang.lower().startswith("zh")
    main_title = "主帖核心背景" if is_zh else "Main Post Overview"

    open_draft = DraftUtterance(
        utterance_kind="HOST_TRANSITION",
        unit_id="",
        chapter_id="ch_01",
        chapter_title=main_title,
        author_id="host_primary",
        is_anonymous=False,
        is_op=False,
        emotion=enforce_tier_emotion("NEUTRAL", ctx.routing),
        pause_before_ms=ctx.runtime_params.synthesis.pause_topic_ms,
        text_sha256="",
        draft_text=select_host_safe_template(ctx.routing.effective_target_lang, "OPENING"),
        chapter_role="OPENING",
    )
    open_dec = await ctx.guard.verify_utterance(
        utterance=open_draft,
        source_index=ctx.source_index,
        region_code=ctx.req.region_code,
        target_lang=ctx.routing.effective_target_lang,
        ephemeral_task_id=ctx.task_id,
    )
    counters.record(open_dec)
    if open_dec.status == "ALLOW" and open_dec.utterance is not None:
        events.append(open_dec.utterance)

    for m_unit in main_units:
        dec, u_list, m_fb = await _verify_unit_with_optional_translation(
            ctx,
            m_unit,
            "ch_01",
            main_title,
            "NEUTRAL",
            ctx.runtime_params.synthesis.pause_narrative_ms,
        )
        usages.extend(u_list)
        fb_reason = fb_reason or m_fb
        counters.record(dec)
        if dec.status == "ABORT_POST":
            raise DirectorDomainError(
                403,
                "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
                dec.reason or "主帖未通过区域合规审查，已中止整帖脚本生成",
            )
        if dec.status == "ALLOW" and dec.utterance is not None:
            events.append(dec.utterance)

    c_events, c_usages, c_fb = await _collect_comment_script_events(ctx, selections, counters)
    events.extend(c_events)
    usages.extend(c_usages)
    return events, usages, fb_reason or c_fb


async def _collect_comment_script_events(
    ctx: _ScriptBuildContext,
    selections: Sequence[SameLangLlmSelectionItem],
    counters: _ScriptGuardAccumulator,
) -> tuple[list[VerifiedDraftEvent], list[LlmUsageMetrics], str | None]:
    events: list[VerifiedDraftEvent] = []
    usages: list[LlmUsageMetrics] = []
    fb_reason: str | None = None
    corpus = list(ctx.source_index.values())
    is_zh = ctx.routing.effective_target_lang.lower().startswith("zh")
    chapter_idx = 2
    last_title: str | None = None

    for sel in selections:
        if last_title is not None and sel.chapter_title != last_title:
            chapter_idx += 1
        last_title = sel.chapter_title
        ch_id = f"ch_{chapter_idx:02d}"
        safe_title = (
            sel.chapter_title
            if ctx.guard.host_auditor.verify_grounding_and_safety(sel.chapter_title, corpus)
            else ("社区讨论" if is_zh else "Discussion")
        )
        c_unit = ctx.source_index.get(sel.unit_id)
        if c_unit is None:
            counters.dropped_unknown_unit_count += 1
            continue
        dec, u_list, item_fb = await _verify_unit_with_optional_translation(
            ctx,
            c_unit,
            ch_id,
            safe_title,
            sel.emotion,
            ctx.runtime_params.synthesis.pause_turn_ms,
        )
        usages.extend(u_list)
        fb_reason = fb_reason or item_fb
        counters.record(dec)
        if dec.status != "ALLOW" or dec.utterance is None:
            continue
        if sel.host_transition_before:
            h_draft = DraftUtterance(
                utterance_kind="HOST_TRANSITION",
                unit_id="",
                chapter_id=ch_id,
                chapter_title=safe_title,
                author_id="host_primary",
                is_anonymous=False,
                is_op=False,
                emotion=enforce_tier_emotion("NEUTRAL", ctx.routing),
                pause_before_ms=ctx.runtime_params.synthesis.pause_topic_ms,
                text_sha256="",
                draft_text=sel.host_transition_before,
                chapter_role="TOPIC_SWITCH",
            )
            h_dec = await ctx.guard.verify_utterance(
                utterance=h_draft,
                source_index=ctx.source_index,
                region_code=ctx.req.region_code,
                target_lang=ctx.routing.effective_target_lang,
                ephemeral_task_id=ctx.task_id,
            )
            counters.record(h_dec)
            if h_dec.status == "ALLOW" and h_dec.utterance is not None:
                events.append(h_dec.utterance)
        events.append(dec.utterance)

    return events, usages, fb_reason


async def generate_reading_script(
    store: OrchestratorRuntimeStore,
    session_id: str,
    req: GenerateScriptRequest,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> GeneratedScriptResponse:
    session = store.get_session(session_id)
    if session is None:
        raise DirectorDomainError(404, "SESSION_NOT_FOUND", f"未找到编导会话: {session_id}")
    if not session.units:
        raise DirectorDomainError(422, "SESSION_HAS_NO_UNITS", "当前编导会话尚未导入任何内容单元")

    try:
        resolved_ver_id, combined_director_prompt = store.resolve_effective_prompt(
            "director",
            version_id=req.prompt_version_id,
            override_body=req.system_prompt_override,
        )
    except KeyError as exc:
        raise DirectorDomainError(404, "PROMPT_VERSION_NOT_FOUND", str(exc)) from exc
    _, combined_translator_prompt = store.resolve_effective_prompt("translator")

    routing = _route_session_language(session.units, session.detected_source_lang, req)
    vendor_rec = resolve_region_vendor_record(store, req.region_code, "selector", req.vendor_id)
    translator_vendor_rec = resolve_region_vendor_record(
        store, req.region_code, "translator", req.vendor_id
    )
    resolved_vendor_id = vendor_rec.id if vendor_rec is not None else "deterministic-offline"
    resolved_translator_vendor_id = (
        translator_vendor_rec.id
        if translator_vendor_rec is not None
        else "deterministic-offline"
    )
    script_cache_key = compute_canonical_sha256(
        {
            "post_id": session.post_id,
            "units_sha256": [u.text_sha256 for u in session.units],
            "region_code": req.region_code,
            "vendor_id": resolved_vendor_id,
            "translator_vendor_id": resolved_translator_vendor_id,
            "target_lang": routing.effective_target_lang,
            "passthrough_langs": list(req.passthrough_langs),
            "per_post_override": req.per_post_override,
            "director_prefs": req.director_prefs.model_dump(),
            "prompt_version_id": resolved_ver_id,
            "director_prompt_sha256": compute_canonical_sha256(combined_director_prompt),
            "translator_prompt_sha256": compute_canonical_sha256(combined_translator_prompt),
            "inference_params_override": (
                req.inference_params_override.model_dump()
                if req.inference_params_override is not None
                else None
            ),
        }
    )
    if req.use_cache and not req.force_refresh:
        cached_script = store.get_cached_script(script_cache_key)
        if cached_script is not None:
            return cached_script

    vendor_cfg = to_vendor_config(vendor_rec) if vendor_rec is not None else None
    translator_vendor_cfg = (
        to_vendor_config(translator_vendor_rec) if translator_vendor_rec is not None else None
    )
    router = _build_router_from_store(
        store,
        req.region_code,
        transport=transport,
        director_prompt=combined_director_prompt,
        translator_prompt=combined_translator_prompt,
    )
    runtime_params = load_runtime_params()
    started_sec = time.monotonic()

    main_units = [
        *(u for u in session.units if u.unit_kind == "VIDEO_TRANSCRIPT"),
        *(u for u in session.units if u.unit_kind == "POST_BODY"),
    ]
    comments = [u for u in session.units if u.unit_kind == "COMMENT"]
    post_author_id = next((u.author_id for u in main_units if not _is_anon_unit(u)), None)
    top_comments = _rerank_large_comment_pool(comments, post_author_id, req, runtime_params)
    bounded_units = tuple([*main_units[:20], *top_comments[:180]])
    if not bounded_units:
        bounded_units = (session.units[0],)

    task_id = f"tsk_dir_{secrets.token_hex(6)}"
    orch_req = AnonymousOrchestrateRequest(
        ephemeral_task_id=task_id,
        region_code=req.region_code,
        post_id=session.post_id,
        target_lang=req.target_lang,
        passthrough_langs=req.passthrough_langs,
        per_post_override=req.per_post_override,
        director_mode=req.director_prefs.mode,
        density_tier=req.director_prefs.density_tier,
        op_must_read=req.director_prefs.op_must_read,
        pitfall_boost=req.director_prefs.pitfall_boost,
        filter_low_info=req.director_prefs.filter_low_info,
        units=bounded_units,
    )
    selections, sel_usages, sel_fb, sel_fb_reason, vendor_used = (
        await _select_comments_with_fallback(
            router,
            vendor_cfg,
            orch_req,
            combined_director_prompt,
            req.inference_params_override,
        )
    )

    has_cloud_verifier = any(
        r.is_cloud for r in router.resolve_role_plan(req.region_code).roles
    )
    guard = OnlineStreamingSanityGuard(
        semantic_verifier=(
            router.for_region(req.region_code)
            if has_cloud_verifier
            else DeterministicSemanticEquivalenceVerifier()
        ),
        regional_moderator=(
            router.for_region(req.region_code)
            if has_cloud_verifier
            else DeterministicRegionalModerator()
        ),
        safety_params=runtime_params.synthesis,
    )
    source_index = {u.unit_id: u for u in session.units}
    counters = _ScriptGuardAccumulator()
    ctx = _ScriptBuildContext(
        router=router,
        vendor_cfg=translator_vendor_cfg,
        translator_prompt=combined_translator_prompt,
        guard=guard,
        runtime_params=runtime_params,
        routing=routing,
        req=req,
        post_author_id=post_author_id,
        source_index=source_index,
        task_id=task_id,
    )
    events, trans_usages, trans_fb_reason = await _collect_verified_script_events(
        ctx, main_units[:20], selections, counters
    )

    slot_assigner = _VoiceSlotAssigner()
    lines = tuple(
        _event_to_script_line(ev, idx + 1, source_index, slot_assigner)
        for idx, ev in enumerate(events)
    )
    store.update_session_topics(session_id, [ln.chapter_title for ln in lines])

    fallback_to_offline = sel_fb or (trans_fb_reason is not None)
    fallback_reason = sel_fb_reason or trans_fb_reason
    all_usages = [*sel_usages, *trans_usages]
    merged_usage = merge_llm_usage(all_usages)
    billing_rec = vendor_rec if vendor_rec is not None else translator_vendor_rec
    cost = (
        compute_llm_call_cost(merged_usage, billing_rec.billing)
        if (all_usages and billing_rec is not None)
        else LlmCostEstimate(currency="CNY", amount=0.0)
    )
    latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
    response = GeneratedScriptResponse(
        script_id=f"scr_{secrets.token_hex(6)}",
        session_id=session_id,
        detected_source_lang=routing.detected_source_lang,
        effective_target_lang=routing.effective_target_lang,
        need_translation=routing.need_translation,
        override_rejected_reason=routing.override_rejected_reason,
        llm_vendor_used=vendor_used,
        fallback_to_offline=fallback_to_offline,
        fallback_reason=fallback_reason,
        prompt_version_id=resolved_ver_id,
        latency_ms=latency_ms,
        usage=merged_usage,
        cost=cost,
        guard_metrics=counters.to_model(),
        lines=lines,
    )
    if fallback_to_offline and vendor_rec is not None:
        return response
    return store.put_cached_script(
        cache_key=script_cache_key,
        post_id=session.post_id,
        target_lang=routing.effective_target_lang,
        prompt_version_id=resolved_ver_id,
        response=response,
    )


def _enforce_verbatim_immutability(
    original_lines: Sequence[ScriptLine],
    revised_lines: Sequence[ScriptLine],
) -> None:
    orig_by_uid = {
        ln.unit_id: ln
        for ln in original_lines
        if ln.utterance_kind == "SAME_LANG_VERBATIM" and ln.unit_id
    }
    orig_by_utt = {
        ln.utterance_id: ln
        for ln in original_lines
        if ln.utterance_kind == "SAME_LANG_VERBATIM"
    }
    for rev in revised_lines:
        if rev.unit_id and rev.unit_id in orig_by_uid:
            orig = orig_by_uid[rev.unit_id]
            if (
                rev.utterance_kind != "SAME_LANG_VERBATIM"
                or rev.display_text != orig.display_text
            ):
                raise DirectorDomainError(
                    422,
                    "VERBATIM_TEXT_IMMUTABLE",
                    f"同语种原文单元 {rev.unit_id} 正文只读锁定，禁止改写",
                )
        if rev.utterance_kind == "SAME_LANG_VERBATIM":
            if rev.source_clean_text and rev.display_text != rev.source_clean_text:
                raise DirectorDomainError(
                    422,
                    "VERBATIM_TEXT_IMMUTABLE",
                    "SAME_LANG_VERBATIM display_text 必须逐字等于 source_clean_text",
                )
            if (
                rev.utterance_id in orig_by_utt
                and rev.display_text != orig_by_utt[rev.utterance_id].display_text
            ):
                raise DirectorDomainError(
                    422,
                    "VERBATIM_TEXT_IMMUTABLE",
                    f"同语种语句 {rev.utterance_id} 正文被修改",
                )
            if rev.unit_id and rev.author_id and rev.text_sha256:
                expected_sha = compute_unit_sha256(
                    rev.unit_id, rev.author_id, rev.display_text
                )
                if expected_sha != rev.text_sha256:
                    raise DirectorDomainError(
                        422,
                        "VERBATIM_TEXT_IMMUTABLE",
                        f"同语种语句 {rev.unit_id} SHA-256 校验不一致",
                    )


def _detect_unit_membership_and_order_deltas(
    original_lines: Sequence[ScriptLine],
    revised_lines: Sequence[ScriptLine],
) -> list[str]:
    deltas: list[str] = []
    orig_uids = [ln.unit_id for ln in original_lines if ln.unit_id]
    rev_uids = [ln.unit_id for ln in revised_lines if ln.unit_id]
    removed = [uid for uid in orig_uids if uid not in set(rev_uids)]
    added = [uid for uid in rev_uids if uid not in set(orig_uids)]
    if removed:
        deltas.append(f"剔除了冗余或次要内容单元: {', '.join(removed[:6])}")
    if added:
        deltas.append(f"补入了关键内容单元: {', '.join(added[:6])}")
    common_orig = [uid for uid in orig_uids if uid in set(rev_uids)]
    common_rev = [uid for uid in rev_uids if uid in set(orig_uids)]
    if common_orig != common_rev:
        deltas.append("调整了评论播报先后顺序以优化叙事递进节奏")
    return deltas


def _detect_field_level_deltas(
    original_lines: Sequence[ScriptLine],
    revised_lines: Sequence[ScriptLine],
    critique_notes: str,
) -> list[str]:
    deltas: list[str] = []
    orig_hosts = [
        ln.display_text for ln in original_lines if ln.utterance_kind == "HOST_TRANSITION"
    ]
    rev_hosts = [
        ln.display_text for ln in revised_lines if ln.utterance_kind == "HOST_TRANSITION"
    ]
    if orig_hosts != rev_hosts:
        deltas.append("修订了主持人串场过渡词，强化上下文自然衔接")

    orig_by_uid = {ln.unit_id: ln for ln in original_lines if ln.unit_id}
    rev_by_uid = {ln.unit_id: ln for ln in revised_lines if ln.unit_id}
    shared_uids = [uid for uid in rev_by_uid if uid in orig_by_uid]
    if any(orig_by_uid[u].chapter_title != rev_by_uid[u].chapter_title for u in shared_uids):
        deltas.append("优化了节目章节标题命名以突出核心议题")
    if any(
        rev_by_uid[u].utterance_kind == "CROSS_LANG_TRANSLATED"
        and orig_by_uid[u].display_text != rev_by_uid[u].display_text
        for u in shared_uids
    ):
        deltas.append("人工润色了跨语种译文口语表达与精确度")
    if any(orig_by_uid[u].emotion != rev_by_uid[u].emotion for u in shared_uids):
        deltas.append("校准了部分语句的朗读情绪标签（EmotionTag）")
    if any(orig_by_uid[u].pause_before_ms != rev_by_uid[u].pause_before_ms for u in shared_uids):
        deltas.append("微调了句间停顿毫秒数以改善听感呼吸节奏")
    if any(orig_by_uid[u].voice_slot != rev_by_uid[u].voice_slot for u in shared_uids):
        deltas.append("调整了发言人音色槽位分配以增强角色辨识度")
    if critique_notes.strip():
        deltas.append(f"人工评审重点反馈：{critique_notes.strip()[:120]}")
    return deltas


def _build_offline_evolution_result(
    req: EvolvePromptRequest,
    deltas: Sequence[str],
) -> tuple[str, str, LlmInferenceParams]:
    summary = (
        f"基于人工评分（{req.human_score}/5）与修订稿对比，"
        f"共识别出 {len(deltas)} 项结构化编导差异，"
        "重点收敛选片精炼度、章节节奏与串场过渡自然度。"
    )
    bullet_rules = "\n".join(f"- {item}" for item in deltas)
    base_clean = req.current_system_prompt.split("\n\n【对比进化修订约束】")[0].strip()
    candidate_prompt = (
        f"{base_clean}\n\n"
        "【对比进化修订约束】\n"
        f"{bullet_rules}\n"
        "- 持续保持高信息密度选片与自然口语过渡，杜绝机械套话与冗余重复观点。"
    )
    cur_p = req.current_inference_params
    next_temp = (
        max(0.05, round(cur_p.temperature - 0.05, 2))
        if req.human_score <= 3
        else cur_p.temperature
    )
    next_top_p = 0.9 if req.human_score <= 3 else cur_p.top_p
    rec_params = cur_p.model_copy(update={"temperature": next_temp, "top_p": next_top_p})
    return summary, candidate_prompt, rec_params


async def evolve_director_prompt(
    store: OrchestratorRuntimeStore,
    req: EvolvePromptRequest,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> EvolvePromptResponse:
    _enforce_verbatim_immutability(req.original_lines, req.revised_lines)

    deltas = [
        *_detect_unit_membership_and_order_deltas(req.original_lines, req.revised_lines),
        *_detect_field_level_deltas(req.original_lines, req.revised_lines, req.critique_notes),
    ]
    if not deltas:
        deltas = ["原脚本与人工定稿结构高度一致，维持当前稳定编导策略"]

    vendor_rec = resolve_region_vendor_record(store, req.region_code, "selector", req.vendor_id)
    started_sec = time.monotonic()

    if vendor_rec is not None and bool(vendor_rec.api_key.strip()):
        router = _build_router_from_store(store, req.region_code, transport=transport)
        vendor_cfg = to_vendor_config(vendor_rec)
        sys_msg = (
            "你是播客编导系统提示词优化专家。请分析原脚本与人工修订稿的结构差异和评分，"
            "输出严格 JSON：{\"analysis_summary\":\"...\",\"detected_deltas\":[\"...\"],"
            "\"candidate_system_prompt\":\"...\",\"recommended_inference_params\":"
            "{\"temperature\":0.15,\"top_p\":0.9,\"max_tokens\":2048,"
            "\"thinking_mode\":\"disabled\",\"thinking_budget_tokens\":0,\"seed\":null}}。"
            "严禁在提示词中引入任何虚荣热度指标或楼层字眼。"
        )
        user_msg = json.dumps(
            {
                "current_system_prompt": req.current_system_prompt,
                "current_inference_params": req.current_inference_params.model_dump(),
                "human_score": req.human_score,
                "critique_notes": req.critique_notes,
                "detected_deltas": deltas,
            },
            ensure_ascii=False,
        )
        try:
            comp = await router.run_completion_with_usage(
                vendor_cfg,
                sys_msg,
                user_msg,
                expect_json=True,
                inference_params=req.current_inference_params,
            )
            parsed = extract_json_object(comp.text)
            cand_prompt = str(parsed.get("candidate_system_prompt") or "").strip()
            summary = str(parsed.get("analysis_summary") or "").strip()
            raw_deltas = parsed.get("detected_deltas")
            llm_deltas = (
                tuple(str(x) for x in raw_deltas if str(x).strip())
                if isinstance(raw_deltas, list) and raw_deltas
                else tuple(deltas)
            )
            raw_rec = parsed.get("recommended_inference_params")
            rec_params = (
                LlmInferenceParams.model_validate(raw_rec)
                if isinstance(raw_rec, dict)
                else req.current_inference_params
            )
            if cand_prompt and summary:
                latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
                cost = compute_llm_call_cost(comp.usage, vendor_rec.billing)
                return EvolvePromptResponse(
                    analysis_summary=summary,
                    detected_deltas=llm_deltas,
                    candidate_system_prompt=cand_prompt,
                    recommended_inference_params=rec_params,
                    vendor_used=vendor_rec.id,
                    latency_ms=latency_ms,
                    usage=comp.usage,
                    cost=cost,
                )
        except Exception:
            pass

    summary, cand_prompt, rec_params = _build_offline_evolution_result(req, deltas)
    latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
    return EvolvePromptResponse(
        analysis_summary=summary,
        detected_deltas=tuple(deltas),
        candidate_system_prompt=cand_prompt,
        recommended_inference_params=rec_params,
        vendor_used="deterministic-offline",
        latency_ms=latency_ms,
        usage=LlmUsageMetrics(),
        cost=LlmCostEstimate(currency="CNY", amount=0.0),
    )
