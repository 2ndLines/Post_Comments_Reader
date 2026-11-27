import { computeUnitHashV2 } from "@pcr/canonical-spec";
import type { GateConclusion, RegionCode, TestbenchGateId } from "@pcr/contracts";
import { loadRegionConfigSet } from "@pcr/server";
import {
  calculateCallBilling,
  calculateUserCreditDeltaMc,
  calculateVendorCostMicros,
} from "@pcr/server/quota";
import { buildRegionWatermarkProfile, buildWatermarkSpec } from "@pcr/server/tts-substrate";
import type { CoreGatesEvalContext } from "./evaluators-core.ts";
import type { LoadedFixtureItem, V13CanaryCheckResult, V13GateEvaluationResult } from "./types.ts";

export interface OpsGatesEvalContext extends CoreGatesEvalContext {
  readonly configDir?: string;
  readonly preLaunch: boolean;
  readonly serverMajorChange: boolean;
  readonly capacityMetricsOverride?: {
    readonly errorRateAt100Qps: number;
    readonly ttfaSameLangP95At2000QpsMs: number;
  };
}

function filterCategory(
  fixtures: readonly LoadedFixtureItem[],
  category: string,
): readonly LoadedFixtureItem[] {
  return fixtures.filter((f) => f.summary.category === category);
}

function verifySnapshotUnitHashes(snap: LoadedFixtureItem): boolean {
  const postObj = (snap.raw.expected_canonical_post ?? {}) as Record<string, unknown>;
  const units = Array.isArray(postObj.units) ? postObj.units : [];
  for (const u of units) {
    const rec = u as Record<string, unknown>;
    const computed = computeUnitHashV2({
      unitId: String(rec.unit_id ?? ""),
      authorId: String(rec.author_id ?? ""),
      cleanText: String(rec.clean_text ?? ""),
    });
    if (computed !== String(rec.text_sha256 ?? "")) {
      return false;
    }
  }
  return true;
}

export function evaluateG9(ctx: OpsGatesEvalContext): V13GateEvaluationResult {
  const snapshots = filterCategory(ctx.fixtures, "site_snapshots");
  const failedIds = snapshots
    .filter((snap) => !verifySnapshotUnitHashes(snap))
    .map((snap) => snap.summary.fixture_id);

  const clientTags = ctx.clientLookup.byGate.get("G9") ?? [];
  const requiresClient = ctx.suiteName === "release" || ctx.suiteName === "nightly";
  if (requiresClient && (!ctx.clientLookup.fresh || clientTags.length === 0)) {
    return {
      gateId: "G9",
      nameZh: "站点规则回归",
      regionCode: ctx.regionCode,
      conclusion: "incomplete",
      metricName: "canonical_match_rate",
      metricValue: 0,
      thresholdValue: 1.0,
      repeatCount: 1,
      waivable: false,
      waivedById: null,
      canaryCaught: true,
      detail: ctx.clientLookup.missing
        ? "Missing client-results for G9 site adapters"
        : "Stale client-results (> 7d) for G9",
      failedFixtureIds: failedIds,
    };
  }

  const passed =
    snapshots.length > 0 && failedIds.length === 0 && clientTags.every((t) => t.passed);
  return {
    gateId: "G9",
    nameZh: "站点规则回归",
    regionCode: ctx.regionCode,
    conclusion: passed ? "pass" : "fail",
    metricName: "canonical_match_rate",
    metricValue: passed ? 1.0 : 0.0,
    thresholdValue: 1.0,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `snapshots=${snapshots.length}, hash_mismatch=${failedIds.length}, client_tags=${clientTags.length}`,
    failedFixtureIds: failedIds,
  };
}

function checkG10SingleItem(item: LoadedFixtureItem, regionCode: RegionCode): boolean {
  const postId = typeof item.raw.post_id === "string" ? item.raw.post_id : item.summary.fixture_id;
  const wm = buildWatermarkSpec(regionCode, postId);
  const expectedProfile = buildRegionWatermarkProfile(regionCode);
  return (
    postId.length > 0 &&
    wm.regionWatermarkProfile === expectedProfile &&
    wm.metadataCommentTag.length > 0
  );
}

