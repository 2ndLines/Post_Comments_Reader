import {
  type RegionCode,
  RegionCodeSchema,
  type TestbenchSuiteName,
  TestbenchSuiteNameSchema,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { type GateSuiteExecutionReport, runGateSuite } from "../analyzers/promptfoo-bridge.ts";
import {
  buildAttestationV1InputFromReport,
  issueGateAttestationV1,
} from "../attestation-signer.ts";
import { assertStagingPolicyAllows } from "../env-policy.ts";
import { evaluateReleaseGates } from "../gates/engine.ts";
import { resolveEnabledRegions } from "../gates/region-state.ts";
import {
  formatV13JunitXml,
  formatV13MarkdownSummary,
  toGateResultRecords,
} from "../gates/report-format.ts";
import type { V13GateSuiteReport } from "../gates/types.ts";
import {
  assertNoClientCallerSource,
  assertNoClientSigningKeys,
  collectGateKnownSecrets,
  formatTraceId,
  mapRunnerError,
  parseJsonBody,
  sendErrorJson,
  type TestbenchRouteDeps,
} from "./shared.ts";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_GIT_SHA = "0000000000000000000000000000000000000000";

const GatesRunBodySchema = z
  .object({
    region: z.union([z.enum(["cn", "intl"]), RegionCodeSchema]).optional(),
    suite: TestbenchSuiteNameSchema.default("smoke"),
    git_sha: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/i)
      .optional(),
    config_version: z.string().min(1).max(64).optional(),
    sign_attestation: z.boolean().default(true),
    gate_profile: z.enum(["legacy", "v13"]).optional(),
    pre_launch: z.boolean().optional(),
    server_major_change: z.boolean().optional(),
  })
  .strict();

function resolveNormalizedRegion(
  raw: "cn" | "intl" | RegionCode | undefined,
  fallback: RegionCode,
): RegionCode {
  if (raw === "cn" || raw === "CN-Region") {
    return "CN-Region";
  }
  if (raw === "intl" || raw === "Global-Region") {
    return "Global-Region";
  }
  return fallback;
}

function formatLegacyGateReportJson(report: GateSuiteExecutionReport): Record<string, unknown> {
  return {
    run_id: report.runId,
    suite_id: report.suiteId,
    region: report.region,
    git_sha: report.gitSha,
    config_version: report.configVersion,
    evidence_level: report.evidenceLevel,
    report_sha256: report.reportSha256,
    all_required_gates_passed: report.allRequiredGatesPassed,
    must_fail_canary_count: report.mustFailCanaryCount,
    must_fail_caught_count: report.mustFailCaughtCount,
    must_fail_catch_rate: report.mustFailCatchRate,
    budget_exceeded: report.budgetExceeded,
    budget_breached_tier: report.budgetBreachedTier,
    cost_micros: report.costMicros,
    duration_ms: report.durationMs,
    attestation_jws: report.attestationJws,
    attestation_sha256: report.attestationSha256,
    budget_snapshot: {
      run: {
        used_micros: report.budgetSnapshot.run.usedMicros,
        cap_micros: report.budgetSnapshot.run.capMicros,
        remaining_micros: report.budgetSnapshot.run.remainingMicros,
      },
      suite: {
        used_micros: report.budgetSnapshot.suite.usedMicros,
        cap_micros: report.budgetSnapshot.suite.capMicros,
        remaining_micros: report.budgetSnapshot.suite.remainingMicros,
      },
      day: {
        used_micros: report.budgetSnapshot.day.usedMicros,
        cap_micros: report.budgetSnapshot.day.capMicros,
        remaining_micros: report.budgetSnapshot.day.remainingMicros,
      },
    },
    gates: report.gates.map((g) => ({
      gate_id: g.gateId,
      required: g.required,
      passed: g.passed,
      metric_value: g.metricValue,
      threshold: g.threshold,
      detail: g.detail,
    })),
    canaries: report.canaries.map((canary) => ({
      fixture_id: canary.fixtureId,
      expected_gate: canary.expectedGate,
      expected_error_code: canary.expectedErrorCode,
      observed_error_code: canary.observedErrorCode,
      caught: canary.caught,
      detail: canary.detail,
    })),
  };
}

