import { type Context, Hono } from "hono";
import {
  DEFAULT_REGION_AUTH_SECRETS,
  DEFAULT_REGION_HMAC_SECRETS,
  InMemoryDualDomainAudioCache,
  InMemoryObservabilitySink,
  InMemoryQuotaLedger,
  InMemoryReplayNonceStore,
  InMemoryResumeSessionStore,
  LocalAnonymousOrchestratorAdapter,
  LocalAuthTokenAdapter,
  LocalDeviceAttestAdapter,
  MockTtsProvider,
  WebCryptoPayloadHmacAdapter,
} from "./adapters/local";
import type { BffError, OrchestrateRequest, RegionCode } from "./domain/contracts";
import {
  type RuntimeParams,
  type RuntimeParamsOverrides,
  mergeRuntimeParams,
} from "./domain/runtime-params";
import { GdprErasureService } from "./pipeline/gdpr-erasure";
import { HedgedTtsGateway } from "./pipeline/hedged-tts";
import {
  extractSanitizedTraceId,
  verifyOrchestrateGatewayRequest,
  verifySignedGatewayRequest,
} from "./pipeline/security-gate";
import { StreamOrchestrationService } from "./pipeline/stream-session";
import type { AnonymousOrchestratorPort, TtsProviderPort } from "./ports";

export interface BffAppConfig {
  readonly deployRegion?: RegionCode;
  readonly edgeOriginUrl?: string;
  readonly publicWhitelistDomains?: ReadonlySet<string>;
  readonly runtimeParamsOverrides?: RuntimeParamsOverrides;
  readonly authSecrets?: Record<RegionCode, string>;
  readonly hmacSecrets?: Record<RegionCode, string>;
  readonly nowEpochMs?: () => number;
  readonly orchestrator?: AnonymousOrchestratorPort;
  readonly primaryTtsProvider?: TtsProviderPort;
  readonly secondaryTtsProvider?: TtsProviderPort;
  readonly ttsFixedLatencyMs?: number;
  readonly ttsFixedDurationMs?: number;
  readonly onOrchestratorCalled?: (params: {
    readonly ephemeralTaskId: string;
    readonly regionCode: RegionCode;
    readonly request: OrchestrateRequest;
  }) => void;
  readonly onTtsCalled?: (params: {
    readonly ephemeralTaskId: string;
    readonly text: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
  }) => void;
}

export interface BffRuntime {
  readonly app: Hono;
  readonly runtimeParams: RuntimeParams;
  readonly observability: InMemoryObservabilitySink;
  readonly ports: {
    readonly quotaLedger: InMemoryQuotaLedger;
    readonly audioCache: InMemoryDualDomainAudioCache;
    readonly resumeSessions: InMemoryResumeSessionStore;
    readonly replayNonces: InMemoryReplayNonceStore;
  };
  readonly flushBackgroundTasks: () => Promise<void>;
}

const DEFAULT_PUBLIC_DOMAINS = new Set([
  "www.reddit.com",
  "news.ycombinator.com",
  "public.samples.internal",
]);

