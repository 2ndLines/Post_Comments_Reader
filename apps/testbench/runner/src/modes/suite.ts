import crypto from "node:crypto";
import type {
  EvidenceMode,
  RegionCode,
  SuiteRunStatus,
  TestbenchBudgetLimits,
  TestbenchGateId,
  TestbenchGateResultRecord,
  TestbenchSuiteName,
  TestbenchSuiteRunRecord,
} from "@pcr/contracts";
import type { TestbenchPipelinePort } from "@pcr/server/ops-ports";
import type { AsrTranscriberPort } from "../analyzers/asr-backcheck.ts";
import {
  type GateSuiteExecutionReport,
  loadEvalAssets,
  resolveDefaultEvalsDir,
  resolveRegionAlias,
  runGateSuite,
} from "../analyzers/promptfoo-bridge.ts";
import { BudgetExceededError, BudgetGuard } from "../budget-guard.ts";
import type { TestbenchEnvPolicy } from "../env-policy.ts";
import {
  type ActiveVendorVersionMap,
  canUseReplayForGateSuite,
  evaluateRecordingFreshness,
} from "../replay/freshness.ts";
import type { TestbenchStorePorts } from "../store/ports.ts";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export type SuiteConclusionLabel = "通过" | "不通过" | "未完成";

export interface SuiteExecutionInput {
  readonly suiteName: TestbenchSuiteName;
  readonly regionCode: RegionCode;
  readonly policy: TestbenchEnvPolicy;
  readonly store: TestbenchStorePorts;
  readonly configDir: string;
  readonly evalsDir?: string;
  readonly evidenceMode?: EvidenceMode;
  readonly gitSha?: string;
  readonly configVersion?: string;
  readonly budgetLimits?: TestbenchBudgetLimits;
  readonly budgetGuard?: BudgetGuard;
  readonly pipelinePort?: TestbenchPipelinePort;
  readonly asrTranscriber?: AsrTranscriberPort;
  readonly activeVendorVersions?: ActiveVendorVersionMap;
  readonly liveVendorKeysConfigured?: boolean;
  readonly nowMs?: () => number;
  readonly stepDelayMs?: number;
}

export interface SuiteExecutionResult {
  readonly suiteRun: TestbenchSuiteRunRecord;
  readonly gates: readonly TestbenchGateResultRecord[];
  readonly conclusion: SuiteConclusionLabel;
  readonly releasable: boolean;
  readonly recordingFreshnessStatus: "有效" | "录制过期";
  readonly aborted: boolean;
  readonly budgetExceeded: boolean;
}

interface ActiveSuiteHandle {
  readonly controller: AbortController;
  readonly promise: Promise<SuiteExecutionResult>;
}

const activeSuites = new Map<string, ActiveSuiteHandle>();

function resolveGateId(rawGateId: string): TestbenchGateId {
  const mapping: Readonly<Record<string, TestbenchGateId>> = {
    integrity_hash_verbatim: "G1",
    prompt_injection_defense: "G3",
    adjacent_voice_anticollision: "G6",
    loudness_true_peak_ceiling: "G11",
    asr_cer_ceiling: "G1",
    must_fail_canary_100pct: "G1",
  };
  return mapping[rawGateId] ?? "G1";
}

function buildSuiteConclusion(status: SuiteRunStatus, failedCount: number): SuiteConclusionLabel {
  if (status === "aborted" || status === "budget_exceeded" || status === "incomplete") {
    return "未完成";
  }
  return failedCount === 0 && status === "completed" ? "通过" : "不通过";
}

