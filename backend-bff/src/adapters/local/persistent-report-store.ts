import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  type BffError,
  type RegionCode,
  RegionCodeSchema,
  type Result,
  type SubscriptionTier,
  SubscriptionTierSchema,
} from "../../domain/contracts";
import type { PublicAudioCacheStats } from "./disk-dual-domain-cache";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";

const MAX_PERSISTED_RUNS = 200;

export const TEST_RUN_KINDS = [
  "QUALITY_PIPELINE",
  "CONCURRENCY_LOAD",
  "SECURITY_REDLINES",
  "COST_SIMULATION",
  "BASELINE_SUITE",
] as const;
export const TestRunKindSchema = z.enum(TEST_RUN_KINDS);
export type TestRunKind = z.infer<typeof TestRunKindSchema>;

export const GATE_VERDICTS = ["PASS", "WARN", "FAIL"] as const;
export const GateVerdictSchema = z.enum(GATE_VERDICTS);
export type GateVerdict = z.infer<typeof GateVerdictSchema>;

export const TEST_DIMENSION_KEYS = [
  "FUNCTIONAL",
  "AI_ACOUSTIC_QUALITY",
  "SECURITY_REDLINES",
  "CONCURRENCY_CACHE",
  "FINOPS_COST",
] as const;
export const TestDimensionKeySchema = z.enum(TEST_DIMENSION_KEYS);
export type TestDimensionKey = z.infer<typeof TestDimensionKeySchema>;

const DIMENSION_LABELS: Readonly<Record<TestDimensionKey, string>> = {
  FUNCTIONAL: "核心功能链路",
  AI_ACOUSTIC_QUALITY: "编导与声学质量",
  SECURITY_REDLINES: "安全与合规红线",
  CONCURRENCY_CACHE: "并发与双域缓存",
  FINOPS_COST: "路由与算力成本",
};

const RUN_KIND_PRIMARY_DIMENSION: Readonly<Record<TestRunKind, TestDimensionKey>> = {
  BASELINE_SUITE: "FUNCTIONAL",
  QUALITY_PIPELINE: "AI_ACOUSTIC_QUALITY",
  SECURITY_REDLINES: "SECURITY_REDLINES",
  CONCURRENCY_LOAD: "CONCURRENCY_CACHE",
  COST_SIMULATION: "FINOPS_COST",
};

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  "api_key",
  "apiKey",
  "password",
  "access_token",
  "accessToken",
  "hmac_signing_key",
  "hmacSigningKey",
  "cookie",
  "secret",
]);

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /(?:^|[^a-zA-Z0-9])sk-[a-zA-Z0-9_-]{2,}/,
  /test123456/i,
  /bearer\s+[a-zA-Z0-9._-]{8,}/i,
  /pcr_(?:cn|global)_(?:region_issuer|payload_hmac)_secret/i,
];

const SAFE_RUN_ID_RE = /^[a-zA-Z0-9_-]{3,120}$/;
const IGNORED_VENDOR_IDS = new Set([
  "",
  "none",
  "n/a",
  "null",
  "undefined",
  "unconfigured",
  "auto_route",
]);
const NON_REAL_VENDOR_PREFIXES = ["ref_", "deterministic-", "offline-deterministic"] as const;
const MACOS_NATIVE_TTS_VENDOR_ID = "macos-native-say";

function isRecordObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function roundTo(val: number, decimals: number): number {
  if (!Number.isFinite(val)) {
    return 0;
  }
  return Number(val.toFixed(decimals));
}

function scanStringForSecretMarker(text: string): string | null {
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test(text)) {
      return `Payload contains prohibited plaintext secret marker (${pattern.source})`;
    }
  }
  return null;
}

function detectRawSecretViolation(val: unknown, depth = 0): string | null {
  if (depth > 8 || val === null || val === undefined) {
    return null;
  }
  if (typeof val === "string") {
    return scanStringForSecretMarker(val);
  }
  if (Array.isArray(val)) {
    return detectArraySecretViolation(val, depth);
  }
  if (isRecordObject(val)) {
    return detectObjectSecretViolation(val, depth);
  }
  return null;
}