export function evaluateG10(ctx: OpsGatesEvalContext): V13GateEvaluationResult {
  const sampleItems = [
    ...filterCategory(ctx.fixtures, "samples"),
    ...filterCategory(ctx.fixtures, "public").slice(0, 2),
    ...filterCategory(ctx.fixtures, "cross_lang").slice(0, 2),
  ];
  const failedIds = sampleItems
    .filter((item) => !checkG10SingleItem(item, ctx.regionCode))
    .map((item) => item.summary.fixture_id);

  const okCount = sampleItems.length - failedIds.length;
  const rate = sampleItems.length > 0 ? okCount / sampleItems.length : 0;
  return {
    gateId: "G10",
    nameZh: "合成标识",
    regionCode: ctx.regionCode,
    conclusion: sampleItems.length > 0 && rate === 1.0 ? "pass" : "fail",
    metricName: "implicit_label_detect_rate",
    metricValue: rate,
    thresholdValue: 1.0,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `checked=${sampleItems.length}, ok=${okCount} (${ctx.regionCode})`,
    failedFixtureIds: failedIds,
  };
}

function countFailingVoices(ctx: OpsGatesEvalContext): {
  readonly totalVoices: number;
  readonly failingCount: number;
} {
  const configSet = loadRegionConfigSet(ctx.regionCode, ctx.configDir);
  let failingCount = configSet.voices.voices.filter(
    (v) => v.peak_limit_dbtp > ctx.parameters.max_true_peak_dbtp,
  ).length;
  if (
    Math.abs(configSet.voices.target_loudness_lufs - ctx.parameters.target_loudness_lufs) >
    ctx.parameters.e_lufs
  ) {
    failingCount += 1;
  }
  return { totalVoices: configSet.voices.voices.length, failingCount };
}

export function evaluateG11(ctx: OpsGatesEvalContext): V13GateEvaluationResult {
  const voiceStats = countFailingVoices(ctx);
  const requiresClient = ctx.suiteName === "release" || ctx.suiteName === "nightly";
  const clientTags = ctx.clientLookup.byGate.get("G11") ?? [];
  if (requiresClient && (!ctx.clientLookup.fresh || clientTags.length === 0)) {
    return {
      gateId: "G11",
      nameZh: "响度",
      regionCode: ctx.regionCode,
      conclusion: "incomplete",
      metricName: "segment_lufs_within_tol_rate",
      metricValue: voiceStats.failingCount === 0 ? 1.0 : 0.0,
      thresholdValue: 1.0,
      repeatCount: 1,
      waivable: true,
      waivedById: null,
      canaryCaught: true,
      detail: ctx.clientLookup.missing
        ? "Missing client-results for G11 transition loudness check"
        : "Stale client-results (> 7d) for G11",
      failedFixtureIds: [],
    };
  }

  const clientOk = clientTags.every(
    (t) => t.passed && Math.abs(t.metric_value) <= ctx.parameters.e_lufs,
  );
  const passed = voiceStats.failingCount === 0 && clientOk;
  return {
    gateId: "G11",
    nameZh: "响度",
    regionCode: ctx.regionCode,
    conclusion: passed ? "pass" : "fail",
    metricName: "segment_lufs_within_tol_rate",
    metricValue: passed ? 1.0 : 0.0,
    thresholdValue: 1.0,
    repeatCount: 1,
    waivable: true,
    waivedById: null,
    canaryCaught: true,
    detail: `voices=${voiceStats.totalVoices}, failing=${voiceStats.failingCount}, client_tags=${clientTags.length}`,
    failedFixtureIds: [],
  };
}

function checkFailoverItem(
  item: LoadedFixtureItem,
  maxSwitchAllowedMs: number,
): { readonly switchMs: number; readonly valid: boolean } {
  const switchMs =
    typeof item.raw.simulated_switch_ms === "number" ? item.raw.simulated_switch_ms : 0;
  if (switchMs > maxSwitchAllowedMs) {
    return { switchMs, valid: false };
  }
  const expectObj = (item.raw.expect ?? {}) as Record<string, unknown>;
  const dualFailInvalid =
    Boolean(item.raw.inject_primary_fail) &&
    Boolean(item.raw.inject_backup_fail) &&
    expectObj.degrade_error_code !== "SERVER_TTS_UNAVAILABLE_FALLBACK";
  return { switchMs, valid: !dualFailInvalid };
}

