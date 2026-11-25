from __future__ import annotations

import os
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Literal

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from orchestrator.cleaning import clean_raw_items
from orchestrator.cloud_adapters import (
    LlmRouterUnavailableError,
    LlmVendorConfig,
    MultiVendorLlmRouter,
    discover_llm_models,
    format_discovery_exception,
    format_probe_exception,
    invoke_llm_completion_with_usage,
    validate_public_llm_base_url,
)
from orchestrator.contracts import (
    AnonymousOrchestrateRequest,
    RegionCode,
    StreamPlanResponse,
    _resolve_repo_root,
)
from orchestrator.director_engine import (
    DirectorDomainError,
    evolve_director_prompt,
    generate_reading_script,
    run_translation_test,
)
from orchestrator.language_router import (
    canonicalize_lang_code,
    detect_text_language_detail,
    refine_batch_comment_languages,
)
from orchestrator.pipeline import OrchestrationPipeline
from orchestrator.runtime_store import OrchestratorRuntimeStore
from orchestrator.vendor_catalog import (
    compute_llm_call_cost,
    get_llm_vendor_catalog,
    resolve_reference_billing,
    to_vendor_config,
)
from orchestrator.workbench_models import (
    AppendDirectorBatchRequest,
    BenchmarkCaseInput,
    CleanTestRequest,
    CleanTestResponse,
    CreateDirectorSessionRequest,
    DetectedUnitLanguageResult,
    DetectLanguageRequest,
    DetectLanguageResponse,
    EvolvePromptRequest,
    EvolvePromptResponse,
    GeneratedScriptResponse,
    GenerateScriptRequest,
    LlmCostEstimate,
    LlmModelDiscoveryRequest,
    LlmModelDiscoveryResponse,
    LlmProbeRequest,
    LlmProbeResponse,
    LlmUsageMetrics,
    PostCacheAssociationsResponse,
    PromptMutationRequest,
    PromptsStoreState,
    ResolveLinkedKeyRequest,
    StandardLlmCompletionRequest,
    StandardLlmCompletionResponse,
    SyncProviderLlmCredentialsRequest,
    TextCachePolicyState,
    TranslateTestRequest,
    TranslateTestResponse,
    UpdateTextCachePolicyRequest,
    UpdateTextCachePolicyResponse,
    UpsertLlmVendorRequest,
)

StreamFormat = Literal["json", "ndjson", "sse"]


def _json_error(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"ok": False, "code": code, "detail": f"{code}: {message}"},
    )


def _resolve_store_paths(
    data_dir: Path | None,
    legacy_secrets_path: Path | None,
) -> tuple[Path | None, Path | None]:
    env_legacy = os.environ.get("PCR_LEGACY_SECRETS_PATH")
    if data_dir is not None:
        resolved_legacy = legacy_secrets_path
        if resolved_legacy is None and env_legacy is not None and env_legacy.strip():
            resolved_legacy = Path(env_legacy.strip())
        return data_dir, resolved_legacy

    env_dir = os.environ.get("PCR_ORCHESTRATOR_DATA_DIR", "").strip()
    if not env_dir:
        return None, None

    if legacy_secrets_path is not None:
        return Path(env_dir), legacy_secrets_path
    if env_legacy is not None:
        return Path(env_dir), (Path(env_legacy.strip()) if env_legacy.strip() else None)
    return Path(env_dir), (_resolve_repo_root() / ".workbench.secrets.json")


def _resolve_stream_format(
    explicit_format: StreamFormat | None,
    accept_header: str,
) -> StreamFormat:
    if explicit_format is not None:
        return explicit_format
    lowered = accept_header.lower()
    if "text/event-stream" in lowered:
        return "sse"
    if "application/x-ndjson" in lowered:
        return "ndjson"
    return "json"