function formatV13ReportJson(
  report: V13GateSuiteReport,
  attestationJws: string | null,
): Record<string, unknown> {
  return {
    suite_run_id: report.suiteRunId,
    suite_name: report.suiteName,
    region_code: report.regionCode,
    evidence_mode: report.evidenceMode,
    git_sha: report.gitSha,
    config_version: report.configVersion,
    conclusion: report.conclusion,
    release_allowed: report.releaseAllowed,
    region_enabled: report.regionEnabled,
    report_sha256: report.reportSha256,
    must_fail_total_count: report.mustFailTotalCount,
    must_fail_caught_count: report.mustFailCaughtCount,
    recordings_expired_count: report.recordingsExpiredCount,
    client_results_fresh: report.clientResultsFresh,
    blocked_reasons: report.blockedReasons,
    active_waivers: report.activeWaivers,
    fixture_counts: report.fixtureCounts,
    cost_micros: report.costMicros,
    duration_ms: report.durationMs,
    attestation_jws: attestationJws,
    gates: report.gates.map((g) => ({
      gate_id: g.gateId,
      name_zh: g.nameZh,
      conclusion: g.conclusion,
      metric_name: g.metricName,
      metric_value: g.metricValue,
      threshold_value: g.thresholdValue,
      repeat_count: g.repeatCount,
      waivable: g.waivable,
      waived_by_id: g.waivedById,
      canary_caught: g.canaryCaught,
      detail: g.detail,
      failed_fixture_ids: g.failedFixtureIds,
    })),
    canaries: report.canaries,
    markdown_summary: report.markdownSummary,
    junit_xml: report.junitXml,
  };
}

async function persistV13SuiteReport(
  report: V13GateSuiteReport,
  deps: TestbenchRouteDeps,
): Promise<void> {
  const now = report.evaluatedAtEpochMs;
  const passedCount = report.gates.filter(
    (g) => g.conclusion === "pass" || g.conclusion === "waived",
  ).length;
  const failedCount = report.gates.filter((g) => g.conclusion === "fail").length;
  const incompleteCount = report.gates.filter((g) => g.conclusion === "incomplete").length;
  const status =
    report.conclusion === "pass"
      ? "completed"
      : report.conclusion === "fail"
        ? "failed"
        : "incomplete";

  await deps.store.suite_runs.create({
    suite_run_id: report.suiteRunId,
    suite_name: report.suiteName,
    region_code: report.regionCode,
    env_mode: deps.policy.appEnv,
    evidence_mode: report.evidenceMode,
    git_sha: report.gitSha,
    config_version: report.configVersion,
    status,
    passed_count: passedCount,
    failed_count: failedCount,
    incomplete_count: incompleteCount,
    cost_micros: report.costMicros,
    duration_ms: report.durationMs,
    report_sha256: report.reportSha256,
    started_at_epoch_ms: Math.max(0, now - report.durationMs),
    finished_at_epoch_ms: now,
    retention_expires_at_epoch_ms: now + THIRTY_DAYS_MS,
  });

  await deps.store.gate_results.appendMany(
    toGateResultRecords({
      suiteRunId: report.suiteRunId,
      regionCode: report.regionCode,
      evidenceMode: report.evidenceMode,
      gates: report.gates,
      evaluatedAtEpochMs: now,
    }),
  );
}

