import crypto from "node:crypto";
import type { ReconciliationReport, RegionCode } from "@pcr/contracts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export const RECONCILIATION_DRIFT_MAX_RATIO = 0.2;

export function computeSignedDeltaRatio(actualValue: number, modeledValue: number): number {
  if (!Number.isFinite(actualValue) || !Number.isFinite(modeledValue)) {
    throw new RangeError("Reconciliation values must be finite numbers");
  }
  if (modeledValue <= 0) {
    return actualValue > 0 ? 1 : 0;
  }
  return (actualValue - modeledValue) / modeledValue;
}

async function resolveModeledCostMicros(
  store: TestbenchStorePorts,
  regionCode: RegionCode,
  explicitModeledCostMicros?: number,
): Promise<number> {
  if (explicitModeledCostMicros !== undefined) {
    if (!Number.isSafeInteger(explicitModeledCostMicros) || explicitModeledCostMicros < 0) {
      throw new RangeError("modeled_cost_micros must be a non-negative safe integer");
    }
    return explicitModeledCostMicros;
  }
  const ledger = await store.budget_ledger.list(regionCode);
  return ledger.reduce((sum, entry) => sum + entry.cost_micros, 0);
}

async function resolveTestbenchTtfaP95Ms(
  store: TestbenchStorePorts,
  regionCode: RegionCode,
  explicitTtfaMs?: number,
): Promise<number> {
  if (explicitTtfaMs !== undefined) {
    if (!Number.isSafeInteger(explicitTtfaMs) || explicitTtfaMs < 0) {
      throw new RangeError("testbench_ttfa_p95_ms must be a non-negative safe integer");
    }
    return explicitTtfaMs;
  }
  const baseline = await store.baselines.getActiveByRegion(regionCode);
  if (baseline !== null) {
    return baseline.ttfa_p95_ms;
  }
  const gateResults = await store.gate_results.listByRegion(regionCode);
  const g8 = [...gateResults].reverse().find((item) => item.gate_id === "G8");
  return g8 ? Math.max(0, Math.round(g8.metric_value)) : 0;
}

export async function runMonthlyReconciliation(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly regionCode: RegionCode;
  readonly periodMonth: string;
  readonly actualVendorBillMicros: number;
  readonly prodTtfaP95Ms: number;
  readonly modeledCostMicros?: number;
  readonly testbenchTtfaP95Ms?: number;
}): Promise<ReconciliationReport> {
  if (
    !Number.isSafeInteger(params.actualVendorBillMicros) ||
    params.actualVendorBillMicros < 0 ||
    !Number.isSafeInteger(params.prodTtfaP95Ms) ||
    params.prodTtfaP95Ms < 0
  ) {
    throw new RangeError("Bill micros and TTFA ms must be non-negative safe integers");
  }

  const modeledCostMicros = await resolveModeledCostMicros(
    params.store,
    params.regionCode,
    params.modeledCostMicros,
  );
  const testbenchTtfaP95Ms = await resolveTestbenchTtfaP95Ms(
    params.store,
    params.regionCode,
    params.testbenchTtfaP95Ms,
  );

  const costDeltaRatio = computeSignedDeltaRatio(params.actualVendorBillMicros, modeledCostMicros);
  const latencyDeltaRatio = computeSignedDeltaRatio(params.prodTtfaP95Ms, testbenchTtfaP95Ms);
  const driftAlertTriggered =
    Math.abs(costDeltaRatio) > RECONCILIATION_DRIFT_MAX_RATIO ||
    Math.abs(latencyDeltaRatio) > RECONCILIATION_DRIFT_MAX_RATIO;

  return params.store.reconciliations.append({
    recon_id: `rec_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
    region_code: params.regionCode,
    period_month: params.periodMonth,
    modeled_cost_micros: modeledCostMicros,
    actual_vendor_bill_micros: params.actualVendorBillMicros,
    cost_delta_ratio: costDeltaRatio,
    testbench_ttfa_p95_ms: testbenchTtfaP95Ms,
    prod_ttfa_p95_ms: params.prodTtfaP95Ms,
    latency_delta_ratio: latencyDeltaRatio,
    drift_alert_triggered: driftAlertTriggered,
    recompute_suggested: driftAlertTriggered,
    created_at_epoch_ms: params.nowMs(),
  });
}