function normalizeHeadersMap(rawHeaders: Headers): Map<string, string | undefined> {
  const map = new Map<string, string | undefined>();
  rawHeaders.forEach((value, key) => {
    map.set(key.toLowerCase(), value);
  });
  return map;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function sendBffError(c: Context, err: BffError): Response {
  return c.json(
    {
      error_code: err.error_code,
      message: err.message,
      trace_id: err.trace_id,
    },
    err.status,
  );
}

function resolveOptions(input?: RegionCode | BffAppConfig): BffAppConfig {
  if (!input) {
    return {};
  }
  if (typeof input === "string") {
    return { deployRegion: input };
  }
  return input;
}

function resolveEdgeOriginUrl(config: BffAppConfig, deployRegion: RegionCode): string {
  if (config.edgeOriginUrl) {
    return config.edgeOriginUrl;
  }
  return deployRegion === "CN-Region"
    ? "https://cn-edge.reader.internal"
    : "https://global-edge.reader.internal";
}

function buildDefaultTtsProvider(roleName: string, config: BffAppConfig): TtsProviderPort {
  return new MockTtsProvider({
    name: roleName,
    ...(config.ttsFixedLatencyMs !== undefined ? { latencyMs: config.ttsFixedLatencyMs } : {}),
    ...(config.ttsFixedDurationMs !== undefined
      ? { fixedDurationMs: config.ttsFixedDurationMs }
      : {}),
    ...(config.onTtsCalled ? { onCalled: config.onTtsCalled } : {}),
  });
}

async function handlePrivateAudioSlice(
  c: Context,
  deps: {
    readonly deployRegion: RegionCode;
    readonly authTokenPort: LocalAuthTokenAdapter;
    readonly audioCache: InMemoryDualDomainAudioCache;
    readonly nowEpochMs: () => number;
  },
): Promise<Response> {
  const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
  const authRes = await deps.authTokenPort.verifyBearerToken(
    c.req.header("Authorization"),
    deps.deployRegion,
    traceId,
    deps.nowEpochMs(),
  );
  if (!authRes.ok) {
    return sendBffError(c, authRes.error);
  }

  const expRaw = Number.parseInt(c.req.query("exp") ?? "0", 10);
  const sliceRes = await deps.audioCache.getPrivateEphemeralSlice({
    ephemeralTaskId: c.req.param("ephemeralTaskId") ?? "",
    utteranceId: c.req.param("utteranceId") ?? "",
    requesterScopeHash: authRes.value.accountScopeHash,
    signatureHex: c.req.query("sig") ?? "",
    expiresAtEpochSec: Number.isFinite(expRaw) ? expRaw : 0,
    nowEpochMs: deps.nowEpochMs(),
  });

  if (!sliceRes.ok) {
    const isForbidden = sliceRes.error === "PRIVATE_CACHE_FORBIDDEN";
    return c.json(
      {
        error_code: sliceRes.error,
        message: isForbidden
          ? "Cross-account access to private audio slice is prohibited."
          : "Private audio slice has expired or been shredded.",
        trace_id: traceId,
      },
      isForbidden ? 403 : 404,
    );
  }

  return new Response(toArrayBuffer(sliceRes.value.audioBytes), {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Cache-Domain": "PRIVATE",
      "X-Audio-SHA256": sliceRes.value.audioSha256,
    },
  });
}