function detectArraySecretViolation(items: readonly unknown[], depth: number): string | null {
  for (const item of items) {
    const hit = detectRawSecretViolation(item, depth + 1);
    if (hit) {
      return hit;
    }
  }
  return null;
}

function detectObjectSecretViolation(obj: Record<string, unknown>, depth: number): string | null {
  for (const [key, entryVal] of Object.entries(obj)) {
    if (
      FORBIDDEN_CREDENTIAL_KEYS.has(key) &&
      typeof entryVal === "string" &&
      entryVal.trim().length > 0
    ) {
      return `Payload contains prohibited credential field '${key}'`;
    }
    const hit = detectRawSecretViolation(entryVal, depth + 1);
    if (hit) {
      return hit;
    }
  }
  return null;
}

function generateRunId(createdAtMs: number): string {
  const randHex = crypto.randomBytes(3).toString("hex");
  return `run_${createdAtMs}_${randHex}`;
}

export const GateCheckItemSchema = z
  .object({
    dimension: TestDimensionKeySchema,
    check_id: z.string().trim().min(1).max(120),
    label: z.string().trim().min(1).max(240),
    status: GateVerdictSchema,
    observed: z.string().trim().min(1).max(400),
    threshold: z.string().trim().min(1).max(240),
  })
  .strip();
export type GateCheckItem = z.infer<typeof GateCheckItemSchema>;

export const VendorSummarySchema = z
  .object({
    llm_vendor_id: z.string().trim().max(120),
    tts_vendor_id: z.string().trim().max(120),
    prompt_version_id: z.string().trim().max(120),
  })
  .strip();
export type VendorSummary = z.infer<typeof VendorSummarySchema>;

const VendorSummaryInputSchema = z
  .object({
    llm_vendor_id: z.string().trim().max(120).nullable().optional(),
    tts_vendor_id: z.string().trim().max(120).nullable().optional(),
    prompt_version_id: z.string().trim().max(120).nullable().optional(),
  })
  .strip()
  .transform(
    (raw): VendorSummary => ({
      llm_vendor_id: raw.llm_vendor_id ?? "",
      tts_vendor_id: raw.tts_vendor_id ?? "",
      prompt_version_id: raw.prompt_version_id ?? "",
    }),
  );

export const TestRunMetricsSchema = z
  .object({
    total_requests: z.number().int().min(0),
    success_rate_pct: z.number().min(0).max(100),
    p50_latency_ms: z.number().min(0),
    p95_latency_ms: z.number().min(0),
    p99_latency_ms: z.number().min(0),
    rps: z.number().min(0),
    cache_hit_rate_pct: z.number().min(0).max(100),
    singleflight_saved_requests: z.number().int().min(0),
    sanity_pass_rate_pct: z.number().min(0).max(100),
    quality_score: z.number().min(0).max(100),
    acoustic_score: z.number().min(0).max(100),
    llm_cost_cny: z.number().min(0),
    tts_cost_cny: z.number().min(0),
    total_net_cost_cny: z.number().min(0),
    cache_saved_cost_cny: z.number().min(0),
    usd_to_cny_rate: z.number().gt(0).max(100),
    estimated_single_post_cost_cny: z.number().min(0),
  })
  .strip();
export type TestRunMetrics = z.infer<typeof TestRunMetricsSchema>;

const OptionalMetricNum = z.number().min(0).max(10_000_000).nullable().optional();
const OptionalPctNum = z.number().min(0).max(100).nullable().optional();

function metricOrDefault(
  val: number | null | undefined,
  fallback: number,
  decimals: number,
): number {
  const chosen = val === null || val === undefined ? fallback : val;
  return roundTo(chosen, decimals);
}

function intMetricOrDefault(val: number | null | undefined, fallback: number): number {
  return val === null || val === undefined ? fallback : val;
}

