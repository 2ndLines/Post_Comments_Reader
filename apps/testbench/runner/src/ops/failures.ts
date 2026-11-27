import crypto from "node:crypto";
import type {
  FailureCategory,
  FailureRecord,
  RegionCode,
  TestbenchGateId,
  TestbenchGateResultRecord,
  TestbenchSuiteName,
} from "@pcr/contracts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export const TRIAGE_SLA_BUSINESS_DAYS = 1;
export const CONSECUTIVE_VENDOR_FAULT_HINT_THRESHOLD = 3;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export class FailureWorkflowError extends Error {
  readonly statusCode: 400 | 403 | 404 | 409;
  readonly errorCode: string;

  constructor(statusCode: 400 | 403 | 404 | 409, errorCode: string, message: string) {
    super(message);
    this.name = "FailureWorkflowError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface SanitizedDutyAlert {
  readonly alert_id: string;
  readonly failure_id: string;
  readonly gate_id: TestbenchGateId;
  readonly suite_name: "nightly" | "release";
  readonly region_code: RegionCode;
  readonly subject_version: string;
  readonly report_link: string;
  readonly created_at_epoch_ms: number;
}

export interface SuiteFailureIngestResult {
  readonly created_failures: readonly FailureRecord[];
  readonly duty_alerts: readonly SanitizedDutyAlert[];
}

export interface OverdueTriageReminder {
  readonly failure_id: string;
  readonly gate_id: TestbenchGateId;
  readonly region_code: RegionCode;
  readonly suite_name: TestbenchSuiteName;
  readonly assignee_actor_id: string | null;
  readonly target_role: "tb-approver";
  readonly triage_due_epoch_ms: number;
  readonly overdue_ms: number;
}

export function computeTriageDueEpochMs(createdAtEpochMs: number): number {
  if (!Number.isSafeInteger(createdAtEpochMs) || createdAtEpochMs < 0) {
    throw new RangeError("createdAtEpochMs must be a non-negative safe integer");
  }
  let candidateMs = createdAtEpochMs + ONE_DAY_MS;
  while (true) {
    const day = new Date(candidateMs).getUTCDay();
    if (day !== 0 && day !== 6) {
      return candidateMs;
    }
    candidateMs += ONE_DAY_MS;
  }
}

export function requiresApproverCloseReview(category: FailureCategory | null): boolean {
  return category === "fixture_issue" || category === "gate_invalid";
}

export async function ingestSuiteFailures(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly suiteRunId: string;
  readonly suiteName: TestbenchSuiteName;
  readonly regionCode: RegionCode;
  readonly subjectVersion: string;
  readonly gateResults: readonly TestbenchGateResultRecord[];
}): Promise<SuiteFailureIngestResult> {
  if (params.suiteName !== "nightly" && params.suiteName !== "release") {
    return { created_failures: [], duty_alerts: [] };
  }

  const nowEpochMs = params.nowMs();
  const triageDueEpochMs = computeTriageDueEpochMs(nowEpochMs);
  const createdFailures: FailureRecord[] = [];
  const dutyAlerts: SanitizedDutyAlert[] = [];

  for (const gate of params.gateResults) {
    if (gate.passed || gate.conclusion !== "fail") {
      continue;
    }
    const existing = await params.store.failures.list({
      regionCode: params.regionCode,
      gateId: gate.gate_id,
    });
    const prevConsecutive = countTrailingNightlyVendorFaults(existing);
    const failure: FailureRecord = {
      failure_id: `fail_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      gate_id: gate.gate_id,
      suite_run_id: params.suiteRunId,
      suite_name: params.suiteName,
      region_code: params.regionCode,
      status: "open",
      assignee_actor_id: null,
      category: null,
      fix_commit_sha: null,
      retest_run_id: null,
      consecutive_vendor_failures: prevConsecutive,
      suggest_runtime_flag_check: false,
      created_at_epoch_ms: nowEpochMs,
      triage_due_epoch_ms: triageDueEpochMs,
      triaged_at_epoch_ms: null,
      closed_at_epoch_ms: null,
    };
    await params.store.failures.create(failure);
    createdFailures.push(failure);
    dutyAlerts.push({
      alert_id: `dalt_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      failure_id: failure.failure_id,
      gate_id: gate.gate_id,
      suite_name: params.suiteName,
      region_code: params.regionCode,
      subject_version: params.subjectVersion,
      report_link: `/suites/${params.suiteRunId}#gate-${gate.gate_id}`,
      created_at_epoch_ms: nowEpochMs,
    });
  }

  return { created_failures: createdFailures, duty_alerts: dutyAlerts };
}

function countTrailingNightlyVendorFaults(failures: readonly FailureRecord[]): number {
  const sorted = [...failures]
    .filter((item) => item.suite_name === "nightly")
    .sort((a, b) => b.created_at_epoch_ms - a.created_at_epoch_ms);
  let count = 0;
  for (const item of sorted) {
    if (item.category !== "vendor_outage") {
      break;
    }
    count += 1;
  }
  return count;
}

export async function claimFailureRecord(params: {
  readonly store: TestbenchStorePorts;
  readonly failureId: string;
  readonly actorId: string;
}): Promise<FailureRecord> {
  const existing = await params.store.failures.getById(params.failureId);
  if (existing === null) {
    throw new FailureWorkflowError(404, "RESOURCE_NOT_FOUND", "Failure record not found");
  }
  if (existing.status === "closed") {
    throw new FailureWorkflowError(
      409,
      "FAILURE_ALREADY_CLOSED",
      "Closed failure cannot be claimed",
    );
  }
  const updated = await params.store.failures.update(params.failureId, {
    status: "claimed",
    assignee_actor_id: params.actorId,
  });
  if (updated === null) {
    throw new FailureWorkflowError(404, "RESOURCE_NOT_FOUND", "Failure record not found");
  }
  return updated;
}

