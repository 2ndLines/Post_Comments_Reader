import { type Context, Hono } from "hono";
import { SessionTtsIntelligentRouter } from "./adapters/cloud/multi-vendor-tts";
import type { VerificationDeliveryRuntimeConfig } from "./adapters/cloud/verification-delivery";
import {
  DEFAULT_REGION_AUTH_SECRETS,
  DEFAULT_REGION_HMAC_SECRETS,
  DeterministicWavTtsProvider,
  DiskBackedDualDomainAudioCache,
  HttpBridgeOrchestratorAdapter,
  InMemoryDualDomainAudioCache,
  InMemoryObservabilitySink,
  InMemoryQuotaLedger,
  InMemoryReplayNonceStore,
  InMemoryResumeSessionStore,
  LocalAnonymousOrchestratorAdapter,
  LocalAuthTokenAdapter,
  LocalDeviceAttestAdapter,
  MacOsSayTtsAdapter,
  MockTtsProvider,
  type OidcAuthRuntimeConfig,
  PersistentBillingTransactionStore,
  PersistentProviderHubStore,
  PersistentQuotaLedger,
  PersistentRecommendedFeedStore,
  PersistentRoutingPolicyStore,
  PersistentTestReportStore,
  PersistentTtsVendorStore,
  PersistentUserStore,
  PersistentUserWorkspaceStore,
  PersistentVerificationConfigStore,
  ScriptSynthesisService,
  type StoreKitBillingRuntimeConfig,
  TestingSuiteRunner,
  UserIosPrefsSchema,
  WebCryptoPayloadHmacAdapter,
  buildBillingCatalog,
  buildIosAccountSummary,
  getCanonicalRecommendedPost,
  listRecommendedFeedItems,
  mapWorkspacePostToCanonical,
  mapWorkspacePostToClientCard,
  registerWorkbenchV3OpsRoutes,
  resolveRegionalAuthBootstrapConfig,
  resolveStoreKitBillingConfig,
} from "./adapters/local";
import { sniffAudioMimeType } from "./domain/audio-format";
import {
  type BffError,
  type OrchestrateRequest,
  type RegionCode,
  RegionCodeSchema,
  type SubscriptionTier,
  type TargetLanguageCode,
} from "./domain/contracts";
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
import type {
  AnonymousOrchestratorPort,
  OrchestratorStreamEventChunk,
  StandardLlmGatewayPort,
  TtsProviderPort,
  VerificationDeliveryRouterPort,
} from "./ports";

