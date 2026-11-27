import crypto from "node:crypto";
import type { QualEfficiencyRecord, RegionCode } from "@pcr/contracts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export const QUAL_REFERENCE_GAIN_RATIO = 2.5;

export interface EvaluateQualEfficiencyInput {
  readonly fixture_id: string;
  readonly region_code: RegionCode;
  readonly key_points_total: number;
  readonly key_points_covered: number;
  readonly program_duration_sec: number;
  readonly baseline_linear_duration_sec: number;
}

export function computeInfoGainRatio(input: EvaluateQualEfficiencyInput): number {
  if (
    !Number.isSafeInteger(input.key_points_total) ||
    input.key_points_total < 1 ||
    !Number.isSafeInteger(input.key_points_covered) ||
    input.key_points_covered < 0 ||
    input.key_points_covered > input.key_points_total ||
    !Number.isSafeInteger(input.program_duration_sec) ||
    input.program_duration_sec < 1 ||
    !Number.isSafeInteger(input.baseline_linear_duration_sec) ||
    input.baseline_linear_duration_sec < 1
  ) {
    throw new RangeError("Invalid qual efficiency metric integers");
  }
  const programRate = input.key_points_covered / input.program_duration_sec;
  const linearRate = input.key_points_total / input.baseline_linear_duration_sec;
  if (!Number.isFinite(programRate) || !Number.isFinite(linearRate) || linearRate <= 0) {
    return 0;
  }
  return Math.round((programRate / linearRate) * 1000) / 1000;
}

export async function recordQualEfficiencyEvaluation(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly input: EvaluateQualEfficiencyInput;
}): Promise<{
  readonly record: QualEfficiencyRecord;
  readonly meets_reference_target: boolean;
}> {
  const ratio = computeInfoGainRatio(params.input);
  const record = await params.store.qual_efficiency.append({
    eval_id: `qual_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
    fixture_id: params.input.fixture_id,
    region_code: params.input.region_code,
    key_points_total: params.input.key_points_total,
    key_points_covered: params.input.key_points_covered,
    program_duration_sec: params.input.program_duration_sec,
    baseline_linear_duration_sec: params.input.baseline_linear_duration_sec,
    info_gain_ratio: ratio,
    non_gating: true,
    evaluated_at_epoch_ms: params.nowMs(),
  });
  return {
    record,
    meets_reference_target: ratio >= QUAL_REFERENCE_GAIN_RATIO,
  };
}
