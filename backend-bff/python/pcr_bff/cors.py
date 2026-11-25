from urllib.parse import urlsplit

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
_ALLOWED_HEADERS = (
    "Content-Type, Authorization, X-Trace-ID, X-Region-Code, X-Timestamp, X-Nonce, "
    "X-Device-Attest, X-Payload-HMAC"
)


def _is_local_origin(origin: str) -> bool:
    try:
        url = urlsplit(origin)
        _ = url.port
    except ValueError:
        return False
    return url.scheme in {"chrome-extension", "edge-extension"} or (
        url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1"}
    )


class LocalCors:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        origin = Headers(scope=scope).get("origin")
        allowed = origin is not None and _is_local_origin(origin)

        async def send_with_cors(message: Message) -> None:
            if message["type"] == "http.response.start" and allowed and origin is not None:
                response_headers = MutableHeaders(scope=message)
                response_headers["Access-Control-Allow-Origin"] = origin
                response_headers["Access-Control-Allow-Methods"] = _ALLOWED_METHODS
                response_headers["Access-Control-Allow-Headers"] = _ALLOWED_HEADERS
                response_headers["Access-Control-Expose-Headers"] = "X-Audio-SHA256, X-Cache-Domain"
            await send(message)

        if scope["method"] == "OPTIONS":
            await Response(status_code=204)(scope, receive, send_with_cors)
            return
        await self.app(scope, receive, send_with_cors)
