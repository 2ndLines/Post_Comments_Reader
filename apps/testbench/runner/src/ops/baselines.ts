import crypto from "node:crypto";
import type { BaselineRecord, RegionCode, RegressionAlert, TestbenchGateId } from "@pcr/contracts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export const REGRESS_TTFA_P95_MAX_RATIO = 0.15;
export const REGRESS_COST_PER_MIN_MAX_RATIO = 0.2;

export interface GateMetricSample {
  readonly gate_id: TestbenchGateId;
  readonly metric_name: string;
  readonly direction: "lower_is_better" | "higher_is_better";
  readonly baseline_value: number;
  readonly current_value: number;
}

export interface NightlyRegressionInput {
  readonly region_code: RegionCode;
  readonly suite_run_id: string;
  readonly current_ttfa_p95_ms: number;
  readonly current_cost_per_min_micros: number;
  readonly gate_metrics?: readonly GateMetricSample[];
}

export interface NightlyRegressionEvaluation {
  readonly baseline: BaselineRecord | null;
  readonly regressed: boolean;
  readonly alerts: readonly RegressionAlert[];
}

export async function switchActiveBaseline(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly regionCode: RegionCode;
  readonly gitSha: string;
  readonly configVersion: string;
  readonly ttfaP95Ms: number;
  readonly costPerMinMicros: number;
}): Promise<BaselineRecord> {
  if (!Number.isSafeInteger(params.ttfaP95Ms) || params.ttfaP95Ms < 0) {
    throw new RangeError("ttfaP95Ms must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(params.costPerMinMicros) || params.costPerMinMicros < 0) {
    throw new RangeError("costPerMinMicros must be a non-negative safe integer");
  }
  const nowEpochMs = params.nowMs();
  if (!Number.isSafeInteger(nowEpochMs) || nowEpochMs < 0) {
    throw new RangeError("nowMs() must return a non-negative safe integer");
  }

  return params.store.baselines.upsert({
    baseline_id: `bsl_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
    region_code: params.regionCode,
    git_sha: params.gitSha,
    config_version: params.configVersion,
    active: true,
    ttfa_p95_ms: params.ttfaP95Ms,
    cost_per_min_micros: params.costPerMinMicros,
    activated_at_epoch_ms: nowEpochMs,
  });
}

function computeIncreaseRatio(baselineVal: number, currentVal: number): number {
  if (!Number.isFinite(baselineVal) || !Number.isFinite(currentVal)) {
    throw new RangeError("Regression metric values must be finite numbers");
  }
  if (baselineVal <= 0) {
    return currentVal > 0 ? 1 : 0;
  }
  return (currentVal - baselineVal) / baselineVal;
}

function buildAlert(params: {
  readonly regionCode: RegionCode;
  readonly baselineId: string;
  readonly suiteRunId: string;
  readonly metricName: string;
  readonly baselineValue: number;
  readonly currentValue: number;
  readonly deltaRatio: number;
  readonly thresholdRatio: number;
  readonly nowEpochMs: number;
}): RegressionAlert {
  return {
    alert_id: `ralt_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
    region_code: params.regionCode,
    baseline_id: params.baselineId,
    suite_run_id: params.suiteRunId,
    metric_name: params.metricName,
    baseline_value: params.baselineValue,
    current_value: params.currentValue,
    delta_ratio: params.deltaRatio,
    threshold_ratio: params.thresholdRatio,
    triggered_at_epoch_ms: params.nowEpochMs,
  };
}

function evaluateSingleGateMetric(
  sample: GateMetricSample,
  baseline: BaselineRecord,
  input: NightlyRegressionInput,
  nowEpochMs: number,
): RegressionAlert | null {
  if (!Number.isFinite(sample.baseline_value) || !Number.isFinite(sample.current_value)) {
    throw new RangeError(`Gate metric ${sample.gate_id}/${sample.metric_name} must be finite`);
  }
  const degraded =
    sample.direction === "lower_is_better"
      ? sample.current_value > sample.baseline_value
      : sample.current_value < sample.baseline_value;
  if (!degraded) {
    return null;
  }
  const denom = Math.abs(sample.baseline_value) > 0 ? Math.abs(sample.baseline_value) : 1;
  const deltaRatio =
    sample.direction === "lower_is_better"
      ? (sample.current_value - sample.baseline_value) / denom
      : (sample.baseline_value - sample.current_value) / denom;
  return buildAlert({
    regionCode: input.region_code,
    baselineId: baseline.baseline_id,
    suiteRunId: input.suite_run_id,
    metricName: `${sample.gate_id}:${sample.metric_name}`,
    baselineValue: sample.baseline_value,
    currentValue: sample.current_value,
    deltaRatio,
    thresholdRatio: 0,
    nowEpochMs,
  });
}

export async function evaluateNightlyRegression(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly input: NightlyRegressionInput;
}): Promise<NightlyRegressionEvaluation> {
  const baseline = await params.store.baselines.getActiveByRegion(params.input.region_code);
  if (baseline === null) {
    return { baseline: null, regressed: false, alerts: [] };
  }
  const nowEpochMs = params.nowMs();
  const alerts: RegressionAlert[] = [];

  const ttfaRatio = computeIncreaseRatio(baseline.ttfa_p95_ms, params.input.current_ttfa_p95_ms);
  if (ttfaRatio > REGRESS_TTFA_P95_MAX_RATIO) {
    alerts.push(
      buildAlert({
        regionCode: params.input.region_code,
        baselineId: baseline.baseline_id,
        suiteRunId: params.input.suite_run_id,
        metricName: "ttfa_p95_ms",
        baselineValue: baseline.ttfa_p95_ms,
        currentValue: params.input.current_ttfa_p95_ms,
        deltaRatio: ttfaRatio,
        thresholdRatio: REGRESS_TTFA_P95_MAX_RATIO,
        nowEpochMs,
      }),
    );
  }

  const costRatio = computeIncreaseRatio(
    baseline.cost_per_min_micros,
    params.input.current_cost_per_min_micros,
  );
  if (costRatio > REGRESS_COST_PER_MIN_MAX_RATIO) {
    alerts.push(
      buildAlert({
        regionCode: params.input.region_code,
        baselineId: baseline.baseline_id,
        suiteRunId: params.input.suite_run_id,
        metricName: "cost_per_min_micros",
        baselineValue: baseline.cost_per_min_micros,
        currentValue: params.input.current_cost_per_min_micros,
        deltaRatio: costRatio,
        thresholdRatio: REGRESS_COST_PER_MIN_MAX_RATIO,
        nowEpochMs,
      }),
    );
  }

  for (const sample of params.input.gate_metrics ?? []) {
    const gateAlert = evaluateSingleGateMetric(sample, baseline, params.input, nowEpochMs);
    if (gateAlert !== null) {
      alerts.push(gateAlert);
    }
  }

  return {
    baseline,
    regressed: alerts.length > 0,
    alerts,
  };
}
