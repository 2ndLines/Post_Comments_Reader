import crypto from "node:crypto";
import {
  type AccountScenarioEventKind,
  AccountScenarioEventKindSchema,
  type AccountScenarioSnapshot,
  type RegionCode,
  RegionCodeSchema,
  type TierCode,
  TierCodeSchema,
} from "@pcr/contracts";
import {
  computeRemainingMc,
  InMemoryServerDatabase,
  loadRegionConfigSet,
  QuotaService,
} from "@pcr/server";
import { z } from "zod";
import type { TestbenchEnvPolicy } from "../env-policy.ts";
import type { TestbenchStorePorts } from "../store/ports.ts";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export const AccountScenarioEventSchema = z
  .object({
    event_kind: AccountScenarioEventKindSchema,
    transaction_id: z.string().min(1).max(128).optional(),
    notification_type: z.enum(["DID_RENEW", "INITIAL_BUY", "EXPIRED", "REFUND"]).optional(),
    target_tier: TierCodeSchema.optional(),
    grant_mc: z.number().int().min(0).optional(),
    billed_chars: z.number().int().min(0).optional(),
    audio_duration_ms: z.number().int().min(0).optional(),
    refund_mc: z.number().int().min(0).optional(),
    flag_key: z.string().min(1).max(64).optional(),
    flag_value: z.boolean().optional(),
    idempotency_key: z.string().min(1).max(128).optional(),
    expected_tier: TierCodeSchema.optional(),
    expected_remaining_mc: z.number().int().min(0).optional(),
    expected_delta_mc: z.number().int().optional(),
  })
  .strict();
export type AccountScenarioEvent = z.infer<typeof AccountScenarioEventSchema>;

export const AccountScenarioRequestSchema = z
  .object({
    region_code: RegionCodeSchema.default("CN-Region"),
    initial_tier: TierCodeSchema.default("FREE"),
    initial_balance_mc: z.number().int().min(0).default(5_000),
    test_cert_secret: z.string().min(8).max(128).default("tb-test-cert-secret-2026"),
    events: z.array(AccountScenarioEventSchema).min(1).max(100),
  })
  .strict();
export type AccountScenarioRequest = z.infer<typeof AccountScenarioRequestSchema>;

export interface AccountScenarioStepDetail {
  readonly snapshot: AccountScenarioSnapshot;
  readonly detail: string;
  readonly runtime_flags: Readonly<Record<string, boolean>>;
}

export interface AccountScenarioReport {
  readonly run_id: string;
  readonly caller_source: "workbench_account_scenario";
  readonly region_code: RegionCode;
  readonly test_account_id: string;
  readonly passed: boolean;
  readonly final_tier: TierCode;
  readonly final_remaining_mc: number;
  readonly total_duration_ms: number;
  readonly snapshots: readonly AccountScenarioSnapshot[];
  readonly step_details: readonly AccountScenarioStepDetail[];
  readonly runtime_flags: Readonly<Record<string, boolean>>;
}

interface ScenarioContext {
  readonly db: InMemoryServerDatabase;
  readonly quotaService: QuotaService;
  readonly userId: string;
  readonly billingPeriodKey: string;
  readonly regionCode: RegionCode;
  readonly testCertSecret: string;
  readonly processedTxIds: Set<string>;
  readonly runtimeFlags: Record<string, boolean>;
  currentTier: TierCode;
  lastJobIdempotencyKey: string;
  lastUsageId: string | null;
}

function signTestCertPayload(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

function verifyTestCertPayload(payload: string, signatureHex: string, secret: string): boolean {
  const expected = signTestCertPayload(payload, secret);
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signatureHex, "hex"));
}

async function readCurrentRemainingMc(ctx: ScenarioContext): Promise<number> {
  const bal = await ctx.db.withTransaction((tx) =>
    tx.lockQuotaBalance(ctx.userId, ctx.billingPeriodKey),
  );
  return bal !== null ? Math.max(0, computeRemainingMc(bal)) : 0;
}