export interface BffAppConfig {
  readonly deployRegion?: RegionCode;
  readonly dynamicRegionRouting?: boolean;
  readonly dataDir?: string;
  readonly orchestratorUrl?: string;
  readonly useRequestOriginForStreamUrls?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly edgeOriginUrl?: string;
  readonly oidcAuthConfig?: Partial<OidcAuthRuntimeConfig>;
  readonly verificationDeliveryConfig?: Partial<VerificationDeliveryRuntimeConfig>;
  readonly verificationDeliveryRouter?: VerificationDeliveryRouterPort;
  readonly llmGateway?: StandardLlmGatewayPort;
  readonly storeKitBillingConfig?: Partial<StoreKitBillingRuntimeConfig>;
  readonly enableOpsRoutes?: boolean;
  readonly exposeDevVerificationCode?: boolean;
  readonly strictProductionFallback?: boolean;
  readonly publicWhitelistDomains?: ReadonlySet<string>;
  readonly runtimeParamsOverrides?: RuntimeParamsOverrides;
  readonly authSecrets?: Record<RegionCode, string>;
  readonly hmacSecrets?: Record<RegionCode, string>;
  readonly privateUrlSigningSecret?: string;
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
    readonly quotaLedger: InMemoryQuotaLedger | PersistentQuotaLedger;
    readonly audioCache: InMemoryDualDomainAudioCache | DiskBackedDualDomainAudioCache;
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

function extractRequestOrigin(reqUrl: string): string | undefined {
  try {
    const parsed = new URL(reqUrl);
    return parsed.origin;
  } catch {
    return undefined;
  }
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

async function* yieldLocalFallbackChunks(
  fallbackPlan: Awaited<ReturnType<LocalAnonymousOrchestratorAdapter["planAndVerify"]>>,
): AsyncIterable<OrchestratorStreamEventChunk> {
  yield {
    kind: "session_meta",
    meta: {
      detectedSourceLang: fallbackPlan.detectedSourceLang,
      effectiveTargetLang: fallbackPlan.effectiveTargetLang,
      needTranslation: fallbackPlan.needTranslation,
      overrideRejectedReason: fallbackPlan.overrideRejectedReason,
      ...(fallbackPlan.suppressEmotionsToNeutral !== undefined
        ? { suppressEmotionsToNeutral: fallbackPlan.suppressEmotionsToNeutral }
        : {}),
    },
  };
  if (fallbackPlan.abortedReason) {
    yield { kind: "post_aborted", reason: fallbackPlan.abortedReason };
    return;
  }
  for (const draft of fallbackPlan.utterances) {
    yield { kind: "verified_draft", draft };
  }
  yield { kind: "plan_completed" };
}

function buildUnavailableOrchestratorPlan(
  request: OrchestrateRequest,
): Awaited<ReturnType<AnonymousOrchestratorPort["planAndVerify"]>> {
  return {
    detectedSourceLang: request.language_prefs.target_lang,
    effectiveTargetLang: request.language_prefs.target_lang,
    needTranslation: false,
    overrideRejectedReason: null,
    abortedReason: "ORCHESTRATOR_UNAVAILABLE",
    utterances: [],
  };
}

function buildStrictProductionOrchestratorAdapter(params: {
  readonly orchestratorUrl: string | undefined;
  readonly fetchImpl: typeof fetch | undefined;
  readonly onCalled: BffAppConfig["onOrchestratorCalled"];
}): AnonymousOrchestratorPort {
  if (!params.orchestratorUrl) {
    return {
      async planAndVerify(callParams) {
        params.onCalled?.(callParams);
        return buildUnavailableOrchestratorPlan(callParams.request);
      },
      async *streamPlanAndVerify(callParams) {
        params.onCalled?.(callParams);
        yield* yieldLocalFallbackChunks(buildUnavailableOrchestratorPlan(callParams.request));
      },
    };
  }
  const bridge = new HttpBridgeOrchestratorAdapter({
    baseUrl: params.orchestratorUrl,
    ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
  });
  return {
    async planAndVerify(callParams) {
      params.onCalled?.(callParams);
      try {
        return await bridge.planAndVerify(callParams);
      } catch {
        return buildUnavailableOrchestratorPlan(callParams.request);
      }
    },
    async *streamPlanAndVerify(callParams): AsyncIterable<OrchestratorStreamEventChunk> {
      params.onCalled?.(callParams);
      let yieldedAny = false;
      try {
        for await (const chunk of bridge.streamPlanAndVerify(callParams)) {
          yieldedAny = true;
          yield chunk;
        }
        return;
      } catch (err) {
        if (yieldedAny) {
          throw err;
        }
      }
      yield* yieldLocalFallbackChunks(buildUnavailableOrchestratorPlan(callParams.request));
    },
  };
}

function buildResilientOrchestratorAdapter(params: {
  readonly orchestratorUrl: string | undefined;
  readonly runtimeParams: RuntimeParams;
  readonly strictProductionFallback: boolean;
  readonly fetchImpl: typeof fetch | undefined;
  readonly onCalled: BffAppConfig["onOrchestratorCalled"];
}): AnonymousOrchestratorPort {
  if (params.strictProductionFallback) {
    return buildStrictProductionOrchestratorAdapter({
      orchestratorUrl: params.orchestratorUrl,
      fetchImpl: params.fetchImpl,
      onCalled: params.onCalled,
    });
  }
  if (!params.orchestratorUrl) {
    return new LocalAnonymousOrchestratorAdapter({
      runtimeParams: params.runtimeParams,
      ...(params.onCalled ? { onCalled: params.onCalled } : {}),
    });
  }
  const localFallback = new LocalAnonymousOrchestratorAdapter({
    runtimeParams: params.runtimeParams,
    allowUnverifiedCrossLangFallback: false,
  });
  const bridge = new HttpBridgeOrchestratorAdapter({
    baseUrl: params.orchestratorUrl,
    ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
  });
  return {
    async planAndVerify(callParams) {
      params.onCalled?.(callParams);
      try {
        return await bridge.planAndVerify(callParams);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Orchestrator bridge returned HTTP")) {
          throw err;
        }
        return localFallback.planAndVerify(callParams);
      }
    },
    async *streamPlanAndVerify(callParams): AsyncIterable<OrchestratorStreamEventChunk> {
      params.onCalled?.(callParams);
      let yieldedAny = false;
      try {
        for await (const chunk of bridge.streamPlanAndVerify(callParams)) {
          yieldedAny = true;
          yield chunk;
        }
        return;
      } catch (err) {
        const isHttpError =
          err instanceof Error && err.message.startsWith("Orchestrator bridge returned HTTP");
        if (yieldedAny || isHttpError) {
          throw err;
        }
      }
      const fallbackPlan = await localFallback.planAndVerify(callParams);
      yield* yieldLocalFallbackChunks(fallbackPlan);
    },
  };
}

async function verifyGatewayBearerRequest(
  c: Context,
  deps: {
    readonly deployRegion: RegionCode;
    readonly dynamicRegionRouting: boolean;
    readonly authTokenPort: LocalAuthTokenAdapter;
    readonly nowEpochMs: () => number;
  },
  traceId: string,
) {
  if (deps.dynamicRegionRouting) {
    return deps.authTokenPort.verifyBearerTokenDynamic({
      authorizationHeader: c.req.header("Authorization"),
      regionHeader: c.req.header("X-Region-Code"),
      traceId,
      nowEpochMs: deps.nowEpochMs(),
    });
  }
  const verified = await deps.authTokenPort.verifyBearerToken(
    c.req.header("Authorization"),
    deps.deployRegion,
    traceId,
    deps.nowEpochMs(),
  );
  if (!verified.ok) {
    return verified;
  }
  const regionHeader = (c.req.header("X-Region-Code") ?? "").trim();
  if (regionHeader.length > 0 && regionHeader !== deps.deployRegion) {
    return {
      ok: false as const,
      error: {
        status: 403 as const,
        error_code: "HOME_REGION_MISMATCH",
        message: "X-Region-Code does not match this regional gateway.",
        trace_id: traceId,
      },
    };
  }
  return verified;
}

async function handleGetAccountMe(
  c: Context,
  deps: {
    readonly deployRegion: RegionCode;
    readonly dynamicRegionRouting: boolean;
    readonly authTokenPort: LocalAuthTokenAdapter;
    readonly quotaLedger: InMemoryQuotaLedger | PersistentQuotaLedger;
    readonly runtimeParams: RuntimeParams;
    readonly persistentBundle: PersistentBundle | null;
    readonly nowEpochMs: () => number;
  },
): Promise<Response> {
  const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
  const authRes = await verifyGatewayBearerRequest(c, deps, traceId);
  if (!authRes.ok) {
    return sendBffError(c, authRes.error);
  }
  const principal = authRes.value;
  const storedUser = deps.persistentBundle?.userStore.getUserRecord(principal.userId) ?? null;
  if (storedUser?.erased || deps.quotaLedger.isAccountErased(principal.userId)) {
    return sendBffError(c, {
      status: 401,
      error_code: "ACCOUNT_ERASED",
      message: "Account has been erased.",
      trace_id: traceId,
    });
  }

  const effectiveTier = storedUser?.subscription_tier ?? principal.subscriptionTier;
  const effectiveRegion = storedUser?.home_region ?? principal.homeRegion;
  const usage = deps.quotaLedger.getAccountUsageSnapshot(principal.userId, effectiveTier);
  const account = buildIosAccountSummary({
    accountId: principal.userId,
    displayName: storedUser?.username ?? "Listener",
    email: storedUser?.email ?? `${principal.userId}@local.invalid`,
    homeRegion: effectiveRegion,
    tier: effectiveTier,
    remainingQuotaMs: usage.remainingQuotaMs,
    dailyCallsUsed: usage.dailyCallsUsed,
    erased: false,
    runtimeParams: deps.runtimeParams,
  });
  return c.json(
    {
      account,
      ...(storedUser ? { ios_prefs: storedUser.ios_prefs } : {}),
    },
    200,
  );
}

async function handleGetAccountPosts(
  c: Context,
  deps: {
    readonly deployRegion: RegionCode;
    readonly dynamicRegionRouting: boolean;
    readonly authTokenPort: LocalAuthTokenAdapter;
    readonly persistentBundle: PersistentBundle | null;
    readonly nowEpochMs: () => number;
  },
): Promise<Response> {
  const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
  const authRes = await verifyGatewayBearerRequest(c, deps, traceId);
  if (!authRes.ok) {
    return sendBffError(c, authRes.error);
  }
  const store = deps.persistentBundle?.userWorkspaceStore;
  if (!store) {
    return c.json({ items: [] }, 200);
  }
  const snapshot = store.getUserWorkspace(authRes.value.userId);
  const items = snapshot.posts.map(mapWorkspacePostToClientCard);
  return c.json({ items }, 200);
}

async function handleGetAccountPostCanonical(
  c: Context,
  deps: {
    readonly deployRegion: RegionCode;
    readonly dynamicRegionRouting: boolean;
    readonly authTokenPort: LocalAuthTokenAdapter;
    readonly persistentBundle: PersistentBundle | null;
    readonly nowEpochMs: () => number;
  },
): Promise<Response> {
  const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
  const authRes = await verifyGatewayBearerRequest(c, deps, traceId);
  if (!authRes.ok) {
    return sendBffError(c, authRes.error);
  }
  const postId = c.req.param("postId") ?? "";
  const record = deps.persistentBundle?.userWorkspaceStore.getPost(authRes.value.userId, postId);
  if (!record) {
    return sendBffError(c, {
      status: 404,
      error_code: "ACCOUNT_POST_NOT_FOUND",
      message: "Requested account post was not found.",
      trace_id: traceId,
    });
  }
  return c.json(mapWorkspacePostToCanonical(record), 200);
}

async function handlePatchAccountPreferences(
  c: Context,
  deps: {
    readonly deployRegion: RegionCode;
    readonly dynamicRegionRouting: boolean;
    readonly authTokenPort: LocalAuthTokenAdapter;
    readonly quotaLedger: InMemoryQuotaLedger | PersistentQuotaLedger;
    readonly runtimeParams: RuntimeParams;
    readonly persistentBundle: PersistentBundle | null;
    readonly nowEpochMs: () => number;
  },
): Promise<Response> {
  const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
  const authRes = await verifyGatewayBearerRequest(c, deps, traceId);
  if (!authRes.ok) {
    return sendBffError(c, authRes.error);
  }
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return sendBffError(c, {
      status: 400,
      error_code: "INVALID_PREFERENCES_PAYLOAD",
      message: "Request body must be valid JSON.",
      trace_id: traceId,
    });
  }
  const parsed = UserIosPrefsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return sendBffError(c, {
      status: 400,
      error_code: "INVALID_PREFERENCES_PAYLOAD",
      message: parsed.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }
  const userStore = deps.persistentBundle?.userStore;
  if (!userStore) {
    return c.json({ ios_prefs: parsed.data }, 200);
  }
  const updated = await userStore.updateUser(
    authRes.value.userId,
    { ios_prefs: parsed.data },
    traceId,
  );
  if (!updated.ok) {
    return sendBffError(c, updated.error);
  }
  return handleGetAccountMe(c, deps);
}

async function handlePrivateAudioSlice(
  c: Context,
  deps: {
    readonly deployRegion: RegionCode;
    readonly dynamicRegionRouting: boolean;
    readonly authTokenPort: LocalAuthTokenAdapter;
    readonly audioCache: InMemoryDualDomainAudioCache | DiskBackedDualDomainAudioCache;
    readonly nowEpochMs: () => number;
  },
): Promise<Response> {
  const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
  const authRes = await verifyGatewayBearerRequest(c, deps, traceId);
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
      "Content-Type": sniffAudioMimeType(sliceRes.value.audioBytes),
      "X-Cache-Domain": "PRIVATE",
      "X-Audio-SHA256": sliceRes.value.audioSha256,
    },
  });
}

