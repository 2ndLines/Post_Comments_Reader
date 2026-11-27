import crypto from "node:crypto";
import {
  type RegionCode,
  RegionCodeSchema,
  type RunStatus,
  RunStatusSchema,
  type TestbenchRunRecord,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { type TestbenchEnvPolicy, assertStagingPolicyAllows } from "../env-policy.ts";
import { runAccountScenario } from "../modes/account-scenario.ts";
import { runDeletionDrill } from "../modes/deletion.ts";
import { E2eApiRequestSchema, runE2eClientScenario } from "../modes/e2e-client.ts";
import {
  CostConfirmationRequiredError,
  type InspectRunReport,
  LiveVendorKeysMissingError,
  mapPipelineStageToStepName,
  runInspectMode,
} from "../modes/inspect.ts";
import {
  type TestbenchRouteDeps,
  assertNoClientCallerSource,
  collectPayloadStringSecrets,
  mapRunnerError,
  parseJsonBody,
  sendErrorJson,
} from "./shared.ts";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const UnifiedRunLauncherSchema = z
  .object({
    mode: z.enum(["inspect", "e2e", "account_scenario", "deletion"]).default("inspect"),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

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
    evidence_mode: report.evidence_mode,
    suite_run_id: null,
    fixture_id: report.fixture_id,
    stop_at_step: mapPipelineStageToStepName(report.stopped_at),
    git_sha: "0000000",
    config_version: "local-dev",
    status: mapInspectStatusToRunStatus(report.status),
    ephemeral_task_id: report.ephemeral_task_id,
    started_at_epoch_ms: Math.max(0, now - report.total_duration_ms),
    finished_at_epoch_ms: now,
    duration_ms: report.total_duration_ms,
    cost_micros: report.cost_summary.actual_cost_micros,
    retention_expires_at_epoch_ms: now + THIRTY_DAYS_MS,
  };
}

function sanitizePayloadForStorage(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  const rec = { ...(raw as Record<string, unknown>) };
  Reflect.deleteProperty(rec, "temp_api_key");
  Reflect.deleteProperty(rec, "tempApiKey");
  Reflect.deleteProperty(rec, "bearer_token");
  Reflect.deleteProperty(rec, "hmac_signing_key");
  Reflect.deleteProperty(rec, "apple_iap_secret");
  return rec;
}

async function saveRunDetailArtifacts(params: {
  readonly deps: TestbenchRouteDeps;
  readonly runId: string;
  readonly mode: string;
  readonly detail: unknown;
  readonly requestPayload: unknown;
}): Promise<void> {
  const now = params.deps.nowMs();
  const detailJson = JSON.stringify(params.detail);
  const reqJson = JSON.stringify({
    mode: params.mode,
    payload: sanitizePayloadForStorage(params.requestPayload),
  });
  const detailObjKey = `testbench-artifacts/${params.runId}/run_detail.json`;
  const reqObjKey = `testbench-artifacts/${params.runId}/run_request.json`;
  await params.deps.artifactStore.putObject(detailObjKey, Buffer.from(detailJson, "utf8"));
  await params.deps.artifactStore.putObject(reqObjKey, Buffer.from(reqJson, "utf8"));
  await params.deps.store.run_artifacts.put({
    artifact_id: `art_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
    run_id: params.runId,
    artifact_key: "run_detail.json",
    kind: "report",
    object_key: detailObjKey,
    size_bytes: Buffer.byteLength(detailJson, "utf8"),
    sha256: crypto.createHash("sha256").update(detailJson, "utf8").digest("hex"),
    signed_url_ttl_sec: 900,
    meta: { detail: params.detail },
    created_at_epoch_ms: now,
    expires_at_epoch_ms: now + THIRTY_DAYS_MS,
  });
  await params.deps.store.run_artifacts.put({
    artifact_id: `art_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
    run_id: params.runId,
    artifact_key: "run_request.json",
    kind: "log",
    object_key: reqObjKey,
    size_bytes: Buffer.byteLength(reqJson, "utf8"),
    sha256: crypto.createHash("sha256").update(reqJson, "utf8").digest("hex"),
    signed_url_ttl_sec: 900,
    meta: { request_json: reqJson },
    created_at_epoch_ms: now,
    expires_at_epoch_ms: now + THIRTY_DAYS_MS,
  });
}

function handleDomainRunError(c: Context, err: unknown, knownSecrets: readonly string[]): Response {
  if (err instanceof LiveVendorKeysMissingError) {
    return sendErrorJson(c, 400, err.errorCode, err.message, knownSecrets);
  }
  if (err instanceof CostConfirmationRequiredError) {
    return sendErrorJson(c, 400, err.errorCode, err.message, knownSecrets);
  }
  return mapRunnerError(c, err, knownSecrets);
}

async function handleInspectRequest(
  c: Context,
  deps: TestbenchRouteDeps,
  rawData: unknown,
): Promise<Response> {
  const knownSecrets = collectPayloadStringSecrets(rawData, ["temp_api_key", "tempApiKey"]);
  try {
    const existingRun =
      typeof rawData === "object" && rawData !== null && "run_id" in rawData
        ? String((rawData as Record<string, unknown>).run_id)
        : null;
    const report = await runInspectMode({
      policy: deps.policy,
      defaultRegionCode: deps.regionCode,
      rawPayload: rawData,
      port: deps.inspectPort,
      ...(deps.evalsDir !== undefined ? { evalsDir: deps.evalsDir } : {}),
      ...(deps.options.asrTranscriber !== undefined
        ? { asrTranscriber: deps.options.asrTranscriber }
        : {}),
      store: deps.store,
      artifactStore: deps.artifactStore,
      nowMs: deps.nowMs,
    });
    const stored = await deps.store.runs.getById(report.run_id);
    if (stored === null && existingRun === null) {
      await deps.store.runs.create(toRunRecordFromInspect(report, deps));
    }
    await saveRunDetailArtifacts({
      deps,
      runId: report.run_id,
      mode: "inspect",
      detail: report,
      requestPayload: rawData,
    });
    return c.json(report, 200);
  } catch (err) {
    return handleDomainRunError(c, err, knownSecrets);
  }
}

function buildE2eRunInput(req: z.infer<typeof E2eApiRequestSchema>, deps: TestbenchRouteDeps) {
  const baseUrl = req.base_url ?? deps.options.e2eBaseUrl;
  const bearerToken =
    req.bearer_token ??
    deps.options.defaultE2eBearerToken ??
    `ses_e2e_${crypto.randomUUID().slice(0, 12)}`;
  return {
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(deps.options.e2eTargetFetch !== undefined
      ? { targetFetch: deps.options.e2eTargetFetch }
      : {}),
    bearerToken,
    ...(req.hmac_signing_key !== undefined ? { hmacSigningKey: req.hmac_signing_key } : {}),
    ...(req.apple_iap_secret !== undefined ? { appleIapSecret: req.apple_iap_secret } : {}),
    regionCode: req.region_code ?? deps.regionCode,
    ...(req.full_lifecycle !== undefined ? { fullLifecycle: req.full_lifecycle } : {}),
    ...(req.include_erasure !== undefined ? { includeErasure: req.include_erasure } : {}),
    nowMs: deps.nowMs,
  };
}

async function handleE2eRunPayload(
  c: Context,
  deps: TestbenchRouteDeps,
  rawData: unknown,
): Promise<Response> {
  const knownSecrets = collectPayloadStringSecrets(rawData, [
    "bearer_token",
    "hmac_signing_key",
    "apple_iap_secret",
  ]);
  try {
    assertNoClientCallerSource(rawData);
    assertStagingPolicyAllows(deps.policy, "/api/e2e/run", rawData);
    assertStagingDisallowsE2eBaseUrl(deps.policy, rawData);
    const validated = E2eApiRequestSchema.safeParse(rawData);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid E2E run payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue, knownSecrets);
    }
    const report = await runE2eClientScenario(buildE2eRunInput(validated.data, deps));
    const now = deps.nowMs();
    await deps.store.runs.create({
      run_id: report.run_id,
      run_kind: "e2e",
      env_mode: deps.policy.appEnv,
      region_code: report.region_code,
      evidence_mode: "MOCK",
      suite_run_id: null,
      fixture_id: null,
      stop_at_step: null,
      git_sha: "0000000",
      config_version: "local-dev",
      status: report.passed ? "completed" : "failed",
      ephemeral_task_id: `tsk_${report.run_id}`,
      started_at_epoch_ms: Math.max(0, now - report.total_duration_ms),
      finished_at_epoch_ms: now,
      duration_ms: report.total_duration_ms,
      cost_micros: 0,
      retention_expires_at_epoch_ms: now + THIRTY_DAYS_MS,
    });
    await saveRunDetailArtifacts({
      deps,
      runId: report.run_id,
      mode: "e2e",
      detail: report,
      requestPayload: rawData,
    });
    return c.json(report, 200);
  } catch (err) {
    return handleDomainRunError(c, err, knownSecrets);
  }
}