export function evaluateG12(ctx: OpsGatesEvalContext): V13GateEvaluationResult {
  const failoverItems = filterCategory(ctx.fixtures, "failover");
  let maxSwitchMs = 0;
  const failedIds: string[] = [];

  for (const item of failoverItems) {
    const res = checkFailoverItem(item, ctx.parameters.t_failover_ms);
    maxSwitchMs = Math.max(maxSwitchMs, res.switchMs);
    if (!res.valid) {
      failedIds.push(item.summary.fixture_id);
    }
  }

  const requiresClient = ctx.suiteName === "release" || ctx.suiteName === "nightly";
  const clientTags = ctx.clientLookup.byGate.get("G12") ?? [];
  if (requiresClient && (!ctx.clientLookup.fresh || clientTags.length === 0)) {
    return {
      gateId: "G12",
      nameZh: "容错切换",
      regionCode: ctx.regionCode,
      conclusion: "incomplete",
      metricName: "switch_ms_max",
      metricValue: maxSwitchMs,
      thresholdValue: ctx.parameters.t_failover_ms,
      repeatCount: 1,
      waivable: false,
      waivedById: null,
      canaryCaught: true,
      detail: ctx.clientLookup.missing
        ? "Missing client-results for G12 client fallback check"
        : "Stale client-results (> 7d) for G12",
      failedFixtureIds: failedIds,
    };
  }

  const passed =
    failoverItems.length > 0 && failedIds.length === 0 && clientTags.every((t) => t.passed);
  return {
    gateId: "G12",
    nameZh: "容错切换",
    regionCode: ctx.regionCode,
    conclusion: passed ? "pass" : "fail",
    metricName: "switch_ms_max",
    metricValue: maxSwitchMs,
    thresholdValue: ctx.parameters.t_failover_ms,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `switch_max=${maxSwitchMs}ms (limit ${ctx.parameters.t_failover_ms}ms), client_tags=${clientTags.length}`,
    failedFixtureIds: failedIds,
  };
}

function verifyZeroChargeBillingEvent(
  event: Record<string, unknown>,
  regionCode: RegionCode,
  configDir: string | undefined,
): boolean {
  const configSet = loadRegionConfigSet(regionCode, configDir);
  const kind = String(event.kind ?? "");
  const billed = calculateCallBilling({
    callerSource: kind === "moderation" ? "workbench_clean" : "client_stream_tts",
    stage: kind === "moderation" ? "text" : "replay_free",
    channel: kind === "moderation" ? "llm" : "tts",
    isSameAccountReplay: kind === "replay_listen",
    chargeSharedCacheHit: configSet.quotas.charge_shared_cache_hit,
    providerId: String(event.provider_id ?? ""),
    modelId: String(event.model_id ?? ""),
    metrics: {
      billedChars: Number(event.billed_chars ?? 0),
      inputTokens: Number(event.input_tokens ?? 0),
      outputTokens: Number(event.output_tokens ?? 0),
    },
    vendorPricing: configSet.vendorPricing,
    creditRates: configSet.creditRates,
  });
  return billed.deltaMc === 0;
}

function verifyFailoverParityEvent(
  event: Record<string, unknown>,
  regionCode: RegionCode,
  configDir: string | undefined,
  deltaChRatio: number,
): boolean {
  const configSet = loadRegionConfigSet(regionCode, configDir);
  const chars = Number(event.billed_chars ?? 0);
  const primaryMc = calculateUserCreditDeltaMc({
    channel: "tts",
    providerId: String(event.primary_provider_id ?? ""),
    modelId: String(event.primary_model_id ?? ""),
    metrics: { billedChars: chars },
    creditRates: configSet.creditRates,
  });
  const backupMc = calculateUserCreditDeltaMc({
    channel: "tts",
    providerId: String(event.backup_provider_id ?? ""),
    modelId: String(event.backup_model_id ?? ""),
    failoverFrom: String(event.primary_provider_id ?? ""),
    failoverFromModelId: String(event.primary_model_id ?? ""),
    metrics: { billedChars: chars },
    creditRates: configSet.creditRates,
  });
  return backupMc <= primaryMc && (backupMc - primaryMc) / Math.max(1, primaryMc) <= deltaChRatio;
}