interface PersistentBundle {
  readonly quotaLedger: PersistentQuotaLedger;
  readonly audioCache: DiskBackedDualDomainAudioCache;
  readonly userStore: PersistentUserStore;
  readonly userWorkspaceStore: PersistentUserWorkspaceStore;
  readonly ttsVendorStore: PersistentTtsVendorStore;
  readonly routingPolicyStore: PersistentRoutingPolicyStore;
  readonly scriptSynthesis: ScriptSynthesisService;
  readonly reportStore: PersistentTestReportStore;
  readonly billingTxStore: PersistentBillingTransactionStore;
  readonly verificationConfigStore: PersistentVerificationConfigStore;
  readonly recommendedFeedStore: PersistentRecommendedFeedStore;
  readonly providerHubStore: PersistentProviderHubStore;
  readonly orchestratorUrl: string;
}

function createPersistentBundleIfConfigured(params: {
  readonly config: BffAppConfig;
  readonly runtimeParams: RuntimeParams;
  readonly observability: InMemoryObservabilitySink;
  readonly authSecrets: Record<RegionCode, string>;
  readonly hmacSecrets: Record<RegionCode, string>;
  readonly nowEpochMs: () => number;
}): PersistentBundle | null {
  if (!params.config.dataDir) {
    return null;
  }
  const orchestratorUrl = params.config.orchestratorUrl ?? "http://127.0.0.1:8788";
  const quotaLedger = new PersistentQuotaLedger(
    params.config.dataDir,
    params.runtimeParams,
    params.nowEpochMs,
  );
  const audioCache = new DiskBackedDualDomainAudioCache(
    params.config.dataDir,
    params.observability,
    params.nowEpochMs,
    params.config.privateUrlSigningSecret,
  );
  const userStore = new PersistentUserStore(
    params.config.dataDir,
    quotaLedger,
    params.runtimeParams,
    params.authSecrets,
    params.hmacSecrets,
    params.nowEpochMs,
  );
  const userWorkspaceStore = new PersistentUserWorkspaceStore(
    params.config.dataDir,
    params.nowEpochMs,
  );
  const ttsVendorStore = new PersistentTtsVendorStore(
    params.config.dataDir,
    orchestratorUrl,
    params.config.fetchImpl,
  );
  const routingPolicyStore = new PersistentRoutingPolicyStore(
    params.config.dataDir,
    params.nowEpochMs,
  );
  const scriptSynthesis = new ScriptSynthesisService({
    runtimeParams: params.runtimeParams,
    quotaLedger,
    audioCache,
    observability: params.observability,
    ttsVendorStore,
    routingPolicyStore,
    userStore,
    userWorkspaceStore,
    nowEpochMs: params.nowEpochMs,
    ...(params.config.fetchImpl ? { fetchImpl: params.config.fetchImpl } : {}),
  });
  const reportStore = new PersistentTestReportStore(params.config.dataDir, params.nowEpochMs);
  const billingTxStore = new PersistentBillingTransactionStore(params.config.dataDir);
  const verificationConfigStore = new PersistentVerificationConfigStore(
    params.config.dataDir,
    params.config.verificationDeliveryConfig,
    params.nowEpochMs,
  );
  const recommendedFeedStore = new PersistentRecommendedFeedStore(
    params.config.dataDir,
    params.nowEpochMs,
  );
  const providerHubStore = new PersistentProviderHubStore(params.config.dataDir, params.nowEpochMs);

  return {
    quotaLedger,
    audioCache,
    userStore,
    userWorkspaceStore,
    ttsVendorStore,
    routingPolicyStore,
    scriptSynthesis,
    reportStore,
    billingTxStore,
    verificationConfigStore,
    recommendedFeedStore,
    providerHubStore,
    orchestratorUrl,
  };
}