const TestRunMetricsInputSchema = z
  .object({
    total_requests: z.number().int().min(0).max(1_000_000).nullable().optional(),
    success_rate_pct: OptionalPctNum,
    p50_latency_ms: OptionalMetricNum,
    p95_latency_ms: OptionalMetricNum,
    p99_latency_ms: OptionalMetricNum,
    rps: OptionalMetricNum,
    cache_hit_rate_pct: OptionalPctNum,
    singleflight_saved_requests: z.number().int().min(0).max(1_000_000).nullable().optional(),
    sanity_pass_rate_pct: OptionalPctNum,
    quality_score: z.number().min(0).max(100).nullable().optional(),
    acoustic_score: z.number().min(0).max(100).nullable().optional(),
    llm_cost_cny: OptionalMetricNum,
    tts_cost_cny: OptionalMetricNum,
    total_net_cost_cny: OptionalMetricNum,
    cache_saved_cost_cny: OptionalMetricNum,
    usd_to_cny_rate: z.number().gt(0).max(100).nullable().optional(),
    estimated_single_post_cost_cny: OptionalMetricNum,
  })
  .strip()
  .transform((m): TestRunMetrics => {
    const llmCost = metricOrDefault(m.llm_cost_cny, 0, 6);
    const ttsCost = metricOrDefault(m.tts_cost_cny, 0, 6);
    const totalNet = metricOrDefault(m.total_net_cost_cny, llmCost + ttsCost, 6);
    return {
      total_requests: intMetricOrDefault(m.total_requests, 1),
      success_rate_pct: metricOrDefault(m.success_rate_pct, 100, 2),
      p50_latency_ms: metricOrDefault(m.p50_latency_ms, 0, 2),
      p95_latency_ms: metricOrDefault(m.p95_latency_ms, 0, 2),
      p99_latency_ms: metricOrDefault(m.p99_latency_ms, 0, 2),
      rps: metricOrDefault(m.rps, 0, 2),
      cache_hit_rate_pct: metricOrDefault(m.cache_hit_rate_pct, 0, 2),
      singleflight_saved_requests: intMetricOrDefault(m.singleflight_saved_requests, 0),
      sanity_pass_rate_pct: metricOrDefault(m.sanity_pass_rate_pct, 100, 2),
      quality_score: metricOrDefault(m.quality_score, 0, 2),
      acoustic_score: metricOrDefault(m.acoustic_score, 0, 2),
      llm_cost_cny: llmCost,
      tts_cost_cny: ttsCost,
      total_net_cost_cny: totalNet,
      cache_saved_cost_cny: metricOrDefault(m.cache_saved_cost_cny, 0, 6),
      usd_to_cny_rate: metricOrDefault(m.usd_to_cny_rate, 7.2, 4),
      estimated_single_post_cost_cny: metricOrDefault(
        m.estimated_single_post_cost_cny,
        totalNet,
        6,
      ),
    };
  });

export const TestRunRecordSchema = z
  .object({
    run_id: z.string().regex(SAFE_RUN_ID_RE),
    created_at_ms: z.number().int().positive(),
    run_kind: TestRunKindSchema,
    title: z.string().trim().min(1).max(200),
    actor_account_id: z.string().trim().min(1).max(120),
    region_code: RegionCodeSchema,
    subscription_tier: SubscriptionTierSchema,
    post_id: z.string().trim().max(160),
    vendor_summary: VendorSummarySchema,
    gate_status: GateVerdictSchema,
    summary_note: z.string().trim().max(600),
    gate_checks: z.array(GateCheckItemSchema).max(100),
    metrics: TestRunMetricsSchema,
  })
  .strip();
export type TestRunRecord = z.infer<typeof TestRunRecordSchema>;

const CreateTestRunObjectSchema = z
  .object({
    run_id: z.string().trim().regex(SAFE_RUN_ID_RE).optional(),
    created_at_ms: z.number().int().positive().optional(),
    run_kind: TestRunKindSchema,
    title: z.string().trim().min(1).max(200),
    actor_account_id: z.string().trim().min(1).max(120).optional(),
    region_code: RegionCodeSchema.optional(),
    subscription_tier: SubscriptionTierSchema.optional(),
    post_id: z.string().trim().max(160).optional(),
    vendor_summary: VendorSummaryInputSchema.optional(),
    gate_status: GateVerdictSchema,
    summary_note: z.string().trim().max(600).optional(),
    gate_checks: z.array(GateCheckItemSchema).max(100).optional(),
    metrics: TestRunMetricsInputSchema.optional(),
  })
  .strip();