export async function triageFailureRecord(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly failureId: string;
  readonly actorId: string;
  readonly category: FailureCategory;
}): Promise<{ readonly failure: FailureRecord; readonly runtime_flag_hint: string | null }> {
  const existing = await params.store.failures.getById(params.failureId);
  if (existing === null) {
    throw new FailureWorkflowError(404, "RESOURCE_NOT_FOUND", "Failure record not found");
  }
  if (existing.status === "closed") {
    throw new FailureWorkflowError(
      409,
      "FAILURE_ALREADY_CLOSED",
      "Closed failure cannot be triaged",
    );
  }

  const siblings = await params.store.failures.list({
    regionCode: existing.region_code,
    gateId: existing.gate_id,
  });
  const historyForCount = siblings
    .filter((item) => item.failure_id !== existing.failure_id)
    .concat([{ ...existing, category: params.category }]);

  const consecutiveVendorFailures =
    params.category === "vendor_outage" && existing.suite_name === "nightly"
      ? countTrailingNightlyVendorFaults(historyForCount)
      : 0;
  const suggestRuntimeFlagCheck =
    consecutiveVendorFailures >= CONSECUTIVE_VENDOR_FAULT_HINT_THRESHOLD;

  const updated = await params.store.failures.update(params.failureId, {
    status: "triaged",
    assignee_actor_id: existing.assignee_actor_id ?? params.actorId,
    category: params.category,
    consecutive_vendor_failures: consecutiveVendorFailures,
    suggest_runtime_flag_check: suggestRuntimeFlagCheck,
    triaged_at_epoch_ms: params.nowMs(),
  });
  if (updated === null) {
    throw new FailureWorkflowError(404, "RESOURCE_NOT_FOUND", "Failure record not found");
  }

  return {
    failure: updated,
    runtime_flag_hint: suggestRuntimeFlagCheck
      ? "连续 3 次 nightly 因厂商故障失败，建议检查管理后台运行时开关（如强制备用厂商）"
      : null,
  };
}

async function verifyRetestRunPassedIfRecorded(
  store: TestbenchStorePorts,
  retestRunId: string,
): Promise<void> {
  const run = await store.runs.getById(retestRunId);
  if (run !== null && run.status !== "completed") {
    throw new FailureWorkflowError(
      400,
      "RETEST_NOT_PASSED",
      `Retest run ${retestRunId} status is ${run.status}, expected completed`,
    );
  }
  const suiteRun = await store.suite_runs.getById(retestRunId);
  if (suiteRun !== null && suiteRun.status !== "completed") {
    throw new FailureWorkflowError(
      400,
      "RETEST_NOT_PASSED",
      `Retest suite run ${retestRunId} status is ${suiteRun.status}, expected completed`,
    );
  }
}

export async function closeFailureRecord(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly failureId: string;
  readonly actorRole: "tb-dev" | "tb-approver";
  readonly fixCommitSha: string;
  readonly retestRunId: string;
}): Promise<FailureRecord> {
  const existing = await params.store.failures.getById(params.failureId);
  if (existing === null) {
    throw new FailureWorkflowError(404, "RESOURCE_NOT_FOUND", "Failure record not found");
  }
  if (existing.category === null) {
    throw new FailureWorkflowError(
      400,
      "FAILURE_NOT_TRIAGED",
      "Failure must be triaged before closing",
    );
  }
  if (requiresApproverCloseReview(existing.category) && params.actorRole !== "tb-approver") {
    throw new FailureWorkflowError(
      403,
      "TESTBENCH_RBAC_FORBIDDEN",
      `Closing ${existing.category} failure requires tb-approver review`,
    );
  }

  await verifyRetestRunPassedIfRecorded(params.store, params.retestRunId);

  const updated = await params.store.failures.update(params.failureId, {
    status: "closed",
    fix_commit_sha: params.fixCommitSha,
    retest_run_id: params.retestRunId,
    closed_at_epoch_ms: params.nowMs(),
  });
  if (updated === null) {
    throw new FailureWorkflowError(404, "RESOURCE_NOT_FOUND", "Failure record not found");
  }
  return updated;
}

export async function listOverdueTriageReminders(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly regionCode?: RegionCode;
}): Promise<readonly OverdueTriageReminder[]> {
  const nowEpochMs = params.nowMs();
  const failures = await params.store.failures.list(
    params.regionCode ? { regionCode: params.regionCode } : undefined,
  );
  const reminders: OverdueTriageReminder[] = [];
  for (const item of failures) {
    const isUntriaged =
      item.triaged_at_epoch_ms === null && (item.status === "open" || item.status === "claimed");
    if (isUntriaged && nowEpochMs > item.triage_due_epoch_ms) {
      reminders.push({
        failure_id: item.failure_id,
        gate_id: item.gate_id,
        region_code: item.region_code,
        suite_name: item.suite_name,
        assignee_actor_id: item.assignee_actor_id,
        target_role: "tb-approver",
        triage_due_epoch_ms: item.triage_due_epoch_ms,
        overdue_ms: nowEpochMs - item.triage_due_epoch_ms,
      });
    }
  }
  return reminders;
}
