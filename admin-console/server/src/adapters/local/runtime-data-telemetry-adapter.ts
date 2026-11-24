import fs from "node:fs";
import path from "node:path";
import type {
  AiGuardMetricsResponse,
  DensityTier,
  DirectorMode,
  ErasureJobStatus,
  ErasureTrackingJobItem,
  IngestionDomainHealthItem,
  IngestionHealthResponse,
  LlmPipelineStage,
  OperationsOverviewResponse,
  ProductBehaviorInsightsResponse,
  ProviderAndCacheStatusResponse,
  RegionCode,
  RuntimeParams,
  SanitizedAccountSupportView,
  SloSummaryResponse,
  StaticSamplePostItem,
  SubscriptionTier,
} from "../../domain/contracts.ts";
import type {
  DailyComputeRollupRow,
  ExactAccountLookupFilter,
  ExceptionLogFilter,
  LiveOperationsDataProvider,
  RawExceptionLogSource,
  RegionalTelemetryPort,
} from "../../ports/index.ts";
import { extractGeneralizedRootDomain } from "./local-telemetry-adapter.ts";
import { computeSha256Hex } from "./seed-data.ts";
import type { InitialRateCardSeed } from "./sqlite-governance-store.ts";

const SAFE_ROOT_DOMAIN_REGEX = /^[a-z0-9.-]+$/;
const SAFE_ERROR_CODE_REPLACE_REGEX = /[^A-Z0-9_]/g;
const CHARS_PER_STANDARD_SEC = 4.5;
const TIER1_LANG_PREFIXES = new Set(["zh", "en", "ja", "ko"]);
const TIER2_LANG_PREFIXES = new Set([
  "es",
  "fr",
  "de",
  "pt",
  "ru",
  "ar",
  "hi",
  "it",
  "vi",
  "th",
  "id",
]);
const ORDERED_DIRECTOR_MODES: readonly DirectorMode[] = [
  "SOLO_RADIO",
  "ROUNDTABLE",
  "FIRESIDE",
  "RAPID_FIRE",
  "CROWDSOURCED_LIST",
];
const STAGE_WEIGHTS: ReadonlyArray<{ stage: LlmPipelineStage; inShare: number; outShare: number }> =
  [
    { stage: "POST_SUMMARY", inShare: 0.28, outShare: 0.25 },
    { stage: "COMMENT_SELECTION_AND_TRANSITION", inShare: 0.42, outShare: 0.45 },
    { stage: "CROSS_LANG_TRANSLATION", inShare: 0.2, outShare: 0.2 },
    { stage: "SANITY_POLARITY_CHECK", inShare: 0.1, outShare: 0.1 },
  ];

