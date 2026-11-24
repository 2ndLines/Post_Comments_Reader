import fs from "node:fs";
import path from "node:path";
import type {
  DensityTier,
  DirectorMode,
  RegionCode,
  RuntimeParams,
  SubscriptionTier,
} from "../../domain/contracts.ts";
import { computeSha256Hex } from "./seed-data.ts";
import type { InitialRateCardSeed } from "./sqlite-governance-store.ts";

export const ORDERED_DIRECTOR_MODES: readonly DirectorMode[] = [
  "SOLO_RADIO",
  "ROUNDTABLE",
  "FIRESIDE",
  "RAPID_FIRE",
  "CROWDSOURCED_LIST",
];

export interface RuntimeUserRecord {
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

export interface QuotaAccountEntry {
  remainingQuotaMs: number;
  dailyDateKey: string;
  dailyCallsUsed: number;
}

export interface QuotaReceiptEntry {
  billingReceiptKey: string;
  userId: string;
  cacheDomain: "PUBLIC" | "PRIVATE";
  ephemeralTaskId: string;
  createdAtEpochMs: number;
  hasHandoverEvent: boolean;
}

export interface QuotaLedgerSnapshot {
  rawDoc: Record<string, unknown>;
  accounts: Map<string, QuotaAccountEntry>;
  receipts: QuotaReceiptEntry[];
  erasedHashes: string[];
}

export interface CacheEntryRecord {
  cacheKey: string;
  durationMs: number;
  audioSha256: string;
  sizeBytes: number;
  archivedNormalized: boolean;
  providerUsed: string;
}

export interface PublicCacheSnapshot {
  hitCount: number;
  missCount: number;
  entries: CacheEntryRecord[];
}

export interface TtsVendorRecord {
  id: string;
  displayName: string;
  region: RegionCode;
  enabled: boolean;
  timeoutMs: number;
  currency: string;
  priceRatePer10kChars: number;
}

export interface LlmVendorRecord {
  id: string;
  displayName: string;
  region: RegionCode;
  enabled: boolean;
  currency: string;
  inputPer1m: number;
  outputPer1m: number;
}

export interface RoutingPolicySnapshot {
  tHedgeMs: number;
  tTtsTimeoutMs: number;
  usdToCnyRate: number;
  freeTierPreferMacosOffline: boolean;
  publicDomainWhitelist: string[];
}

export interface GateCheckRecord {
  dimension: string;
  checkId: string;
  label: string;
  status: "PASS" | "WARN" | "FAIL";
}

export interface TestRunRecord {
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

export interface FeedRecordSnapshot {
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

export interface BatchSessionSnapshot {
  sourceDomain: string;
  detectedSourceLang: string;
  totalUnits: number;
}

export interface BillingTransactionSnapshot {
  transactionId: string;
  originalTransactionId: string;
  accountScopeHash: string;
  tier: SubscriptionTier;
  expiresAtEpochMs: number | null;
  verifiedAtEpochMs: number;
  amountUsd: number;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function readStr(rec: Record<string, unknown> | null, key: string, fallback = ""): string {
  const val = rec?.[key];
  return typeof val === "string" ? val : fallback;
}

export function readNum(rec: Record<string, unknown> | null, key: string, fallback = 0): number {
  const val = rec?.[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

export function readBool(
  rec: Record<string, unknown> | null,
  key: string,
  fallback = false,
): boolean {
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

export function readJsonSafe(filePath: string): unknown {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

export function writeJsonAtomic(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
}

export function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function round4(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

export function clamp(min: number, max: number, val: number): number {
  return Math.min(max, Math.max(min, val));
}

export function average(nums: readonly number[]): number {
  if (nums.length === 0) {
    return 0;
  }
  let sum = 0;
  for (const item of nums) {
    sum += item;
  }
  return sum / nums.length;
}

export function parseDateBoundsEpochMs(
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

export function computeScopeHash(accountId: string): string {
  return computeSha256Hex(`scope_v26||${accountId}`);
}

export function parseUsersFile(bffDataDir: string): RuntimeUserRecord[] {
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

export function parseQuotaLedgerFile(bffDataDir: string): QuotaLedgerSnapshot {
  const doc = asRecord(readJsonSafe(path.join(bffDataDir, "quota_ledger.json"))) ?? { version: 1 };
  const accounts = parseQuotaAccountsMap(asRecord(doc.accounts));
  const receipts = parseQuotaReceiptsList(asRecord(doc.receipts));
  const erasedHashes = Array.isArray(doc.erased_account_hashes)
    ? doc.erased_account_hashes.filter((h): h is string => typeof h === "string")
    : [];

  return { rawDoc: doc, accounts, receipts, erasedHashes };
}

export function parsePublicCacheFile(bffDataDir: string): PublicCacheSnapshot {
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

export function parseRoutingPolicyFile(bffDataDir: string): RoutingPolicySnapshot {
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

export function parseTtsVendorsFile(bffDataDir: string): TtsVendorRecord[] {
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

export function parseLlmVendorsFile(orchestratorDataDir: string): LlmVendorRecord[] {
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

export function parseTestRunsFile(bffDataDir: string): TestRunRecord[] {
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

export function parseRecommendedFeedFile(bffDataDir: string): FeedRecordSnapshot[] {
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

export function parseBatchSessionsFile(orchestratorDataDir: string): BatchSessionSnapshot[] {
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

export function parseBillingTransactionsFile(bffDataDir: string): BillingTransactionSnapshot[] {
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

export function normalizePriceToUsd(
  amount: number,
  currency: string,
  usdToCnyRate: number,
): number {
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
