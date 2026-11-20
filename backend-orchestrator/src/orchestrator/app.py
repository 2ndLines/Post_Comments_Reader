from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response, StreamingResponse

from orchestrator.contracts import AnonymousOrchestrateRequest, StreamPlanResponse
from orchestrator.pipeline import OrchestrationPipeline

StreamFormat = Literal["json", "ndjson", "sse"]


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


def create_app(pipeline: OrchestrationPipeline | None = None) -> FastAPI:
    """Create FastAPI service hosting internal anonymous orchestration endpoints."""
    service = FastAPI(title="PCR AI Security & Orchestration Engine", version="2.6.0")
    active_pipeline = pipeline or OrchestrationPipeline()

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
        try:
            active_pipeline.language_router.route(req)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        if chosen_format == "json":
            return await active_pipeline.plan(req)
        return _build_streaming_response(active_pipeline, req, chosen_format)

    return service


app = create_app()