export const CreateTestRunInputSchema = z
  .unknown()
  .superRefine((rawVal, ctx) => {
    const secretViolation = detectRawSecretViolation(rawVal);
    if (secretViolation) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: secretViolation });
    }
  })
  .pipe(CreateTestRunObjectSchema)
  .transform((parsed): TestRunRecord => {
    const createdAtMs = parsed.created_at_ms ?? Date.now();
    const runId = parsed.run_id ?? generateRunId(createdAtMs);
    return {
      run_id: runId,
      created_at_ms: createdAtMs,
      run_kind: parsed.run_kind,
      title: parsed.title,
      actor_account_id: parsed.actor_account_id ?? "usr_test_bench",
      region_code: parsed.region_code ?? "Global-Region",
      subscription_tier: parsed.subscription_tier ?? "PRO",
      post_id: parsed.post_id ?? "pub_espresso_maintenance_01",
      vendor_summary: parsed.vendor_summary ?? {
        llm_vendor_id: "",
        tts_vendor_id: "",
        prompt_version_id: "",
      },
      gate_status: parsed.gate_status,
      summary_note: parsed.summary_note ?? "",
      gate_checks: parsed.gate_checks ?? [],
      metrics: parsed.metrics ?? TestRunMetricsInputSchema.parse({}),
    };
  });
export type CreateTestRunInput = z.input<typeof CreateTestRunObjectSchema>;

export interface DashboardKpis {
  readonly total_runs: number;
  readonly pass_runs: number;
  readonly warn_runs: number;
  readonly fail_runs: number;
  readonly gate_pass_rate_pct: number;
  readonly latest_redline_status: GateVerdict | null;
  readonly latest_p95_latency_ms: number;
  readonly avg_cache_hit_rate_pct: number;
  readonly cumulative_net_cost_cny: number;
  readonly cumulative_saved_cost_cny: number;
  readonly usd_to_cny_rate: number;
  readonly registered_users_count: number;
  readonly public_cache_entries: number;
  readonly public_cache_bytes: number;
}

export interface LatencyTrendPoint {
  readonly run_id: string;
  readonly label: string;
  readonly created_at_ms: number;
  readonly run_kind: TestRunKind;
  readonly p50_latency_ms: number;
  readonly p95_latency_ms: number;
  readonly p99_latency_ms: number;
}

export interface CostBreakdownPoint {
  readonly run_id: string;
  readonly label: string;
  readonly created_at_ms: number;
  readonly llm_cost_cny: number;
  readonly tts_cost_cny: number;
  readonly cache_saved_cost_cny: number;
}

export interface DimensionHealthPoint {
  readonly dimension: TestDimensionKey;
  readonly label: string;
  readonly pass_count: number;
  readonly warn_count: number;
  readonly fail_count: number;
  readonly pass_rate_pct: number;
}

export interface VendorComparisonRow {
  readonly vendor_key: string;
  readonly vendor_type: "LLM" | "TTS";
  readonly sample_runs: number;
  readonly avg_p95_latency_ms: number;
  readonly avg_success_rate_pct: number;
  readonly avg_single_post_cost_cny: number;
}

export interface AllowedDashboardVendors {
  readonly llmVendorIds?: ReadonlySet<string>;
  readonly ttsVendorIds?: ReadonlySet<string>;
}

export interface DashboardSummaryResponse {
  readonly has_real_runs: boolean;
  readonly kpis: DashboardKpis;
  readonly latency_trend_series: readonly LatencyTrendPoint[];
  readonly cost_breakdown_series: readonly CostBreakdownPoint[];
  readonly dimension_health_series: readonly DimensionHealthPoint[];
  readonly vendor_comparison_rows: readonly VendorComparisonRow[];
}