async function handleAppStoreNotification(
  ctx: ScenarioContext,
  ev: AccountScenarioEvent,
  seq: number,
  now: Date,
): Promise<{ readonly deltaMc: number; readonly detail: string }> {
  const txId = ev.transaction_id ?? `tx_scn_${seq}`;
  const notifType = ev.notification_type ?? "DID_RENEW";
  const payload = JSON.stringify({ txId, notifType, targetTier: ev.target_tier ?? "PRO" });
  const sig = signTestCertPayload(payload, ctx.testCertSecret);
  if (!verifyTestCertPayload(payload, sig, ctx.testCertSecret)) {
    throw new Error("TEST_CERT_SIGNATURE_INVALID");
  }
  if (ctx.processedTxIds.has(txId)) {
    return { deltaMc: 0, detail: `Duplicate App Store notification ${txId} ignored` };
  }
  ctx.processedTxIds.add(txId);

  const nextTier: TierCode =
    notifType === "EXPIRED" || notifType === "REFUND" ? "FREE" : (ev.target_tier ?? "PRO");
  const grantMc = notifType === "EXPIRED" || notifType === "REFUND" ? 0 : (ev.grant_mc ?? 100_000);
  ctx.currentTier = nextTier;

  await ctx.db.withTransaction(async (tx) => {
    const existing = await tx.lockQuotaBalance(ctx.userId, ctx.billingPeriodKey);
    const nextGranted = (existing?.grantedMc ?? 0) + grantMc;
    await tx.upsertQuotaBalance({
      userId: ctx.userId,
      billingPeriodKey: ctx.billingPeriodKey,
      tier: nextTier,
      rateVersion: "rate-2026-11",
      grantedMc: nextGranted,
      usedMc: existing?.usedMc ?? 0,
      adjustmentMc: existing?.adjustmentMc ?? 0,
      updatedAt: now,
    });
  });

  return { deltaMc: grantMc, detail: `App Store ${notifType} -> tier=${nextTier}, +${grantMc} mc` };
}

async function handleCreateJob(
  ctx: ScenarioContext,
  ev: AccountScenarioEvent,
  seq: number,
): Promise<{ readonly deltaMc: number; readonly detail: string }> {
  const idemKey = ev.idempotency_key ?? `idem_job_${seq}`;
  ctx.lastJobIdempotencyKey = idemKey;
  const precheck = await ctx.quotaService.precheck(ctx.userId, ctx.billingPeriodKey);
  if (!precheck.allowed) {
    return { deltaMc: 0, detail: "Precheck blocked: remaining_mc=0" };
  }
  const providerId = ctx.runtimeFlags.force_backup_tts
    ? ctx.regionCode === "CN-Region"
      ? "volcengine"
      : "elevenlabs"
    : ctx.regionCode === "CN-Region"
      ? "dashscope"
      : "openai";
  const modelId = providerId === "dashscope" ? "cosyvoice-v2" : "gpt-4o-mini-tts";
  const out = await ctx.quotaService.settleCall({
    idempotencyKey: idemKey,
    ephemeralTaskId: `tsk_scn_${seq}`,
    userId: ctx.userId,
    billingPeriodKey: ctx.billingPeriodKey,
    callerSource: "client_stream_tts",
    regionCode: ctx.regionCode,
    stage: "tts",
    seq,
    channel: "tts",
    cacheDomain: "PUBLIC",
    providerId,
    modelId,
    metrics: {
      billedChars: ev.billed_chars ?? 120,
      audioDurationMs: ev.audio_duration_ms ?? 6_000,
    },
    reason: "scenario_create_job",
  });
  ctx.lastUsageId = out.usageId;
  return { deltaMc: -out.deltaMc, detail: `Settled TTS (${providerId}) debit=${out.deltaMc} mc` };
}

function resolveRegionPrimaryTts(regionCode: RegionCode): {
  readonly providerId: string;
  readonly modelId: string;
} {
  return regionCode === "CN-Region"
    ? { providerId: "dashscope", modelId: "cosyvoice-v2" }
    : { providerId: "openai", modelId: "gpt-4o-mini-tts" };
}

async function handleReplayListen(ctx: ScenarioContext, seq: number) {
  const primary = resolveRegionPrimaryTts(ctx.regionCode);
  const out = await ctx.quotaService.settleCall({
    idempotencyKey: `idem_replay_${seq}`,
    ephemeralTaskId: `tsk_rep_${seq}`,
    userId: ctx.userId,
    billingPeriodKey: ctx.billingPeriodKey,
    callerSource: "client_stream_tts",
    regionCode: ctx.regionCode,
    stage: "cache_hit",
    seq,
    channel: "tts",
    isSameAccountReplay: true,
    providerId: primary.providerId,
    modelId: primary.modelId,
    metrics: { billedChars: 120, audioDurationMs: 6_000 },
    reason: "scenario_replay_listen",
  });
  return { deltaMc: -out.deltaMc, detail: `Replay listen debit=${out.deltaMc} mc` };
}