function buildDynamicSessionGatewayResolver(params: {
  readonly bundle: PersistentBundle;
  readonly observability: InMemoryObservabilitySink;
  readonly nowEpochMs: () => number;
  readonly fetchImpl: typeof fetch | undefined;
}): (input: {
  readonly regionCode: RegionCode;
  readonly subscriptionTier: SubscriptionTier;
  readonly targetLang: TargetLanguageCode;
}) => Promise<HedgedTtsGateway> {
  return async (input) => {
    const policy = params.bundle.routingPolicyStore.getPolicy();
    const cloudVendors = await params.bundle.ttsVendorStore.buildRuntimeCloudVendors(
      input.regionCode,
    );
    const router = new SessionTtsIntelligentRouter(cloudVendors, params.fetchImpl ?? fetch);
    const macAdapter = new MacOsSayTtsAdapter();
    const fallbackProvider = new DeterministicWavTtsProvider();
    const { gateway } = router.createHedgedGateway(
      {
        deployRegion: input.regionCode,
        tier: input.subscriptionTier,
        targetLang: input.targetLang,
        ...(policy.free_tier_prefer_macos_offline ? { overrideOsProvider: macAdapter } : {}),
        fallbackProvider,
      },
      {
        t_hedge_ms: policy.t_hedge_ms,
        t_tts_timeout_ms: policy.t_tts_timeout_ms,
        failureThreshold: 3,
        cooldownMs: 30_000,
      },
      params.observability,
      params.nowEpochMs,
    );
    return gateway;
  };
}

function buildFeedResponseFromStore(
  c: Context,
  feedStore: PersistentRecommendedFeedStore,
  nowEpochMs: number,
): Response {
  const requestedRegion = RegionCodeSchema.safeParse(c.req.query("region"));
  const rawLimit = Number.parseInt(c.req.query("limit") ?? "20", 10);
  const lang = c.req.query("lang");
  const cursor = c.req.query("cursor");
  const page = feedStore.listPublishedFeed({
    region: requestedRegion.success ? requestedRegion.data : "Global-Region",
    ...(lang ? { lang } : {}),
    limit: Number.isFinite(rawLimit) ? rawLimit : 20,
    ...(cursor ? { cursor } : {}),
    nowEpochMs,
  });
  if (c.req.header("If-None-Match") === page.etag) {
    return new Response(null, {
      status: 304,
      headers: { ETag: page.etag, "Cache-Control": "private, max-age=30" },
    });
  }
  c.header("ETag", page.etag);
  c.header("Cache-Control", "private, max-age=30");
  return c.json(
    {
      items: page.items,
      next_cursor: page.next_cursor,
      has_more: page.has_more,
      fallback_used: page.fallback_used,
    },
    200,
  );
}