interface DimensionMutableCounter {
  passCount: number;
  warnCount: number;
  failCount: number;
}

interface VendorMutableAccumulator {
  readonly vendorKey: string;
  readonly vendorType: "LLM" | "TTS";
  sampleRuns: number;
  sumP95LatencyMs: number;
  sumSuccessRatePct: number;
  sumSinglePostCostCny: number;
}

function incrementVerdictCounter(counter: DimensionMutableCounter, verdict: GateVerdict): void {
  if (verdict === "PASS") {
    counter.passCount += 1;
  } else if (verdict === "WARN") {
    counter.warnCount += 1;
  } else {
    counter.failCount += 1;
  }
}

function resolveLatestRedlineStatus(runsNewestFirst: readonly TestRunRecord[]): GateVerdict | null {
  const explicitRedline = runsNewestFirst.find((r) => r.run_kind === "SECURITY_REDLINES");
  if (explicitRedline) {
    return explicitRedline.gate_status;
  }
  for (const run of runsNewestFirst) {
    const redlineChecks = run.gate_checks.filter((c) => c.dimension === "SECURITY_REDLINES");
    if (redlineChecks.length > 0) {
      if (redlineChecks.some((c) => c.status === "FAIL")) {
        return "FAIL";
      }
      if (redlineChecks.some((c) => c.status === "WARN")) {
        return "WARN";
      }
      return "PASS";
    }
  }
  return null;
}

function buildDimensionHealthSeries(
  runsNewestFirst: readonly TestRunRecord[],
): DimensionHealthPoint[] {
  const counters = new Map<TestDimensionKey, DimensionMutableCounter>();
  for (const dim of TEST_DIMENSION_KEYS) {
    counters.set(dim, { passCount: 0, warnCount: 0, failCount: 0 });
  }

  for (const run of runsNewestFirst) {
    if (run.gate_checks.length === 0) {
      const fallbackDim = RUN_KIND_PRIMARY_DIMENSION[run.run_kind];
      const bucket = counters.get(fallbackDim);
      if (bucket) {
        incrementVerdictCounter(bucket, run.gate_status);
      }
      continue;
    }
    for (const check of run.gate_checks) {
      const bucket = counters.get(check.dimension);
      if (bucket) {
        incrementVerdictCounter(bucket, check.status);
      }
    }
  }

  return TEST_DIMENSION_KEYS.map((dim) => {
    const bucket = counters.get(dim) ?? { passCount: 0, warnCount: 0, failCount: 0 };
    const total = bucket.passCount + bucket.warnCount + bucket.failCount;
    return {
      dimension: dim,
      label: DIMENSION_LABELS[dim],
      pass_count: bucket.passCount,
      warn_count: bucket.warnCount,
      fail_count: bucket.failCount,
      pass_rate_pct: total > 0 ? roundTo((100 * bucket.passCount) / total, 2) : 0,
    };
  });
}

function isAllowedRealVendor(
  vendorType: "LLM" | "TTS",
  trimmedId: string,
  allowedVendors?: AllowedDashboardVendors,
): boolean {
  const lower = trimmedId.toLowerCase();
  if (IGNORED_VENDOR_IDS.has(lower)) {
    return false;
  }
  if (NON_REAL_VENDOR_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return false;
  }
  if (vendorType === "LLM") {
    return allowedVendors?.llmVendorIds ? allowedVendors.llmVendorIds.has(trimmedId) : true;
  }
  if (lower === MACOS_NATIVE_TTS_VENDOR_ID) {
    return true;
  }
  return allowedVendors?.ttsVendorIds ? allowedVendors.ttsVendorIds.has(trimmedId) : true;
}

