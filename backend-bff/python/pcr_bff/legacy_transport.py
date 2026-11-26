from __future__ import annotations

from collections.abc import AsyncIterator, Iterable

import httpx
from fastapi import Request
from starlette.background import BackgroundTask
from starlette.responses import JSONResponse, Response, StreamingResponse

_HOP_HEADERS = frozenset(
    {
        b"connection",
        b"keep-alive",
        b"proxy-authenticate",
        b"proxy-authorization",
        b"proxy-connection",
        b"te",
        b"trailer",
        b"transfer-encoding",
        b"upgrade",
    }
)


def _end_to_end_headers(headers: Iterable[tuple[bytes, bytes]]) -> list[tuple[bytes, bytes]]:
    rows = [(key.lower(), value) for key, value in headers]
    nominated = {
        item.strip().lower()
        for key, value in rows
        if key == b"connection"
        for item in value.split(b",")
    }
    return [(key, value) for key, value in rows if key not in _HOP_HEADERS | nominated]


async def stream_upstream_body(
    response: httpx.Response, *, decode_content: bool = False
) -> AsyncIterator[bytes]:
    try:
        if response.is_stream_consumed:
            yield response.content
        else:
            content = response.aiter_bytes() if decode_content else response.aiter_raw()
            async for chunk in content:
                yield chunk
    finally:
        await response.aclose()


async def forward_to_legacy(
    request: Request,
    *,
    client: httpx.AsyncClient,
    origin: httpx.URL,
) -> Response:
    raw_path = request.scope.get("raw_path") or request.url.path.encode("utf-8")
    query = request.scope["query_string"]
    target = origin.copy_with(raw_path=raw_path + (b"?" + query if query else b""))
    headers = _end_to_end_headers(request.headers.raw)
    if request.method in ("GET", "HEAD"):
        headers = [(key, value) for key, value in headers if key != b"content-length"]
    outbound = client.build_request(
        request.method,
        target,
        headers=headers,
        content=None if request.method in ("GET", "HEAD") else request.stream(),
    )
    try:
        upstream = await client.send(outbound, stream=True)
    except httpx.RequestError:
        return JSONResponse(
            {
                "error_code": "INTERNAL_GATEWAY_ERROR",
                "message": "Unexpected gateway transport error.",
                "trace_id": "trc_gateway_err",
            },
            status_code=502,
        )

    response = StreamingResponse(
        stream_upstream_body(upstream),
        status_code=upstream.status_code,
        background=BackgroundTask(upstream.aclose),
    )
    response.raw_headers = _end_to_end_headers(upstream.headers.raw)
    return response