function registerCoreGatewayRoutes(params: {
  readonly app: Hono;
  readonly deployRegion: RegionCode;
  readonly dynamicRegionRouting: boolean;
  readonly edgeOriginUrl: string;
  readonly useRequestOriginForStreamUrls: boolean;
  readonly storeKitBillingConfig?: Partial<StoreKitBillingRuntimeConfig>;
  readonly securityDeps: Parameters<typeof verifySignedGatewayRequest>[0];
  readonly streamService: StreamOrchestrationService;
  readonly erasureService: GdprErasureService;
  readonly authTokenPort: LocalAuthTokenAdapter;
  readonly quotaLedger: InMemoryQuotaLedger | PersistentQuotaLedger;
  readonly runtimeParams: RuntimeParams;
  readonly audioCache: InMemoryDualDomainAudioCache | DiskBackedDualDomainAudioCache;
  readonly resumeSessions: InMemoryResumeSessionStore;
  readonly observability: InMemoryObservabilitySink;
  readonly persistentBundle: PersistentBundle | null;
  readonly nowEpochMs: () => number;
}): void {
  const { app } = params;
  const storeKitConfig = resolveStoreKitBillingConfig(params.storeKitBillingConfig);

  app.get("/v2/onboarding/samples", async (c) => {
    const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
    const authRes = await verifyGatewayBearerRequest(c, params, traceId);
    if (!authRes.ok) {
      return sendBffError(c, authRes.error);
    }
    const storedUser =
      params.persistentBundle?.userStore.getUserRecord(authRes.value.userId) ?? null;
    if (storedUser?.erased || params.quotaLedger.isAccountErased(authRes.value.userId)) {
      return sendBffError(c, {
        status: 401,
        error_code: "ACCOUNT_ERASED",
        message: "Account has been erased.",
        trace_id: traceId,
      });
    }
    return c.json({
      samples: [
        {
          post_id: "sample_bifl_espresso_01",
          title: "商用半自动咖啡机七年维护实测复盘",
          manifest_url: `${params.edgeOriginUrl}/pub-samples/espresso_v26.json`,
        },
      ],
    });
  });

  app.get("/v2/bootstrap/auth-config", (c) => {
    const requestedRegion = params.dynamicRegionRouting
      ? RegionCodeSchema.safeParse(c.req.query("region") ?? c.req.header("X-Region-Code"))
      : null;
    const region = requestedRegion?.success ? requestedRegion.data : params.deployRegion;
    return c.json(resolveRegionalAuthBootstrapConfig(region), 200);
  });

  app.get("/v2/feed/recommended", async (c) => {
    const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
    const authRes = await verifyGatewayBearerRequest(c, params, traceId);
    if (!authRes.ok) {
      return sendBffError(c, authRes.error);
    }
    const feedStore = params.persistentBundle?.recommendedFeedStore;
    if (!feedStore) {
      return c.json({ items: listRecommendedFeedItems(), next_cursor: null, has_more: false }, 200);
    }
    return buildFeedResponseFromStore(c, feedStore, params.nowEpochMs());
  });

  app.get("/v2/feed/posts/:postId/canonical", async (c) => {
    const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
    const authRes = await verifyGatewayBearerRequest(c, params, traceId);
    if (!authRes.ok) {
      return sendBffError(c, authRes.error);
    }
    const postId = c.req.param("postId") ?? "";
    const feedStore = params.persistentBundle?.recommendedFeedStore;
    const canonical = feedStore
      ? feedStore.getPublishedCanonicalPost(postId, { nowEpochMs: params.nowEpochMs() })
      : getCanonicalRecommendedPost(postId);
    if (!canonical) {
      return sendBffError(c, {
        status: 404,
        error_code: "FEED_POST_NOT_FOUND",
        message: "Requested feed post was not found.",
        trace_id: traceId,
      });
    }
    return c.json(canonical, 200);
  });

  app.get("/v2/billing/catalog", async (c) => {
    const traceId = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
    const authRes = await verifyGatewayBearerRequest(c, params, traceId);
    if (!authRes.ok) {
      return sendBffError(c, authRes.error);
    }
    return c.json({ items: buildBillingCatalog(storeKitConfig, params.runtimeParams) }, 200);
  });

  app.get("/v2/account/me", (c) =>
    handleGetAccountMe(c, {
      deployRegion: params.deployRegion,
      dynamicRegionRouting: params.dynamicRegionRouting,
      authTokenPort: params.authTokenPort,
      quotaLedger: params.quotaLedger,
      runtimeParams: params.runtimeParams,
      persistentBundle: params.persistentBundle,
      nowEpochMs: params.nowEpochMs,
    }),
  );

  app.get("/v2/account/posts", (c) =>
    handleGetAccountPosts(c, {
      deployRegion: params.deployRegion,
      dynamicRegionRouting: params.dynamicRegionRouting,
      authTokenPort: params.authTokenPort,
      persistentBundle: params.persistentBundle,
      nowEpochMs: params.nowEpochMs,
    }),
  );

  app.get("/v2/account/posts/:postId/canonical", (c) =>
    handleGetAccountPostCanonical(c, {
      deployRegion: params.deployRegion,
      dynamicRegionRouting: params.dynamicRegionRouting,
      authTokenPort: params.authTokenPort,
      persistentBundle: params.persistentBundle,
      nowEpochMs: params.nowEpochMs,
    }),
  );

  app.patch("/v2/account/preferences", (c) =>
    handlePatchAccountPreferences(c, {
      deployRegion: params.deployRegion,
      dynamicRegionRouting: params.dynamicRegionRouting,
      authTokenPort: params.authTokenPort,
      quotaLedger: params.quotaLedger,
      runtimeParams: params.runtimeParams,
      persistentBundle: params.persistentBundle,
      nowEpochMs: params.nowEpochMs,
    }),
  );

  app.post("/v2/streams/orchestrate", async (c) => {
    const rawBodyText = await c.req.text();
    const headers = normalizeHeadersMap(c.req.raw.headers);
    const verified = await verifyOrchestrateGatewayRequest(params.securityDeps, {
      headers,
      rawBodyText,
    });
    if (!verified.ok) {
      return sendBffError(c, verified.error);
    }

    const reqOrigin = params.useRequestOriginForStreamUrls
      ? extractRequestOrigin(c.req.url)
      : undefined;
    const streamOutcome = await params.streamService.handleOrchestrate(
      verified.value.context,
      verified.value.request,
      reqOrigin,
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
    const verified = await verifySignedGatewayRequest(params.securityDeps, {
      method: "POST",
      path: `/v2/streams/${taskId}/complete`,
      headers,
      rawBodyText,
    });
    if (!verified.ok) {
      return sendBffError(c, verified.error);
    }

    const sessionRes = await params.resumeSessions.getSessionForResume(
      taskId,
      verified.value.principal.accountScopeHash,
      params.nowEpochMs(),
    );
    if (!sessionRes.ok && sessionRes.error === "PRIVATE_CACHE_FORBIDDEN") {
      params.observability.incrementCounter("private_cache_cross_access_total");
      return sendBffError(c, {
        status: 403,
        error_code: "PRIVATE_CACHE_FORBIDDEN",
        message: "Cross-account session access prohibited.",
        trace_id: verified.value.traceId,
      });
    }

    const shreddedSlices = await params.audioCache.shredPrivateSessionSlices(taskId);
    await params.resumeSessions.deleteSession(taskId);
    return c.json({ completed: true, shredded_slices: shreddedSlices });
  });

  app.get("/v2/streams/audio/public/:cacheKey", async (c) => {
    const cacheKey = c.req.param("cacheKey");
    const chunk = await params.audioCache.getPublicSlice(cacheKey);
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
        "Content-Type": sniffAudioMimeType(chunk.audioBytes),
        "X-Cache-Domain": "PUBLIC",
        "X-Audio-SHA256": chunk.audioSha256,
      },
    });
  });

  app.get("/v2/streams/audio/private/:ephemeralTaskId/:utteranceId", (c) =>
    handlePrivateAudioSlice(c, {
      deployRegion: params.deployRegion,
      dynamicRegionRouting: params.dynamicRegionRouting,
      authTokenPort: params.authTokenPort,
      audioCache: params.audioCache,
      nowEpochMs: params.nowEpochMs,
    }),
  );

  app.delete("/v2/account/erasure", async (c) => {
    const rawBodyText = await c.req.text();
    const headers = normalizeHeadersMap(c.req.raw.headers);
    const verified = await verifySignedGatewayRequest(params.securityDeps, {
      method: "DELETE",
      path: "/v2/account/erasure",
      headers,
      rawBodyText,
    });
    if (!verified.ok) {
      return sendBffError(c, verified.error);
    }

    const result = await params.erasureService.eraseAccount({
      userId: verified.value.principal.userId,
      accountScopeHash: verified.value.principal.accountScopeHash,
      regionCode: verified.value.regionCode,
      traceId: verified.value.traceId,
    });
    const userMarked =
      params.persistentBundle?.userStore.markAccountErased(verified.value.principal.userId) ??
      false;
    params.persistentBundle?.userWorkspaceStore.deleteAccountWorkspace(
      verified.value.principal.userId,
    );
    params.persistentBundle?.billingTxStore.eraseForAccountScope(
      verified.value.principal.accountScopeHash,
    );

    return c.json({ ...result, user_erased: userMarked }, 200);
  });
}