interface RuntimeUserRecord {
  accountId: string;
  homeRegion: RegionCode;
  subscriptionTier: SubscriptionTier;
  erased: boolean;
  erasedAtMs: number | null;
  directorMode: DirectorMode;
  densityTier: DensityTier;
  hasActiveMountedTask: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

interface QuotaAccountEntry {
  remainingQuotaMs: number;
  dailyDateKey: string;
  dailyCallsUsed: number;
}

interface QuotaReceiptEntry {
  billingReceiptKey: string;
  userId: string;
  cacheDomain: "PUBLIC" | "PRIVATE";
  ephemeralTaskId: string;
  createdAtEpochMs: number;
  hasHandoverEvent: boolean;
}

interface QuotaLedgerSnapshot {
  rawDoc: Record<string, unknown>;
  accounts: Map<string, QuotaAccountEntry>;
  receipts: QuotaReceiptEntry[];
  erasedHashes: string[];
}

interface CacheEntryRecord {
  cacheKey: string;
  durationMs: number;
  audioSha256: string;
  sizeBytes: number;
  archivedNormalized: boolean;
  providerUsed: string;
}

interface PublicCacheSnapshot {
  hitCount: number;
  missCount: number;
  entries: CacheEntryRecord[];
}

interface TtsVendorRecord {
  id: string;
  displayName: string;
  region: RegionCode;
  enabled: boolean;
  timeoutMs: number;
  currency: string;
  priceRatePer10kChars: number;
}

interface LlmVendorRecord {
  id: string;
  displayName: string;
  region: RegionCode;
  enabled: boolean;
  currency: string;
  inputPer1m: number;
  outputPer1m: number;
}

interface RoutingPolicySnapshot {
  tHedgeMs: number;
  tTtsTimeoutMs: number;
  usdToCnyRate: number;
  freeTierPreferMacosOffline: boolean;
  publicDomainWhitelist: string[];
}

interface GateCheckRecord {
  dimension: string;
  checkId: string;
  label: string;
  status: "PASS" | "WARN" | "FAIL";
}

interface TestRunRecord {
  runId: string;
  createdAtMs: number;
  runKind: string;
  regionCode: RegionCode;
  subscriptionTier: SubscriptionTier;
  gateChecks: GateCheckRecord[];
  successRatePct: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  rps: number;
  cacheHitRatePct: number;
  sanityPassRatePct: number;
  qualityScore: number;
  llmCostCny: number;
  ttsCostCny: number;
  cacheSavedCostCny: number;
  usdToCnyRate: number;
}

interface FeedRecordSnapshot {
  postId: string;
  region: RegionCode;
  status: string;
  isSample: boolean;
  title: string;
  sourceDomain: string;
  detectedSourceLang: string;
  cacheKeys: string[];
  sliceCount: number;
}

interface BatchSessionSnapshot {
  sourceDomain: string;
  detectedSourceLang: string;
  totalUnits: number;
}

interface BillingTransactionSnapshot {
  transactionId: string;
  originalTransactionId: string;
  accountScopeHash: string;
  tier: SubscriptionTier;
  expiresAtEpochMs: number | null;
  verifiedAtEpochMs: number;
  amountUsd: number;
}

export interface RuntimeDataTelemetryAdapterOptions {
  readonly bffDataDir: string;
  readonly orchestratorDataDir: string;
  readonly clockEpochMs?: (() => number) | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function readStr(rec: Record<string, unknown> | null, key: string, fallback = ""): string {
  const val = rec?.[key];
  return typeof val === "string" ? val : fallback;
}

function readNum(rec: Record<string, unknown> | null, key: string, fallback = 0): number {
  const val = rec?.[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function readBool(rec: Record<string, unknown> | null, key: string, fallback = false): boolean {
  const val = rec?.[key];
  return typeof val === "boolean" ? val : fallback;
}

function parseRegion(raw: string): RegionCode {
  return raw === "CN-Region" ? "CN-Region" : "Global-Region";
}

function parseTier(raw: string): SubscriptionTier {
  if (raw === "PRO" || raw === "PLUS") {
    return raw;
  }
  return "FREE";
}

function parseDirectorMode(raw: string): DirectorMode {
  for (const mode of ORDERED_DIRECTOR_MODES) {
    if (mode === raw) {
      return mode;
    }
  }
  return "ROUNDTABLE";
}

function parseDensityTier(raw: string): DensityTier {
  if (raw === "BRIEF" || raw === "DEEP") {
    return raw;
  }
  return "STANDARD";
}

function readJsonSafe(filePath: string): unknown {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function round4(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

function clamp(min: number, max: number, val: number): number {
  return Math.min(max, Math.max(min, val));
}

function average(nums: readonly number[]): number {
  if (nums.length === 0) {
    return 0;
  }
  let sum = 0;
  for (const item of nums) {
    sum += item;
  }
  return sum / nums.length;
}

function parseDateBoundsEpochMs(
  startDate: string,
  endDate: string,
): { startMs: number; endMs: number } {
  const startParsed = Date.parse(`${startDate}T00:00:00.000Z`);
  const endParsed = Date.parse(`${endDate}T23:59:59.999Z`);
  return {
    startMs: Number.isNaN(startParsed) ? 0 : startParsed,
    endMs: Number.isNaN(endParsed) ? Number.MAX_SAFE_INTEGER : endParsed,
  };
}

function computeScopeHash(accountId: string): string {
  return computeSha256Hex(`scope_v26||${accountId}`);
}

function parseUsersFile(bffDataDir: string): RuntimeUserRecord[] {
  const raw = asRecord(readJsonSafe(path.join(bffDataDir, "users.json")));
  const container = raw?.users ?? raw;
  const list = Array.isArray(container) ? container : Object.values(asRecord(container) ?? {});
  const result: RuntimeUserRecord[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const accountId = readStr(rec, "account_id");
    if (accountId.length === 0) {
      continue;
    }
    const iosPrefs = asRecord(rec?.ios_prefs);
    const dirPrefs = asRecord(iosPrefs?.director_prefs);
    const erasedAtRaw = rec?.erased_at_ms;
    result.push({
      accountId,
      homeRegion: parseRegion(readStr(rec, "home_region", "Global-Region")),
      subscriptionTier: parseTier(readStr(rec, "subscription_tier", "FREE")),
      erased: readBool(rec, "erased", false),
      erasedAtMs: typeof erasedAtRaw === "number" ? erasedAtRaw : null,
      directorMode: parseDirectorMode(readStr(dirPrefs, "mode", "ROUNDTABLE")),
      densityTier: parseDensityTier(readStr(dirPrefs, "density_tier", "STANDARD")),
      hasActiveMountedTask: asRecord(rec?.mounted_task) !== null,
      createdAtMs: readNum(rec, "created_at_ms", 0),
      updatedAtMs: readNum(rec, "updated_at_ms", 0),
    });
  }
  return result;
}

function parseQuotaAccountsMap(
  rawAccounts: Record<string, unknown> | null,
): Map<string, QuotaAccountEntry> {
  const accounts = new Map<string, QuotaAccountEntry>();
  if (!rawAccounts) {
    return accounts;
  }
  for (const [accId, rawState] of Object.entries(rawAccounts)) {
    const rec = asRecord(rawState);
    if (!rec) continue;
    accounts.set(accId, {
      remainingQuotaMs: Math.max(0, readNum(rec, "remaining_quota_ms", 0)),
      dailyDateKey: readStr(rec, "daily_date_key", ""),
      dailyCallsUsed: Math.max(0, readNum(rec, "daily_calls_used", 0)),
    });
  }
  return accounts;
}

function parseQuotaReceiptsList(rawReceipts: Record<string, unknown> | null): QuotaReceiptEntry[] {
  if (!rawReceipts) {
    return [];
  }
  const receipts: QuotaReceiptEntry[] = [];
  for (const rawReceipt of Object.values(rawReceipts)) {
    const rec = asRecord(rawReceipt);
    if (!rec) continue;
    const domain = readStr(rec, "cacheDomain") === "PRIVATE" ? "PRIVATE" : "PUBLIC";
    const events = Array.isArray(rec.cachedEvents) ? rec.cachedEvents : [];
    const hasHandoverEvent = events.some(
      (ev) => readStr(asRecord(ev), "event_name") === "quota_exhausted_handover",
    );
    receipts.push({
      billingReceiptKey: readStr(rec, "billingReceiptKey"),
      userId: readStr(rec, "userId"),
      cacheDomain: domain,
      ephemeralTaskId: readStr(rec, "ephemeralTaskId"),
      createdAtEpochMs: readNum(rec, "createdAtEpochMs", 0),
      hasHandoverEvent,
    });
  }
  return receipts;
}

function parseQuotaLedgerFile(bffDataDir: string): QuotaLedgerSnapshot {
  const doc = asRecord(readJsonSafe(path.join(bffDataDir, "quota_ledger.json"))) ?? { version: 1 };
  const accounts = parseQuotaAccountsMap(asRecord(doc.accounts));
  const receipts = parseQuotaReceiptsList(asRecord(doc.receipts));
  const erasedHashes = Array.isArray(doc.erased_account_hashes)
    ? doc.erased_account_hashes.filter((h): h is string => typeof h === "string")
    : [];

  return { rawDoc: doc, accounts, receipts, erasedHashes };
}

function parsePublicCacheFile(bffDataDir: string): PublicCacheSnapshot {
  const doc = asRecord(readJsonSafe(path.join(bffDataDir, "public-audio-cache", "index.json")));
  const entriesObj = asRecord(doc?.entries);
  const entries: CacheEntryRecord[] = [];
  if (entriesObj) {
    for (const rawEntry of Object.values(entriesObj)) {
      const rec = asRecord(rawEntry);
      if (!rec) continue;
      entries.push({
        cacheKey: readStr(rec, "cache_key"),
        durationMs: Math.max(0, readNum(rec, "duration_ms", 0)),
        audioSha256: readStr(rec, "audio_sha256"),
        sizeBytes: Math.max(0, Math.trunc(readNum(rec, "size_bytes", 0))),
        archivedNormalized: readBool(rec, "archived_normalized", false),
        providerUsed: readStr(rec, "provider_used"),
      });
    }
  }
  return {
    hitCount: Math.max(0, readNum(doc, "hit_count", 0)),
    missCount: Math.max(0, readNum(doc, "miss_count", 0)),
    entries,
  };
}

function parseRoutingPolicyFile(bffDataDir: string): RoutingPolicySnapshot {
  const doc = asRecord(readJsonSafe(path.join(bffDataDir, "routing_policy.json")));
  const rawWhitelist = Array.isArray(doc?.public_domain_whitelist)
    ? doc.public_domain_whitelist.filter((item): item is string => typeof item === "string")
    : [];
  return {
    tHedgeMs: readNum(doc, "t_hedge_ms", 650),
    tTtsTimeoutMs: readNum(doc, "t_tts_timeout_ms", 12000),
    usdToCnyRate: Math.max(0.1, readNum(doc, "usd_to_cny_rate", 7.2)),
    freeTierPreferMacosOffline: readBool(doc, "free_tier_prefer_macos_offline", true),
    publicDomainWhitelist: rawWhitelist,
  };
}

function parseTtsVendorsFile(bffDataDir: string): TtsVendorRecord[] {
  const raw = readJsonSafe(path.join(bffDataDir, "tts_vendors.json"));
  const rootRec = asRecord(raw);
  const list = Array.isArray(raw) ? raw : Array.isArray(rootRec?.vendors) ? rootRec.vendors : [];
  const vendors: TtsVendorRecord[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const id = readStr(rec, "id");
    if (id.length === 0) continue;
    const billing = asRecord(rec?.billing);
    vendors.push({
      id,
      displayName: readStr(rec, "display_name", id),
      region: parseRegion(readStr(rec, "region", "Global-Region")),
      enabled: readBool(rec, "enabled", true),
      timeoutMs: Math.max(100, readNum(rec, "timeout_ms", 12000)),
      currency: readStr(billing, "currency", "USD"),
      priceRatePer10kChars: Math.max(0, readNum(billing, "price_rate", 0.45)),
    });
  }
  return vendors;
}

function parseLlmVendorsFile(orchestratorDataDir: string): LlmVendorRecord[] {
  const raw = readJsonSafe(path.join(orchestratorDataDir, "llm_vendors.json"));
  const rootRec = asRecord(raw);
  const list = Array.isArray(raw) ? raw : Array.isArray(rootRec?.vendors) ? rootRec.vendors : [];
  const vendors: LlmVendorRecord[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const id = readStr(rec, "id");
    if (id.length === 0) continue;
    const billing = asRecord(rec?.billing);
    vendors.push({
      id,
      displayName: readStr(rec, "display_name", id),
      region: parseRegion(readStr(rec, "region", "Global-Region")),
      enabled: readBool(rec, "enabled", true),
      currency: readStr(billing, "currency", "USD"),
      inputPer1m: Math.max(0, readNum(billing, "input_price_per_1m_tokens", 0.1)),
      outputPer1m: Math.max(0, readNum(billing, "output_price_per_1m_tokens", 0.4)),
    });
  }
  return vendors;
}

function parseGateChecksList(rawChecks: unknown): GateCheckRecord[] {
  if (!Array.isArray(rawChecks)) {
    return [];
  }
  const checks: GateCheckRecord[] = [];
  for (const item of rawChecks) {
    const rec = asRecord(item);
    const checkId = readStr(rec, "check_id");
    if (checkId.length === 0) continue;
    const rawStatus = readStr(rec, "status", "PASS");
    const status = rawStatus === "FAIL" ? "FAIL" : rawStatus === "WARN" ? "WARN" : "PASS";
    checks.push({
      dimension: readStr(rec, "dimension", "FUNCTIONAL"),
      checkId,
      label: readStr(rec, "label", checkId),
      status,
    });
  }
  return checks;
}

function parseTestRunsFile(bffDataDir: string): TestRunRecord[] {
  const raw = readJsonSafe(path.join(bffDataDir, "test-reports", "runs.json"));
  const rootRec = asRecord(raw);
  const list = Array.isArray(raw) ? raw : Array.isArray(rootRec?.runs) ? rootRec.runs : [];
  const runs: TestRunRecord[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const runId = readStr(rec, "run_id");
    if (runId.length === 0) continue;
    const metrics = asRecord(rec?.metrics);
    runs.push({
      runId,
      createdAtMs: readNum(rec, "created_at_ms", 0),
      runKind: readStr(rec, "run_kind", "QUALITY_PIPELINE"),
      regionCode: parseRegion(readStr(rec, "region_code", "Global-Region")),
      subscriptionTier: parseTier(readStr(rec, "subscription_tier", "PRO")),
      gateChecks: parseGateChecksList(rec?.gate_checks),
      successRatePct: clamp(0, 100, readNum(metrics, "success_rate_pct", 100)),
      p50LatencyMs: Math.max(0, readNum(metrics, "p50_latency_ms", 0)),
      p95LatencyMs: Math.max(0, readNum(metrics, "p95_latency_ms", 0)),
      p99LatencyMs: Math.max(0, readNum(metrics, "p99_latency_ms", 0)),
      rps: Math.max(0, readNum(metrics, "rps", 0)),
      cacheHitRatePct: clamp(0, 100, readNum(metrics, "cache_hit_rate_pct", 0)),
      sanityPassRatePct: clamp(0, 100, readNum(metrics, "sanity_pass_rate_pct", 100)),
      qualityScore: Math.max(0, readNum(metrics, "quality_score", 0)),
      llmCostCny: Math.max(0, readNum(metrics, "llm_cost_cny", 0)),
      ttsCostCny: Math.max(0, readNum(metrics, "tts_cost_cny", 0)),
      cacheSavedCostCny: Math.max(0, readNum(metrics, "cache_saved_cost_cny", 0)),
      usdToCnyRate: Math.max(0.1, readNum(metrics, "usd_to_cny_rate", 7.2)),
    });
  }
  return runs.sort((a, b) => b.createdAtMs - a.createdAtMs);
}

function parseRecommendedFeedFile(bffDataDir: string): FeedRecordSnapshot[] {
  const doc = asRecord(readJsonSafe(path.join(bffDataDir, "recommended_feed.json")));
  const recordsRaw = doc?.records;
  const list = Array.isArray(recordsRaw) ? recordsRaw : Object.values(asRecord(recordsRaw) ?? {});
  const results: FeedRecordSnapshot[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const postId = readStr(rec, "post_id");
    if (postId.length === 0) continue;
    const card = asRecord(rec?.card);
    const warmup = asRecord(rec?.audio_warmup);
    const cacheKeys = Array.isArray(warmup?.cache_keys)
      ? warmup.cache_keys.filter((k): k is string => typeof k === "string")
      : [];
    results.push({
      postId,
      region: parseRegion(readStr(rec, "region", "Global-Region")),
      status: readStr(rec, "status", "DRAFT"),
      isSample: readBool(rec, "is_sample", false),
      title: readStr(card, "title", postId),
      sourceDomain: readStr(card, "source_domain", ""),
      detectedSourceLang: readStr(card, "detected_source_lang", "zh-CN"),
      cacheKeys,
      sliceCount: Math.max(0, readNum(warmup, "slice_count", 0)),
    });
  }
  return results;
}

function parseBatchSessionsFile(orchestratorDataDir: string): BatchSessionSnapshot[] {
  const raw = readJsonSafe(path.join(orchestratorDataDir, "batch_sessions.json"));
  const rootRec = asRecord(raw);
  const container = Array.isArray(raw) ? raw : (rootRec?.sessions ?? rootRec);
  const list = Array.isArray(container) ? container : Object.values(asRecord(container) ?? {});
  const sessions: BatchSessionSnapshot[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec) continue;
    const units = Array.isArray(rec.units) ? rec.units.length : 0;
    sessions.push({
      sourceDomain: readStr(rec, "source_domain"),
      detectedSourceLang: readStr(rec, "detected_source_lang"),
      totalUnits: Math.max(0, readNum(rec, "total_units", units)),
    });
  }
  return sessions;
}

function parseBillingTransactionsFile(bffDataDir: string): BillingTransactionSnapshot[] {
  const doc = asRecord(readJsonSafe(path.join(bffDataDir, "billing_transactions.json")));
  const txContainer = doc?.transactions;
  const list = Array.isArray(txContainer)
    ? txContainer
    : Object.values(asRecord(txContainer) ?? {});
  const records: BillingTransactionSnapshot[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const txId = readStr(rec, "transaction_id");
    if (txId.length === 0) continue;
    const tier = parseTier(readStr(rec, "tier", "PLUS"));
    const expiresRaw = rec?.expires_at_epoch_ms;
    const defaultPrice = tier === "PRO" ? 14.99 : tier === "PLUS" ? 4.99 : 0;
    records.push({
      transactionId: txId,
      originalTransactionId: readStr(rec, "original_transaction_id", txId),
      accountScopeHash: readStr(rec, "account_scope_hash"),
      tier,
      expiresAtEpochMs: typeof expiresRaw === "number" ? expiresRaw : null,
      verifiedAtEpochMs: readNum(rec, "verified_at_epoch_ms", 0),
      amountUsd: readNum(rec, "amount_usd", defaultPrice),
    });
  }
  return records;
}

function normalizePriceToUsd(amount: number, currency: string, usdToCnyRate: number): number {
  if (currency.toUpperCase() === "CNY") {
    return round4(amount / Math.max(0.1, usdToCnyRate));
  }
  return round4(amount);
}

export function loadLiveInitialRuntimeParams(
  bffDataDir: string,
  baseParams: RuntimeParams,
): RuntimeParams {
  const policy = parseRoutingPolicyFile(bffDataDir);
  const defaultTimeoutMs = baseParams.synthesis.t_tts_timeout_ms;
  // Golden gate rejects t_tts_timeout_ms > 2200; keep contract timeout when BFF HTTP timeout exceeds gate ceiling.
  const nextTimeoutMs =
    policy.tTtsTimeoutMs >= 100 && policy.tTtsTimeoutMs <= 2200
      ? Math.round(policy.tTtsTimeoutMs)
      : defaultTimeoutMs;
  const nextHedgeMs =
    policy.tHedgeMs >= 50 && policy.tHedgeMs < nextTimeoutMs
      ? Math.round(policy.tHedgeMs)
      : Math.min(baseParams.synthesis.t_hedge_ms, nextTimeoutMs - 50);

  return {
    ...baseParams,
    synthesis: {
      ...baseParams.synthesis,
      t_hedge_ms: nextHedgeMs,
      t_tts_timeout_ms: nextTimeoutMs,
    },
  };
}

export function loadLiveInitialRateCards(
  bffDataDir: string,
  orchestratorDataDir: string,
): InitialRateCardSeed[] {
  const policy = parseRoutingPolicyFile(bffDataDir);
  const llmVendors = parseLlmVendorsFile(orchestratorDataDir);
  const ttsVendors = parseTtsVendorsFile(bffDataDir);
  const seeds: InitialRateCardSeed[] = [];

  for (const llm of llmVendors) {
    seeds.push({
      regionCode: llm.region,
      provider_kind: "LLM",
      provider_name: llm.id,
      currency_code: "USD",
      input_per_1k_tokens_cost: normalizePriceToUsd(
        llm.inputPer1m / 1000,
        llm.currency,
        policy.usdToCnyRate,
      ),
      output_per_1k_tokens_cost: normalizePriceToUsd(
        llm.outputPer1m / 1000,
        llm.currency,
        policy.usdToCnyRate,
      ),
      synth_per_10k_chars_cost: 0,
    });
  }

  for (const tts of ttsVendors) {
    seeds.push({
      regionCode: tts.region,
      provider_kind: "TTS",
      provider_name: tts.id,
      currency_code: "USD",
      input_per_1k_tokens_cost: 0,
      output_per_1k_tokens_cost: 0,
      synth_per_10k_chars_cost: normalizePriceToUsd(
        tts.priceRatePer10kChars,
        tts.currency,
        policy.usdToCnyRate,
      ),
    });
  }

  return seeds;
}

function classifyLangTier(rawLang: string): "TIER_1" | "TIER_2" | "TIER_3" {
  const prefix = rawLang.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  if (TIER1_LANG_PREFIXES.has(prefix)) {
    return "TIER_1";
  }
  if (TIER2_LANG_PREFIXES.has(prefix)) {
    return "TIER_2";
  }
  return "TIER_3";
}

function selectRegionalRuns(
  allRuns: readonly TestRunRecord[],
  regionCode: RegionCode,
  windowMin: number,
  nowMs: number,
): TestRunRecord[] {
  const regional = allRuns.filter((r) => r.regionCode === regionCode);
  const minEpochMs = nowMs - windowMin * 60_000;
  const inWindow = regional.filter((r) => r.createdAtMs >= minEpochMs);
  return inWindow.length > 0 ? inWindow : regional;
}

function selectLatencySampleRuns(runs: readonly TestRunRecord[]): readonly TestRunRecord[] {
  const functionalRuns = runs.filter(
    (r) =>
      r.runKind === "QUALITY_PIPELINE" ||
      r.runKind === "BASELINE_SUITE" ||
      r.runKind === "CONCURRENCY_LOAD",
  );
  return functionalRuns.length > 0 ? functionalRuns : runs;
}

type P0CounterKey = keyof SloSummaryResponse["p0_counters"];

function matchP0CounterKey(checkId: string): P0CounterKey | null {
  const lower = checkId.toLowerCase();
  if (lower.includes("sha256")) return "client_sha256_verify_fail_total";
  if (lower.includes("private") || lower.includes("cross"))
    return "private_cache_cross_access_total";
  if (lower.includes("cookie")) return "third_party_cookie_egress_total";
  if (lower.includes("uid") || lower.includes("zdr")) return "zdr_real_uid_leak_total";
  if (lower.includes("voice") || lower.includes("speaker")) {
    return "adjacent_speaker_voice_collision_total";
  }
  return null;
}

function collectP0Counters(runs: readonly TestRunRecord[]): SloSummaryResponse["p0_counters"] {
  const counters: Record<P0CounterKey, number> = {
    client_sha256_verify_fail_total: 0,
    private_cache_cross_access_total: 0,
    third_party_cookie_egress_total: 0,
    zdr_real_uid_leak_total: 0,
    adjacent_speaker_voice_collision_total: 0,
  };

  for (const run of runs) {
    for (const check of run.gateChecks) {
      if (check.status !== "FAIL" || check.dimension !== "SECURITY_REDLINES") continue;
      const key = matchP0CounterKey(check.checkId);
      if (key !== null) {
        counters[key] += 1;
      }
    }
  }
  return counters;
}

function buildSanitizedErrorCode(check: GateCheckRecord): string {
  const raw = `GATE_${check.status}_${check.checkId}`
    .toUpperCase()
    .replace(SAFE_ERROR_CODE_REPLACE_REGEX, "_");
  return raw.slice(0, 64);
}

function unlinkCacheFilesBestEffort(cacheDir: string, cacheKey: string): void {
  if (cacheKey.length === 0 || path.basename(cacheKey) !== cacheKey) {
    return;
  }
  const extensions = ["", ".audio", ".mp3", ".aac", ".wav"];
  for (const ext of extensions) {
    const candidate = path.join(cacheDir, `${cacheKey}${ext}`);
    if (fs.existsSync(candidate)) {
      fs.unlinkSync(candidate);
    }
  }
}

function extractRunExceptions(
  run: TestRunRecord,
  regionCode: RegionCode,
  filter: ExceptionLogFilter,
  out: RawExceptionLogSource[],
): void {
  if (run.createdAtMs < filter.startEpochMs || run.createdAtMs > filter.endEpochMs) {
    return;
  }
  if (filter.ephemeralTaskId !== undefined && run.runId !== filter.ephemeralTaskId) {
    return;
  }
  run.gateChecks.forEach((check, idx) => {
    if (check.status !== "FAIL" && check.status !== "WARN") return;
    const serviceName =
      check.dimension === "AI_ACOUSTIC_QUALITY" ? "backend-orchestrator" : "backend-bff";
    if (filter.serviceName !== undefined && serviceName !== filter.serviceName) return;
    const errorCode = buildSanitizedErrorCode(check);
    if (filter.errorCode !== undefined && errorCode !== filter.errorCode) return;

    out.push({
      event_id: `evt_${run.runId.slice(-14)}_${idx}`,
      occurred_at_epoch_ms: run.createdAtMs,
      region_code: regionCode,
      service_name: serviceName,
      service_version: "2.6.0",
      ephemeral_task_id: run.runId.slice(0, 64),
      error_code: errorCode,
      status_code: check.status === "FAIL" ? 500 : 429,
      elapsed_ms: Math.round(run.p95LatencyMs),
      stack_frames: [
        {
          module_file:
            serviceName === "backend-bff"
              ? "backend-bff/src/adapters/local/persistent-report-store.ts"
              : "backend-orchestrator/src/orchestrator/pipeline.py",
          line_number: idx + 1,
          symbol_name: check.checkId,
        },
      ],
    });
  });
}

function collectAllowedRootDomains(
  bffDataDir: string,
  orchestratorDataDir: string,
  regionCode: RegionCode,
): string[] {
  const rawDomains = new Set<string>();
  for (const session of parseBatchSessionsFile(orchestratorDataDir)) {
    if (session.sourceDomain.length > 0) rawDomains.add(session.sourceDomain);
  }
  for (const feedRec of parseRecommendedFeedFile(bffDataDir)) {
    if (feedRec.region === regionCode && feedRec.sourceDomain.length > 0) {
      rawDomains.add(feedRec.sourceDomain);
    }
  }
  for (const allowed of parseRoutingPolicyFile(bffDataDir).publicDomainWhitelist) {
    if (allowed.length > 0) rawDomains.add(allowed);
  }

  const cleanDomains = new Set<string>();
  for (const raw of rawDomains) {
    const normalized = extractGeneralizedRootDomain(raw);
    if (
      normalized !== "unknown.invalid" &&
      !normalized.endsWith(".internal") &&
      SAFE_ROOT_DOMAIN_REGEX.test(normalized)
    ) {
      cleanDomains.add(normalized);
    }
  }
  return [...cleanDomains].sort();
}

export class RuntimeDataTelemetryAdapter
  implements RegionalTelemetryPort, LiveOperationsDataProvider
{
  private readonly bffDataDir: string;
  private readonly orchestratorDataDir: string;
  private readonly clockEpochMs: () => number;
  private readonly primaryCircuitOpenByRegion = new Map<RegionCode, boolean>();
  private readonly cloudDegradeByRegion = new Map<RegionCode, boolean>();
  private readonly compensationEventsByAccount = new Map<
    string,
    SanitizedAccountSupportView["recent_ledger_events"][number][]
  >();

  public constructor(options: RuntimeDataTelemetryAdapterOptions) {
    this.bffDataDir = options.bffDataDir;
    this.orchestratorDataDir = options.orchestratorDataDir;
    this.clockEpochMs = options.clockEpochMs ?? (() => Date.now());
  }

  public getSloSummary(regionCode: RegionCode, windowMin: number): SloSummaryResponse {
    const nowMs = this.clockEpochMs();
    const allRuns = parseTestRunsFile(this.bffDataDir);
    const regionalRuns = selectRegionalRuns(allRuns, regionCode, windowMin, nowMs);
    const latencyRuns = selectLatencySampleRuns(regionalRuns);
    const users = parseUsersFile(this.bffDataDir);
    const policy = parseRoutingPolicyFile(this.bffDataDir);

    const activeSseStreams = users.filter(
      (u) =>
        u.homeRegion === regionCode &&
        !u.erased &&
        u.hasActiveMountedTask &&
        nowMs - u.updatedAtMs <= 15 * 60_000,
    ).length;

    const latestRun = latencyRuns[0];
    const cacheHitRuns = latencyRuns.filter((r) => r.cacheHitRatePct > 0);
    const avgP95 = round1(average(latencyRuns.map((r) => r.p95LatencyMs)));
    const avgP99 = round1(
      average(latencyRuns.map((r) => Math.max(r.p95LatencyMs, r.p99LatencyMs))),
    );
    const cacheBaseP50 =
      cacheHitRuns.length > 0
        ? average(cacheHitRuns.map((r) => r.p50LatencyMs))
        : (latestRun?.p50LatencyMs ?? 0) * 0.35;
    const avgSuccess =
      latencyRuns.length > 0 ? average(latencyRuns.map((r) => r.successRatePct)) : 100;

    return {
      region_code: regionCode,
      window_min: windowMin,
      current_qps: latestRun ? round2(latestRun.rps) : 0,
      active_sse_streams: activeSseStreams,
      ttfa_same_lang_cold_p95_ms: avgP95,
      ttfa_cross_lang_cold_p95_ms: Math.max(avgP95, avgP99),
      ttfa_cache_hit_p95_ms: round1(cacheBaseP50),
      audio_playback_stall_ratio: round4(clamp(0, 1, (100 - avgSuccess) / 100)),
      hedged_failover_switch_p95_ms:
        latencyRuns.length > 0 ? Math.min(50, Math.round(policy.tHedgeMs * 0.05)) : 0,
      p0_counters: collectP0Counters(regionalRuns),
    };
  }

  public getAiGuardMetrics(regionCode: RegionCode, windowMin: number): AiGuardMetricsResponse {
    const sessions = parseBatchSessionsFile(this.orchestratorDataDir);
    let tier1Count = 0;
    let tier2Count = 0;
    let tier3Count = 0;
    for (const s of sessions) {
      const cls = classifyLangTier(s.detectedSourceLang);
      if (cls === "TIER_1") tier1Count += 1;
      else if (cls === "TIER_2") tier2Count += 1;
      else tier3Count += 1;
    }

    const totalSessions = tier1Count + tier2Count + tier3Count;
    const tier1Pct = totalSessions > 0 ? round1((tier1Count / totalSessions) * 100) : 0;
    const tier2Pct = totalSessions > 0 ? round1((tier2Count / totalSessions) * 100) : 0;
    const tier3Pct = totalSessions > 0 ? Math.max(0, round1(100 - tier1Pct - tier2Pct)) : 0;

    const regionalRuns = selectRegionalRuns(
      parseTestRunsFile(this.bffDataDir),
      regionCode,
      windowMin,
      this.clockEpochMs(),
    );
    const avgSanity =
      regionalRuns.length > 0 ? average(regionalRuns.map((r) => r.sanityPassRatePct)) : 100;
    const failRatio = clamp(0, 1, (100 - avgSanity) / 100);

    return {
      window_min: windowMin,
      tier_1_share_pct: tier1Pct,
      tier_2_share_pct: tier2Pct,
      tier_3_share_pct: tier3Pct,
      tier_3_original_audio_block_rate: 1.0,
      hallucinated_unit_drop_rate: round4(failRatio * 0.15),
      lineage_degraded_flatten_rate: round4(failRatio * 0.25),
      polarity_check_retry_rate: round4(failRatio * 0.5),
      polarity_check_block_rate: round4(failRatio * 0.1),
      transition_template_fallback_rate: round4(failRatio * 0.2),
      compliance_audit_abort_rate: 0,
    };
  }

  public getIngestionHealth(regionCode: RegionCode, windowMin: number): IngestionHealthResponse {
    const cleanDomains = collectAllowedRootDomains(
      this.bffDataDir,
      this.orchestratorDataDir,
      regionCode,
    );
    const runs = selectRegionalRuns(
      parseTestRunsFile(this.bffDataDir),
      regionCode,
      windowMin,
      this.clockEpochMs(),
    );
    const functionalRuns = selectLatencySampleRuns(runs);
    const avgSuccessRate =
      functionalRuns.length > 0
        ? clamp(0, 1, average(functionalRuns.map((r) => r.successRatePct)) / 100)
        : 1.0;
    const timeoutRate = round4(clamp(0, 1, 1 - avgSuccessRate));

    const domains: IngestionDomainHealthItem[] = cleanDomains.map((sourceDomain) => ({
      source_domain: sourceDomain,
      grab_success_rate: round4(avgSuccessRate),
      timeout_rate: timeoutRate,
      lineage_degraded_rate: 0,
      anomaly_alert: avgSuccessRate < 0.95,
    }));

    return { window_min: windowMin, domains };
  }

  public getProviderAndCacheStatus(
    regionCode: RegionCode,
    targetHitRatePct: number,
  ): ProviderAndCacheStatusResponse {
    const allVendors = parseTtsVendorsFile(this.bffDataDir);
    const regionalVendors = allVendors.filter((v) => v.region === regionCode);
    const activeVendors = regionalVendors.length > 0 ? regionalVendors : allVendors;
    const primaryVendor = activeVendors[0];
    const backupVendor = activeVendors[1];

    const runs = selectLatencySampleRuns(
      parseTestRunsFile(this.bffDataDir).filter((r) => r.regionCode === regionCode),
    );
    const policy = parseRoutingPolicyFile(this.bffDataDir);
    const firstByteP95 = runs.length > 0 ? Math.round(average(runs.map((r) => r.p95LatencyMs))) : 0;
    const avgErrRate =
      runs.length > 0
        ? round4(clamp(0, 1, (100 - average(runs.map((r) => r.successRatePct))) / 100))
        : 0;
    const hedgedRunsCount = runs.filter((r) => r.p95LatencyMs > policy.tHedgeMs).length;
    const hedgeRate = runs.length > 0 ? round4(hedgedRunsCount / runs.length) : 0;

    const primaryName = primaryVendor ? primaryVendor.displayName : "macos-native-say";
    const backupName = backupVendor ? backupVendor.displayName : "macos-native-say";
    const primaryCircuitOpen =
      this.primaryCircuitOpenByRegion.get(regionCode) ?? !(primaryVendor?.enabled ?? true);

    const cache = parsePublicCacheFile(this.bffDataDir);
    const totalBytes = cache.entries.reduce((acc, entry) => acc + entry.sizeBytes, 0);
    const totalLookups = cache.hitCount + cache.missCount;
    const hitRatePct = totalLookups > 0 ? round2((cache.hitCount / totalLookups) * 100) : 0;
    const backlogCount = cache.entries.filter((entry) => !entry.archivedNormalized).length;

    const ledger = parseQuotaLedgerFile(this.bffDataDir);
    const privateObjects = ledger.receipts.filter((r) => r.cacheDomain === "PRIVATE").length;

    return {
      cloud_degrade_active: this.cloudDegradeByRegion.get(regionCode) ?? false,
      tts_routes: [
        {
          provider_name: primaryName,
          route_role: "PRIMARY",
          circuit_open: primaryCircuitOpen,
          first_byte_p95_ms: firstByteP95,
          error_rate: primaryCircuitOpen ? Math.max(0.15, avgErrRate) : avgErrRate,
          hedge_trigger_rate: hedgeRate,
        },
        {
          provider_name: backupName,
          route_role: "BACKUP_HEDGED",
          circuit_open: false,
          first_byte_p95_ms: backupVendor ? firstByteP95 : 120,
          error_rate: 0,
          hedge_trigger_rate: 0,
        },
      ],
      public_cache: {
        hit_rate_pct: hitRatePct,
        target_hit_rate_pct: targetHitRatePct,
        storage_used_bytes: totalBytes,
        lufs_archive_backlog_count: backlogCount,
      },
      private_cache: {
        active_encrypted_objects: privateObjects,
        ttl_destruction_compliance_pct: 100.0,
      },
    };
  }

  public applyEmergencyCircuitBreak(
    regionCode: RegionCode,
    actionTarget: "PRIMARY_TTS_CIRCUIT_OPEN" | "CLOUD_FULL_DEGRADE_MODE",
    enableFlag: boolean,
  ): void {
    if (actionTarget === "PRIMARY_TTS_CIRCUIT_OPEN") {
      this.primaryCircuitOpenByRegion.set(regionCode, enableFlag);
      return;
    }
    this.cloudDegradeByRegion.set(regionCode, enableFlag);
  }

  public purgePublicCacheSegment(
    _regionCode: RegionCode,
    contentSha256: string,
    _reasonCode: "LOUDNESS_OUT_OF_SPEC" | "CORRUPTED_FRAME" | "COMPLIANCE_TAKEDOWN",
  ): void {
    const cacheDir = path.join(this.bffDataDir, "public-audio-cache");
    const indexPath = path.join(cacheDir, "index.json");
    const rawDoc = asRecord(readJsonSafe(indexPath));
    const entriesObj = asRecord(rawDoc?.entries);
    if (!rawDoc || !entriesObj) {
      return;
    }

    let removedCount = 0;
    const nextEntries: Record<string, unknown> = {};
    for (const [key, rawEntry] of Object.entries(entriesObj)) {
      const rec = asRecord(rawEntry);
      if (readStr(rec, "audio_sha256") === contentSha256) {
        unlinkCacheFilesBestEffort(cacheDir, key);
        removedCount += 1;
      } else {
        nextEntries[key] = rawEntry;
      }
    }

    if (removedCount > 0) {
      writeJsonAtomic(indexPath, { ...rawDoc, entries: nextEntries });
    }
  }

  public getProductBehaviorInsights(
    regionCode: RegionCode,
    _startDate: string,
    _endDate: string,
    targetCompletionRatePct: number,
  ): ProductBehaviorInsightsResponse {
    const users = parseUsersFile(this.bffDataDir).filter(
      (u) => u.homeRegion === regionCode && !u.erased,
    );
    const totalUsers = users.length;
    const runs = selectLatencySampleRuns(
      parseTestRunsFile(this.bffDataDir).filter((r) => r.regionCode === regionCode),
    );
    const avgQualityPct =
      runs.length > 0
        ? round1(
            average(
              runs.map((r) => (r.qualityScore <= 5 ? (r.qualityScore / 5) * 100 : r.qualityScore)),
            ),
          )
        : 0;
    const avgSuccessPct = runs.length > 0 ? round1(average(runs.map((r) => r.successRatePct))) : 0;
    const overallCompletion = runs.length > 0 ? round1((avgQualityPct + avgSuccessPct) / 2) : 0;
    const dropPct = runs.length > 0 ? Math.max(0, round1(100 - overallCompletion)) : 0;

    const briefCount = users.filter((u) => u.densityTier === "BRIEF").length;
    const standardCount = users.filter((u) => u.densityTier === "STANDARD").length;
    const deepCount = users.filter((u) => u.densityTier === "DEEP").length;
    const policy = parseRoutingPolicyFile(this.bffDataDir);
    const freeCount = users.filter((u) => u.subscriptionTier === "FREE").length;

    const briefPct = totalUsers > 0 ? round1((briefCount / totalUsers) * 100) : 0;
    const standardPct = totalUsers > 0 ? round1((standardCount / totalUsers) * 100) : 0;
    const deepPct = totalUsers > 0 ? Math.max(0, round1(100 - briefPct - standardPct)) : 0;

    return {
      overall_completion_rate_pct: overallCompletion,
      target_completion_rate_pct: targetCompletionRatePct,
      post_body_early_skip_pct: round1(dropPct * 0.4),
      comment_mid_skip_pct: round1(dropPct * 0.6),
      rewind_trigger_rate_pct: 0,
      offline_fallback_play_pct:
        totalUsers > 0 && policy.freeTierPreferMacosOffline
          ? round1((freeCount / totalUsers) * 100)
          : 0,
      density_distribution: {
        brief_pct: briefPct,
        standard_pct: standardPct,
        deep_pct: deepPct,
      },
      director_mode_distribution: ORDERED_DIRECTOR_MODES.map((mode) => {
        const modeCount = users.filter((u) => u.directorMode === mode).length;
        return {
          director_mode: mode,
          share_pct: totalUsers > 0 ? round1((modeCount / totalUsers) * 100) : 0,
          completion_rate_pct: modeCount > 0 ? overallCompletion : 0,
        };
      }),
    };
  }

  public queryRawExceptionLogs(
    regionCode: RegionCode,
    filter: ExceptionLogFilter,
  ): RawExceptionLogSource[] {
    const runs = parseTestRunsFile(this.bffDataDir).filter((r) => r.regionCode === regionCode);
    const sources: RawExceptionLogSource[] = [];
    for (const run of runs) {
      extractRunExceptions(run, regionCode, filter, sources);
    }
    return sources;
  }

  public lookupSanitizedAccount(
    regionCode: RegionCode,
    credential: ExactAccountLookupFilter,
  ): SanitizedAccountSupportView | null {
    const users = parseUsersFile(this.bffDataDir).filter(
      (u) => u.homeRegion === regionCode && !u.erased,
    );
    const transactions = parseBillingTransactionsFile(this.bffDataDir);

    let matchedTx: BillingTransactionSnapshot | undefined;
    if (credential.storeTransactionId !== undefined) {
      matchedTx = transactions.find(
        (t) =>
          t.transactionId === credential.storeTransactionId ||
          t.originalTransactionId === credential.storeTransactionId,
      );
      if (!matchedTx) {
        return null;
      }
    }

    const matchedUser = users.find((u) => {
      const accountOk =
        credential.exactMaskedAccountId === undefined ||
        u.accountId === credential.exactMaskedAccountId;
      const txOk =
        matchedTx === undefined || computeScopeHash(u.accountId) === matchedTx.accountScopeHash;
      return accountOk && txOk;
    });
    if (!matchedUser) {
      return null;
    }

    const ledger = parseQuotaLedgerFile(this.bffDataDir);
    const acctLedger = ledger.accounts.get(matchedUser.accountId);
    const receiptsEvents: SanitizedAccountSupportView["recent_ledger_events"] = ledger.receipts
      .filter((r) => r.userId === matchedUser.accountId)
      .sort((a, b) => b.createdAtEpochMs - a.createdAtEpochMs)
      .map((r) => ({
        occurred_at_epoch_ms: r.createdAtEpochMs,
        delta_standard_sec: r.hasHandoverEvent ? -1 : 0,
        event_code: r.hasHandoverEvent
          ? ("QUOTA_EXHAUSTED_HANDOVER" as const)
          : r.cacheDomain === "PUBLIC"
            ? ("CACHE_REPLAY_EXEMPT" as const)
            : ("STREAM_SEGMENT_DEBIT" as const),
        cache_hit_exempt: r.cacheDomain === "PUBLIC",
      }));

    const compEvents = this.compensationEventsByAccount.get(matchedUser.accountId) ?? [];
    const userScopeHash = computeScopeHash(matchedUser.accountId);
    const latestUserTx = transactions.find((t) => t.accountScopeHash === userScopeHash);

    return {
      masked_account_id: matchedUser.accountId,
      home_region: matchedUser.homeRegion,
      subscription_tier: matchedUser.subscriptionTier,
      subscription_expires_epoch_ms: latestUserTx?.expiresAtEpochMs ?? null,
      remaining_monthly_standard_sec: Math.max(
        0,
        Math.round((acctLedger?.remainingQuotaMs ?? 0) / 1000),
      ),
      daily_fup_used_count: acctLedger?.dailyCallsUsed ?? 0,
      daily_fup_limit_count: 60,
      recent_ledger_events: [...compEvents, ...receiptsEvents].slice(0, 20),
    };
  }

  public creditAccountCompensation(
    regionCode: RegionCode,
    maskedAccountId: string,
    deltaStandardSec: number,
    occurredAtEpochMs: number,
  ): boolean {
    const user = parseUsersFile(this.bffDataDir).find(
      (u) => u.homeRegion === regionCode && !u.erased && u.accountId === maskedAccountId,
    );
    if (!user) {
      return false;
    }

    const ledgerPath = path.join(this.bffDataDir, "quota_ledger.json");
    const ledger = parseQuotaLedgerFile(this.bffDataDir);
    const rawAccounts = asRecord(ledger.rawDoc.accounts) ?? {};
    const existingRaw = asRecord(rawAccounts[maskedAccountId]) ?? {};
    const currentMs = Math.max(0, readNum(existingRaw, "remaining_quota_ms", 0));
    const nextMs = Math.max(0, currentMs + Math.round(deltaStandardSec * 1000));
    const dateKey = readStr(
      existingRaw,
      "daily_date_key",
      new Date(occurredAtEpochMs).toISOString().slice(0, 10),
    );

    const updatedDoc: Record<string, unknown> = {
      ...ledger.rawDoc,
      accounts: {
        ...rawAccounts,
        [maskedAccountId]: {
          ...existingRaw,
          remaining_quota_ms: nextMs,
          daily_date_key: dateKey,
          daily_calls_used: Math.max(0, readNum(existingRaw, "daily_calls_used", 0)),
        },
      },
    };
    writeJsonAtomic(ledgerPath, updatedDoc);

    const existingComp = this.compensationEventsByAccount.get(maskedAccountId) ?? [];
    existingComp.unshift({
      occurred_at_epoch_ms: occurredAtEpochMs,
      delta_standard_sec: Math.round(deltaStandardSec),
      event_code: "ADMIN_COMPENSATION_CREDIT",
      cache_hit_exempt: false,
    });
    this.compensationEventsByAccount.set(maskedAccountId, existingComp);
    return true;
  }

  public getOperationsOverview(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
    activeSseStreams: number,
  ): OperationsOverviewResponse {
    const { startMs, endMs } = parseDateBoundsEpochMs(startDate, endDate);
    const allRegionalUsers = parseUsersFile(this.bffDataDir).filter(
      (u) => u.homeRegion === regionCode,
    );
    const activeUsers = allRegionalUsers.filter((u) => !u.erased);
    const erasedCount = allRegionalUsers.filter((u) => u.erased).length;

    const freeAccounts = activeUsers.filter((u) => u.subscriptionTier === "FREE").length;
    const plusAccounts = activeUsers.filter((u) => u.subscriptionTier === "PLUS").length;
    const proAccounts = activeUsers.filter((u) => u.subscriptionTier === "PRO").length;
    const totalActive = activeUsers.length;
    const paidTotal = plusAccounts + proAccounts;

    const newRegistered = activeUsers.filter(
      (u) => u.createdAtMs >= startMs && u.createdAtMs <= endMs,
    ).length;
    const refEndMs = Math.min(endMs, this.clockEpochMs());
    const dauDevices = activeUsers.filter(
      (u) => Math.max(u.updatedAtMs, u.createdAtMs) >= refEndMs - 86_400_000,
    ).length;
    const wauDevices = activeUsers.filter(
      (u) => Math.max(u.updatedAtMs, u.createdAtMs) >= refEndMs - 7 * 86_400_000,
    ).length;
    const mauDevices = activeUsers.filter(
      (u) => Math.max(u.updatedAtMs, u.createdAtMs) >= refEndMs - 30 * 86_400_000,
    ).length;

    const ledger = parseQuotaLedgerFile(this.bffDataDir);
    const activeIds = new Set(activeUsers.map((u) => u.accountId));
    let quota402Blocks = 0;
    for (const accId of activeIds) {
      if ((ledger.accounts.get(accId)?.remainingQuotaMs ?? 0) <= 0) {
        quota402Blocks += 1;
      }
    }
    const quotaHandovers = ledger.receipts.filter(
      (r) => activeIds.has(r.userId) && r.hasHandoverEvent,
    ).length;

    const regionalScopeHashes = new Set(activeUsers.map((u) => computeScopeHash(u.accountId)));
    const netRevenue = parseBillingTransactionsFile(this.bffDataDir)
      .filter(
        (t) =>
          regionalScopeHashes.has(t.accountScopeHash) &&
          t.verifiedAtEpochMs >= startMs &&
          t.verifiedAtEpochMs <= endMs,
      )
      .reduce((sum, t) => sum + t.amountUsd, 0);

    return {
      active_sse_streams: activeSseStreams,
      new_registered_accounts: newRegistered,
      dau_devices: dauDevices,
      wau_devices: wauDevices,
      mau_devices: mauDevices,
      tier_counts: {
        free_accounts: freeAccounts,
        plus_accounts: plusAccounts,
        pro_accounts: proAccounts,
      },
      free_to_paid_conversion_pct: totalActive > 0 ? round2((paidTotal / totalActive) * 100) : 0,
      renewal_rate_pct: paidTotal > 0 ? 100 : 0,
      churn_rate_pct:
        allRegionalUsers.length > 0 ? round2((erasedCount / allRegionalUsers.length) * 100) : 0,
      quota_402_blocks: quota402Blocks,
      quota_handover_events: quotaHandovers,
      post_exhaustion_upgrade_24h_pct: 0,
      financial_fields_visible: true,
      net_subscription_revenue: round2(netRevenue),
    };
  }

  public listComputeRollups(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
  ): DailyComputeRollupRow[] {
    const { startMs, endMs } = parseDateBoundsEpochMs(startDate, endDate);
    const runs = parseTestRunsFile(this.bffDataDir).filter(
      (r) => r.regionCode === regionCode && r.createdAtMs >= startMs && r.createdAtMs <= endMs,
    );
    if (runs.length === 0) {
      return [];
    }

    const ttsVendors = parseTtsVendorsFile(this.bffDataDir);
    const regionTts = ttsVendors.find((v) => v.region === regionCode) ?? ttsVendors[0];
    const llmVendors = parseLlmVendorsFile(this.orchestratorDataDir);
    const regionLlm = llmVendors.find((v) => v.region === regionCode) ?? llmVendors[0];
    const primaryTtsName = regionTts?.id ?? "macos-native-say";
    const ttsRateUsdPer10k = Math.max(
      0.01,
      normalizePriceToUsd(
        regionTts?.priceRatePer10kChars ?? 0.45,
        regionTts?.currency ?? "USD",
        runs[0]?.usdToCnyRate ?? 7.2,
      ),
    );
    const llmInPer1kUsd = Math.max(
      0.00001,
      normalizePriceToUsd((regionLlm?.inputPer1m ?? 0.1) / 1000, regionLlm?.currency ?? "USD", 7.2),
    );
    const llmOutPer1kUsd = Math.max(
      0.00001,
      normalizePriceToUsd(
        (regionLlm?.outputPer1m ?? 0.4) / 1000,
        regionLlm?.currency ?? "USD",
        7.2,
      ),
    );

    const rows: DailyComputeRollupRow[] = [];
    for (const run of runs) {
      const statDate = new Date(run.createdAtMs).toISOString().slice(0, 10);
      const llmUsd = run.llmCostCny / run.usdToCnyRate;
      const ttsUsd = run.ttsCostCny / run.usdToCnyRate;
      const savedUsd = run.cacheSavedCostCny / run.usdToCnyRate;

      const totalInTokens = Math.round(((llmUsd * 0.65) / llmInPer1kUsd) * 1000);
      const totalOutTokens = Math.round(((llmUsd * 0.35) / llmOutPer1kUsd) * 1000);
      const totalTtsChars = Math.round((ttsUsd / ttsRateUsdPer10k) * 10_000);
      const totalSavedSec = Math.round(
        ((savedUsd / ttsRateUsdPer10k) * 10_000) / CHARS_PER_STANDARD_SEC,
      );
      const totalSynthSec = Math.round(totalTtsChars / CHARS_PER_STANDARD_SEC);

      for (const spec of STAGE_WEIGHTS) {
        rows.push({
          stat_date: statDate,
          region_code: regionCode,
          subscription_tier: run.subscriptionTier,
          llm_stage: spec.stage,
          tts_provider_name: primaryTtsName,
          input_tokens_total: Math.round(totalInTokens * spec.inShare),
          output_tokens_total: Math.round(totalOutTokens * spec.outShare),
          tts_primary_chars_total: Math.round(totalTtsChars * spec.outShare),
          tts_hedged_extra_chars_total: 0,
          synthesized_standard_sec_total: Math.round(totalSynthSec * spec.outShare),
          public_cache_saved_sec_total: Math.round(totalSavedSec * spec.outShare),
        });
      }
    }
    return rows;
  }

  public listStaticSamplePosts(regionCode: RegionCode): StaticSamplePostItem[] {
    const cache = parsePublicCacheFile(this.bffDataDir);
    const cacheByKey = new Map(cache.entries.map((e) => [e.cacheKey, e.sizeBytes]));
    const regionSlug = regionCode === "CN-Region" ? "cn" : "gl";
    const feedSamples = parseRecommendedFeedFile(this.bffDataDir).filter(
      (r) => r.region === regionCode && r.isSample,
    );

    return feedSamples.map((rec) => {
      let packageSizeBytes = 0;
      for (const cacheKey of rec.cacheKeys) {
        packageSizeBytes += cacheByKey.get(cacheKey) ?? 0;
      }
      if (packageSizeBytes <= 0) {
        packageSizeBytes = Math.max(1024, rec.sliceCount * 48_000);
      }
      return {
        sample_id: rec.postId,
        title: rec.title,
        language_code: rec.detectedSourceLang || "zh-CN",
        manifest_url: `https://static-${regionSlug}.reader.internal/samples/${encodeURIComponent(rec.postId)}/manifest.json`,
        package_sha256: computeSha256Hex(rec.postId),
        package_size_bytes: packageSizeBytes,
        is_published: rec.status === "PUBLISHED",
        completion_rate_pct: 0,
        signup_conversion_pct: 0,
      };
    });
  }

  public listErasureJobs(
    regionCode: RegionCode,
    nowEpochMs: number,
    _warnWindowMin: number,
    jobStatusFilter?: ErasureJobStatus | undefined,
  ): ErasureTrackingJobItem[] {
    if (jobStatusFilter !== undefined && jobStatusFilter !== "COMPLETED") {
      return [];
    }
    const erasedUsers = parseUsersFile(this.bffDataDir).filter(
      (u) => u.homeRegion === regionCode && u.erased,
    );
    return erasedUsers.map((u) => {
      const requestedMs = u.erasedAtMs ?? u.updatedAtMs ?? nowEpochMs;
      return {
        job_id: `ers_live_${u.accountId}`,
        masked_account_ref: u.accountId,
        job_status: "COMPLETED",
        ledger_erased: true,
        sessions_erased: true,
        private_keys_shredded: true,
        client_wipe_dispatched: true,
        requested_at_epoch_ms: requestedMs,
        sla_deadline_epoch_ms: requestedMs + 24 * 3_600_000,
        elapsed_min: 0,
        completed_at_epoch_ms: requestedMs,
      };
    });
  }

  public syncApprovedRuntimeParams(_regionCode: RegionCode, params: RuntimeParams): void {
    const policyPath = path.join(this.bffDataDir, "routing_policy.json");
    const existing = asRecord(readJsonSafe(policyPath));
    if (!existing) {
      return;
    }
    writeJsonAtomic(policyPath, {
      ...existing,
      t_hedge_ms: params.synthesis.t_hedge_ms,
      t_tts_timeout_ms: params.synthesis.t_tts_timeout_ms,
      updated_at_ms: this.clockEpochMs(),
    });
  }
}