async function handleDuplicateDelivery(
  ctx: ScenarioContext,
  ev: AccountScenarioEvent,
  seq: number,
) {
  const primary = resolveRegionPrimaryTts(ctx.regionCode);
  const out = await ctx.quotaService.settleCall({
    idempotencyKey: ev.idempotency_key ?? ctx.lastJobIdempotencyKey,
    ephemeralTaskId: `tsk_dup_${seq}`,
    userId: ctx.userId,
    billingPeriodKey: ctx.billingPeriodKey,
    callerSource: "client_stream_tts",
    regionCode: ctx.regionCode,
    stage: "tts",
    seq,
    channel: "tts",
    providerId: primary.providerId,
    modelId: primary.modelId,
    metrics: { billedChars: 120, audioDurationMs: 6_000 },
    reason: "scenario_duplicate_delivery",
  });
  return {
    deltaMc: out.duplicated ? 0 : -out.deltaMc,
    detail: `Duplicate delivery duplicated=${String(out.duplicated)} debit=${out.deltaMc} mc`,
  };
}

async function handleQuotaExhausted(ctx: ScenarioContext, seq: number) {
  const primary = resolveRegionPrimaryTts(ctx.regionCode);
  const remaining = await readCurrentRemainingMc(ctx);
  if (remaining > 0) {
    const exhaustChars = Math.max(50_000, remaining * 4);
    await ctx.quotaService.settleCall({
      idempotencyKey: `idem_exhaust_${seq}`,
      ephemeralTaskId: `tsk_exh_${seq}`,
      userId: ctx.userId,
      billingPeriodKey: ctx.billingPeriodKey,
      callerSource: "client_stream_tts",
      regionCode: ctx.regionCode,
      stage: "tts",
      seq,
      channel: "tts",
      providerId: primary.providerId,
      modelId: primary.modelId,
      metrics: { billedChars: exhaustChars, audioDurationMs: 120_000 },
      reason: "scenario_midrun_exhaust",
    });
  }
  const after = await readCurrentRemainingMc(ctx);
  return { deltaMc: after - remaining, detail: `Mid-run quota exhausted remaining=${after} mc` };
}

async function handleIntegrityRefund(ctx: ScenarioContext, ev: AccountScenarioEvent, seq: number) {
  const refundMc = ev.refund_mc ?? 500;
  const out = await ctx.quotaService.refund({
    refundIdempotencyKey: `ref_${seq}`,
    userId: ctx.userId,
    billingPeriodKey: ctx.billingPeriodKey,
    originalUsageId: ctx.lastUsageId,
    refundMc,
    reason: "integrity_failure_refund",
  });
  return { deltaMc: out.refundedMc, detail: `Integrity failure refund +${out.refundedMc} mc` };
}

async function handleSingleScenarioEvent(
  ctx: ScenarioContext,
  ev: AccountScenarioEvent,
  seq: number,
  now: Date,
): Promise<{ readonly deltaMc: number; readonly detail: string }> {
  const handlers: Readonly<
    Record<
      AccountScenarioEventKind,
      () => Promise<{ readonly deltaMc: number; readonly detail: string }>
    >
  > = {
    app_store_notification: () => handleAppStoreNotification(ctx, ev, seq, now),
    create_job: () => handleCreateJob(ctx, ev, seq),
    replay_listen: () => handleReplayListen(ctx, seq),
    duplicate_delivery: () => handleDuplicateDelivery(ctx, ev, seq),
    quota_exhausted: () => handleQuotaExhausted(ctx, seq),
    integrity_failure_report: () => handleIntegrityRefund(ctx, ev, seq),
    runtime_flag_toggle: async () => {
      const flagKey = ev.flag_key ?? "force_backup_tts";
      const flagVal = ev.flag_value ?? true;
      ctx.runtimeFlags[flagKey] = flagVal;
      return { deltaMc: 0, detail: `Runtime flag ${flagKey}=${String(flagVal)}` };
    },
  };
  return handlers[ev.event_kind]();
}

function checkSnapshotMatchesExpected(
  ev: AccountScenarioEvent,
  tier: TierCode,
  remainingMc: number,
  deltaMc: number,
): boolean {
  if (ev.expected_tier !== undefined && ev.expected_tier !== tier) {
    return false;
  }
  if (ev.expected_remaining_mc !== undefined && ev.expected_remaining_mc !== remainingMc) {
    return false;
  }
  if (ev.expected_delta_mc !== undefined && ev.expected_delta_mc !== deltaMc) {
    return false;
  }
  return true;
}

