from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress

import httpx
from fastapi import FastAPI, Request
from starlette.responses import JSONResponse, PlainTextResponse, Response

from pcr_bff.account_posts import register_account_post_routes
from pcr_bff.account_routes import register_account_routes
from pcr_bff.cors import LocalCors
from pcr_bff.legacy_transport import forward_to_legacy
from pcr_bff.native_audio import NativeAudioCache
from pcr_bff.native_audio_archive import PublicAudioArchiver
from pcr_bff.native_auth import register_native_auth
from pcr_bff.native_billing import register_native_billing
from pcr_bff.native_erasure import register_erasure_route
from pcr_bff.native_macos_tts import MacOsSayTtsProvider
from pcr_bff.native_oidc import OidcVerifier, register_oidc_routes
from pcr_bff.native_ops import register_ops_proxy
from pcr_bff.native_ops_config import register_ops_config
from pcr_bff.native_ops_reports import register_ops_reports
from pcr_bff.native_plan import HttpOrchestrator
from pcr_bff.native_stream import NativeStreamService, ProviderResolver, StreamParams
from pcr_bff.native_stream_routes import register_stream_routes
from pcr_bff.native_tts import DeterministicWavTtsProvider, TtsProvider, TtsUnavailableError
from pcr_bff.native_tts_cloud import ConfiguredCloudTts
from pcr_bff.native_verification import register_verification_routes
from pcr_bff.native_verification_ops import register_verification_ops
from pcr_bff.native_x_auth import register_x_auth_route
from pcr_bff.public_audio import register_public_audio_route
from pcr_bff.public_routes import register_public_routes
from pcr_bff.quota import QuotaLedger
from pcr_bff.security import GatewayError, Principal, SecurityGate
from pcr_bff.settings import REGIONS, RuntimeSettings

_FORWARDED_METHODS = ["DELETE", "GET", "HEAD", "PATCH", "POST", "PUT"]


async def _purge_streams(service: NativeStreamService) -> None:
    while True:
        await asyncio.sleep(10)
        service.purge_expired()


def _cloud_tts(config: RuntimeSettings, client: httpx.AsyncClient) -> ConfiguredCloudTts | None:
    if config.require_cloud_tts and config.data_dir is not None:
        return ConfiguredCloudTts(config.data_dir, client, orchestrator_url=config.orchestrator_url)
    return None


def _local_tts(config: RuntimeSettings) -> TtsProvider:
    if config.use_macos_tts:
        return MacOsSayTtsProvider(enabled=True)
    return DeterministicWavTtsProvider()


def _tts_namespace(config: RuntimeSettings) -> str:
    if config.require_cloud_tts:
        return "cloud"
    return "macos" if config.use_macos_tts else "preview"


def _build_streams(config: RuntimeSettings, provider: ProviderResolver) -> NativeStreamService:
    cache = NativeAudioCache(config.data_dir)
    params = StreamParams.defaults()
    archive = None
    if config.data_dir is not None and (config.archive_public_audio or config.require_cloud_tts):
        archive = PublicAudioArchiver(cache, params.target_loudness_lufs, params.max_true_peak_dbtp)
    return NativeStreamService(
        QuotaLedger(config.data_dir),
        cache,
        provider,
        params,
        cache_namespace=_tts_namespace(config),
        archiver=archive,
    )


