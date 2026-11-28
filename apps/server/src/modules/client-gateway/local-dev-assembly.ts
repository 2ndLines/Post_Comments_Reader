import crypto from "node:crypto";
import { CLIENT_ROUTE_BY_ID, type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import {
  type ProductionOrchestrationPort,
  createProductionOrchestrationPort,
} from "../../ops-ports.ts";
import { ConvergedPipelineEngine } from "../../pipeline.ts";
import { loadRegionConfigSet } from "../../platform/config/config-loader.ts";
import { InMemoryServerDatabase } from "../../platform/db/in-memory-db.ts";
import {
  EnvelopeEncryptionService,
  LocalAesMasterKeyWrapper,
  computeAccountScopeHash,
} from "../../platform/kms/envelope-kms.ts";
import { InMemoryRedisAdapter } from "../../platform/redis/client.ts";
import { SingleFlightCoordinator } from "../../platform/redis/single-flight.ts";
import {
  DualDomainCacheRepository,
  InMemoryObjectStorage,
} from "../../platform/storage/dual-domain-object-store.ts";
import { AccountErasureService } from "../erasure/account-erasure-service.ts";
import { DataExportService } from "../erasure/data-export-service.ts";
import { LlmCircuitBreaker } from "../llm-substrate/index.ts";
import {
  CnComplianceComplaintsService,
  FeedbackService,
  PublicCacheDenylistService,
} from "../ops-closure/index.ts";
import { QuotaService } from "../quota/index.ts";
import { SlidingWindowStreamSession } from "../stream-coordinator/index.ts";
import { ClientAccountService } from "./account-service.ts";
import { ClientConfigBundleService } from "./client-config-service.ts";
import { InMemoryClientContentPort } from "./content-ports.ts";
import { DebugPasswordLoginService, DebugPasswordStore } from "./debug-password-login.ts";
import { buildSyntheticSampleCatalog, seedLocalDevAccounts } from "./dev-seed.ts";
import { DiagnosticsIngestService } from "./diagnostics-ingest-service.ts";
import { type EmailCodeDeliveryPort, EmailCodeService } from "./email-code-service.ts";
import { LocalDevTtsSynthesizer, type LocalTtsMode } from "./local-tts-synthesizer.ts";
import type { ClientGatewayRouteDeps } from "./routes.ts";
import {
  type AppleIdentityVerifierPort,
  DEFAULT_SESSION_TTL_HOURS,
  SessionAuthService,
  resolveAccountScopePepper,
  resolveEmailHashPepper,
  resolvePositiveIntEnv,
} from "./session-auth.ts";
import { SubscriptionSyncService } from "./subscription-sync-service.ts";
import { isProductionEnv } from "./types.ts";

const LOCAL_DEV_APPLE_IAP_SECRET = "local-dev-apple-iap-webhook-secret-change-me";
const LOCAL_DEV_MASTER_KEY_SEED = "local-dev-master-key-seed-2026";

export interface LocalDevAssemblyOverrides {
  readonly regionCode?: RegionCode;
  readonly env?: NodeJS.ProcessEnv;
  readonly nowMs?: () => number;
  readonly baseOrigin?: string;
  readonly localTtsMode?: LocalTtsMode;
  readonly emailCodeDelivery?: EmailCodeDeliveryPort;
  readonly appleIdentityVerifier?: AppleIdentityVerifierPort;
  readonly appleIapSecret?: string;
  readonly emailCodeTtlSec?: number;
  readonly emailCodeMaxAttempts?: number;
  readonly exposeEmailCodeInDev?: boolean;
  readonly enableDebugPasswordLogin?: boolean;
  readonly seedDevAccounts?: boolean;
}

export interface LocalDevAssemblyResult {
  readonly regionCode: RegionCode;
  readonly db: InMemoryServerDatabase;
  readonly redis: InMemoryRedisAdapter;
  readonly kms: EnvelopeEncryptionService;
  readonly cacheRepo: DualDomainCacheRepository;
  readonly quotaService: QuotaService;
  readonly productionPort: ProductionOrchestrationPort;
  readonly streamSession: SlidingWindowStreamSession;
  readonly erasureService: AccountErasureService;
  readonly sessionAuth: SessionAuthService;
  readonly emailCodeService: EmailCodeService;
  readonly accountService: ClientAccountService;
  readonly contentPort: InMemoryClientContentPort;
  readonly debugPasswordStore: DebugPasswordStore;
  readonly clientGatewayDeps: ClientGatewayRouteDeps;
  readonly appleIapSecret: string;
  readonly seedPromise: Promise<void>;
  readonly setBaseOrigin: (origin: string) => void;
}

function resolveRegion(explicit: RegionCode | undefined, env: NodeJS.ProcessEnv): RegionCode {
  if (explicit !== undefined) {
    return explicit;
  }
  const raw = env.PCR_DEPLOY_REGION?.trim();
  return raw ? RegionCodeSchema.parse(raw) : "Global-Region";
}

function resolveBooleanFlag(explicit: boolean | undefined, envValue: string | undefined): boolean {
  if (explicit !== undefined) {
    return explicit;
  }
  return envValue?.trim() === "1";
}

function resolveAssemblyOptions(overrides: LocalDevAssemblyOverrides, env: NodeJS.ProcessEnv) {
  return {
    regionCode: resolveRegion(overrides.regionCode, env),
    nowMs: overrides.nowMs ?? (() => Date.now()),
    emailHashPepper: resolveEmailHashPepper(undefined, env),
    accountScopePepper: resolveAccountScopePepper(undefined, env),
    sessionTtlHours: resolvePositiveIntEnv(
      env.PCR_SESSION_TTL_HOURS,
      DEFAULT_SESSION_TTL_HOURS,
      "PCR_SESSION_TTL_HOURS",
    ),
    emailCodeTtlSec:
      overrides.emailCodeTtlSec ??
      resolvePositiveIntEnv(env.PCR_EMAIL_CODE_TTL_SEC, 60, "PCR_EMAIL_CODE_TTL_SEC"),
    emailCodeMaxAttempts:
      overrides.emailCodeMaxAttempts ??
      resolvePositiveIntEnv(env.PCR_EMAIL_CODE_MAX_ATTEMPTS, 5, "PCR_EMAIL_CODE_MAX_ATTEMPTS"),
    exposeCodeInDev: resolveBooleanFlag(
      overrides.exposeEmailCodeInDev,
      env.PCR_DEV_EXPOSE_EMAIL_CODE,
    ),
    enableDebugPasswordLogin: resolveBooleanFlag(
      overrides.enableDebugPasswordLogin,
      env.PCR_ENABLE_DEBUG_PASSWORD_LOGIN,
    ),
    shouldSeed: resolveBooleanFlag(overrides.seedDevAccounts, env.PCR_DEV_SEED_ACCOUNTS),
    appleIapSecret: overrides.appleIapSecret ?? LOCAL_DEV_APPLE_IAP_SECRET,
  };
}

export function createLocalDevGatewayAssembly(
  overrides: LocalDevAssemblyOverrides = {},
): LocalDevAssemblyResult {
  const env = overrides.env ?? process.env;
  if (isProductionEnv(env)) {
    throw new Error("LOCAL_DEV_ASSEMBLY_FORBIDDEN_IN_PRODUCTION");
  }

  const cfg = resolveAssemblyOptions(overrides, env);
  const { regionCode, nowMs } = cfg;
  const regionConfig = loadRegionConfigSet(regionCode);
  const db = new InMemoryServerDatabase();
  const redis = new InMemoryRedisAdapter({ nowMs });
  const storage = new InMemoryObjectStorage();
  const singleFlight = new SingleFlightCoordinator({ redis, lockTtlMs: 5_000 });

  const masterKey = crypto.createHash("sha256").update(LOCAL_DEV_MASTER_KEY_SEED).digest();
  const kms = new EnvelopeEncryptionService({
    db,
    kms: new LocalAesMasterKeyWrapper({
      activeKmsKeyId: "local-dev-kms-v1",
      masterKeysById: new Map([["local-dev-kms-v1", masterKey]]),
    }),
    dekCacheTtlMs: 300_000,
    nowMs,
  });

  const cacheRepo = new DualDomainCacheRepository({
    db,
    storage,
    kms,
    singleFlight,
    config: {
      publicBucket: "pcr-public-local",
      privateBucket: "pcr-private-local",
      pubTtlHours: 72,
      privTtlHours: 24,
      pubMaxBytes: 100_000_000,
      privMaxBytes: 50_000_000,
    },
  });

  const feedbackService = new FeedbackService({ regionCode, nowMs });
  const cacheDenylistService = new PublicCacheDenylistService({ regionCode, nowMs });
  const complaintsService = new CnComplianceComplaintsService({
    regionCode,
    cacheDenylistService,
    nowMs,
  });
  const dataExportService = new DataExportService({ db, nowMs });
  const clientConfigService = new ClientConfigBundleService({ regionCode, nowMs });
  const diagnosticsIngestService = new DiagnosticsIngestService();

  const erasureService = new AccountErasureService({
    db,
    kms,
    cacheRepo,
    deriveAccountScopeHash: (userId) => computeAccountScopeHash(userId, cfg.accountScopePepper),
    onAccountErased: async (userId) => {
      feedbackService.anonymizeForErasedAccount(userId);
      complaintsService.anonymizeForErasedAccount(userId);
    },
    nowMs,
  });

  const rateVersion = `rate-${regionConfig.creditRates.effective_from_epoch_ms}`;
  const sessionAuth = new SessionAuthService({
    db,
    kms,
    quotasConfig: regionConfig.quotas,
    regionCode,
    rateVersion,
    emailHashPepper: cfg.emailHashPepper,
    accountScopePepper: cfg.accountScopePepper,
    sessionTtlHours: cfg.sessionTtlHours,
    ...(overrides.appleIdentityVerifier !== undefined
      ? { appleIdentityVerifier: overrides.appleIdentityVerifier }
      : {}),
    nowMs,
  });

  const emailCodeService = new EmailCodeService({
    redis,
    sessionAuth,
    ...(overrides.emailCodeDelivery !== undefined
      ? { emailCodeDelivery: overrides.emailCodeDelivery }
      : {}),
    ttlSec: cfg.emailCodeTtlSec,
    maxAttempts: cfg.emailCodeMaxAttempts,
    exposeCodeInDev: cfg.exposeCodeInDev,
    nowMs,
  });

  const accountService = new ClientAccountService({
    db,
    sessionAuth,
    quotasConfig: regionConfig.quotas,
    rateVersion,
    nowMs,
  });

  const contentPort = new InMemoryClientContentPort(buildSyntheticSampleCatalog());
  let currentBaseOrigin = (overrides.baseOrigin ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
  const setBaseOrigin = (origin: string): void => {
    const trimmed = origin.trim().replace(/\/+$/, "");
    if (trimmed.length > 0) {
      currentBaseOrigin = trimmed;
    }
  };

  const quotaService = new QuotaService({
    db,
    vendorPricing: regionConfig.vendorPricing,
    creditRates: regionConfig.creditRates,
    quotasConfig: regionConfig.quotas,
    priceVersion: `price-v${regionConfig.vendorPricing.schema_version}`,
    rateVersion,
    nowMs,
  });
  const circuitBreaker = new LlmCircuitBreaker({ cbFailThreshold: 3, cbCoolMs: 30_000, nowMs });
  const pipelineEngine = new ConvergedPipelineEngine({
    voicesConfig: regionConfig.voices,
    cacheRepo,
    circuitBreaker,
    nowMs,
  });
  const productionPort = createProductionOrchestrationPort({
    callerSource: "prod_client",
    engine: pipelineEngine,
  });
  const localSynthesizer = new LocalDevTtsSynthesizer({
    env,
    ...(overrides.localTtsMode !== undefined ? { mode: overrides.localTtsMode } : {}),
  });
  const audioRouteTemplate = CLIENT_ROUTE_BY_ID.stream_audio_fetch.path;
  const streamSession = new SlidingWindowStreamSession({
    db,
    cacheRepo,
    quotaService,
    voicesConfig: regionConfig.voices,
    synthesizer: localSynthesizer,
    regionCode,
    windowAheadSec: regionConfig.runtime.window_ahead_sec,
    maxAheadUtterances: regionConfig.runtime.ahead_max_utterances,
    resumeTtlSec: regionConfig.runtime.resume_ttl_sec,
    defaultAudioCodecProfile: "pcm_s16le_24k_mono",
    resolveStreamUrl: async (record) =>
      `${currentBaseOrigin}${audioRouteTemplate.replace(":cacheKey", encodeURIComponent(record.cacheKey))}`,
    nowMs,
  });

  const debugPasswordStore = new DebugPasswordStore();
  const debugPasswordLogin = cfg.enableDebugPasswordLogin
    ? new DebugPasswordLoginService(debugPasswordStore, sessionAuth)
    : undefined;
  const seedPromise = cfg.shouldSeed
    ? seedLocalDevAccounts(debugPasswordStore, sessionAuth)
    : Promise.resolve();

  const subscriptionSyncService = new SubscriptionSyncService({
    db,
    quotasConfig: regionConfig.quotas,
    rateVersion,
    sessionAuth,
    nowMs,
    env,
  });

  const authVerifier = sessionAuth.createAuthVerifier();
  const clientGatewayDeps: ClientGatewayRouteDeps = {
    regionCode,
    authVerifier,
    sessionAuth,
    emailCodeService,
    accountService,
    contentPort,
    ...(debugPasswordLogin !== undefined ? { debugPasswordLogin } : {}),
    enableDebugPasswordLogin: cfg.enableDebugPasswordLogin,
    subscriptionSyncService,
    feedbackService,
    complaintsService,
    dataExportService,
    clientConfigService,
    diagnosticsIngestService,
  };

  return {
    regionCode,
    db,
    redis,
    kms,
    cacheRepo,
    quotaService,
    productionPort,
    streamSession,
    erasureService,
    sessionAuth,
    emailCodeService,
    accountService,
    contentPort,
    debugPasswordStore,
    clientGatewayDeps,
    appleIapSecret: cfg.appleIapSecret,
    seedPromise,
    setBaseOrigin,
  };
}