async function dispatchUnifiedRun(
  c: Context,
  deps: TestbenchRouteDeps,
  mode: "inspect" | "e2e" | "account_scenario" | "deletion",
  payload: unknown,
): Promise<Response> {
  if (mode === "inspect") {
    return handleInspectRequest(c, deps, payload);
  }
  if (mode === "e2e") {
    return handleE2eRunPayload(c, deps, payload);
  }
  if (mode === "account_scenario") {
    try {
      const report = await runAccountScenario({
        rawPayload: payload,
        policy: deps.policy,
        store: deps.store,
        nowMs: deps.nowMs,
      });
      await saveRunDetailArtifacts({
        deps,
        runId: report.run_id,
        mode: "account_scenario",
        detail: report,
        requestPayload: payload,
      });
      return c.json(report, 200);
    } catch (err) {
      return handleDomainRunError(c, err, []);
    }
  }
  try {
    const report = await runDeletionDrill({
      rawPayload: payload,
      policy: deps.policy,
      store: deps.store,
      nowMs: deps.nowMs,
    });
    await saveRunDetailArtifacts({
      deps,
      runId: report.run_id,
      mode: "deletion",
      detail: report,
      requestPayload: payload,
    });
    return c.json(report, 200);
  } catch (err) {
    return handleDomainRunError(c, err, []);
  }
}