def _register_runtime_routes(
    app: FastAPI, config: RuntimeSettings, streams: NativeStreamService | None
) -> None:
    security = SecurityGate(
        config.deploy_region,
        config.dynamic_region_routing,
        config.auth_secrets,
        config.hmac_secrets,
    )
    regions = REGIONS if config.dynamic_region_routing else (config.deploy_region,)
    keys = config.auth_secrets or {}
    shared_data_dir = config.data_dir is not None
    if streams is not None or (shared_data_dir and all(keys.get(r) for r in regions)):
        register_public_routes(app, config, security)
        register_account_post_routes(app, config, security)
    if streams is not None:
        ledger = streams.ledger
        register_public_audio_route(app, config, streams.cache.get_public)
        register_account_routes(app, config, security, ledger)
        account_store = register_native_auth(app, config, security, ledger)
        register_oidc_routes(app, account_store)
        register_x_auth_route(app, account_store)
        register_verification_routes(app, account_store)
        billing_store = register_native_billing(app, config, security, account_store)
        register_stream_routes(app, config, security, streams)
        register_erasure_route(
            app,
            config,
            security,
            ledger,
            streams.erase_account,
            account_store=account_store,
            erase_billing=billing_store.erase_for_account_scope,
        )
        if config.enable_ops_routes and not config.production_mode:
            _register_native_ops(app, config, streams.cache)
    elif shared_data_dir:
        register_public_audio_route(app, config)


def _register_native_ops(app: FastAPI, config: RuntimeSettings, cache: NativeAudioCache) -> None:
    register_ops_proxy(app, config.orchestrator_url)
    register_ops_config(app, config.data_dir, cache)
    if config.data_dir is not None:
        register_ops_reports(app, config.data_dir)
        register_verification_ops(app, config.data_dir)


def create_app(
    settings: RuntimeSettings | None = None,
    *,
    legacy_transport: httpx.AsyncBaseTransport | None = None,
    orchestrator_transport: httpx.AsyncBaseTransport | None = None,
    tts_provider: TtsProvider | None = None,
) -> FastAPI:
    config = settings or RuntimeSettings.from_env()
    upstream = httpx.URL(config.legacy_upstream_url) if config.legacy_upstream_url else None
    legacy_client: httpx.AsyncClient | None = None
    cloud_tts: ConfiguredCloudTts | None = None
    local_tts = tts_provider or _local_tts(config)

    async def resolve_tts(principal: Principal, target_lang: str) -> TtsProvider:
        if not config.require_cloud_tts:
            return local_tts
        if cloud_tts is None:
            raise TtsUnavailableError("Cloud TTS is not configured")
        return await cloud_tts.resolve(
            region_code=principal.home_region,
            target_lang=target_lang,
            subscription_tier=principal.subscription_tier,
        )

    streams = _build_streams(config, resolve_tts) if upstream is None else None

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        nonlocal legacy_client, cloud_tts
        async with httpx.AsyncClient(
            transport=legacy_transport,
            trust_env=False,
            timeout=httpx.Timeout(30.0, connect=3.0, read=None),
        ) as client:
            legacy_client = client
            if streams is None:
                yield
            else:
                async with (
                    httpx.AsyncClient(
                        transport=orchestrator_transport,
                        trust_env=False,
                        timeout=httpx.Timeout(30.0, connect=3.0),
                    ) as planner_client,
                    httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(5.0)) as vendor_client,
                ):
                    application.state.orchestrator = HttpOrchestrator(
                        planner_client, config.orchestrator_url
                    )
                    application.state.orchestrator_client = planner_client
                    application.state.oidc_verifier = OidcVerifier(vendor_client)
                    application.state.vendor_client = vendor_client
                    cloud_tts = _cloud_tts(config, vendor_client)
                    cleanup = asyncio.create_task(_purge_streams(streams))
                    try:
                        yield
                    finally:
                        cleanup.cancel()
                        with suppress(asyncio.CancelledError):
                            await cleanup
                        await streams.close()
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

    _register_runtime_routes(app, config, streams)

    @app.api_route("/{path:path}", methods=_FORWARDED_METHODS)
    async def compatibility_route(request: Request) -> Response:
        if upstream is None or legacy_client is None or _closed_ops(config, request.url.path):
            return PlainTextResponse("404 Not Found", status_code=404)
        return await forward_to_legacy(request, client=legacy_client, origin=upstream)

    return app


def _closed_ops(config: RuntimeSettings, path: str) -> bool:
    return config.production_mode and (path == "/v2/ops" or path.startswith("/v2/ops/"))
