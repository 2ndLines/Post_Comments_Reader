from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from starlette.responses import JSONResponse, PlainTextResponse, Response

from pcr_bff.account_posts import register_account_post_routes
from pcr_bff.account_routes import register_account_routes
from pcr_bff.cors import LocalCors
from pcr_bff.legacy_transport import forward_to_legacy
from pcr_bff.public_audio import register_public_audio_route
from pcr_bff.public_routes import register_public_routes
from pcr_bff.security import GatewayError, SecurityGate
from pcr_bff.settings import REGIONS, RuntimeSettings

_FORWARDED_METHODS = ["DELETE", "GET", "HEAD", "PATCH", "POST", "PUT"]


def create_app(
    settings: RuntimeSettings | None = None,
    *,
    legacy_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    config = settings or RuntimeSettings.from_env()
    upstream = httpx.URL(config.legacy_upstream_url) if config.legacy_upstream_url else None
    legacy_client: httpx.AsyncClient | None = None

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        nonlocal legacy_client
        async with httpx.AsyncClient(
            transport=legacy_transport,
            trust_env=False,
            timeout=httpx.Timeout(30.0, connect=3.0, read=None),
        ) as client:
            legacy_client = client
            yield
        legacy_client = None

    app = FastAPI(
        title="PCR Regional BFF",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        redirect_slashes=False,
        lifespan=lifespan,
    )
    app.add_middleware(LocalCors)

    @app.exception_handler(GatewayError)
    async def gateway_error(_request: Request, error: GatewayError) -> JSONResponse:
        return JSONResponse(
            {"error_code": error.error_code, "message": error.message, "trace_id": error.trace_id},
            status_code=error.status,
        )

    @app.api_route("/healthz", methods=["GET", "HEAD"])
    async def healthz() -> dict[str, str | bool]:
        return {
            "status": "ok",
            "region": config.deploy_region,
            "dynamic_region_routing": config.dynamic_region_routing,
        }

    security = SecurityGate(
        deploy_region=config.deploy_region,
        dynamic_region_routing=config.dynamic_region_routing,
        auth_secrets=config.auth_secrets,
        hmac_secrets=config.hmac_secrets,
    )
    regions = REGIONS if config.dynamic_region_routing else (config.deploy_region,)
    keys = config.auth_secrets or {}
    shared_data_dir = config.data_dir is not None
    native_reads = upstream is None or (shared_data_dir and all(keys.get(r) for r in regions))
    if native_reads:
        register_public_routes(app, config, security)
        register_account_post_routes(app, config, security)
    if upstream is None or shared_data_dir:
        register_public_audio_route(app, config)
    if upstream is None:
        register_account_routes(app, config, security)

    @app.api_route("/{path:path}", methods=_FORWARDED_METHODS)
    async def compatibility_route(request: Request) -> Response:
        if upstream is None or legacy_client is None:
            return PlainTextResponse("404 Not Found", status_code=404)
        return await forward_to_legacy(request, client=legacy_client, origin=upstream)

    return app