function buildStreamServiceForRuntime(params: {
  readonly config: BffAppConfig;
  readonly deployRegion: RegionCode;
  readonly edgeOriginUrl: string;
  readonly runtimeParams: RuntimeParams;
  readonly quotaLedger: InMemoryQuotaLedger | PersistentQuotaLedger;
  readonly audioCache: InMemoryDualDomainAudioCache | DiskBackedDualDomainAudioCache;
  readonly resumeSessions: InMemoryResumeSessionStore;
  readonly observability: InMemoryObservabilitySink;
  readonly persistentBundle: PersistentBundle | null;
  readonly nowEpochMs: () => number;
  readonly trackBackgroundTask: (task: Promise<void>) => void;
}): StreamOrchestrationService {
  const { config, deployRegion, runtimeParams, persistentBundle, observability, nowEpochMs } =
    params;
  const strictProductionFallback =
    config.strictProductionFallback ??
    (process.env.NODE_ENV?.trim().toLowerCase() ?? "") === "production";
  const orchestrator =
    config.orchestrator ??
    buildResilientOrchestratorAdapter({
      orchestratorUrl: persistentBundle?.orchestratorUrl ?? config.orchestratorUrl,
      runtimeParams,
      strictProductionFallback,
      fetchImpl: config.fetchImpl,
      onCalled: config.onOrchestratorCalled,
    });

  const hedgedTtsGateway = new HedgedTtsGateway(
    config.primaryTtsProvider ?? buildDefaultTtsProvider(`${deployRegion}-primary-tts`, config),
    config.secondaryTtsProvider ?? buildDefaultTtsProvider(`${deployRegion}-secondary-tts`, config),
    {
      t_hedge_ms: runtimeParams.synthesis.t_hedge_ms,
      t_tts_timeout_ms: runtimeParams.synthesis.t_tts_timeout_ms,
      failureThreshold: 3,
      cooldownMs: 30_000,
    },
    observability,
    nowEpochMs,
  );

  const useDynamicTtsRouter =
    persistentBundle !== null && !config.primaryTtsProvider && !config.secondaryTtsProvider;

  return new StreamOrchestrationService({
    deployRegion,
    edgeOriginUrl: params.edgeOriginUrl,
    publicWhitelistDomains:
      config.publicWhitelistDomains ??
      persistentBundle?.routingPolicyStore.livePublicDomainsSet ??
      DEFAULT_PUBLIC_DOMAINS,
    runtimeParams,
    quotaLedger: params.quotaLedger,
    orchestrator,
    hedgedTtsGateway,
    ...(useDynamicTtsRouter && persistentBundle
      ? {
          resolveSessionTtsGateway: buildDynamicSessionGatewayResolver({
            bundle: persistentBundle,
            observability,
            nowEpochMs,
            fetchImpl: config.fetchImpl,
          }),
        }
      : {}),
    audioCache: params.audioCache,
    resumeSessions: params.resumeSessions,
    observability,
    ...(params.persistentBundle
      ? {
          onStreamSynthesizedPost: (payload) => {
            if (payload.cacheDomain === "PRIVATE") {
              return;
            }
            params.persistentBundle?.userWorkspaceStore.recordSynthesizedPost({
              accountId: payload.accountId,
              postId: payload.postId,
              sourceDomain: payload.sourceDomain,
              cacheDomain: payload.cacheDomain,
              lines: payload.slices.map((s) => ({
                line_seq: s.line_seq,
                utterance_id: s.utterance_id,
                utterance_kind: s.utterance_kind,
                voice_slot: s.voice_slot,
                emotion: s.emotion,
                pause_before_ms: s.pause_before_ms,
                display_text: s.display_text,
                chapter_title: s.chapter_title,
              })),
              slices: payload.slices.map((s) => ({
                line_seq: s.line_seq,
                utterance_id: s.utterance_id,
                voice_slot: s.voice_slot,
                voice_used: s.voice_used,
                provider_used: s.provider_used,
                mime_type: s.mime_type,
                duration_ms: s.duration_ms,
                audio_bytes: s.audio_bytes,
                cache_hit: s.cache_hit,
                cost_cny: 0,
              })),
            });
          },
        }
      : {}),
    nowEpochMs,
    trackBackgroundTask: params.trackBackgroundTask,
  });
}