def _build_streaming_response(
    pipeline: OrchestrationPipeline,
    req: AnonymousOrchestrateRequest,
    chosen_format: Literal["ndjson", "sse"],
) -> StreamingResponse:
    async def _sse_gen() -> AsyncIterator[str]:
        async for item in pipeline.stream_plan(req):
            yield f"event: {item.event}\ndata: {item.model_dump_json()}\n\n"

    async def _ndjson_gen() -> AsyncIterator[str]:
        async for item in pipeline.stream_plan(req):
            yield f"{item.model_dump_json()}\n"

    if chosen_format == "sse":
        return StreamingResponse(_sse_gen(), media_type="text/event-stream; charset=utf-8")
    return StreamingResponse(_ndjson_gen(), media_type="application/x-ndjson; charset=utf-8")


def _build_dynamic_pipeline(
    store: OrchestratorRuntimeStore,
    req: AnonymousOrchestrateRequest,
    fallback_pipeline: OrchestrationPipeline,
    llm_transport: httpx.AsyncBaseTransport | None,
) -> OrchestrationPipeline:
    records = store.list_vendor_records()
    has_regional_cloud = any(
        r.region == req.region_code and r.enabled and bool(r.api_key.strip()) for r in records
    )
    if not has_regional_cloud:
        return fallback_pipeline
    _, dir_prompt = store.resolve_effective_prompt("director")
    _, trans_prompt = store.resolve_effective_prompt("translator")
    router = MultiVendorLlmRouter(
        [to_vendor_config(r) for r in records],
        default_region=req.region_code,
        transport=llm_transport,
        director_system_prompt=dir_prompt,
        translator_system_prompt=trans_prompt,
    )
    scoped = router.for_region(req.region_code)
    return OrchestrationPipeline(
        cluster_selector=scoped,
        translator=scoped,
        semantic_verifier=scoped,
        regional_moderator=scoped,
    )


async def _execute_vendor_probe(
    store: OrchestratorRuntimeStore,
    req: LlmProbeRequest,
    llm_transport: httpx.AsyncBaseTransport | None,
) -> LlmProbeResponse:
    saved = store.get_vendor_record(req.vendor_id) if req.vendor_id else None
    has_draft_triple = bool(req.protocol and req.base_url and req.model_id)
    if saved is None and req.vendor_id and not has_draft_triple:
        return LlmProbeResponse(
            ok=False,
            vendor_id=req.vendor_id,
            latency_ms=0,
            model_id=req.model_id or "",
            usage=LlmUsageMetrics(),
            estimated_cost=LlmCostEstimate(),
            error="vendor_not_found",
            error_detail="未找到对应的厂商配置项",
        )
    if saved is None and not has_draft_triple:
        raise HTTPException(
            status_code=422,
            detail="Draft probe requires protocol, base_url, and model_id",
        )

    protocol = req.protocol or (saved.protocol if saved else "openai_compatible")
    base_url = (req.base_url or (saved.base_url if saved else "")).strip()
    model_id = (req.model_id or (saved.model_id if saved else "")).strip()
    api_key = (
        req.api_key.strip()
        if (req.api_key is not None and req.api_key.strip())
        else (saved.api_key if saved else "")
    )
    region = req.region or (saved.region if saved else "Global-Region")
    preset_key = req.preset_vendor_key or (saved.preset_vendor_key if saved else "custom")
    billing = req.billing or (
        saved.billing if saved else resolve_reference_billing(preset_key, model_id, region)
    )
    params = req.inference_params or (saved.inference_params if saved else None)

    if not api_key.strip():
        return LlmProbeResponse(
            ok=False,
            vendor_id=req.vendor_id,
            latency_ms=0,
            model_id=model_id,
            usage=LlmUsageMetrics(),
            estimated_cost=LlmCostEstimate(currency=billing.currency, amount=0.0),
            error="missing_api_key",
            error_detail="尚未配置 API Key，请填入密钥后重试",
        )

    cfg = LlmVendorConfig(
        id=req.vendor_id or "draft_probe",
        display_name="Connectivity Probe",
        vendor_family=preset_key,
        region=region,
        protocol=protocol,
        base_url=base_url,
        api_key=api_key,
        model_id=model_id,
        timeout_sec=max(0.5, req.timeout_ms / 1000.0),
        billing=billing,
        inference_params=params,
    )
    started_sec = time.monotonic()
    try:
        async with httpx.AsyncClient(transport=llm_transport) as client:
            comp = await invoke_llm_completion_with_usage(
                client,
                cfg,
                "Reply briefly with OK.",
                "Connectivity check: reply OK.",
                expect_json=False,
                inference_params=params,
            )
        latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
        cost = compute_llm_call_cost(comp.usage, billing)
        return LlmProbeResponse(
            ok=True,
            vendor_id=req.vendor_id,
            latency_ms=latency_ms,
            model_id=model_id,
            sample_reply=comp.text[:80],
            usage=comp.usage,
            estimated_cost=cost,
        )
    except Exception as exc:
        latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
        err_code, err_detail = format_probe_exception(exc)
        return LlmProbeResponse(
            ok=False,
            vendor_id=req.vendor_id,
            latency_ms=latency_ms,
            model_id=model_id,
            usage=LlmUsageMetrics(),
            estimated_cost=LlmCostEstimate(currency=billing.currency, amount=0.0),
            error=err_code,
            error_detail=err_detail,
        )


