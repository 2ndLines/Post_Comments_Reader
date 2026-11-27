import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import { type GateSuiteExecutionReport, runGateSuite } from "../analyzers/promptfoo-bridge.ts";
import { assertStagingPolicyAllows } from "../env-policy.ts";
import {
  type TestbenchRouteDeps,
  assertNoClientCallerSource,
  assertNoClientSigningKeys,
  collectGateKnownSecrets,
  formatTraceId,
  mapRunnerError,
  parseJsonBody,
  sendErrorJson,
} from "./shared.ts";

const GatesRunBodySchema = z
  .object({
    region: z.union([z.enum(["cn", "intl"]), RegionCodeSchema]).optional(),
    suite: z.enum(["smoke", "nightly", "release"]).default("smoke"),
    git_sha: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/i)
      .optional(),
    config_version: z.string().min(1).max(64).optional(),
    sign_attestation: z.boolean().default(true),
  })
  .strict();

function formatGateReportJson(report: GateSuiteExecutionReport): Record<string, unknown> {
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

function buildGateRunOptions(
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

export function registerGatesRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.post("/api/gates/run", async (c) => {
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

      const report = await runGateSuite(buildGateRunOptions(validated.data, deps.regionCode, deps));
      if (report.budgetExceeded) {
        return c.json(
          {
            error_code: "TESTBENCH_BUDGET_EXCEEDED",
            message: `TESTBENCH_BUDGET_EXCEEDED: ${String(report.budgetBreachedTier ?? "run")} cap exceeded`,
            trace_id: formatTraceId(),
            report: formatGateReportJson(report),
          },
          429,
        );
      }
      return c.json(formatGateReportJson(report), 200);
    } catch (err) {
      return mapRunnerError(c, err, knownSecrets);
    }
  });

  app.get("/api/v1/gates/dashboard", async (c) => {
    const gates = await deps.store.gate_results.listByRegion(deps.regionCode);
    return c.json({ region_code: deps.regionCode, gates }, 200);
  });
}
