import json
from collections.abc import AsyncGenerator, Mapping
from contextlib import aclosing
from typing import cast

from fastapi import FastAPI, Request
from pydantic import ValidationError
from starlette.responses import Response, StreamingResponse
from starlette.types import Send

from pcr_bff.native_audio import PrivateAudioForbidden, PrivateAudioGone
from pcr_bff.native_plan import HttpOrchestrator, OrchestrateRequest
from pcr_bff.native_stream import NativeStreamService, read_public_domains
from pcr_bff.native_stream_events import StreamEvent, sse_frame
from pcr_bff.public_audio import sniff_mime_type
from pcr_bff.security import GatewayError, Principal, SecurityGate, extract_sanitized_trace_id
from pcr_bff.settings import RuntimeSettings

_STREAM_PATH = "/v2/streams/orchestrate"


async def _validated(
    request: Request, security: SecurityGate, trace_id: str
) -> tuple[Principal, OrchestrateRequest]:
    raw = await request.body()
    principal = security.verify_signed("POST", _STREAM_PATH, request.headers, raw)
    try:
        json.loads(raw)
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise GatewayError(
            400, "INVALID_CONTRACT_PAYLOAD", "Request body is not valid JSON.", trace_id
        ) from exc
    try:
        payload = OrchestrateRequest.model_validate_json(raw)
    except ValidationError as exc:
        raise GatewayError(
            400,
            "INVALID_CONTRACT_PAYLOAD",
            "Request payload failed strict contract validation.",
            trace_id,
        ) from exc
    if payload.director_prefs.density_tier == "DEEP" and principal.subscription_tier != "PRO":
        raise GatewayError(
            403, "TIER_UPGRADE_REQUIRED", "DEEP density requires PRO subscription.", trace_id
        )
    return principal, payload


async def _frames(events: AsyncGenerator[StreamEvent]) -> AsyncGenerator[bytes]:
    async with aclosing(events):
        async for event in events:
            yield sse_frame(event)


class _SseResponse(StreamingResponse):
    def __init__(self, events: AsyncGenerator[StreamEvent]) -> None:
        self._frames = _frames(events)
        super().__init__(
            self._frames,
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    async def stream_response(self, send: Send) -> None:
        async with aclosing(self._frames):
            await super().stream_response(send)


async def _static_events(events: list[StreamEvent]) -> AsyncGenerator[StreamEvent]:
    for event in events:
        yield event


async def _orchestrate(
    request: Request,
    service: NativeStreamService,
    security: SecurityGate,
    settings: RuntimeSettings,
) -> StreamingResponse:
    trace = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
    principal, payload = await _validated(request, security, trace)
    cursor = payload.resume_cursor
    if cursor and cursor.ephemeral_task_id:
        session = service.access_session(cursor.ephemeral_task_id, principal, trace)
        if session is None:
            raise GatewayError(
                410, "RESUME_SESSION_EXPIRED", "Resume session has expired or been erased.", trace
            )
        return _SseResponse(service.events(session, cursor.last_ack_utterance_seq))
    domain = service.resolve_domain(payload, read_public_domains(settings.data_dir))
    relisten = service.relisten(principal, payload, domain)
    if relisten is not None:
        return _SseResponse(_static_events(relisten))
    orchestrator = cast(HttpOrchestrator, request.app.state.orchestrator)
    session = await service.open_session(
        orchestrator, principal, payload, settings.edge_origin_url.rstrip("/"), domain, trace
    )
    return _SseResponse(service.events(session, None))


def _private_audio(
    request: Request,
    task_id: str,
    utterance_id: str,
    service: NativeStreamService,
    security: SecurityGate,
) -> Response:
    trace = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
    principal = security.authorize_bearer(request.headers)
    try:
        chunk = service.cache.get_private(
            task_id,
            utterance_id,
            principal.account_scope_hash,
            request.query_params.get("exp", ""),
            request.query_params.get("sig", ""),
        )
    except PrivateAudioForbidden as exc:
        raise GatewayError(
            403,
            "PRIVATE_CACHE_FORBIDDEN",
            "Cross-account access to private audio slice is prohibited.",
            trace,
        ) from exc
    except PrivateAudioGone as exc:
        raise GatewayError(
            404, "PRIVATE_SLICE_GONE", "Private audio slice has expired or been shredded.", trace
        ) from exc
    return Response(
        chunk.audio_bytes,
        media_type=sniff_mime_type(chunk.audio_bytes),
        headers={
            "X-Cache-Domain": "PRIVATE",
            "X-Audio-SHA256": chunk.audio_sha256,
        },
    )


def register_stream_routes(
    app: FastAPI, settings: RuntimeSettings, security: SecurityGate, service: NativeStreamService
) -> None:
    @app.post(_STREAM_PATH)
    async def orchestrate(request: Request) -> StreamingResponse:
        return await _orchestrate(request, service, security, settings)

    @app.api_route("/v2/streams/audio/private/{task_id}/{utterance_id}", methods=["GET", "HEAD"])
    def private_audio(request: Request, task_id: str, utterance_id: str) -> Response:
        return _private_audio(request, task_id, utterance_id, service, security)

    @app.post("/v2/streams/{task_id}/complete")
    async def complete_stream(request: Request, task_id: str) -> Mapping[str, object]:
        trace = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
        principal = security.verify_signed(
            "POST", f"/v2/streams/{task_id}/complete", request.headers, await request.body()
        )
        return {"completed": True, "shredded_slices": service.complete(task_id, principal, trace)}