async def _execute_vendor_model_discovery(
    store: OrchestratorRuntimeStore,
    req: LlmModelDiscoveryRequest,
    llm_transport: httpx.AsyncBaseTransport | None,
) -> LlmModelDiscoveryResponse:
    saved = store.get_vendor_record(req.vendor_id) if req.vendor_id else None
    protocol = req.protocol or (saved.protocol if saved else "openai_compatible")
    base_url = (req.base_url or (saved.base_url if saved else "")).strip()
    api_key = (
        req.api_key.strip()
        if (req.api_key is not None and req.api_key.strip())
        else (saved.api_key if saved else "")
    )
    if not base_url:
        return LlmModelDiscoveryResponse(
            ok=False,
            latency_ms=0,
            protocol=protocol,
            error="missing_base_url",
            error_detail="请先填写服务接口地址",
        )
    url_error = validate_public_llm_base_url(base_url)
    if url_error is not None:
        return LlmModelDiscoveryResponse(
            ok=False,
            latency_ms=0,
            protocol=protocol,
            error="invalid_base_url",
            error_detail=url_error,
        )
    if not api_key:
        return LlmModelDiscoveryResponse(
            ok=False,
            latency_ms=0,
            protocol=protocol,
            error="missing_api_key",
            error_detail="尚未配置 API Key，请填入密钥后重试",
        )

    started_sec = time.monotonic()
    try:
        async with httpx.AsyncClient(transport=llm_transport) as client:
            models = await discover_llm_models(
                client,
                protocol,
                base_url,
                api_key,
                timeout_sec=max(0.5, req.timeout_ms / 1000.0),
                include_tts=req.include_tts,
            )
        latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
        if not models:
            return LlmModelDiscoveryResponse(
                ok=False,
                latency_ms=latency_ms,
                protocol=protocol,
                models=(),
                error="empty_model_list",
                error_detail="接口已连通但未返回任何可用模型，请改用预设候选或手动输入模型名称",
            )
        return LlmModelDiscoveryResponse(
            ok=True,
            latency_ms=latency_ms,
            protocol=protocol,
            models=models,
        )
    except Exception as exc:
        latency_ms = max(1, round((time.monotonic() - started_sec) * 1000))
        err_code, err_detail = format_discovery_exception(exc)
        return LlmModelDiscoveryResponse(
            ok=False,
            latency_ms=latency_ms,
            protocol=protocol,
            models=(),
            error=err_code,
            error_detail=err_detail,
        )