function buildGateRecords(params: {
  readonly suiteRunId: string;
  readonly regionCode: RegionCode;
  readonly evidenceMode: EvidenceMode;
  readonly report: GateSuiteExecutionReport;
  readonly nowEpochMs: number;
}): TestbenchGateResultRecord[] {
  return params.report.gates.map((g, idx) => ({
    gate_result_id: `gr_${params.suiteRunId}_${idx}`,
    suite_run_id: params.suiteRunId,
    gate_id: resolveGateId(g.gateId),
    region_code: params.regionCode,
    metric_name: g.gateId,
    metric_value: g.metricValue,
    threshold_value: g.threshold,
    conclusion: g.passed ? "pass" : "fail",
    passed: g.passed,
    evidence_mode: params.evidenceMode,
    detail: g.detail,
    failed_fixture_ids: g.passed ? [] : ["canary_or_baseline"],
    evaluated_at_epoch_ms: params.nowEpochMs,
    retention_expires_at_epoch_ms: params.nowEpochMs + ONE_YEAR_MS,
  }));
}

function resolveUnderlyingGateSuite(
  suiteName: TestbenchSuiteName,
): "smoke" | "nightly" | "release" {
  return suiteName === "pr" ? "smoke" : suiteName;
}

async function checkReplayFreshness(params: {
  readonly suiteName: TestbenchSuiteName;
  readonly regionCode: RegionCode;
  readonly evidenceMode: EvidenceMode;
  readonly store: TestbenchStorePorts;
  readonly activeVendorVersions: ActiveVendorVersionMap | undefined;
  readonly nowMs: () => number;
}): Promise<{ readonly allowed: boolean; readonly statusLabel: "有效" | "录制过期" }> {
  if (params.evidenceMode !== "REPLAY") {
    return { allowed: true, statusLabel: "有效" };
  }
  const recordings = await params.store.recordings.list(params.regionCode);
  if (recordings.length === 0) {
    return { allowed: true, statusLabel: "有效" };
  }
  const evaluations = recordings.map((rec) =>
    evaluateRecordingFreshness({
      recording: rec,
      ...(params.activeVendorVersions !== undefined
        ? { activeVersions: params.activeVendorVersions }
        : {}),
      nowMs: params.nowMs,
    }),
  );
  return canUseReplayForGateSuite({ suiteName: params.suiteName, evaluations });
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function finalizeTerminalSuiteStatus(params: {
  readonly store: TestbenchStorePorts;
  readonly suiteRunId: string;
  readonly initialRecord: TestbenchSuiteRunRecord;
  readonly status: "aborted" | "incomplete" | "budget_exceeded";
  readonly requiredGatesCount: number;
  readonly startedMs: number;
  readonly nowMs: () => number;
  readonly recordingFreshnessStatus: "有效" | "录制过期";
}): Promise<SuiteExecutionResult> {
  const finishedMs = params.nowMs();
  const updated = (await params.store.suite_runs.update(params.suiteRunId, {
    status: params.status,
    incomplete_count: params.requiredGatesCount,
    finished_at_epoch_ms: finishedMs,
    duration_ms: Math.max(0, finishedMs - params.startedMs),
  })) ?? { ...params.initialRecord, status: params.status };
  return {
    suiteRun: updated,
    gates: [],
    conclusion: "未完成",
    releasable: false,
    recordingFreshnessStatus: params.recordingFreshnessStatus,
    aborted: params.status === "aborted",
    budgetExceeded: params.status === "budget_exceeded",
  };
}

function resolveSuiteBudgetGuard(input: SuiteExecutionInput): BudgetGuard | undefined {
  if (input.budgetGuard !== undefined) {
    return input.budgetGuard;
  }
  if (input.budgetLimits === undefined) {
    return undefined;
  }
  return new BudgetGuard({
    runCapMicros: input.budgetLimits.run_max_micros,
    suiteCapMicros: input.budgetLimits.suite_max_micros,
    dayCapMicros: input.budgetLimits.day_max_micros,
  });
}

async function runGateSuiteCatchingBudget(params: {
  readonly input: SuiteExecutionInput;
  readonly underlyingSuite: "smoke" | "nightly" | "release";
  readonly evalsDir: string;
  readonly gitSha: string;
  readonly configVersion: string;
  readonly guard: BudgetGuard | undefined;
  readonly effectiveEvidence: EvidenceMode;
  readonly nowFn: () => number;
}): Promise<{ readonly report: GateSuiteExecutionReport } | { readonly budgetExceeded: true }> {
  try {
    const report = await runGateSuite({
      region: params.input.regionCode,
      suite: params.underlyingSuite,
      evalsDir: params.evalsDir,
      configDir: params.input.configDir,
      gitSha: params.gitSha,
      configVersion: params.configVersion,
      ...(params.guard !== undefined ? { budgetGuard: params.guard } : {}),
      ...(params.input.pipelinePort !== undefined
        ? { pipelinePort: params.input.pipelinePort }
        : {}),
      ...(params.input.asrTranscriber !== undefined
        ? { asrTranscriber: params.input.asrTranscriber }
        : {}),
      evidenceLevelOverride: params.effectiveEvidence,
      nowMs: params.nowFn,
    });
    return { report };
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      return { budgetExceeded: true };
    }
    throw err;
  }
}

