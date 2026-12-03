import crypto from "node:crypto";
import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import {
  AccountErasureService,
  computeAccountScopeHash,
  DualDomainCacheRepository,
  EnvelopeEncryptionService,
  InMemoryObjectStorage,
  InMemoryRedisAdapter,
  InMemoryServerDatabase,
  LocalAesMasterKeyWrapper,
  SessionAuthError,
  SingleFlightCoordinator,
  verifyActiveSession,
} from "@pcr/server";
import { z } from "zod";
import type { TestbenchEnvPolicy } from "../env-policy.ts";
import type { TestbenchStorePorts } from "../store/ports.ts";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_CLOCK_STEP_MS = 5_000;

export const DeletionDrillRequestSchema = z
  .object({
    region_code: RegionCodeSchema.default("Global-Region"),
    test_account_id: z
      .string()
      .min(4)
      .max(64)
      .refine((v) => v.startsWith("tb-"), "test_account_id must start with tb-")
      .optional(),
    virtual_step_ms: z.number().int().min(0).max(3_600_000).default(DEFAULT_CLOCK_STEP_MS),
    max_completion_hours: z.number().finite().positive().default(24),
  })
  .strict();
export type DeletionDrillRequest = z.infer<typeof DeletionDrillRequestSchema>;

export interface DeletionDrillReport {
  readonly run_id: string;
  readonly caller_source: "workbench_deletion";
  readonly region_code: RegionCode;
  readonly test_account_id: string;
  readonly passed: boolean;
  readonly erasure_status: string;
  readonly residual_db_records: number;
  readonly residual_cache_records: number;
  readonly residual_object_records: number;
  readonly residual_total: number;
  readonly token_usable_after: number;
  readonly audit_plain_subject: number;
  readonly completion_hours: number;
  readonly elapsed_ms: number;
}

async function seedTestAccountData(params: {
  readonly db: InMemoryServerDatabase;
  readonly kms: EnvelopeEncryptionService;
  readonly cacheRepo: DualDomainCacheRepository;
  readonly userId: string;
  readonly sessionId: string;
  readonly accountScopeHash: string;
  readonly regionCode: RegionCode;
  readonly nowDate: Date;
}): Promise<void> {
  await params.db.withTransaction(async (tx) => {
    await tx.createUser({
      userId: params.userId,
      homeRegion: params.regionCode,
      status: "ACTIVE",
      supportCode: `SUP-TB-${params.userId.slice(-6)}`,
      emailHash: crypto.createHash("sha256").update(`${params.userId}@tb.local`).digest("hex"),
      emailEnc: "enc_tb_email_payload",
      createdAt: params.nowDate,
      erasedAt: null,
    });
    await tx.createSession({
      sessionId: params.sessionId,
      userId: params.userId,
      refreshTokenHash: crypto.createHash("sha256").update(`rt_${params.userId}`).digest("hex"),
      sessionKeyEnc: "enc_tb_session_key",
      revokedAt: null,
      expiresAt: new Date(params.nowDate.getTime() + 3_600_000),
      createdAt: params.nowDate,
    });
    await tx.upsertStreamSession({
      ephemeralTaskId: `tsk_del_${params.userId}`,
      accountScopeHash: params.accountScopeHash,
      postId: "post_del_01",
      effectiveCacheDomain: "PRIVATE",
      controllerEpoch: 1,
      demandRevision: 1,
      cloudSynthesisTerminal: false,
      handoverPayloadJson: null,
      lastEmittedSeq: 1,
      expiresAt: new Date(params.nowDate.getTime() + 3_600_000),
      updatedAt: params.nowDate,
    });
  });

  await params.kms.ensureUserDek(params.userId, params.accountScopeHash);
  await params.cacheRepo.getOrCompute(
    {
      cacheKey: `priv_del_${params.userId}`,
      cacheDomain: "PRIVATE",
      artifactKind: "AUDIO_SLICE",
      requesterAccountScopeHash: params.accountScopeHash,
    },
    async () => ({
      providerId: "dashscope",
      resolvedVoiceId: "longxiaochun_v2",
      audioDurationMs: 2_000,
      serverTextSha256: "a".repeat(64),
      audioSha256: "b".repeat(64),
      contentType: "audio/wav",
      payload: new Uint8Array([1, 2, 3, 4]),
    }),
  );
}

async function verifyZeroResiduals(params: {
  readonly db: InMemoryServerDatabase;
  readonly storage: InMemoryObjectStorage;
  readonly userId: string;
  readonly sessionId: string;
  readonly accountScopeHash: string;
  readonly nowEpochMs: number;
  readonly receiptJson: string;
}): Promise<{
  readonly residualDb: number;
  readonly residualCache: number;
  readonly residualObjects: number;
  readonly tokenUsableAfter: number;
  readonly auditPlainSubject: number;
}> {
  const dbMetrics = await params.db.withTransaction(async (tx) => {
    const user = await tx.findUserById(params.userId);
    const key = await tx.findUserKeyByUserId(params.userId);
    const stream = await tx.findStreamSession(`tsk_del_${params.userId}`);
    const cacheItems = await tx.listCacheIndexByDomain("PRIVATE", params.accountScopeHash);
    const userActive = user !== null && user.status !== "ERASED" ? 1 : 0;
    const keyCount = key !== null ? 1 : 0;
    const streamCount = stream !== null ? 1 : 0;
    return {
      residualDb: userActive + keyCount + streamCount,
      residualCache: cacheItems.length,
    };
  });

  let tokenUsableAfter = 0;
  try {
    await verifyActiveSession(params.db, params.sessionId, params.nowEpochMs);
    tokenUsableAfter = 1;
  } catch (err) {
    if (!(err instanceof SessionAuthError)) {
      throw err;
    }
  }

  const objectSnapshot = await params.storage.listKeysByPrefix("tb-del-priv", "");
  const residualObjects = objectSnapshot.filter((k) => k.includes(params.accountScopeHash)).length;
  const auditPlainSubject = params.receiptJson.includes(params.userId) ? 1 : 0;

  return {
    residualDb: dbMetrics.residualDb,
    residualCache: dbMetrics.residualCache,
    residualObjects,
    tokenUsableAfter,
    auditPlainSubject,
  };
}