def _register_core_routes(
    service: FastAPI,
    store: OrchestratorRuntimeStore,
    explicit_pipeline: OrchestrationPipeline | None,
    default_pipeline: OrchestrationPipeline,
    llm_transport: httpx.AsyncBaseTransport | None,
) -> None:
    @service.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "service": "pcr-orchestrator"}

    @service.post("/internal/v2/plan-preview")
    async def plan_preview(req: AnonymousOrchestrateRequest) -> dict[str, object]:
        main_units = [u.unit_id for u in req.units if u.unit_kind == "POST_BODY"]
        return {
            "ephemeral_task_id": req.ephemeral_task_id,
            "fast_track_unit_ids": main_units,
            "total_candidate_units": len(req.units),
        }

    @service.post("/internal/v2/streams/plan", response_model=None)
    async def streams_plan(
        req: AnonymousOrchestrateRequest,
        request: Request,
        format: StreamFormat | None = None,
    ) -> Response | StreamPlanResponse:
        chosen_format = _resolve_stream_format(format, request.headers.get("accept", ""))
        chosen_pipeline = explicit_pipeline or _build_dynamic_pipeline(
            store, req, default_pipeline, llm_transport
        )
        try:
            chosen_pipeline.language_router.route(req)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        if chosen_format == "json":
            return await chosen_pipeline.plan(req)
        return _build_streaming_response(chosen_pipeline, req, chosen_format)


def _handle_resolve_linked_key(
    store: OrchestratorRuntimeStore,
    req: ResolveLinkedKeyRequest,
) -> Response | dict[str, object]:
    rec = store.get_vendor_record(req.llm_vendor_id)
    if rec is None:
        return _json_error(404, "LLM_VENDOR_NOT_FOUND", "关联的大模型供应商不存在")
    region_ok = rec.region == req.expected_region or rec.region == "ALL-Regions"
    if not region_ok:
        return _json_error(
            403,
            "REGION_ISOLATION_MISMATCH",
            "禁止跨区域复用大模型供应商密钥",
        )
    if not rec.api_key.strip():
        return _json_error(422, "LLM_VENDOR_KEY_EMPTY", "关联的大模型供应商尚未配置密钥")
    return {"ok": True, "api_key": rec.api_key, "base_url": rec.base_url}


def _register_vendor_routes(
    service: FastAPI,
    store: OrchestratorRuntimeStore,
    llm_transport: httpx.AsyncBaseTransport | None,
) -> None:
    @service.get("/internal/v2/catalog/llm-vendors")
    async def list_llm_catalog() -> dict[str, object]:
        return {"presets": [p.model_dump() for p in get_llm_vendor_catalog()]}

    @service.get("/internal/v2/vendors/llm")
    async def list_llm_vendors() -> dict[str, object]:
        return {"vendors": [v.model_dump() for v in store.list_vendor_instances()]}

    @service.post("/internal/v2/vendors/llm")
    async def upsert_llm_vendor(req: UpsertLlmVendorRequest) -> dict[str, object]:
        saved = store.upsert_vendor(req)
        return {"vendor": saved.model_dump()}

    @service.delete("/internal/v2/vendors/llm/{vendor_id}", response_model=None)
    async def delete_llm_vendor(vendor_id: str) -> Response | dict[str, object]:
        if not store.delete_vendor(vendor_id):
            return _json_error(404, "LLM_VENDOR_NOT_FOUND", f"Vendor not found: {vendor_id}")
        return {"deleted": True, "vendor_id": vendor_id}

    @service.post("/internal/v2/vendors/llm/probe")
    async def probe_llm_vendor(req: LlmProbeRequest) -> LlmProbeResponse:
        return await _execute_vendor_probe(store, req, llm_transport)

    @service.post("/internal/v2/vendors/llm/models")
    async def discover_llm_vendor_models(
        req: LlmModelDiscoveryRequest,
    ) -> LlmModelDiscoveryResponse:
        return await _execute_vendor_model_discovery(store, req, llm_transport)

    _register_provider_sync_routes(service, store)


def _register_provider_sync_routes(
    service: FastAPI,
    store: OrchestratorRuntimeStore,
) -> None:
    @service.post("/internal/v2/vendors/llm/sync-provider")
    async def sync_provider_llm_credentials(
        req: SyncProviderLlmCredentialsRequest,
    ) -> dict[str, object]:
        updated = store.sync_provider_credentials(
            req.provider_id,
            region=req.region,
            api_key=req.api_key,
        )
        return {"updated": updated, "provider_id": req.provider_id}

    @service.delete("/internal/v2/vendors/llm/by-provider/{provider_id}")
    async def delete_provider_llm_vendors(provider_id: str) -> dict[str, object]:
        deleted = store.delete_vendors_for_provider(provider_id)
        return {"deleted": deleted, "provider_id": provider_id}

    @service.post("/internal/v2/vendors/resolve-linked-key", response_model=None)
    async def resolve_linked_key(req: ResolveLinkedKeyRequest) -> Response | dict[str, object]:
        return _handle_resolve_linked_key(store, req)