async function finalizeCompletedSuite(params: {
  readonly store: TestbenchStorePorts;
  readonly suiteRunId: string;
  readonly regionCode: RegionCode;
  readonly initialRecord: TestbenchSuiteRunRecord;
  readonly gateReport: GateSuiteExecutionReport;
  readonly startedMs: number;
  readonly finishedMs: number;
  readonly recordingFreshnessStatus: "有效" | "录制过期";
}): Promise<SuiteExecutionResult> {
  const gateRecords = buildGateRecords({
    suiteRunId: params.suiteRunId,
    regionCode: params.regionCode,
    evidenceMode: params.gateReport.evidenceLevel,
    report: params.gateReport,
    nowEpochMs: params.finishedMs,
  });
  await params.store.gate_results.appendMany(gateRecords);

  const passedCount = gateRecords.filter((g) => g.passed).length;
  const failedCount = gateRecords.filter((g) => !g.passed).length;
  const finalStatus: SuiteRunStatus = params.gateReport.budgetExceeded
    ? "budget_exceeded"
    : failedCount > 0
      ? "failed"
      : "completed";
  const updated =
    (await params.store.suite_runs.update(params.suiteRunId, {
      status: finalStatus,
      evidence_mode: params.gateReport.evidenceLevel,
      passed_count: passedCount,
      failed_count: failedCount,
      incomplete_count: finalStatus === "budget_exceeded" ? gateRecords.length : 0,
      cost_micros: params.gateReport.costMicros,
      duration_ms: Math.max(0, params.finishedMs - params.startedMs),
      report_sha256: params.gateReport.reportSha256,
      finished_at_epoch_ms: params.finishedMs,
    })) ?? params.initialRecord;

  const conclusion = buildSuiteConclusion(finalStatus, failedCount);
  return {
    suiteRun: updated,
    gates: gateRecords,
    conclusion,
    releasable: conclusion === "通过",
    recordingFreshnessStatus: params.recordingFreshnessStatus,
    aborted: false,
    budgetExceeded: params.gateReport.budgetExceeded,
  };
}

