import { asBoolean, asNumber, asRecord, asString } from "@/lib/api-normalizers";
import {
  type BaselineSuiteResponse,
  type DashboardAnalyticsResponse,
  type DashboardCostPoint,
  type DashboardDimensionHealth,
  type DashboardKpis,
  type DashboardLatencyPoint,
  type DashboardVendorRow,
  type GateCheckItem,
  type GateVerdict,
  type RegionCode,
  type SubscriptionTier,
  TEST_DIMENSION_KEYS,
  TEST_RUN_KINDS,
  type TestDimensionKey,
  type TestRunKind,
  type TestRunMetrics,
  type TestRunRecord,
} from "@/types/workbench";

function parseGateVerdict(val: unknown, fallback: GateVerdict = "PASS"): GateVerdict {
  if (val === "PASS" || val === "WARN" || val === "FAIL") {
    return val;
  }
  return fallback;
}

function parseRedlineKpiStatus(val: unknown): GateVerdict | "UNVERIFIED" {
  if (val === "PASS" || val === "WARN" || val === "FAIL") {
    return val;
  }
  return "UNVERIFIED";
}

function parseRunKind(val: unknown): TestRunKind {
  if (typeof val === "string" && (TEST_RUN_KINDS as readonly string[]).includes(val)) {
    return val as TestRunKind;
  }
  return "QUALITY_PIPELINE";
}

function parseDimensionKey(val: unknown): TestDimensionKey {
  if (typeof val === "string" && (TEST_DIMENSION_KEYS as readonly string[]).includes(val)) {
    return val as TestDimensionKey;
  }
  return "FUNCTIONAL";
}

function parseRegion(val: unknown): RegionCode {
  return val === "CN-Region" ? "CN-Region" : "Global-Region";
}

function parseTier(val: unknown): SubscriptionTier {
  if (val === "FREE" || val === "PLUS" || val === "PRO") {
    return val;
  }
  return "PRO";
}

export function normalizeGateCheckItem(raw: unknown): GateCheckItem {
  const rec = asRecord(raw);
  return {
    dimension: parseDimensionKey(rec.dimension),
    check_id: asString(rec.check_id, "gate_check"),
    label: asString(rec.label, "门禁检查项"),
    status: parseGateVerdict(rec.status),
    observed: asString(rec.observed, "-"),
    threshold: asString(rec.threshold, "-"),
  };
}

export function normalizeTestRunMetrics(raw: unknown): TestRunMetrics {
  const rec = asRecord(raw);
  const netCostCny = asNumber(rec.total_net_cost_cny, 0);
  return {
    total_requests: asNumber(rec.total_requests, 1),
    success_rate_pct: asNumber(rec.success_rate_pct, 100),
    p50_latency_ms: asNumber(rec.p50_latency_ms, 0),
    p95_latency_ms: asNumber(rec.p95_latency_ms, 0),
    p99_latency_ms: asNumber(rec.p99_latency_ms, 0),
    rps: asNumber(rec.rps, 0),
    cache_hit_rate_pct: asNumber(rec.cache_hit_rate_pct, 0),
    singleflight_saved_requests: asNumber(rec.singleflight_saved_requests, 0),
    sanity_pass_rate_pct: asNumber(rec.sanity_pass_rate_pct, 100),
    quality_score: asNumber(rec.quality_score, 0),
    acoustic_score: asNumber(rec.acoustic_score, 0),
    llm_cost_cny: asNumber(rec.llm_cost_cny, 0),
    tts_cost_cny: asNumber(rec.tts_cost_cny, 0),
    total_net_cost_cny: netCostCny,
    cache_saved_cost_cny: asNumber(rec.cache_saved_cost_cny, 0),
    usd_to_cny_rate: asNumber(rec.usd_to_cny_rate, 7.2),
    estimated_single_post_cost_cny: asNumber(rec.estimated_single_post_cost_cny, netCostCny),
  };
}

export function normalizeTestRunRecord(raw: unknown): TestRunRecord {
  const rec = asRecord(raw);
  const vendorRec = asRecord(rec.vendor_summary);
  const checksRaw = Array.isArray(rec.gate_checks) ? rec.gate_checks : [];
  return {
    run_id: asString(rec.run_id, `run_${Date.now()}`),
    created_at_ms: asNumber(rec.created_at_ms, Date.now()),
    run_kind: parseRunKind(rec.run_kind),
    title: asString(rec.title, "研发测试运行记录"),
    actor_account_id: asString(rec.actor_account_id, "usr_test_bench"),
    region_code: parseRegion(rec.region_code),
    subscription_tier: parseTier(rec.subscription_tier),
    post_id: asString(rec.post_id, "pub_espresso_maintenance_01"),
    vendor_summary: {
      llm_vendor_id: asString(vendorRec.llm_vendor_id, "auto"),
      tts_vendor_id: asString(vendorRec.tts_vendor_id, "auto"),
      prompt_version_id: asString(vendorRec.prompt_version_id, "active"),
    },
    gate_status: parseGateVerdict(rec.gate_status),
    summary_note: asString(rec.summary_note, ""),
    gate_checks: checksRaw.map(normalizeGateCheckItem),
    metrics: normalizeTestRunMetrics(rec.metrics),
  };
}