def _register_standard_llm_routes(
    service: FastAPI,
    store: OrchestratorRuntimeStore,
    llm_transport: httpx.AsyncBaseTransport | None,
) -> None:
    async def _handle_standard_llm_completion(
        req: StandardLlmCompletionRequest,
    ) -> Response | StandardLlmCompletionResponse:
        vendors = [to_vendor_config(v) for v in store.list_vendor_records()]
        router = MultiVendorLlmRouter(vendors, transport=llm_transport)
        try:
            return await router.route_and_complete(req)
        except LlmRouterUnavailableError as exc:
            return JSONResponse(
                status_code=503,
                content={
                    "error_code": exc.code,
                    "message": exc.message,
                    "attempts": [a.model_dump() for a in exc.attempts],
                },
            )

    @service.post("/internal/v2/llm/completions", response_model=None)
    async def standard_llm_completions_v2(
        req: StandardLlmCompletionRequest,
    ) -> Response | StandardLlmCompletionResponse:
        return await _handle_standard_llm_completion(req)

    @service.post("/v1/llm/completions", response_model=None)
    async def standard_llm_completions_v1(
        req: StandardLlmCompletionRequest,
    ) -> Response | StandardLlmCompletionResponse:
        return await _handle_standard_llm_completion(req)

    @service.get("/internal/v2/llm/route-plan")
    async def get_llm_route_plan(region_code: RegionCode = "Global-Region") -> dict[str, object]:
        vendors = [to_vendor_config(v) for v in store.list_vendor_records()]
        router = MultiVendorLlmRouter(vendors, transport=llm_transport)
        return router.resolve_role_plan(region_code).model_dump()


def _handle_delete_prompt_version(
    store: OrchestratorRuntimeStore,
    target: str,
    version_id: str,
) -> Response | PromptsStoreState:
    if target not in ("director", "translator"):
        return _json_error(
            400,
            "INVALID_PROMPT_TARGET",
            f"Unsupported prompt target: {target}",
        )
    typed_target: Literal["director", "translator"] = (
        "director" if target == "director" else "translator"
    )
    try:
        return store.delete_prompt_version(typed_target, version_id)
    except KeyError as exc:
        return _json_error(404, "PROMPT_VERSION_NOT_FOUND", str(exc))
    except ValueError as exc:
        return _json_error(400, "PROMPT_VERSION_DELETE_FORBIDDEN", str(exc))


def _handle_delete_benchmark_case(
    store: OrchestratorRuntimeStore,
    case_id: str,
) -> Response | dict[str, object]:
    deleted, remaining = store.delete_benchmark_case(case_id)
    if not deleted:
        return _json_error(404, "BENCHMARK_CASE_NOT_FOUND", f"Benchmark not found: {case_id}")
    return {"deleted": True, "case_id": case_id, "total_benchmarks": remaining}


def _handle_delete_session(
    store: OrchestratorRuntimeStore,
    session_id: str,
) -> Response | dict[str, object]:
    if not store.delete_session(session_id):
        return _json_error(404, "SESSION_NOT_FOUND", f"Session not found: {session_id}")
    return {"deleted": True, "session_id": session_id}