function mountPersistentOpsIfConfigured(params: {
  readonly app: Hono;
  readonly bundle: PersistentBundle | null;
  readonly deployRegion: RegionCode;
  readonly runtimeParams: RuntimeParams;
  readonly securityDeps: Parameters<typeof verifySignedGatewayRequest>[0];
  readonly erasureService: GdprErasureService;
  readonly authTokenPort: LocalAuthTokenAdapter;
  readonly resumeSessions: InMemoryResumeSessionStore;
  readonly authSecrets: Record<RegionCode, string>;
  readonly nowEpochMs: () => number;
  readonly oidcAuthConfig: Partial<OidcAuthRuntimeConfig> | undefined;
  readonly verificationDeliveryConfig: Partial<VerificationDeliveryRuntimeConfig> | undefined;
  readonly verificationDeliveryRouter: VerificationDeliveryRouterPort | undefined;
  readonly llmGateway: StandardLlmGatewayPort | undefined;
  readonly warmupTtsProvider: TtsProviderPort | undefined;
  readonly storeKitBillingConfig: Partial<StoreKitBillingRuntimeConfig> | undefined;
  readonly enableOpsRoutes: boolean | undefined;
  readonly exposeDevVerificationCode: boolean | undefined;
  readonly fetchImpl: typeof fetch | undefined;
}): void {
  if (!params.bundle) {
    return;
  }
  const testingSuiteRunner = new TestingSuiteRunner({
    userStore: params.bundle.userStore,
    quotaLedger: params.bundle.quotaLedger,
    diskAudioCache: params.bundle.audioCache,
    ttsVendorStore: params.bundle.ttsVendorStore,
    routingPolicyStore: params.bundle.routingPolicyStore,
    scriptSynthesis: params.bundle.scriptSynthesis,
    reportStore: params.bundle.reportStore,
    erasureService: params.erasureService,
    authTokenPort: params.authTokenPort,
    resumeSessions: params.resumeSessions,
    authSecrets: params.authSecrets,
    orchestratorUrl: params.bundle.orchestratorUrl,
    nowEpochMs: params.nowEpochMs,
    ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
  });

  const optionalOpsProps = buildOptionalOpsRouteProps(params);
  registerWorkbenchV3OpsRoutes(params.app, {
    userStore: params.bundle.userStore,
    userWorkspaceStore: params.bundle.userWorkspaceStore,
    quotaLedger: params.bundle.quotaLedger,
    ttsVendorStore: params.bundle.ttsVendorStore,
    routingPolicyStore: params.bundle.routingPolicyStore,
    diskAudioCache: params.bundle.audioCache,
    scriptSynthesis: params.bundle.scriptSynthesis,
    reportStore: params.bundle.reportStore,
    testingSuiteRunner,
    securityDeps: params.securityDeps,
    orchestratorUrl: params.bundle.orchestratorUrl,
    deployRegion: params.deployRegion,
    runtimeParams: params.runtimeParams,
    billingTxStore: params.bundle.billingTxStore,
    verificationConfigStore: params.bundle.verificationConfigStore,
    recommendedFeedStore: params.bundle.recommendedFeedStore,
    providerHubStore: params.bundle.providerHubStore,
    ...optionalOpsProps,
  });
}