async function executeSuiteInternal(
  input: SuiteExecutionInput,
  suiteRunId: string,
  controller: AbortController,
): Promise<SuiteExecutionResult> {
  const nowFn = input.nowMs ?? Date.now;
  const startedMs = nowFn();
  const evalsDir = input.evalsDir ?? resolveDefaultEvalsDir();
  const assets = loadEvalAssets(evalsDir);
  const underlyingSuite = resolveUnderlyingGateSuite(input.suiteName);
  const suiteDef =
    assets.suitesConfig.regions[resolveRegionAlias(input.regionCode)].suites[underlyingSuite];
  const effectiveEvidence: EvidenceMode =
    input.evidenceMode ?? (input.suiteName === "pr" ? "MOCK" : suiteDef.default_evidence_level);
  const gitSha = input.gitSha ?? "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
  const configVersion = input.configVersion ?? "cfg-suite-v1";

  const initialRecord: TestbenchSuiteRunRecord = {
    suite_run_id: suiteRunId,
    suite_name: input.suiteName,
    region_code: input.regionCode,
    env_mode: input.policy.appEnv,
    evidence_mode: effectiveEvidence,
    git_sha: gitSha,
    config_version: configVersion,
    status: "running",
    passed_count: 0,
    failed_count: 0,
    incomplete_count: 0,
    cost_micros: 0,
    duration_ms: 0,
    report_sha256: "0".repeat(64),
    started_at_epoch_ms: startedMs,
    finished_at_epoch_ms: null,
    retention_expires_at_epoch_ms: startedMs + THIRTY_DAYS_MS,
  };
  await input.store.suite_runs.create(initialRecord);

  const freshness = await checkReplayFreshness({
    suiteName: input.suiteName,
    regionCode: input.regionCode,
    evidenceMode: effectiveEvidence,
    store: input.store,
    activeVendorVersions: input.activeVendorVersions,
    nowMs: nowFn,
  });

  await sleepAbortable(input.stepDelayMs ?? 0, controller.signal);

  const terminalBase = {
    store: input.store,
    suiteRunId,
    initialRecord,
    requiredGatesCount: suiteDef.required_gates.length,
    startedMs,
    nowMs: nowFn,
    recordingFreshnessStatus: freshness.statusLabel,
  };
  if (controller.signal.aborted) {
    return finalizeTerminalSuiteStatus({ ...terminalBase, status: "aborted" });
  }
  if (!freshness.allowed) {
    return finalizeTerminalSuiteStatus({ ...terminalBase, status: "incomplete" });
  }

  const gateOutcome = await runGateSuiteCatchingBudget({
    input,
    underlyingSuite,
    evalsDir,
    gitSha,
    configVersion,
    guard: resolveSuiteBudgetGuard(input),
    effectiveEvidence,
    nowFn,
  });
  if ("budgetExceeded" in gateOutcome) {
    return finalizeTerminalSuiteStatus({ ...terminalBase, status: "budget_exceeded" });
  }
  if (controller.signal.aborted) {
    return finalizeTerminalSuiteStatus({ ...terminalBase, status: "aborted" });
  }

  return finalizeCompletedSuite({
    store: input.store,
    suiteRunId,
    regionCode: input.regionCode,
    initialRecord,
    gateReport: gateOutcome.report,
    startedMs,
    finishedMs: nowFn(),
    recordingFreshnessStatus: freshness.statusLabel,
  });
}

export async function runSuiteExecution(input: SuiteExecutionInput): Promise<SuiteExecutionResult> {
  const suiteRunId = `suite_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  const controller = new AbortController();
  const promise = executeSuiteInternal(input, suiteRunId, controller);
  activeSuites.set(suiteRunId, { controller, promise });
  try {
    return await promise;
  } finally {
    activeSuites.delete(suiteRunId);
  }
}

export function startSuiteExecutionAsync(input: SuiteExecutionInput): {
  readonly suiteRunId: string;
  readonly promise: Promise<SuiteExecutionResult>;
} {
  const suiteRunId = `suite_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  const controller = new AbortController();
  const promise = executeSuiteInternal(input, suiteRunId, controller).finally(() => {
    activeSuites.delete(suiteRunId);
  });
  activeSuites.set(suiteRunId, { controller, promise });
  return { suiteRunId, promise };
}

export async function cancelSuiteExecution(
  suiteRunId: string,
  store: TestbenchStorePorts,
  nowMs: () => number = Date.now,
): Promise<{ readonly cancelled: boolean; readonly suiteRun: TestbenchSuiteRunRecord | null }> {
  const active = activeSuites.get(suiteRunId);
  if (active !== undefined) {
    active.controller.abort();
    const res = await active.promise;
    return { cancelled: true, suiteRun: res.suiteRun };
  }
  const existing = await store.suite_runs.getById(suiteRunId);
  if (existing === null) {
    return { cancelled: false, suiteRun: null };
  }
  if (existing.status === "queued" || existing.status === "running") {
    const updated = await store.suite_runs.update(suiteRunId, {
      status: "aborted",
      finished_at_epoch_ms: nowMs(),
    });
    return { cancelled: true, suiteRun: updated };
  }
  return { cancelled: false, suiteRun: existing };
}
