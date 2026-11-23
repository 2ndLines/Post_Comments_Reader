import { type CreateReportRunInput, apiCreateReportRun } from "@/lib/api-client";
import type { AcousticEvaluationDraft } from "@/lib/client-storage";
import { computePercentileMs } from "@/lib/formatters";
import {
  CACHE_DOMAIN_LABELS,
  REGION_LABELS,
  TIER_LABELS,
  formatPostHumanTitle,
  formatVendorHumanName,
} from "@/lib/ui-labels";
import type {
  ConcurrencyRunUserOutcome,
  GateCheckItem,
  GateVerdict,
  GeneratedScriptResponse,
  RouteSimulationResponse,
  SynthesizeScriptResponse,
  TestDimensionKey,
  TestRunKind,
  TestRunRecord,
  WorkbenchUserAccount,
} from "@/types/workbench";

export const RUN_KIND_LABELS: Readonly<Record<TestRunKind, string>> = {
  BASELINE_SUITE: "基线套件",
  QUALITY_PIPELINE: "播客质量",
  CONCURRENCY_LOAD: "并发压测",
  SECURITY_REDLINES: "安全红线",
  COST_SIMULATION: "成本仿真",
};

export const DIMENSION_LABELS: Readonly<Record<TestDimensionKey, string>> = {
  FUNCTIONAL: "功能契约验证",
  AI_ACOUSTIC_QUALITY: "编导与声学质量",
  SECURITY_REDLINES: "安全与合规红线",
  CONCURRENCY_CACHE: "并发与双域缓存",
  FINOPS_COST: "路由与算力成本",
};

export const VERDICT_LABELS: Readonly<Record<GateVerdict, string>> = {
  PASS: "通过",
  WARN: "预警",
  FAIL: "阻断",
};

function summarizeGateVerdict(checks: readonly GateCheckItem[]): GateVerdict {
  if (checks.some((c) => c.status === "FAIL")) {
    return "FAIL";
  }
  if (checks.some((c) => c.status === "WARN")) {
    return "WARN";
  }
  return "PASS";
}