function buildOptionalOpsRouteProps(params: {
  readonly oidcAuthConfig: Partial<OidcAuthRuntimeConfig> | undefined;
  readonly verificationDeliveryConfig: Partial<VerificationDeliveryRuntimeConfig> | undefined;
  readonly verificationDeliveryRouter: VerificationDeliveryRouterPort | undefined;
  readonly llmGateway: StandardLlmGatewayPort | undefined;
  readonly warmupTtsProvider: TtsProviderPort | undefined;
  readonly storeKitBillingConfig: Partial<StoreKitBillingRuntimeConfig> | undefined;
  readonly enableOpsRoutes: boolean | undefined;
  readonly exposeDevVerificationCode: boolean | undefined;
  readonly fetchImpl: typeof fetch | undefined;
}) {
  return {
    ...(params.oidcAuthConfig ? { oidcConfig: params.oidcAuthConfig } : {}),
    ...(params.verificationDeliveryConfig
      ? { verificationDeliveryConfig: params.verificationDeliveryConfig }
      : {}),
    ...(params.verificationDeliveryRouter
      ? { verificationDeliveryRouter: params.verificationDeliveryRouter }
      : {}),
    ...(params.llmGateway ? { llmGateway: params.llmGateway } : {}),
    ...(params.warmupTtsProvider ? { warmupTtsProvider: params.warmupTtsProvider } : {}),
    ...(params.storeKitBillingConfig
      ? { storeKitBillingConfig: params.storeKitBillingConfig }
      : {}),
    ...(params.enableOpsRoutes !== undefined ? { enableOpsRoutes: params.enableOpsRoutes } : {}),
    ...(params.exposeDevVerificationCode !== undefined
      ? { exposeDevVerificationCode: params.exposeDevVerificationCode }
      : {}),
    ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
  };
}

export function createBffRuntime(configInput?: RegionCode | BffAppConfig): BffRuntime {
  const config = resolveOptions(configInput);
  const deployRegion: RegionCode = config.deployRegion ?? "Global-Region";
  const dynamicRegionRouting = Boolean(config.dynamicRegionRouting);
  const edgeOriginUrl = resolveEdgeOriginUrl(config, deployRegion);
  const runtimeParams = mergeRuntimeParams(config.runtimeParamsOverrides);
  const nowEpochMs = config.nowEpochMs ?? (() => Date.now());
  const authSecrets = config.authSecrets ?? DEFAULT_REGION_AUTH_SECRETS;
  const hmacSecrets = config.hmacSecrets ?? DEFAULT_REGION_HMAC_SECRETS;

  const observability = new InMemoryObservabilitySink();
  const authTokenPort = new LocalAuthTokenAdapter(authSecrets);
  const deviceAttestPort = new LocalDeviceAttestAdapter();
  const payloadHmacPort = new WebCryptoPayloadHmacAdapter(nowEpochMs, 300, hmacSecrets);
  const replayNonces = new InMemoryReplayNonceStore();
  const resumeSessions = new InMemoryResumeSessionStore();

  const persistentBundle = createPersistentBundleIfConfigured({
    config,
    runtimeParams,
    observability,
    authSecrets,
    hmacSecrets,
    nowEpochMs,
  });

  const quotaLedger =
    persistentBundle?.quotaLedger ?? new InMemoryQuotaLedger(runtimeParams, nowEpochMs);
  const audioCache =
    persistentBundle?.audioCache ??
    new InMemoryDualDomainAudioCache(observability, config.privateUrlSigningSecret);

  const pendingBackgroundTasks = new Set<Promise<void>>();
  const trackBackgroundTask = (task: Promise<void>) => {
    const tracked = task.finally(() => {
      pendingBackgroundTasks.delete(tracked);
    });
    pendingBackgroundTasks.add(tracked);
  };

  const securityDeps = {
    deployRegion,
    dynamicRegionRouting,
    authTokenPort,
    deviceAttestPort,
    payloadHmacPort,
    replayNoncePort: replayNonces,
    nonceWindowSec: 300,
    nowEpochMs,
  };

  const streamService = buildStreamServiceForRuntime({
    config,
    deployRegion,
    edgeOriginUrl,
    runtimeParams,
    quotaLedger,
    audioCache,
    resumeSessions,
    observability,
    persistentBundle,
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
  app.get("/healthz", (c) =>
    c.json({ status: "ok", region: deployRegion, dynamic_region_routing: dynamicRegionRouting }),
  );

  mountPersistentOpsIfConfigured({
    app,
    bundle: persistentBundle,
    deployRegion,
    runtimeParams,
    securityDeps,
    erasureService,
    authTokenPort,
    resumeSessions,
    authSecrets,
    nowEpochMs,
    oidcAuthConfig: config.oidcAuthConfig,
    verificationDeliveryConfig: config.verificationDeliveryConfig,
    verificationDeliveryRouter: config.verificationDeliveryRouter,
    llmGateway: config.llmGateway,
    warmupTtsProvider: config.primaryTtsProvider,
    storeKitBillingConfig: config.storeKitBillingConfig,
    enableOpsRoutes: config.enableOpsRoutes,
    exposeDevVerificationCode: config.exposeDevVerificationCode,
    fetchImpl: config.fetchImpl,
  });

  registerCoreGatewayRoutes({
    app,
    deployRegion,
    dynamicRegionRouting,
    edgeOriginUrl,
    useRequestOriginForStreamUrls: Boolean(config.useRequestOriginForStreamUrls),
    ...(config.storeKitBillingConfig
      ? { storeKitBillingConfig: config.storeKitBillingConfig }
      : {}),
    securityDeps,
    streamService,
    erasureService,
    authTokenPort,
    quotaLedger,
    runtimeParams,
    audioCache,
    resumeSessions,
    observability,
    persistentBundle,
    nowEpochMs,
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