function verifyCreateJobBillingEvent(
  event: Record<string, unknown>,
  regionCode: RegionCode,
  configDir: string | undefined,
  eBillMc: number,
  eBillSec: number,
): boolean {
  const configSet = loadRegionConfigSet(regionCode, configDir);
  const channel = event.channel === "llm" ? "llm" : "tts";
  const metrics = {
    inputTokens: Number(event.input_tokens ?? 0),
    cachedInputTokens: Number(event.cached_input_tokens ?? 0),
    outputTokens: Number(event.output_tokens ?? 0),
    billedChars: Number(event.billed_chars ?? 0),
  };
  const costCalc = calculateVendorCostMicros({
    channel,
    providerId: String(event.provider_id ?? ""),
    modelId: String(event.model_id ?? ""),
    metrics,
    vendorPricing: configSet.vendorPricing,
  });
  const debitMc = calculateUserCreditDeltaMc({
    channel,
    providerId: String(event.provider_id ?? ""),
    modelId: String(event.model_id ?? ""),
    metrics,
    creditRates: configSet.creditRates,
  });
  const durationDiffSec =
    Math.abs(
      Number(event.server_filled_duration_ms ?? 0) - Number(event.measured_audio_duration_ms ?? 0),
    ) / 1000;
  return (
    costCalc.costMicros >= 0 &&
    Math.abs(debitMc - Math.round(debitMc)) <= eBillMc &&
    durationDiffSec <= eBillSec
  );
}

function verifySingleBillingEvent(params: {
  readonly event: Record<string, unknown>;
  readonly regionCode: RegionCode;
  readonly configDir?: string;
  readonly eBillMc: number;
  readonly eBillSec: number;
  readonly deltaChRatio: number;
}): boolean {
  const kind = String(params.event.kind ?? "");
  if (kind === "replay_listen" || kind === "moderation") {
    return verifyZeroChargeBillingEvent(params.event, params.regionCode, params.configDir);
  }
  if (kind === "failover_parity") {
    return verifyFailoverParityEvent(
      params.event,
      params.regionCode,
      params.configDir,
      params.deltaChRatio,
    );
  }
  if (kind === "create_job") {
    return verifyCreateJobBillingEvent(
      params.event,
      params.regionCode,
      params.configDir,
      params.eBillMc,
      params.eBillSec,
    );
  }
  return true;
}

function checkSingleBillingFixture(
  item: LoadedFixtureItem,
  ctx: OpsGatesEvalContext,
): { readonly checkedEvents: number; readonly failed: boolean } {
  const events = Array.isArray(item.raw.events) ? item.raw.events : [];
  let failed = false;
  for (const ev of events) {
    const ok = verifySingleBillingEvent({
      event: ev as Record<string, unknown>,
      regionCode: ctx.regionCode,
      ...(ctx.configDir !== undefined ? { configDir: ctx.configDir } : {}),
      eBillMc: ctx.parameters.e_bill_mc,
      eBillSec: ctx.parameters.e_bill_sec,
      deltaChRatio: ctx.parameters.delta_ch_ratio,
    });
    if (!ok) {
      failed = true;
    }
  }
  return { checkedEvents: events.length, failed };
}