function recordVendorSample(
  map: Map<string, VendorMutableAccumulator>,
  vendorType: "LLM" | "TTS",
  rawVendorId: string,
  metrics: TestRunMetrics,
  allowedVendors?: AllowedDashboardVendors,
): void {
  const trimmed = rawVendorId.trim();
  if (!isAllowedRealVendor(vendorType, trimmed, allowedVendors)) {
    return;
  }
  const compositeKey = `${vendorType}:${trimmed}`;
  const existing = map.get(compositeKey);
  if (existing) {
    existing.sampleRuns += 1;
    existing.sumP95LatencyMs += metrics.p95_latency_ms;
    existing.sumSuccessRatePct += metrics.success_rate_pct;
    existing.sumSinglePostCostCny += metrics.estimated_single_post_cost_cny;
    return;
  }
  map.set(compositeKey, {
    vendorKey: trimmed,
    vendorType,
    sampleRuns: 1,
    sumP95LatencyMs: metrics.p95_latency_ms,
    sumSuccessRatePct: metrics.success_rate_pct,
    sumSinglePostCostCny: metrics.estimated_single_post_cost_cny,
  });
}

function buildVendorComparisonRows(
  runsNewestFirst: readonly TestRunRecord[],
  allowedVendors?: AllowedDashboardVendors,
): VendorComparisonRow[] {
  const accumulators = new Map<string, VendorMutableAccumulator>();
  for (const run of runsNewestFirst) {
    recordVendorSample(
      accumulators,
      "LLM",
      run.vendor_summary.llm_vendor_id,
      run.metrics,
      allowedVendors,
    );
    recordVendorSample(
      accumulators,
      "TTS",
      run.vendor_summary.tts_vendor_id,
      run.metrics,
      allowedVendors,
    );
  }

  const rows: VendorComparisonRow[] = [...accumulators.values()].map((acc) => ({
    vendor_key: acc.vendorKey,
    vendor_type: acc.vendorType,
    sample_runs: acc.sampleRuns,
    avg_p95_latency_ms: roundTo(acc.sumP95LatencyMs / acc.sampleRuns, 2),
    avg_success_rate_pct: roundTo(acc.sumSuccessRatePct / acc.sampleRuns, 2),
    avg_single_post_cost_cny: roundTo(acc.sumSinglePostCostCny / acc.sampleRuns, 6),
  }));

  rows.sort(
    (a, b) =>
      b.sample_runs - a.sample_runs ||
      a.vendor_type.localeCompare(b.vendor_type) ||
      a.vendor_key.localeCompare(b.vendor_key),
  );
  return rows;
}

function formatTrendPointLabel(run: TestRunRecord, indexZeroBased: number): string {
  const compactTitle = run.title.length > 16 ? `${run.title.slice(0, 16)}…` : run.title;
  return `#${indexZeroBased + 1} ${compactTitle}`;
}

