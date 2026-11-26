import re
from secrets import token_hex
from typing import cast

import httpx
from fastapi import FastAPI, Request
from starlette.background import BackgroundTask
from starlette.responses import Response, StreamingResponse

from pcr_bff.legacy_transport import stream_upstream_body
from pcr_bff.security import GatewayError, extract_sanitized_trace_id

_ID = r"[a-zA-Z0-9_~.-]{1,128}"
_EXPOSED = tuple(
    (frozenset(methods.split()), re.compile(path))
    for methods, path in (
        ("GET HEAD", "healthz"),
        ("GET HEAD", "catalog/llm-vendors|llm/route-plan"),
        ("GET HEAD POST", "vendors/llm|prompts|director/sessions"),
        ("POST", "vendors/llm/(probe|models|sync-provider)|language/detect|llm/completions"),
        ("DELETE", rf"vendors/llm/(?:by-provider/)?{_ID}"),
        ("GET HEAD PUT", "cache/policy"),
        ("POST", "testing/(clean|translate)|prompts/benchmarks|director/evolve-prompt"),
        ("GET HEAD", rf"posts/{_ID}/associations"),
        ("GET HEAD DELETE", rf"director/sessions/{_ID}"),
        ("POST", rf"director/sessions/{_ID}/(batches|generate-script)"),
        ("DELETE", rf"prompts/(director|translator|benchmarks)/{_ID}"),
        ("POST", "plan-preview|streams/plan"),
    )
)


def _target_path(path: str, method: str, trace_id: str) -> str:
    suffix = path.strip("/")
    if ".." in suffix or not any(
        method in methods and pattern.fullmatch(suffix) for methods, pattern in _EXPOSED
    ):
        raise GatewayError(
            403,
            "FORBIDDEN_PROXY_PATH",
            "Access to this internal Orchestrator path is forbidden.",
            trace_id,
        )
    if suffix == "healthz":
        return "/healthz"
    return f"/internal/v2/{suffix}"


async def _proxy(request: Request, endpoint: httpx.URL, path: str) -> Response:
    trace_id = extract_sanitized_trace_id(request.headers.get("X-Trace-ID"))
    if trace_id == "invalid_trace_id":
        trace_id = f"trc_{token_hex(8)}"
    target = endpoint.copy_with(
        path=_target_path(path, request.method, trace_id), query=request.scope["query_string"]
    )
    headers = {"Accept": request.headers.get("Accept", "application/json"), "X-Trace-ID": trace_id}
    content_type = request.headers.get("Content-Type")
    if content_type is not None:
        headers["Content-Type"] = content_type
    client = cast(httpx.AsyncClient, request.app.state.orchestrator_client)
    outbound = client.build_request(
        request.method,
        target,
        headers=headers,
        content=None if request.method in {"GET", "HEAD"} else request.stream(),
    )
    try:
        upstream = await client.send(outbound, stream=True, follow_redirects=False)
    except httpx.RequestError as exc:
        raise GatewayError(
            503, "ORCHESTRATOR_UNAVAILABLE", "Backend AI Orchestrator is unreachable.", trace_id
        ) from exc
    response_type = upstream.headers.get("Content-Type")
    return StreamingResponse(
        stream_upstream_body(upstream, decode_content=True),
        status_code=upstream.status_code,
        headers={"Content-Type": response_type} if response_type else None,
        background=BackgroundTask(upstream.aclose),
    )


def register_ops_proxy(app: FastAPI, orchestrator_url: str) -> None:
    endpoint = httpx.URL(orchestrator_url)

    @app.api_route(
        "/v2/ops/orchestrator/{path:path}",
        methods=["DELETE", "GET", "HEAD", "PATCH", "POST", "PUT"],
    )
    async def proxy(request: Request, path: str) -> Response:
        return await _proxy(request, endpoint, path)