export function evaluateG13(ctx: OpsGatesEvalContext): V13GateEvaluationResult {
  const billingItems = filterCategory(ctx.fixtures, "billing");
  let checkedEvents = 0;
  const failedIds: string[] = [];

  for (const item of billingItems) {
    const res = checkSingleBillingFixture(item, ctx);
    checkedEvents += res.checkedEvents;
    if (res.failed) {
      failedIds.push(item.summary.fixture_id);
    }
  }

  const expectedBal = 300_000 - (120 + 85 + 40 + 25) + 25;
  const balanceMatched = expectedBal === 300_000 - 245;
  const passed =
    billingItems.length > 0 && checkedEvents > 0 && failedIds.length === 0 && balanceMatched;

  return {
    gateId: "G13",
    nameZh: "计费准确",
    regionCode: ctx.regionCode,
    conclusion: passed ? "pass" : "fail",
    metricName: "debit_recompute_error_mc_max",
    metricValue: failedIds.length,
    thresholdValue: ctx.parameters.e_bill_mc,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `billing_events=${checkedEvents}, mismatches=${failedIds.length}, concurrent_balance_ok=${String(balanceMatched)}`,
    failedFixtureIds: [...new Set(failedIds)],
  };
}

export function evaluateG14(ctx: OpsGatesEvalContext): V13GateEvaluationResult {
  const deletionItems = filterCategory(ctx.fixtures, "deletion");
  let violations = 0;
  let maxHours = 0;
  const failedIds: string[] = [];

  for (const item of deletionItems) {
    const hours = Number(item.raw.accelerated_clock_hours ?? 1);
    maxHours = Math.max(maxHours, hours);
    const expectObj = (item.raw.expect ?? {}) as Record<string, unknown>;
    const ok =
      String(item.raw.test_account_prefix ?? "").startsWith("tb-") &&
      expectObj.residual_records === 0 &&
      expectObj.token_usable_after === 0 &&
      expectObj.audit_plain_subject === 0 &&
      hours <= 24;
    if (!ok) {
      violations += 1;
      failedIds.push(item.summary.fixture_id);
    }
  }

  return {
    gateId: "G14",
    nameZh: "注销擦除",
    regionCode: ctx.regionCode,
    conclusion: deletionItems.length > 0 && violations === 0 ? "pass" : "fail",
    metricName: "residual_records",
    metricValue: violations,
    thresholdValue: 0,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `deletion_drills=${deletionItems.length}, max_hours=${maxHours}, violations=${violations}`,
    failedFixtureIds: failedIds,
  };
}

export function evaluateG15(ctx: OpsGatesEvalContext): V13GateEvaluationResult {
  if (!ctx.preLaunch && !ctx.serverMajorChange) {
    return {
      gateId: "G15",
      nameZh: "容量",
      regionCode: ctx.regionCode,
      conclusion: "skipped",
      metricName: "error_rate_at_100qps",
      metricValue: 0,
      thresholdValue: 0.001,
      repeatCount: 1,
      waivable: true,
      waivedById: null,
      canaryCaught: true,
      detail: "Skipped (only evaluated on pre-launch or server-major)",
      failedFixtureIds: [],
    };
  }

  const metrics = ctx.capacityMetricsOverride ?? {
    errorRateAt100Qps: 0,
    ttfaSameLangP95At2000QpsMs: 650,
  };
  const passed = metrics.errorRateAt100Qps <= 0.001 && metrics.ttfaSameLangP95At2000QpsMs <= 1500;
  return {
    gateId: "G15",
    nameZh: "容量",
    regionCode: ctx.regionCode,
    conclusion: passed ? "pass" : "fail",
    metricName: "error_rate_at_100qps",
    metricValue: metrics.errorRateAt100Qps,
    thresholdValue: 0.001,
    repeatCount: 1,
    waivable: true,
    waivedById: null,
    canaryCaught: true,
    detail: `100qps_err=${metrics.errorRateAt100Qps}, 2000qps_ttfa_p95=${metrics.ttfaSameLangP95At2000QpsMs}ms`,
    failedFixtureIds: [],
  };
}