export async function runDeletionDrill(params: {
  readonly rawPayload?: unknown;
  readonly policy?: TestbenchEnvPolicy;
  readonly store?: TestbenchStorePorts;
  readonly nowMs?: () => number;
}): Promise<DeletionDrillReport> {
  const req = DeletionDrillRequestSchema.parse(params.rawPayload ?? {});
  const baseClock = params.nowMs ?? Date.now;
  let clockOffsetMs = 0;
  const virtualNowMs = (): number => baseClock() + clockOffsetMs;

  const startedMs = virtualNowMs();
  const runId = `del_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  const userId = req.test_account_id ?? `tb-del-${runId}`;
  const sessionId = `ses_${runId}`;
  const accountScopeHash = computeAccountScopeHash(userId, "tb-deletion-pepper");

  const db = new InMemoryServerDatabase();
  const storage = new InMemoryObjectStorage();
  const redis = new InMemoryRedisAdapter({ nowMs: virtualNowMs });
  const singleFlight = new SingleFlightCoordinator({ redis, lockTtlMs: 5_000 });
  const masterKeyWrapper = new LocalAesMasterKeyWrapper({
    activeKmsKeyId: "tb-del-kms-v1",
    masterKeysById: new Map([["tb-del-kms-v1", crypto.randomBytes(32)]]),
  });
  const kms = new EnvelopeEncryptionService({ db, kms: masterKeyWrapper, dekCacheTtlMs: 60_000 });
  const cacheRepo = new DualDomainCacheRepository({
    db,
    storage,
    kms,
    singleFlight,
    config: {
      publicBucket: "tb-del-pub",
      privateBucket: "tb-del-priv",
      pubTtlHours: 72,
      privTtlHours: 24,
      pubMaxBytes: 100_000_000,
      privMaxBytes: 50_000_000,
    },
  });

  await seedTestAccountData({
    db,
    kms,
    cacheRepo,
    userId,
    sessionId,
    accountScopeHash,
    regionCode: req.region_code,
    nowDate: new Date(virtualNowMs()),
  });

  clockOffsetMs += req.virtual_step_ms;
  const erasureService = new AccountErasureService({
    db,
    kms,
    cacheRepo,
    deriveAccountScopeHash: (uid) => computeAccountScopeHash(uid, "tb-deletion-pepper"),
    nowMs: virtualNowMs,
  });
  const receipt = await erasureService.eraseAccount({
    userId,
    regionCode: req.region_code,
    fallbackAccountScopeHash: accountScopeHash,
  });

  clockOffsetMs += req.virtual_step_ms;
  const finishedMs = virtualNowMs();
  const elapsedMs = Math.max(0, finishedMs - startedMs);
  const completionHours = Number((elapsedMs / 3_600_000).toFixed(6));

  const residuals = await verifyZeroResiduals({
    db,
    storage,
    userId,
    sessionId,
    accountScopeHash,
    nowEpochMs: finishedMs,
    receiptJson: JSON.stringify(receipt),
  });
  const residualTotal = residuals.residualDb + residuals.residualCache + residuals.residualObjects;
  const passed =
    receipt.status === "COMPLETED" &&
    residualTotal === 0 &&
    residuals.tokenUsableAfter === 0 &&
    residuals.auditPlainSubject === 0 &&
    completionHours <= req.max_completion_hours;

  if (params.store !== undefined) {
    await params.store.runs.create({
      run_id: runId,
      run_kind: "inspect",
      env_mode: params.policy?.appEnv ?? "local",
      region_code: req.region_code,
      evidence_mode: "MOCK",
      suite_run_id: null,
      fixture_id: `deletion:${userId}`,
      stop_at_step: null,
      git_sha: "0000000",
      config_version: "local-dev",
      status: passed ? "completed" : "failed",
      ephemeral_task_id: `tsk_${runId}`,
      started_at_epoch_ms: startedMs,
      finished_at_epoch_ms: finishedMs,
      duration_ms: elapsedMs,
      cost_micros: 0,
      retention_expires_at_epoch_ms: finishedMs + THIRTY_DAYS_MS,
    });
  }

  return {
    run_id: runId,
    caller_source: "workbench_deletion",
    region_code: req.region_code,
    test_account_id: userId,
    passed,
    erasure_status: receipt.status,
    residual_db_records: residuals.residualDb,
    residual_cache_records: residuals.residualCache,
    residual_object_records: residuals.residualObjects,
    residual_total: residualTotal,
    token_usable_after: residuals.tokenUsableAfter,
    audit_plain_subject: residuals.auditPlainSubject,
    completion_hours: completionHours,
    elapsed_ms: elapsedMs,
  };
}