async function executeV13GatesRun(
  req: z.infer<typeof GatesRunBodySchema>,
  deps: TestbenchRouteDeps,
): Promise<Response | Record<string, unknown>> {
  const regionCode = resolveNormalizedRegion(req.region, deps.regionCode);
  const report = await evaluateReleaseGates({
    regionCode,
    suiteName: req.suite,
    configDir: deps.configDir,
    ...(deps.evalsDir !== undefined ? { evalsDir: deps.evalsDir } : {}),
    ...(req.git_sha !== undefined ? { gitSha: req.git_sha } : {}),
    ...(req.config_version !== undefined ? { configVersion: req.config_version } : {}),
    store: deps.store,
    ...(deps.options.inspectPort !== undefined ? { pipelinePort: deps.options.inspectPort } : {}),
    ...(deps.options.asrTranscriber !== undefined
      ? { asrTranscriber: deps.options.asrTranscriber }
      : {}),
    preLaunch: req.pre_launch ?? false,
    serverMajorChange: req.server_major_change ?? false,
    nowMs: deps.nowMs,
  });

  await persistV13SuiteReport(report, deps);
  let attestationJws: string | null = null;
  if (
    req.sign_attestation &&
    report.conclusion === "pass" &&
    deps.options.gateAttestationSigningKeyPem
  ) {
    const att = issueGateAttestationV1(
      buildAttestationV1InputFromReport(report, {
        kind: "config",
        version: report.configVersion,
        commit: report.gitSha,
      }),
      deps.options.gateAttestationSigningKeyPem,
      {
        ...(deps.options.gateAttestationKeyId !== undefined
          ? { keyId: deps.options.gateAttestationKeyId }
          : {}),
        nowMs: deps.nowMs(),
      },
    );
    await deps.store.attestations.save(att);
    attestationJws = att.jws_compact;
  }

  return formatV13ReportJson(report, attestationJws);
}

function buildLegacyGateRunOptions(
  req: z.infer<typeof GatesRunBodySchema>,
  regionCode: RegionCode,
  deps: TestbenchRouteDeps,
): Parameters<typeof runGateSuite>[0] {
  const { options } = deps;
  const serverSigningKey = req.sign_attestation ? options.gateAttestationSigningKeyPem : undefined;
  return {
    region: req.region ?? regionCode,
    suite: req.suite,
    configDir: deps.configDir,
    ...(options.inspectPort !== undefined ? { pipelinePort: options.inspectPort } : {}),
    ...(deps.evalsDir !== undefined ? { evalsDir: deps.evalsDir } : {}),
    ...(options.budgetGuard !== undefined ? { budgetGuard: options.budgetGuard } : {}),
    ...(options.asrTranscriber !== undefined ? { asrTranscriber: options.asrTranscriber } : {}),
    ...(req.git_sha !== undefined ? { gitSha: req.git_sha } : {}),
    ...(req.config_version !== undefined ? { configVersion: req.config_version } : {}),
    ...(serverSigningKey !== undefined ? { signingKeyPem: serverSigningKey } : {}),
    ...(options.gateAttestationKeyId !== undefined
      ? { signingKeyId: options.gateAttestationKeyId }
      : {}),
  };
}

async function handleGatesRun(
  c: Context,
  deps: TestbenchRouteDeps,
  defaultProfile: "legacy" | "v13",
): Promise<Response> {
  const parsedBody = await parseJsonBody(c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const knownSecrets = collectGateKnownSecrets(parsedBody.data, deps.options);
  try {
    assertNoClientCallerSource(parsedBody.data);
    assertNoClientSigningKeys(parsedBody.data);
    assertStagingPolicyAllows(deps.policy, "/api/gates/run", parsedBody.data);

    const validated = GatesRunBodySchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid gates run payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue, knownSecrets);
    }

    const profile = validated.data.gate_profile ?? defaultProfile;
    if (profile === "v13") {
      const v13Json = await executeV13GatesRun(validated.data, deps);
      return c.json(v13Json, 200);
    }

    const report = await runGateSuite(
      buildLegacyGateRunOptions(validated.data, deps.regionCode, deps),
    );
    if (report.budgetExceeded) {
      return c.json(
        {
          error_code: "TESTBENCH_BUDGET_EXCEEDED",
          message: `TESTBENCH_BUDGET_EXCEEDED: ${String(report.budgetBreachedTier ?? "run")} cap exceeded`,
          trace_id: formatTraceId(),
          report: formatLegacyGateReportJson(report),
        },
        429,
      );
    }
    return c.json(formatLegacyGateReportJson(report), 200);
  } catch (err) {
    return mapRunnerError(c, err, knownSecrets);
  }
}