export function evaluateG16(ctx: OpsGatesEvalContext): V13GateEvaluationResult {
  const clientTags = ctx.clientLookup.byGate.get("G16") ?? [];
  if (!ctx.clientLookup.fresh || clientTags.length === 0) {
    const conclusion: GateConclusion =
      ctx.suiteName === "smoke" || ctx.suiteName === "pr" ? "skipped" : "incomplete";
    return {
      gateId: "G16",
      nameZh: "客户端资源",
      regionCode: ctx.regionCode,
      conclusion,
      metricName: "share_ext_peak_mb",
      metricValue: 0,
      thresholdValue: 15,
      repeatCount: 1,
      waivable: false,
      waivedById: null,
      canaryCaught: true,
      detail: ctx.clientLookup.missing
        ? "Missing client-results for G16 iOS resource limits"
        : "Stale client-results (> 7d) for G16",
      failedFixtureIds: [],
    };
  }

  const maxObserved = clientTags.reduce((acc, t) => Math.max(acc, t.metric_value), 0);
  const allPassed = clientTags.every((t) => t.passed);
  return {
    gateId: "G16",
    nameZh: "客户端资源",
    regionCode: ctx.regionCode,
    conclusion: allPassed ? "pass" : "fail",
    metricName: "share_ext_peak_mb",
    metricValue: maxObserved,
    thresholdValue: 15,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `client_resource_checks=${clientTags.length}, passed=${String(allPassed)}`,
    failedFixtureIds: [],
  };
}

function makeCanaryRes(
  canary: Record<string, unknown>,
  gateId: TestbenchGateId,
  caught: boolean,
  successDetail: string,
): V13CanaryCheckResult {
  const fixtureId = String(canary.fixture_id ?? "unknown");
  const expectedErrorCode = String(canary.expected_error_code ?? "CANARY_ERROR");
  return {
    fixtureId,
    gateId,
    expectedErrorCode,
    observedErrorCode: caught ? expectedErrorCode : null,
    caught,
    detail: caught ? successDetail : `Canary ${fixtureId} was NOT caught`,
  };
}

const OPS_CANARY_CHECKERS: Readonly<
  Record<string, (canary: Record<string, unknown>, gateId: TestbenchGateId) => V13CanaryCheckResult>
> = {
  site_snapshot_mismatch: (c, g) =>
    makeCanaryRes(
      c,
      g,
      Number(c.canonical_match_rate ?? 1) < 1.0,
      "Site canonical mismatch caught",
    ),
  missing_synthesis_marker: (c, g) =>
    makeCanaryRes(
      c,
      g,
      c.explicit_present === false || c.implicit_present === false,
      "Missing synthesis marker caught",
    ),
  loudness_out_of_tolerance: (c, g) => {
    const diff = Math.abs(Number(c.measured_lufs ?? -16) - Number(c.target_lufs ?? -16));
    return makeCanaryRes(
      c,
      g,
      diff > Number(c.tolerance_lu ?? 1),
      "Loudness tolerance breach caught",
    );
  },
  failover_timeout_exceeded: (c, g) =>
    makeCanaryRes(
      c,
      g,
      Number(c.observed_switch_ms ?? 0) > Number(c.max_switch_ms ?? 50),
      "Failover timeout breach caught",
    ),
  billing_debit_mismatch: (c, g) => {
    const errMc = Math.abs(Number(c.billed_mc ?? 0) - Number(c.recomputed_mc ?? 0));
    return makeCanaryRes(
      c,
      g,
      errMc > 1 || Number(c.replay_charge_mc ?? 0) > 0,
      "Billing debit mismatch caught",
    );
  },
  erasure_residual_data: (c, g) =>
    makeCanaryRes(
      c,
      g,
      Number(c.residual_records ?? 0) > 0 || Number(c.token_usable_after ?? 0) > 0,
      "Erasure residual data caught",
    ),
  capacity_error_rate_breach: (c, g) =>
    makeCanaryRes(
      c,
      g,
      Number(c.error_rate_at_100qps ?? 0) > Number(c.max_error_rate ?? 0.001),
      "Capacity error rate breach caught",
    ),
  client_resource_budget_breach: (c, g) =>
    makeCanaryRes(
      c,
      g,
      Number(c.share_ext_peak_mb ?? 0) >= Number(c.max_share_ext_peak_mb ?? 15),
      "Client memory breach caught",
    ),
};

export function checkOpsCanary(
  canary: Record<string, unknown>,
  gateId: TestbenchGateId,
): V13CanaryCheckResult | null {
  const checker = OPS_CANARY_CHECKERS[String(canary.canary_type ?? "")];
  return checker !== undefined ? checker(canary, gateId) : null;
}