function normalizeDashboardKpis(raw: unknown): DashboardKpis {
  const rec = asRecord(raw);
  return {
    total_runs: asNumber(rec.total_runs, 0),
    pass_runs: asNumber(rec.pass_runs, 0),
    warn_runs: asNumber(rec.warn_runs, 0),
    fail_runs: asNumber(rec.fail_runs, 0),
    gate_pass_rate_pct: asNumber(rec.gate_pass_rate_pct, 0),
    latest_redline_status: parseRedlineKpiStatus(rec.latest_redline_status),
    latest_p95_latency_ms: asNumber(rec.latest_p95_latency_ms, 0),
    avg_cache_hit_rate_pct: asNumber(rec.avg_cache_hit_rate_pct, 0),
    cumulative_net_cost_cny: asNumber(rec.cumulative_net_cost_cny, 0),
    cumulative_saved_cost_cny: asNumber(rec.cumulative_saved_cost_cny, 0),
    usd_to_cny_rate: asNumber(rec.usd_to_cny_rate, 7.2),
    registered_users_count: asNumber(rec.registered_users_count, 1),
    public_cache_entries: asNumber(rec.public_cache_entries, 0),
    public_cache_bytes: asNumber(rec.public_cache_bytes, 0),
  };
}

function normalizeLatencyPoint(raw: unknown): DashboardLatencyPoint {
  const rec = asRecord(raw);
  return {
    run_id: asString(rec.run_id, ""),
    label: asString(rec.label, "-"),
    created_at_ms: asNumber(rec.created_at_ms, 0),
    run_kind: parseRunKind(rec.run_kind),
    p50_latency_ms: asNumber(rec.p50_latency_ms, 0),
    p95_latency_ms: asNumber(rec.p95_latency_ms, 0),
    p99_latency_ms: asNumber(rec.p99_latency_ms, 0),
  };
}

function normalizeCostPoint(raw: unknown): DashboardCostPoint {
  const rec = asRecord(raw);
  return {
    run_id: asString(rec.run_id, ""),
    label: asString(rec.label, "-"),
    created_at_ms: asNumber(rec.created_at_ms, 0),
    llm_cost_cny: asNumber(rec.llm_cost_cny, 0),
    tts_cost_cny: asNumber(rec.tts_cost_cny, 0),
    cache_saved_cost_cny: asNumber(rec.cache_saved_cost_cny, 0),
  };
}

function normalizeDimensionHealth(raw: unknown): DashboardDimensionHealth {
  const rec = asRecord(raw);
  return {
    dimension: parseDimensionKey(rec.dimension),
    label: asString(rec.label, "测试维度"),
    pass_count: asNumber(rec.pass_count, 0),
    warn_count: asNumber(rec.warn_count, 0),
    fail_count: asNumber(rec.fail_count, 0),
    pass_rate_pct: asNumber(rec.pass_rate_pct, 0),
  };
}

function normalizeVendorRow(raw: unknown): DashboardVendorRow {
  const rec = asRecord(raw);
  return {
    vendor_key: asString(rec.vendor_key, "unknown"),
    vendor_type: asString(rec.vendor_type, "TTS"),
    sample_runs: asNumber(rec.sample_runs, 0),
    avg_p95_latency_ms: asNumber(rec.avg_p95_latency_ms, 0),
    avg_success_rate_pct: asNumber(rec.avg_success_rate_pct, 100),
    avg_single_post_cost_cny: asNumber(rec.avg_single_post_cost_cny, 0),
  };
}

export function normalizeDashboardAnalytics(raw: unknown): DashboardAnalyticsResponse {
  const rec = asRecord(raw);
  const hasRealRuns = asBoolean(rec.has_real_runs, false);
  const latencyList = Array.isArray(rec.latency_trend_series)
    ? rec.latency_trend_series.map(normalizeLatencyPoint)
    : [];
  const costList = Array.isArray(rec.cost_breakdown_series)
    ? rec.cost_breakdown_series.map(normalizeCostPoint)
    : [];
  const dimList = Array.isArray(rec.dimension_health_series)
    ? rec.dimension_health_series.map(normalizeDimensionHealth)
    : [];
  const vendorList = Array.isArray(rec.vendor_comparison_rows)
    ? rec.vendor_comparison_rows.map(normalizeVendorRow)
    : [];

  return {
    has_real_runs: hasRealRuns,
    kpis: normalizeDashboardKpis(rec.kpis),
    latency_trend_series: hasRealRuns ? latencyList : [],
    cost_breakdown_series: hasRealRuns ? costList : [],
    dimension_health_series: hasRealRuns ? dimList : [],
    vendor_comparison_rows: hasRealRuns ? vendorList : [],
  };
}

export function normalizeBaselineSuiteResponse(raw: unknown): BaselineSuiteResponse {
  const rec = asRecord(raw);
  const suiteRuns = Array.isArray(rec.suite_runs) ? rec.suite_runs.map(normalizeTestRunRecord) : [];
  const primaryRun = rec.primary_run
    ? normalizeTestRunRecord(rec.primary_run)
    : (suiteRuns[0] ?? normalizeTestRunRecord(rec));
  return {
    suite_runs: suiteRuns.length > 0 ? suiteRuns : [primaryRun],
    primary_run: primaryRun,
  };
}