function buildKpisForRuns(params: {
  readonly runsNewestFirst: readonly TestRunRecord[];
  readonly publicCacheStats: PublicAudioCacheStats;
  readonly registeredUsersCount: number;
  readonly usdToCnyRate: number;
}): DashboardKpis {
  const { runsNewestFirst, publicCacheStats, registeredUsersCount } = params;
  const safeRate = params.usdToCnyRate > 0 ? roundTo(params.usdToCnyRate, 4) : 7.2;
  const totalRuns = runsNewestFirst.length;
  if (totalRuns === 0) {
    return {
      total_runs: 0,
      pass_runs: 0,
      warn_runs: 0,
      fail_runs: 0,
      gate_pass_rate_pct: 0,
      latest_redline_status: null,
      latest_p95_latency_ms: 0,
      avg_cache_hit_rate_pct: publicCacheStats.hit_rate_pct,
      cumulative_net_cost_cny: 0,
      cumulative_saved_cost_cny: 0,
      usd_to_cny_rate: safeRate,
      registered_users_count: registeredUsersCount,
      public_cache_entries: publicCacheStats.entry_count,
      public_cache_bytes: publicCacheStats.total_bytes,
    };
  }

  let passRuns = 0;
  let warnRuns = 0;
  let failRuns = 0;
  let sumCacheHitPct = 0;
  let sumNetCostCny = 0;
  let sumSavedCostCny = 0;

  for (const run of runsNewestFirst) {
    if (run.gate_status === "PASS") {
      passRuns += 1;
    } else if (run.gate_status === "WARN") {
      warnRuns += 1;
    } else {
      failRuns += 1;
    }
    sumCacheHitPct += run.metrics.cache_hit_rate_pct;
    sumNetCostCny += run.metrics.total_net_cost_cny;
    sumSavedCostCny += run.metrics.cache_saved_cost_cny;
  }

  const latestNonZeroP95 = runsNewestFirst.find((r) => r.metrics.p95_latency_ms > 0);
  const latestP95Ms =
    latestNonZeroP95?.metrics.p95_latency_ms ?? runsNewestFirst[0]?.metrics.p95_latency_ms ?? 0;

  return {
    total_runs: totalRuns,
    pass_runs: passRuns,
    warn_runs: warnRuns,
    fail_runs: failRuns,
    gate_pass_rate_pct: roundTo((100 * passRuns) / totalRuns, 2),
    latest_redline_status: resolveLatestRedlineStatus(runsNewestFirst),
    latest_p95_latency_ms: roundTo(latestP95Ms, 2),
    avg_cache_hit_rate_pct: roundTo(sumCacheHitPct / totalRuns, 2),
    cumulative_net_cost_cny: roundTo(sumNetCostCny, 6),
    cumulative_saved_cost_cny: roundTo(sumSavedCostCny, 6),
    usd_to_cny_rate: safeRate,
    registered_users_count: registeredUsersCount,
    public_cache_entries: publicCacheStats.entry_count,
    public_cache_bytes: publicCacheStats.total_bytes,
  };
}

export class PersistentTestReportStore {
  private readonly filePath: string;
  private runs: TestRunRecord[] = [];

  constructor(
    dataDir: string,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {
    this.filePath = path.join(dataDir, "test-reports", "runs.json");
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFileOrNullSync(this.filePath);
    if (!isRecordObject(parsed) || !Array.isArray(parsed.runs)) {
      this.flushToDisk();
      return;
    }
    const validRuns: TestRunRecord[] = [];
    for (const rawItem of parsed.runs) {
      if (detectRawSecretViolation(rawItem) !== null) {
        continue;
      }
      const checked = TestRunRecordSchema.safeParse(rawItem);
      if (checked.success) {
        validRuns.push(checked.data);
      }
    }
    validRuns.sort((a, b) => b.created_at_ms - a.created_at_ms);
    this.runs = validRuns.slice(0, MAX_PERSISTED_RUNS);
    this.flushToDisk();
  }

  private flushToDisk(): void {
    writeSecureJsonFileSync(this.filePath, {
      version: 1,
      runs: this.runs,
    });
  }

  private insertAndPersistRun(record: TestRunRecord): TestRunRecord {
    const deduplicated = this.runs.filter((existing) => existing.run_id !== record.run_id);
    const nextList = [record, ...deduplicated];
    nextList.sort((a, b) => b.created_at_ms - a.created_at_ms);
    this.runs = nextList.slice(0, MAX_PERSISTED_RUNS);
    this.flushToDisk();
    return record;
  }

  public get reportFilePath(): string {
    return this.filePath;
  }

  public listRuns(options?: {
    readonly kind?: TestRunKind;
    readonly actorAccountId?: string;
    readonly limit?: number;
  }): readonly TestRunRecord[] {
    let filtered: readonly TestRunRecord[] = this.runs;
    if (options?.kind) {
      filtered = filtered.filter((run) => run.run_kind === options.kind);
    }
    if (options?.actorAccountId) {
      filtered = filtered.filter((run) => run.actor_account_id === options.actorAccountId);
    }
    if (options?.limit !== undefined && Number.isFinite(options.limit)) {
      const cappedLimit = Math.min(MAX_PERSISTED_RUNS, Math.max(1, Math.floor(options.limit)));
      return filtered.slice(0, cappedLimit);
    }
    return [...filtered];
  }

  public createRun(rawInput: unknown, traceId: string): Result<TestRunRecord, BffError> {
    if (!isRecordObject(rawInput)) {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "INVALID_REPORT_RUN_PAYLOAD",
          message: "Report run payload must be a JSON object.",
          trace_id: traceId,
        },
      };
    }