function normalizeRegionFilter(raw: string | undefined): RegionCode | undefined {
  if (!raw) {
    return undefined;
  }
  if (raw === "cn") {
    return "CN-Region";
  }
  if (raw === "intl") {
    return "Global-Region";
  }
  const parsed = RegionCodeSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function matchesRunCriteria(
  r: TestbenchRunRecord,
  criteria: {
    readonly mode: string | undefined;
    readonly status: RunStatus | undefined;
    readonly gitSha: string | undefined;
    readonly configVersion: string | undefined;
  },
): boolean {
  if (
    criteria.mode &&
    r.run_kind !== criteria.mode &&
    !(criteria.mode === "deletion" && r.fixture_id?.startsWith("deletion:"))
  ) {
    return false;
  }
  if (criteria.status && r.status !== criteria.status) {
    return false;
  }
  if (criteria.gitSha && !r.git_sha.toLowerCase().startsWith(criteria.gitSha)) {
    return false;
  }
  if (criteria.configVersion && r.config_version !== criteria.configVersion) {
    return false;
  }
  return true;
}

async function listFilteredRuns(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const mode = c.req.query("mode")?.trim();
  const regionFilter = normalizeRegionFilter(c.req.query("region") ?? c.req.query("region_code"));
  const statusRaw = c.req.query("status")?.trim();
  const statusParsed = statusRaw ? RunStatusSchema.safeParse(statusRaw) : null;
  const gitSha = c.req.query("git_sha")?.trim().toLowerCase();
  const configVersion = c.req.query("config_version")?.trim();
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 100;

  const all = await deps.store.runs.list({
    ...(regionFilter !== undefined ? { regionCode: regionFilter } : {}),
    limit: 1_000,
  });

  const filtered = all.filter((r) =>
    matchesRunCriteria(r, {
      mode,
      status: statusParsed?.success ? statusParsed.data : undefined,
      gitSha,
      configVersion,
    }),
  );

  const bounded = Number.isSafeInteger(limit) && limit >= 0 ? filtered.slice(0, limit) : filtered;
  return c.json({ items: bounded }, 200);
}

async function getRunFullDetail(
  c: Context,
  deps: TestbenchRouteDeps,
  runId: string,
): Promise<Response> {
  const run = await deps.store.runs.getById(runId);
  if (run === null) {
    return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Run record not found");
  }
  const steps = await deps.store.run_steps.listByRunId(run.run_id);
  const artifacts = await deps.store.run_artifacts.listByRunId(run.run_id);
  const detailArt = artifacts.find((a) => a.artifact_key === "run_detail.json");
  const detail = (detailArt?.meta.detail as Record<string, unknown> | undefined) ?? null;

  return c.json(
    {
      run,
      steps,
      artifacts,
      detail,
      script: detail?.script_table ?? [],
      timeline: detail?.timeline ?? null,
      audio: detail?.audio ?? null,
      cost: detail?.cost_summary ?? { actual_cost_micros: run.cost_micros },
    },
    200,
  );
}

export function registerRunsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.post("/api/inspect/run", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    return handleInspectRequest(c, deps, parsedBody.data);
  });

  app.post("/api/e2e/run", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    return handleE2eRunPayload(c, deps, parsedBody.data);
  });

  app.post("/api/runs", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const parsed = UnifiedRunLauncherSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid unified run request payload");
    }
    const rawObj = parsedBody.data as Record<string, unknown>;
    let innerPayload: unknown;
    if (parsed.data.payload !== undefined) {
      innerPayload = parsed.data.payload;
    } else {
      const rest = { ...rawObj };
      Reflect.deleteProperty(rest, "mode");
      innerPayload = rest;
    }
    return dispatchUnifiedRun(c, deps, parsed.data.mode, innerPayload);
  });

  app.post("/api/runs/:id/rerun", async (c) => {
    const runId = c.req.param("id");
    const reqArt = await deps.store.run_artifacts.getByRunAndKey(runId, "run_request.json");
    if (reqArt === null || typeof reqArt.meta.request_json !== "string") {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Run request snapshot not found");
    }
    const saved = JSON.parse(reqArt.meta.request_json) as {
      readonly mode: "inspect" | "e2e" | "account_scenario" | "deletion";
      readonly payload: unknown;
    };
    return dispatchUnifiedRun(c, deps, saved.mode, saved.payload);
  });

  app.get("/api/runs", (c) => listFilteredRuns(c, deps));
  app.get("/api/v1/runs", (c) => listFilteredRuns(c, deps));

  app.get("/api/runs/:id", (c) => getRunFullDetail(c, deps, c.req.param("id")));
  app.get("/api/v1/runs/:runId", (c) => getRunFullDetail(c, deps, c.req.param("runId")));

  app.get("/api/runs/:id/steps/:step", async (c) => {
    const step = await deps.store.run_steps.getByRunAndStep(c.req.param("id"), c.req.param("step"));
    if (step === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Run step not found");
    }
    return c.json({ step }, 200);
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