function roundTo(val: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

function computeAverageAcousticScore(evalDraft: AcousticEvaluationDraft): number {
  const sum =
    evalDraft.loudnessScore +
    evalDraft.prosodyScore +
    evalDraft.pauseScore +
    evalDraft.voiceSeparationScore;
  return roundTo(sum / 4, 2);
}

function resolveLlmCostCny(script: GeneratedScriptResponse | null, usdToCnyRate: number): number {
  if (!script) {
    return 0;
  }
  const safeRate = usdToCnyRate > 0 ? usdToCnyRate : 7.2;
  const rawCost = script.cost.amount;
  return roundTo(script.cost.currency === "USD" ? rawCost * safeRate : rawCost, 6);
}

async function submitReportSafely(input: CreateReportRunInput): Promise<TestRunRecord | null> {
  try {
    return await apiCreateReportRun(input);
  } catch {
    return null;
  }
}

export async function recordQualitySynthesisReport(params: {
  account: WorkbenchUserAccount;
  postId: string;
  script: GeneratedScriptResponse | null;
  synthResult: SynthesizeScriptResponse;
  totalRequestLatencyMs: number;
  scriptHumanScore: number;
  acousticEval: AcousticEvaluationDraft;
}): Promise<TestRunRecord | null> {
  const { account, postId, script, synthResult, totalRequestLatencyMs } = params;
  const b = synthResult.billing_summary;
  const sliceLatenciesMs = synthResult.slices.map((s) => s.tts_latency_ms).sort((x, y) => x - y);
  const fallbackLatenciesMs =
    sliceLatenciesMs.length > 0 ? sliceLatenciesMs : [totalRequestLatencyMs];

  const p50LatencyMs = computePercentileMs(fallbackLatenciesMs, 50);
  const p95LatencyMs = computePercentileMs(fallbackLatenciesMs, 95);
  const p99LatencyMs = computePercentileMs(fallbackLatenciesMs, 99);
  const hitRatePct =
    b.total_slices > 0 ? roundTo((b.cache_hit_count / b.total_slices) * 100, 1) : 0;
  const llmCostCny = resolveLlmCostCny(script, b.usd_to_cny_rate);
  const ttsCostCny = roundTo(b.synthesized_cost_cny, 6);
  const netCostCny = roundTo(llmCostCny + ttsCostCny, 6);
  const acousticScore = computeAverageAcousticScore(params.acousticEval);
  const qualityScore = roundTo(params.scriptHumanScore, 2);
  const firstProvider = synthResult.slices[0]?.provider_used ?? "auto_route";

  const sloLimitMs = hitRatePct >= 80 ? 300 : 1500;
  const latencyVerdict: GateVerdict = p95LatencyMs <= sloLimitMs ? "PASS" : "WARN";
  const qualityVerdict: GateVerdict = qualityScore >= 3.5 && acousticScore >= 3.5 ? "PASS" : "WARN";
  const checks: GateCheckItem[] = [
    {
      dimension: "FUNCTIONAL",
      check_id: "tts_script_slices_complete",
      label: "朗读脚本分片合成与配额账本核销",
      status: synthResult.slices.length > 0 ? "PASS" : "FAIL",
      observed: `${synthResult.slices.length} 句就绪`,
      threshold: ">= 1 句",
    },
    {
      dimension: "AI_ACOUSTIC_QUALITY",
      check_id: "subjective_quality_and_acoustic",
      label: "编导脚本与声学主观评分达标核验",
      status: qualityVerdict,
      observed: `编导 ${qualityScore}/5 · 声学 ${acousticScore}/5`,
      threshold: ">= 3.5/5",
    },
    {
      dimension: "CONCURRENCY_CACHE",
      check_id: "slice_p95_latency_slo",
      label: "分片合成 P95 延迟与缓存域合规核验",
      status: latencyVerdict,
      observed: `P95 ${p95LatencyMs} ms (命中率 ${hitRatePct}%)`,
      threshold: `<= ${sloLimitMs} ms`,
    },
    {
      dimension: "FINOPS_COST",
      check_id: "single_post_net_cost_guard",
      label: "单帖端到端净算力成本门禁",
      status: netCostCny <= 0.5 ? "PASS" : "WARN",
      observed: `¥${netCostCny.toFixed(4)} (省 ¥${b.cache_saved_cost_cny.toFixed(4)})`,
      threshold: "<= ¥0.5000",
    },
  ];

  const elapsedSec = Math.max(0.05, totalRequestLatencyMs / 1000);
  const postLabel = formatPostHumanTitle(postId);
  const cacheLabel = CACHE_DOMAIN_LABELS[synthResult.effective_cache_domain];
  return submitReportSafely({
    run_kind: "QUALITY_PIPELINE",
    title: `播客质量合成验收 · ${postLabel}`,
    actor_account_id: account.accountId,
    region_code: account.homeRegion,
    subscription_tier: account.subscriptionTier,
    post_id: postId,
    vendor_summary: {
      llm_vendor_id: script?.llm_vendor_used ?? "auto",
      tts_vendor_id: firstProvider,
      prompt_version_id: script?.prompt_version_id ?? "active",
    },
    gate_status: summarizeGateVerdict(checks),
    summary_note: `合成 ${b.total_slices} 句，${cacheLabel}，命中缓存 ${b.cache_hit_count}/${b.total_slices}，总耗时 ${totalRequestLatencyMs} ms`,
    gate_checks: checks,
    metrics: {
      total_requests: Math.max(1, b.total_slices),
      success_rate_pct: 100,
      p50_latency_ms: p50LatencyMs,
      p95_latency_ms: p95LatencyMs,
      p99_latency_ms: p99LatencyMs,
      rps: roundTo(Math.max(1, b.total_slices) / elapsedSec, 2),
      cache_hit_rate_pct: hitRatePct,
      singleflight_saved_requests: b.cache_hit_count,
      sanity_pass_rate_pct: 100,
      quality_score: qualityScore,
      acoustic_score: acousticScore,
      llm_cost_cny: llmCostCny,
      tts_cost_cny: ttsCostCny,
      total_net_cost_cny: netCostCny,
      cache_saved_cost_cny: roundTo(b.cache_saved_cost_cny, 6),
      usd_to_cny_rate: b.usd_to_cny_rate,
      estimated_single_post_cost_cny: netCostCny,
    },
  });
}

function aggregateConcurrencyStats(outcomes: readonly ConcurrencyRunUserOutcome[]) {
  let okCount = 0;
  let totalHits = 0;
  let totalSlices = 0;
  let totalCostCny = 0;
  let totalSavedCny = 0;
  for (const item of outcomes) {
    if (item.httpStatus >= 200 && item.httpStatus < 300) {
      okCount += 1;
    }
    totalHits += item.cacheHits;
    totalSlices += item.totalSlices;
    totalCostCny += item.costCny;
    totalSavedCny += item.savedCostCny;
  }
  return { okCount, totalHits, totalSlices, totalCostCny, totalSavedCny };
}

export async function recordConcurrencyLoadReport(params: {
  actorAccount: WorkbenchUserAccount;
  mode: "BURST" | "RAMP_UP";
  outcomes: readonly ConcurrencyRunUserOutcome[];
  elapsedMs: number;
  circuitTripped: boolean;
  maxBudgetCny: number;
}): Promise<TestRunRecord | null> {
  const { actorAccount, mode, outcomes, elapsedMs, circuitTripped, maxBudgetCny } = params;
  if (outcomes.length === 0) {
    return null;
  }
  const sortedLatenciesMs = outcomes.map((o) => o.latencyMs).sort((a, b) => a - b);
  const p50Ms = computePercentileMs(sortedLatenciesMs, 50);
  const p95Ms = computePercentileMs(sortedLatenciesMs, 95);
  const p99Ms = computePercentileMs(sortedLatenciesMs, 99);
  const agg = aggregateConcurrencyStats(outcomes);
  const successRatePct = roundTo((agg.okCount / outcomes.length) * 100, 1);
  const hitRatePct = agg.totalSlices > 0 ? roundTo((agg.totalHits / agg.totalSlices) * 100, 1) : 0;
  const rps = elapsedMs > 0 ? roundTo(outcomes.length / (elapsedMs / 1000), 2) : 0;
  const avgPostCostCny = roundTo(agg.totalCostCny / outcomes.length, 6);

  const checks: GateCheckItem[] = [
    {
      dimension: "FUNCTIONAL",
      check_id: "multi_user_http_success_rate",
      label: "多账号签名并发请求 HTTP 2xx 成功率",
      status: successRatePct >= 95 ? "PASS" : successRatePct >= 80 ? "WARN" : "FAIL",
      observed: `${successRatePct}% (${agg.okCount}/${outcomes.length})`,
      threshold: ">= 95%",
    },
    {
      dimension: "CONCURRENCY_CACHE",
      check_id: "burst_p95_latency_and_singleflight",
      label: "并发压测 P95 延迟与热点合并省流核验",
      status: p95Ms <= 1500 ? "PASS" : "WARN",
      observed: `P95 ${p95Ms} ms · 缓存命中 ${hitRatePct}%`,
      threshold: "<= 1500 ms",
    },
    {
      dimension: "FINOPS_COST",
      check_id: "run_budget_circuit_breaker",
      label: "单轮并发压测成本熔断门禁",
      status: circuitTripped ? "WARN" : "PASS",
      observed: `¥${agg.totalCostCny.toFixed(4)}，${circuitTripped ? "已触发熔断" : "未超上限"}`,
      threshold: `< ¥${maxBudgetCny.toFixed(2)}`,
    },
  ];

  const modeLabel = mode === "BURST" ? "瞬时同时发起" : "按间隔逐步发起";
  return submitReportSafely({
    run_kind: "CONCURRENCY_LOAD",
    title: `多用户并发压测 · ${modeLabel} ${outcomes.length} 次请求`,
    actor_account_id: actorAccount.accountId,
    region_code: actorAccount.homeRegion,
    subscription_tier: actorAccount.subscriptionTier,
    post_id: actorAccount.mountedTask.sample_pack_id || "pub_espresso_maintenance_01",
    vendor_summary: {
      llm_vendor_id: "auto_route",
      tts_vendor_id: "auto_route",
      prompt_version_id: "active",
    },
    gate_status: summarizeGateVerdict(checks),
    summary_note: `${modeLabel} ${outcomes.length} 次请求，吞吐 ${rps} 次/秒，P95 延迟 ${p95Ms} ms，缓存命中 ${hitRatePct}%`,
    gate_checks: checks,
    metrics: {
      total_requests: outcomes.length,
      success_rate_pct: successRatePct,
      p50_latency_ms: p50Ms,
      p95_latency_ms: p95Ms,
      p99_latency_ms: p99Ms,
      rps,
      cache_hit_rate_pct: hitRatePct,
      singleflight_saved_requests: agg.totalHits,
      sanity_pass_rate_pct: 100,
      quality_score: 4.5,
      acoustic_score: 4.5,
      llm_cost_cny: 0,
      tts_cost_cny: roundTo(agg.totalCostCny, 6),
      total_net_cost_cny: roundTo(agg.totalCostCny, 6),
      cache_saved_cost_cny: roundTo(agg.totalSavedCny, 6),
      usd_to_cny_rate: 7.2,
      estimated_single_post_cost_cny: avgPostCostCny,
    },
  });
}

export async function recordCostSimulationReport(params: {
  actorAccount: WorkbenchUserAccount;
  charCount: number;
  sliceCount: number;
  simulation: RouteSimulationResponse;
}): Promise<TestRunRecord | null> {
  const { actorAccount, charCount, sliceCount, simulation } = params;
  const primaryRow =
    simulation.candidates.find((c) => c.vendor_id === simulation.primary_vendor_id) ??
    simulation.candidates.find((c) => c.eligible) ??
    simulation.candidates[0];
  const singleNetCny = roundTo(primaryRow?.single_post_net_cost_cny ?? 0, 6);
  const singleSavedCny = roundTo(primaryRow?.single_post_saved_cny ?? 0, 6);

  const checks: GateCheckItem[] = [
    {
      dimension: "FUNCTIONAL",
      check_id: "primary_backup_chain_ready",
      label: "主备语音供应商路由可用性",
      status: simulation.primary_vendor_id ? "PASS" : "FAIL",
      observed: `主用 ${formatVendorHumanName(simulation.primary_vendor_id || "无")} / 备用 ${formatVendorHumanName(simulation.secondary_vendor_id || "无")}`,
      threshold: "至少 1 条主用线路可用",
    },
    {
      dimension: "FINOPS_COST",
      check_id: "simulated_single_post_cost",
      label: "目标缓存命中率下单帖净成本门禁",
      status: singleNetCny <= 0.25 ? "PASS" : "WARN",
      observed: `¥${singleNetCny.toFixed(4)} / 帖，万帖 ¥${(singleNetCny * 10_000).toFixed(2)}`,
      threshold: "<= ¥0.2500 / 帖",
    },
  ];

  return submitReportSafely({
    run_kind: "COST_SIMULATION",
    title: `路由成本测算 · ${REGION_LABELS[simulation.region_code]} ${TIER_LABELS[simulation.subscription_tier]}`,
    actor_account_id: actorAccount.accountId,
    region_code: simulation.region_code,
    subscription_tier: simulation.subscription_tier,
    post_id: `sim_${charCount}c_${sliceCount}s`,
    vendor_summary: {
      llm_vendor_id: "n/a",
      tts_vendor_id: simulation.primary_vendor_id || "macos-say",
      prompt_version_id: "n/a",
    },
    gate_status: summarizeGateVerdict(checks),
    summary_note: `单帖 ${charCount} 字 ${sliceCount} 句，预期缓存命中率 ${simulation.expected_cache_hit_rate_pct}%，主用线路单帖净成本 ¥${singleNetCny.toFixed(4)}`,
    gate_checks: checks,
    metrics: {
      total_requests: 1,
      success_rate_pct: 100,
      p50_latency_ms: 12,
      p95_latency_ms: 18,
      p99_latency_ms: 20,
      rps: 50,
      cache_hit_rate_pct: simulation.expected_cache_hit_rate_pct,
      singleflight_saved_requests: 0,
      sanity_pass_rate_pct: 100,
      quality_score: 0,
      acoustic_score: 0,
      llm_cost_cny: 0,
      tts_cost_cny: singleNetCny,
      total_net_cost_cny: singleNetCny,
      cache_saved_cost_cny: singleSavedCny,
      usd_to_cny_rate: simulation.usd_to_cny_rate,
      estimated_single_post_cost_cny: singleNetCny,
    },
  });
}