async function buildRegionDashboardSlice(
  regionCode: RegionCode,
  deps: TestbenchRouteDeps,
  cutoffMs: number,
) {
  const suites = await deps.store.suite_runs.list({ regionCode, limit: 200 });
  const releaseSuites = suites.filter((s) => s.suite_name === "release");
  const latestRelease = releaseSuites[0] ?? null;
  const latestGates = latestRelease
    ? await deps.store.gate_results.listBySuiteRunId(latestRelease.suite_run_id)
    : [];
  const trend30d = suites
    .filter((s) => s.started_at_epoch_ms >= cutoffMs)
    .map((s) => ({
      suite_run_id: s.suite_run_id,
      suite_name: s.suite_name,
      status: s.status,
      passed_count: s.passed_count,
      failed_count: s.failed_count,
      incomplete_count: s.incomplete_count,
      started_at_epoch_ms: s.started_at_epoch_ms,
    }));

  return {
    region_code: regionCode,
    latest_release: latestRelease,
    latest_gates: latestGates,
    trend_30d: trend30d,
  };
}

async function handleDashboardRequest(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const cutoffMs = deps.nowMs() - THIRTY_DAYS_MS;
  const enabledRegions = resolveEnabledRegions();
  const gates = await deps.store.gate_results.listByRegion(deps.regionCode);
  const cn = await buildRegionDashboardSlice("CN-Region", deps, cutoffMs);
  const intl = await buildRegionDashboardSlice("Global-Region", deps, cutoffMs);

  return c.json(
    {
      region_code: deps.regionCode,
      enabled_regions: enabledRegions,
      gates,
      regions: {
        "CN-Region": cn,
        "Global-Region": intl,
      },
    },
    200,
  );
}

async function handleGetGateReport(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const reportId = c.req.param("id");
  if (!reportId) {
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Missing gate report id");
  }
  const suiteRun = await deps.store.suite_runs.getById(reportId);
  if (suiteRun === null) {
    return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Gate report not found");
  }
  const gateRecords = await deps.store.gate_results.listBySuiteRunId(reportId);
  const mappedGates = gateRecords.map((g) => ({
    gateId: g.gate_id,
    nameZh: g.gate_id,
    regionCode: g.region_code,
    conclusion: g.conclusion,
    metricName: g.metric_name,
    metricValue: g.metric_value,
    thresholdValue: g.threshold_value,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: g.detail,
    failedFixtureIds: g.failed_fixture_ids,
  }));
  const conclusion: "pass" | "fail" | "incomplete" =
    suiteRun.status === "completed" ? "pass" : suiteRun.status === "failed" ? "fail" : "incomplete";
  const suiteName: TestbenchSuiteName = suiteRun.suite_name ?? "release";
  const markdownSummary = formatV13MarkdownSummary({
    suiteRunId: suiteRun.suite_run_id,
    suiteName,
    regionCode: suiteRun.region_code,
    conclusion,
    gitSha: suiteRun.git_sha ?? DEFAULT_GIT_SHA,
    configVersion: suiteRun.config_version,
    reportSha256: suiteRun.report_sha256,
    gates: mappedGates,
    blockedReasons: [],
  });
  const junitXml = formatV13JunitXml({
    suiteName,
    regionCode: suiteRun.region_code,
    gates: mappedGates,
    durationMs: suiteRun.duration_ms,
  });

  return c.json(
    {
      suite_run: suiteRun,
      gates: gateRecords,
      report_sha256: suiteRun.report_sha256,
      markdown_summary: markdownSummary,
      junit_xml: junitXml,
    },
    200,
  );
}

export function registerGatesRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.post("/api/gates/run", (c) => handleGatesRun(c, deps, "legacy"));
  app.post("/api/v1/gates/run", (c) => handleGatesRun(c, deps, "v13"));

  app.get("/api/gates/dashboard", (c) => handleDashboardRequest(c, deps));
  app.get("/api/v1/gates/dashboard", (c) => handleDashboardRequest(c, deps));

  app.get("/api/gates/reports/:id", (c) => handleGetGateReport(c, deps));
  app.get("/api/v1/gates/reports/:id", (c) => handleGetGateReport(c, deps));
}