def _register_prompt_routes(service: FastAPI, store: OrchestratorRuntimeStore) -> None:
    @service.get("/internal/v2/prompts")
    async def get_prompts() -> PromptsStoreState:
        return store.get_prompts_state()

    @service.post("/internal/v2/prompts", response_model=None)
    async def mutate_prompts(req: PromptMutationRequest) -> Response | PromptsStoreState:
        try:
            return store.mutate_prompt(req)
        except KeyError as exc:
            return _json_error(404, "PROMPT_VERSION_NOT_FOUND", str(exc))
        except ValueError as exc:
            return _json_error(422, "INVALID_PROMPT_MUTATION", str(exc))

    @service.post("/internal/v2/prompts/benchmarks")
    async def save_benchmark(req: BenchmarkCaseInput) -> dict[str, object]:
        saved_case, total_count = store.save_benchmark_case(req)
        return {"benchmark_case": saved_case.model_dump(), "total_benchmarks": total_count}

    @service.delete("/internal/v2/prompts/benchmarks/{case_id}", response_model=None)
    async def delete_benchmark(case_id: str) -> Response | dict[str, object]:
        return _handle_delete_benchmark_case(store, case_id)

    @service.delete("/internal/v2/prompts/{target}/{version_id}", response_model=None)
    async def delete_prompt_version(
        target: str, version_id: str
    ) -> Response | PromptsStoreState:
        return _handle_delete_prompt_version(store, target, version_id)


def _resolve_primary_language_from_units(
    req: DetectLanguageRequest,
    unit_results: list[DetectedUnitLanguageResult],
) -> str:
    for kind in ("POST_BODY", "VIDEO_TRANSCRIPT"):
        combined = " ".join(u.text.strip() for u in req.units if u.unit_kind == kind).strip()
        if any(ch.isalpha() for ch in combined):
            lang, _, _ = detect_text_language_detail(combined)
            if lang != "und":
                return lang
    for item in unit_results:
        if item.detected_lang != "und":
            return item.detected_lang
    return canonicalize_lang_code(req.fallback_lang)


def _register_language_routes(service: FastAPI) -> None:
    @service.post("/internal/v2/language/detect")
    async def detect_languages(req: DetectLanguageRequest) -> DetectLanguageResponse:
        raw_results = [detect_text_language_detail(unit.text) for unit in req.units]
        provisional = [
            DetectedUnitLanguageResult(
                unit_id=unit.unit_id,
                unit_kind=unit.unit_kind,
                detected_lang=lang,
                confidence=confidence,
                detector=detector,
            )
            for unit, (lang, confidence, detector) in zip(req.units, raw_results, strict=True)
        ]
        primary_lang = _resolve_primary_language_from_units(req, provisional)
        refined = refine_batch_comment_languages(
            unit_kinds=[unit.unit_kind for unit in req.units],
            texts=[unit.text for unit in req.units],
            raw_results=raw_results,
            primary_lang=primary_lang,
        )
        results = [
            DetectedUnitLanguageResult(
                unit_id=unit.unit_id,
                unit_kind=unit.unit_kind,
                detected_lang=lang,
                confidence=confidence,
                detector=detector,
            )
            for unit, (lang, confidence, detector) in zip(req.units, refined, strict=True)
        ]
        return DetectLanguageResponse(
            primary_lang=primary_lang,
            unit_languages=tuple(results),
            detector_engine="lingua_local",
        )


def _register_testing_and_session_routes(
    service: FastAPI,
    store: OrchestratorRuntimeStore,
    llm_transport: httpx.AsyncBaseTransport | None,
) -> None:
    @service.post("/internal/v2/testing/clean")
    async def testing_clean(req: CleanTestRequest) -> CleanTestResponse:
        return clean_raw_items(req.raw_items, tau_lineage=req.tau_lineage)

    @service.post("/internal/v2/testing/translate", response_model=None)
    async def testing_translate(
        req: TranslateTestRequest,
    ) -> Response | TranslateTestResponse:
        try:
            return await run_translation_test(store, req, transport=llm_transport)
        except DirectorDomainError as exc:
            return _json_error(exc.status_code, exc.code, exc.message)

    @service.post("/internal/v2/director/sessions")
    async def create_session(req: CreateDirectorSessionRequest) -> dict[str, object]:
        session = store.create_or_reset_session(req)
        return {"session": session.model_dump()}

    @service.get("/internal/v2/director/sessions")
    async def list_sessions() -> dict[str, object]:
        return {"sessions": [s.model_dump() for s in store.list_sessions()]}

    @service.get("/internal/v2/director/sessions/{session_id}", response_model=None)
    async def get_session(session_id: str) -> Response | dict[str, object]:
        session = store.get_session(session_id)
        if session is None:
            return _json_error(404, "SESSION_NOT_FOUND", f"Session not found: {session_id}")
        return {"session": session.model_dump()}

    @service.delete("/internal/v2/director/sessions/{session_id}", response_model=None)
    async def delete_session(session_id: str) -> Response | dict[str, object]:
        return _handle_delete_session(store, session_id)