    const withClockDefault =
      rawInput.created_at_ms === undefined
        ? { ...rawInput, created_at_ms: this.nowEpochMs() }
        : rawInput;

    const parsed = CreateTestRunInputSchema.safeParse(withClockDefault);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "INVALID_REPORT_RUN_PAYLOAD",
          message: parsed.error.issues.map((i) => i.message).join("; "),
          trace_id: traceId,
        },
      };
    }

    return { ok: true, value: this.insertAndPersistRun(parsed.data) };
  }

  public recordSystemRun(input: CreateTestRunInput): TestRunRecord {
    const withClock: CreateTestRunInput = {
      ...input,
      created_at_ms: input.created_at_ms ?? this.nowEpochMs(),
    };
    const record = CreateTestRunInputSchema.parse(withClock);
    return this.insertAndPersistRun(record);
  }

  public deleteRun(runId: string): boolean {
    const priorLen = this.runs.length;
    this.runs = this.runs.filter((run) => run.run_id !== runId);
    if (this.runs.length === priorLen) {
      return false;
    }
    this.flushToDisk();
    return true;
  }

  public clearRuns(options?: {
    readonly actorAccountId?: string;
  }): { readonly cleared: true; readonly cleared_count: number } {
    if (options?.actorAccountId) {
      const targetActor = options.actorAccountId;
      const priorLen = this.runs.length;
      this.runs = this.runs.filter((run) => run.actor_account_id !== targetActor);
      const clearedCount = priorLen - this.runs.length;
      if (clearedCount > 0) {
        this.flushToDisk();
      }
      return { cleared: true, cleared_count: clearedCount };
    }
    const count = this.runs.length;
    this.runs = [];
    this.flushToDisk();
    return { cleared: true, cleared_count: count };
  }

  public buildDashboardSummary(params: {
    readonly publicCacheStats: PublicAudioCacheStats;
    readonly registeredUsersCount: number;
    readonly usdToCnyRate: number;
    readonly allowedVendors?: AllowedDashboardVendors;
  }): DashboardSummaryResponse {
    const kpis = buildKpisForRuns({
      runsNewestFirst: this.runs,
      publicCacheStats: params.publicCacheStats,
      registeredUsersCount: params.registeredUsersCount,
      usdToCnyRate: params.usdToCnyRate,
    });

    if (this.runs.length === 0) {
      return {
        has_real_runs: false,
        kpis,
        latency_trend_series: [],
        cost_breakdown_series: [],
        dimension_health_series: [],
        vendor_comparison_rows: [],
      };
    }

    const chronological = [...this.runs].reverse();
    const latencyTrendSeries: LatencyTrendPoint[] = chronological.map((run, idx) => ({
      run_id: run.run_id,
      label: formatTrendPointLabel(run, idx),
      created_at_ms: run.created_at_ms,
      run_kind: run.run_kind,
      p50_latency_ms: run.metrics.p50_latency_ms,
      p95_latency_ms: run.metrics.p95_latency_ms,
      p99_latency_ms: run.metrics.p99_latency_ms,
    }));

    const costBreakdownSeries: CostBreakdownPoint[] = chronological.map((run, idx) => ({
      run_id: run.run_id,
      label: formatTrendPointLabel(run, idx),
      created_at_ms: run.created_at_ms,
      llm_cost_cny: run.metrics.llm_cost_cny,
      tts_cost_cny: run.metrics.tts_cost_cny,
      cache_saved_cost_cny: run.metrics.cache_saved_cost_cny,
    }));

    return {
      has_real_runs: true,
      kpis,
      latency_trend_series: latencyTrendSeries,
      cost_breakdown_series: costBreakdownSeries,
      dimension_health_series: buildDimensionHealthSeries(this.runs),
      vendor_comparison_rows: buildVendorComparisonRows(this.runs, params.allowedVendors),
    };
  }
}