export async function runAccountScenario(params: {
  readonly rawPayload: unknown;
  readonly policy?: TestbenchEnvPolicy;
  readonly store?: TestbenchStorePorts;
  readonly nowMs?: () => number;
}): Promise<AccountScenarioReport> {
  const req = AccountScenarioRequestSchema.parse(params.rawPayload);
  const nowFn = params.nowMs ?? Date.now;
  const startedMs = nowFn();
  const runId = `acc_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  const userId = `tb-acct-${runId}`;
  const billingPeriodKey = "2026-11";
  const regionCfg = loadRegionConfigSet(req.region_code);
  const db = new InMemoryServerDatabase();

  await db.withTransaction(async (tx) => {
    await tx.createUser({
      userId,
      homeRegion: req.region_code,
      status: "ACTIVE",
      supportCode: `SUP-${runId.slice(-6)}`,
      emailHash: null,
      emailEnc: null,
      createdAt: new Date(startedMs),
      erasedAt: null,
    });
    await tx.upsertQuotaBalance({
      userId,
      billingPeriodKey,
      tier: req.initial_tier,
      rateVersion: "rate-2026-11",
      grantedMc: req.initial_balance_mc,
      usedMc: 0,
      adjustmentMc: 0,
      updatedAt: new Date(startedMs),
    });
  });

  const quotaService = new QuotaService({
    db,
    vendorPricing: regionCfg.vendorPricing,
    creditRates: regionCfg.creditRates,
    quotasConfig: regionCfg.quotas,
    priceVersion: "price-2026-11",
    rateVersion: "rate-2026-11",
    nowMs: nowFn,
  });

  const ctx: ScenarioContext = {
    db,
    quotaService,
    userId,
    billingPeriodKey,
    regionCode: req.region_code,
    testCertSecret: req.test_cert_secret,
    processedTxIds: new Set(),
    runtimeFlags: {},
    currentTier: req.initial_tier,
    lastJobIdempotencyKey: "idem_initial",
    lastUsageId: null,
  };

  const snapshots: AccountScenarioSnapshot[] = [];
  const stepDetails: AccountScenarioStepDetail[] = [];

  for (let i = 0; i < req.events.length; i += 1) {
    const ev = req.events[i];
    if (ev === undefined) {
      continue;
    }
    const stepNow = new Date(nowFn() + i * 1_000);
    const outcome = await handleSingleScenarioEvent(ctx, ev, i, stepNow);
    const remainingMc = await readCurrentRemainingMc(ctx);
    const matchedExpected = checkSnapshotMatchesExpected(
      ev,
      ctx.currentTier,
      remainingMc,
      outcome.deltaMc,
    );
    const snapshot: AccountScenarioSnapshot = {
      step_seq: i,
      event_kind: ev.event_kind as AccountScenarioEventKind,
      tier_code: ctx.currentTier,
      remaining_mc: remainingMc,
      ledger_delta_mc: outcome.deltaMc,
      matched_expected: matchedExpected,
    };
    snapshots.push(snapshot);
    stepDetails.push({
      snapshot,
      detail: outcome.detail,
      runtime_flags: { ...ctx.runtimeFlags },
    });
  }

  const finishedMs = nowFn();
  const finalRemainingMc = await readCurrentRemainingMc(ctx);
  const report: AccountScenarioReport = {
    run_id: runId,
    caller_source: "workbench_account_scenario",
    region_code: req.region_code,
    test_account_id: userId,
    passed: snapshots.every((s) => s.matched_expected),
    final_tier: ctx.currentTier,
    final_remaining_mc: finalRemainingMc,
    total_duration_ms: Math.max(0, finishedMs - startedMs),
    snapshots,
    step_details: stepDetails,
    runtime_flags: { ...ctx.runtimeFlags },
  };

  if (params.store !== undefined) {
    await params.store.runs.create({
      run_id: runId,
      run_kind: "account_scenario",
      env_mode: params.policy?.appEnv ?? "local",
      region_code: req.region_code,
      evidence_mode: "MOCK",
      suite_run_id: null,
      fixture_id: null,
      stop_at_step: null,
      git_sha: "0000000",
      config_version: "local-dev",
      status: report.passed ? "completed" : "failed",
      ephemeral_task_id: `tsk_${runId}`,
      started_at_epoch_ms: startedMs,
      finished_at_epoch_ms: finishedMs,
      duration_ms: report.total_duration_ms,
      cost_micros: 0,
      retention_expires_at_epoch_ms: finishedMs + THIRTY_DAYS_MS,
    });
  }

  return report;
}
