import crypto from "node:crypto";
import type { RegionCode, TestbenchGateId, ThresholdRecord } from "@pcr/contracts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export interface ThresholdDistributionSummary {
  readonly sample_count: number;
  readonly min: number;
  readonly p50: number;
  readonly p90: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly mean: number;
  readonly suggested_threshold: number;
}

export class ThresholdWorkflowError extends Error {
  readonly statusCode: 400 | 403 | 404;
  readonly errorCode: string;

  constructor(statusCode: 400 | 403 | 404, errorCode: string, message: string) {
    super(message);
    this.name = "ThresholdWorkflowError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

function pickNearestRankPercentile(sorted: readonly number[], percentile: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

export function computeCalibrationDistribution(
  samples: readonly number[],
  suggestPercentile: "p95" | "p99" = "p95",
): ThresholdDistributionSummary {
  if (samples.length === 0) {
    throw new ThresholdWorkflowError(400, "INVALID_PAYLOAD", "Calibration samples cannot be empty");
  }
  for (const val of samples) {
    if (!Number.isFinite(val)) {
      throw new ThresholdWorkflowError(
        400,
        "INVALID_PAYLOAD",
        "All calibration sample values must be finite numbers",
      );
    }
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p50 = pickNearestRankPercentile(sorted, 50);
  const p90 = pickNearestRankPercentile(sorted, 90);
  const p95 = pickNearestRankPercentile(sorted, 95);
  const p99 = pickNearestRankPercentile(sorted, 99);
  const suggested = suggestPercentile === "p99" ? p99 : p95;

  return {
    sample_count: sorted.length,
    min: sorted[0] ?? 0,
    p50,
    p90,
    p95,
    p99,
    max: sorted[sorted.length - 1] ?? 0,
    mean: sum / sorted.length,
    suggested_threshold: suggested,
  };
}

export async function runThresholdCalibration(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly thresholdId?: string;
  readonly gateId: TestbenchGateId;
  readonly regionCode: RegionCode;
  readonly metricName: string;
  readonly unitLabel: string;
  readonly samples: readonly number[];
  readonly calibrationReportRef: string;
  readonly suggestPercentile?: "p95" | "p99";
}): Promise<{
  readonly threshold: ThresholdRecord;
  readonly distribution: ThresholdDistributionSummary;
}> {
  const distribution = computeCalibrationDistribution(
    params.samples,
    params.suggestPercentile ?? "p95",
  );
  const existing = params.thresholdId
    ? await params.store.thresholds.getById(params.thresholdId)
    : null;
  const nowEpochMs = params.nowMs();

  const threshold = await params.store.thresholds.upsert({
    threshold_id:
      params.thresholdId ?? `thr_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
    gate_id: params.gateId,
    region_code: params.regionCode,
    metric_name: params.metricName,
    value: distribution.suggested_threshold,
    unit_label: params.unitLabel,
    status: "proposed",
    calibration_report_ref: params.calibrationReportRef,
    effective_at_epoch_ms: nowEpochMs,
    approved_by: null,
    previous_value: existing ? existing.value : null,
  });

  return { threshold, distribution };
}

export async function approveThresholdCalibration(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly thresholdId: string;
  readonly proposedValue: number;
  readonly calibrationReportRef: string;
  readonly approverId: string;
  readonly effectiveAtEpochMs?: number;
}): Promise<ThresholdRecord> {
  if (!Number.isFinite(params.proposedValue)) {
    throw new ThresholdWorkflowError(
      400,
      "INVALID_PAYLOAD",
      "proposed_value must be a finite number",
    );
  }
  const existing = await params.store.thresholds.getById(params.thresholdId);
  if (existing === null) {
    throw new ThresholdWorkflowError(404, "RESOURCE_NOT_FOUND", "Threshold record not found");
  }
  const effectiveAt = params.effectiveAtEpochMs ?? params.nowMs();
  if (!Number.isSafeInteger(effectiveAt) || effectiveAt < 0) {
    throw new ThresholdWorkflowError(
      400,
      "INVALID_PAYLOAD",
      "effective_at_epoch_ms must be a non-negative safe integer",
    );
  }

  return params.store.thresholds.upsert({
    ...existing,
    previous_value: existing.value,
    value: params.proposedValue,
    status: "active",
    calibration_report_ref: params.calibrationReportRef,
    approved_by: params.approverId,
    effective_at_epoch_ms: effectiveAt,
  });
}
