import crypto from "node:crypto";
import type { RegionCode, RunStatus, TestbenchRunRecord } from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { type TestbenchEnvPolicy, assertStagingPolicyAllows } from "../env-policy.ts";
import { E2eApiRequestSchema, runE2eClientScenario } from "../modes/e2e-client.ts";
import { type InspectRunReport, runInspectMode } from "../modes/inspect.ts";
import {
  type TestbenchRouteDeps,
  assertNoClientCallerSource,
  collectPayloadStringSecrets,
  mapRunnerError,
  parseJsonBody,
  sendErrorJson,
} from "./shared.ts";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function assertStagingDisallowsE2eBaseUrl(policy: TestbenchEnvPolicy, raw: unknown): void {
  if (policy.appEnv !== "staging") {
    return;
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.base_url !== undefined && rec.base_url !== null) {
      throw new Error("STAGING_READONLY_POLICY: client base_url override is forbidden in staging");
    }
  }
}

function mapInspectStatusToRunStatus(status: InspectRunReport["status"]): RunStatus {
  if (status === "STOPPED_AT_HOOK") {
    return "stopped_at_step";
  }
  if (status === "BLOCKED") {
    return "blocked";
  }
  if (status === "ABORTED") {
    return "aborted";
  }
  return "completed";
}

function toRunRecordFromInspect(
  report: InspectRunReport,
  deps: TestbenchRouteDeps,
): TestbenchRunRecord {
  const now = deps.nowMs();
  return {
    run_id: report.run_id,
    run_kind: "inspect",
    env_mode: deps.policy.appEnv,
    region_code: (report.region_code as RegionCode) || deps.regionCode,
    evidence_mode: "MOCK",
    suite_run_id: null,
    fixture_id: null,
    stop_at_step: null,
    git_sha: "0000000",
    config_version: "local-dev",
    status: mapInspectStatusToRunStatus(report.status),
    ephemeral_task_id: report.ephemeral_task_id,
    started_at_epoch_ms: Math.max(0, now - report.total_duration_ms),
    finished_at_epoch_ms: now,
    duration_ms: report.total_duration_ms,
    cost_micros: 0,
    retention_expires_at_epoch_ms: now + THIRTY_DAYS_MS,
  };
}

async function handleE2eRunRequest(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const knownSecrets = collectPayloadStringSecrets(parsedBody.data, [
    "bearer_token",
    "hmac_secret",
    "apple_iap_secret",
  ]);
  try {
    assertNoClientCallerSource(parsedBody.data);
    assertStagingPolicyAllows(deps.policy, "/api/e2e/run", parsedBody.data);
    assertStagingDisallowsE2eBaseUrl(deps.policy, parsedBody.data);
    const validated = E2eApiRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid E2E run payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue, knownSecrets);
    }
    const req = validated.data;
    const baseUrl = req.base_url ?? deps.options.e2eBaseUrl;
    const bearerToken =
      req.bearer_token ??
      deps.options.defaultE2eBearerToken ??
      `ses_e2e_${crypto.randomUUID().slice(0, 12)}`;

    const report = await runE2eClientScenario({
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(deps.options.e2eTargetFetch !== undefined
        ? { targetFetch: deps.options.e2eTargetFetch }
        : {}),
      bearerToken,
      ...(req.hmac_secret !== undefined ? { hmacSecret: req.hmac_secret } : {}),
      ...(req.apple_iap_secret !== undefined ? { appleIapSecret: req.apple_iap_secret } : {}),
      regionCode: req.region_code ?? deps.regionCode,
    });
    return c.json(report, 200);
  } catch (err) {
    return mapRunnerError(c, err, knownSecrets);
  }
}

export function registerRunsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.post("/api/inspect/run", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const knownSecrets = collectPayloadStringSecrets(parsedBody.data, [
      "temp_api_key",
      "tempApiKey",
    ]);
    try {
      const report = await runInspectMode({
        policy: deps.policy,
        defaultRegionCode: deps.regionCode,
        rawPayload: parsedBody.data,
        port: deps.inspectPort,
      });
      await deps.store.runs.create(toRunRecordFromInspect(report, deps));
      return c.json(report, 200);
    } catch (err) {
      return mapRunnerError(c, err, knownSecrets);
    }
  });

  app.post("/api/e2e/run", (c) => handleE2eRunRequest(c, deps));

  app.get("/api/v1/runs", async (c) => {
    const runs = await deps.store.runs.list({ limit: 100 });
    return c.json({ items: runs }, 200);
  });

  app.get("/api/v1/runs/:runId", async (c) => {
    const run = await deps.store.runs.getById(c.req.param("runId"));
    if (run === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Run record not found");
    }
    const steps = await deps.store.run_steps.listByRunId(run.run_id);
    const artifacts = await deps.store.run_artifacts.listByRunId(run.run_id);
    return c.json({ run, steps, artifacts }, 200);
  });

  app.get("/api/v1/runs/:runId/steps/:stepName", async (c) => {
    const step = await deps.store.run_steps.getByRunAndStep(
      c.req.param("runId"),
      c.req.param("stepName"),
    );
    if (step === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Run step not found");
    }
    return c.json({ step }, 200);
  });

  app.get("/api/v1/runs/:runId/artifacts", async (c) => {
    const artifacts = await deps.store.run_artifacts.listByRunId(c.req.param("runId"));
    return c.json({ items: artifacts }, 200);
  });
}