def _register_cache_routes(service: FastAPI, store: OrchestratorRuntimeStore) -> None:
    @service.get("/internal/v2/cache/policy")
    async def get_cache_policy() -> TextCachePolicyState:
        return store.get_text_cache_policy()

    @service.put("/internal/v2/cache/policy")
    async def update_cache_policy(
        req: UpdateTextCachePolicyRequest,
    ) -> UpdateTextCachePolicyResponse:
        return store.update_text_cache_policy(req)

    @service.get("/internal/v2/posts/{post_id}/associations")
    async def get_post_cache_associations(
        post_id: str,
        target_lang: str = "zh-CN",
    ) -> PostCacheAssociationsResponse:
        return store.get_post_cache_associations(post_id, target_lang)


def _register_director_script_routes(
    service: FastAPI,
    store: OrchestratorRuntimeStore,
    llm_transport: httpx.AsyncBaseTransport | None,
) -> None:
    @service.post("/internal/v2/director/sessions/{session_id}/batches", response_model=None)
    async def append_batch(
        session_id: str,
        req: AppendDirectorBatchRequest,
    ) -> Response | dict[str, object]:
        if not req.raw_items and not req.units:
            return _json_error(422, "EMPTY_BATCH_ITEMS", "请至少提供一条待追加的评论数据")
        try:
            updated, added_count, dedup_count = store.append_session_batch(session_id, req)
        except KeyError as exc:
            return _json_error(404, "SESSION_NOT_FOUND", str(exc))
        return {
            "session": updated.model_dump(),
            "added_count": added_count,
            "deduplicated_count": dedup_count,
            "total_units": updated.total_units,
        }

    @service.post(
        "/internal/v2/director/sessions/{session_id}/generate-script",
        response_model=None,
    )
    async def generate_script_endpoint(
        session_id: str,
        req: GenerateScriptRequest,
    ) -> Response | GeneratedScriptResponse:
        try:
            return await generate_reading_script(
                store, session_id, req, transport=llm_transport
            )
        except DirectorDomainError as exc:
            return _json_error(exc.status_code, exc.code, exc.message)

    @service.post("/internal/v2/director/evolve-prompt", response_model=None)
    async def evolve_prompt_endpoint(
        req: EvolvePromptRequest,
    ) -> Response | EvolvePromptResponse:
        try:
            return await evolve_director_prompt(store, req, transport=llm_transport)
        except DirectorDomainError as exc:
            return _json_error(exc.status_code, exc.code, exc.message)


def create_app(
    pipeline: OrchestrationPipeline | None = None,
    *,
    data_dir: Path | None = None,
    legacy_secrets_path: Path | None = None,
    llm_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    """Create FastAPI service hosting internal anonymous orchestration and workbench endpoints."""
    service = FastAPI(title="PCR AI Security & Orchestration Engine", version="2.6.0")
    resolved_dir, resolved_legacy = _resolve_store_paths(data_dir, legacy_secrets_path)
    store = OrchestratorRuntimeStore(
        data_dir=resolved_dir,
        legacy_secrets_path=resolved_legacy,
    )
    default_pipeline = pipeline or OrchestrationPipeline()

    _register_core_routes(service, store, pipeline, default_pipeline, llm_transport)
    _register_vendor_routes(service, store, llm_transport)
    _register_standard_llm_routes(service, store, llm_transport)
    _register_prompt_routes(service, store)
    _register_language_routes(service)
    _register_testing_and_session_routes(service, store, llm_transport)
    _register_cache_routes(service, store)
    _register_director_script_routes(service, store, llm_transport)
    return service


app = create_app()