export function createBffRuntime(configInput?: RegionCode | BffAppConfig): BffRuntime {
  const config = resolveOptions(configInput);
  const deployRegion: RegionCode = config.deployRegion ?? "Global-Region";
  const edgeOriginUrl = resolveEdgeOriginUrl(config, deployRegion);
  const runtimeParams = mergeRuntimeParams(config.runtimeParamsOverrides);
  const nowEpochMs = config.nowEpochMs ?? (() => Date.now());

  const observability = new InMemoryObservabilitySink();
  const authTokenPort = new LocalAuthTokenAdapter(
    config.authSecrets ?? DEFAULT_REGION_AUTH_SECRETS,
  );
  const deviceAttestPort = new LocalDeviceAttestAdapter();
  const payloadHmacPort = new WebCryptoPayloadHmacAdapter(
    nowEpochMs,
    300,
    config.hmacSecrets ?? DEFAULT_REGION_HMAC_SECRETS,
  );
  const replayNonces = new InMemoryReplayNonceStore();
  const quotaLedger = new InMemoryQuotaLedger(runtimeParams, nowEpochMs);
  const audioCache = new InMemoryDualDomainAudioCache(observability);
  const resumeSessions = new InMemoryResumeSessionStore();

  const orchestrator =
    config.orchestrator ??
    new LocalAnonymousOrchestratorAdapter({
      runtimeParams,
      ...(config.onOrchestratorCalled ? { onCalled: config.onOrchestratorCalled } : {}),
    });

  const primaryTts =
    config.primaryTtsProvider ?? buildDefaultTtsProvider(`${deployRegion}-primary-tts`, config);
  const secondaryTts =
    config.secondaryTtsProvider ?? buildDefaultTtsProvider(`${deployRegion}-secondary-tts`, config);

  const hedgedTtsGateway = new HedgedTtsGateway(
    primaryTts,
    secondaryTts,
    {
      t_hedge_ms: runtimeParams.synthesis.t_hedge_ms,
      t_tts_timeout_ms: runtimeParams.synthesis.t_tts_timeout_ms,
      failureThreshold: 3,
      cooldownMs: 30_000,
    },
    observability,
    nowEpochMs,
  );

  const pendingBackgroundTasks = new Set<Promise<void>>();
  const trackBackgroundTask = (task: Promise<void>) => {
    const tracked = task.finally(() => {
      pendingBackgroundTasks.delete(tracked);
    });
    pendingBackgroundTasks.add(tracked);
  };

  const securityDeps = {
    deployRegion,
    authTokenPort,
    deviceAttestPort,
    payloadHmacPort,
    replayNoncePort: replayNonces,
    nonceWindowSec: 300,
    nowEpochMs,
  };

  const streamService = new StreamOrchestrationService({
    deployRegion,
    edgeOriginUrl,
    publicWhitelistDomains: config.publicWhitelistDomains ?? DEFAULT_PUBLIC_DOMAINS,
    runtimeParams,
    quotaLedger,
    orchestrator,
    hedgedTtsGateway,
    audioCache,
    resumeSessions,
    observability,
    nowEpochMs,
    trackBackgroundTask,
  });

  const erasureService = new GdprErasureService(
    quotaLedger,
    resumeSessions,
    audioCache,
    observability,
    nowEpochMs,
  );

  const app = new Hono();

  app.get("/healthz", (c) => c.json({ status: "ok", region: deployRegion }));

  app.get("/v2/onboarding/samples", (c) =>
    c.json({
      samples: [
        {
          post_id: "sample_bifl_espresso_01",
          title: "商用半自动咖啡机七年维护实测复盘",
          manifest_url: `${edgeOriginUrl}/pub-samples/espresso_v26.json`,
        },
      ],
    }),
  );

  app.post("/v2/streams/orchestrate", async (c) => {
    const rawBodyText = await c.req.text();
    const headers = normalizeHeadersMap(c.req.raw.headers);
    const verified = await verifyOrchestrateGatewayRequest(securityDeps, {
      headers,
      rawBodyText,
    });
    if (!verified.ok) {
      return sendBffError(c, verified.error);
    }

    const streamOutcome = await streamService.handleOrchestrate(
      verified.value.context,
      verified.value.request,
    );
    if (!streamOutcome.ok) {
      return sendBffError(c, streamOutcome.error);
    }
    return streamOutcome.value;
  });

  app.post("/v2/streams/:ephemeralTaskId/complete", async (c) => {
    const rawBodyText = await c.req.text();
    const headers = normalizeHeadersMap(c.req.raw.headers);
    const taskId = c.req.param("ephemeralTaskId");
    const verified = await verifySignedGatewayRequest(securityDeps, {
      method: "POST",
      path: `/v2/streams/${taskId}/complete`,
      headers,
      rawBodyText,
    });
    if (!verified.ok) {
      return sendBffError(c, verified.error);
    }

    const sessionRes = await resumeSessions.getSessionForResume(
      taskId,
      verified.value.principal.accountScopeHash,
      nowEpochMs(),
    );
    if (!sessionRes.ok && sessionRes.error === "PRIVATE_CACHE_FORBIDDEN") {
      observability.incrementCounter("private_cache_cross_access_total");
      return sendBffError(c, {
        status: 403,
        error_code: "PRIVATE_CACHE_FORBIDDEN",
        message: "Cross-account session access prohibited.",
        trace_id: verified.value.traceId,
      });
    }

    const shreddedSlices = await audioCache.shredPrivateSessionSlices(taskId);
    await resumeSessions.deleteSession(taskId);
    return c.json({ completed: true, shredded_slices: shreddedSlices });
  });

  app.get("/v2/streams/audio/public/:cacheKey", async (c) => {
    const cacheKey = c.req.param("cacheKey");
    const chunk = await audioCache.getPublicSlice(cacheKey);
    if (!chunk) {
      return c.json(
        {
          error_code: "PUBLIC_SLICE_NOT_FOUND",
          message: "Public audio slice not found.",
          trace_id: extractSanitizedTraceId(c.req.header("X-Trace-ID")),
        },
        404,
      );
    }
    return new Response(toArrayBuffer(chunk.audioBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Cache-Domain": "PUBLIC",
        "X-Audio-SHA256": chunk.audioSha256,
      },
    });
  });

  app.get("/v2/streams/audio/private/:ephemeralTaskId/:utteranceId", (c) =>
    handlePrivateAudioSlice(c, {
      deployRegion,
      authTokenPort,
      audioCache,
      nowEpochMs,
    }),
  );

  app.delete("/v2/account/erasure", async (c) => {
    const rawBodyText = await c.req.text();
    const headers = normalizeHeadersMap(c.req.raw.headers);
    const verified = await verifySignedGatewayRequest(securityDeps, {
      method: "DELETE",
      path: "/v2/account/erasure",
      headers,
      rawBodyText,
    });
    if (!verified.ok) {
      return sendBffError(c, verified.error);
    }

    const result = await erasureService.eraseAccount({
      userId: verified.value.principal.userId,
      accountScopeHash: verified.value.principal.accountScopeHash,
      regionCode: verified.value.regionCode,
      traceId: verified.value.traceId,
    });
    return c.json(result, 200);
  });

  return {
    app,
    runtimeParams,
    observability,
    ports: {
      quotaLedger,
      audioCache,
      resumeSessions,
      replayNonces,
    },
    flushBackgroundTasks: async () => {
      while (pendingBackgroundTasks.size > 0) {
        await Promise.all([...pendingBackgroundTasks]);
      }
    },
  };
}

export function createBffApp(configInput?: RegionCode | BffAppConfig): Hono {
  return createBffRuntime(configInput).app;
}

export default createBffApp();
