import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import { resolveDefaultConfigDir } from "@pcr/server";
import { scrubSecrets } from "@pcr/server/llm-substrate";
import { type TestbenchPipelinePort, createTestbenchPipelinePort } from "@pcr/server/ops-ports";
import { PipelinePolicyError } from "@pcr/server/pipeline";
import { type Context, Hono } from "hono";
import { z } from "zod";
import {
  ConfigExportValidationError,
  ExportableConfigDomainSchema,
  StagingReadonlyPolicyError,
  type TestbenchEnvPolicy,
  assertStagingPolicyAllows,
  exportConfigYamlToLocalDir,
  resolveTestbenchEnvPolicy,
} from "./env-policy.ts";
import {
  E2eApiRequestSchema,
  type TargetFetchLike,
  runE2eClientScenario,
} from "./modes/e2e-client.ts";
import { InspectValidationError, runInspectMode, runPromptCompareMode } from "./modes/inspect.ts";

export interface TestbenchRunnerOptions {
  readonly appEnv?: string;
  readonly regionCode?: RegionCode;
  readonly configDir?: string;
  readonly inspectPort?: TestbenchPipelinePort;
  readonly promptComparePort?: TestbenchPipelinePort;
  readonly e2eTargetFetch?: TargetFetchLike;
  readonly e2eBaseUrl?: string;
  readonly defaultE2eBearerToken?: string;
}

export interface StartTestbenchRunnerOptions extends TestbenchRunnerOptions {
  readonly host?: string;
  readonly port?: number;
}

const ExportToConfigBodySchema = z
  .object({
    domain: ExportableConfigDomainSchema,
    relative_path: z.string().min(1).max(256),
    yaml_content: z.string().min(1).max(512_000),
  })
  .strict();

function resolveRegionCode(explicitRegion: RegionCode | undefined): RegionCode {
  if (explicitRegion !== undefined) {
    return explicitRegion;
  }
  const envRegion = process.env.PCR_DEPLOY_REGION?.trim();
  if (!envRegion) {
    return "Global-Region";
  }
  return RegionCodeSchema.parse(envRegion);
}

function formatTraceId(): string {
  return `trc_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

function sendErrorJson(
  c: Context,
  status: 400 | 403 | 500,
  errorCode: string,
  message: string,
  knownSecrets: readonly string[] = [],
): Response {
  return c.json(
    {
      error_code: errorCode,
      message: scrubSecrets(message, knownSecrets),
      trace_id: formatTraceId(),
    },
    status,
  );
}

function mapRunnerError(c: Context, err: unknown, knownSecrets: readonly string[] = []): Response {
  if (err instanceof StagingReadonlyPolicyError) {
    return sendErrorJson(c, 403, err.errorCode, err.message, knownSecrets);
  }
  if (err instanceof InspectValidationError || err instanceof ConfigExportValidationError) {
    return sendErrorJson(c, 400, err.errorCode, err.message, knownSecrets);
  }
  if (err instanceof PipelinePolicyError) {
    return sendErrorJson(c, 403, err.errorCode, err.message, knownSecrets);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", msg, knownSecrets);
}

async function parseJsonBody(
  c: Context,
): Promise<{ readonly data: unknown } | { readonly error: Response }> {
  try {
    const raw = await c.req.text();
    return { data: raw.trim().length > 0 ? JSON.parse(raw) : {} };
  } catch {
    return { error: sendErrorJson(c, 400, "INVALID_PAYLOAD", "Malformed JSON request body") };
  }
}

function assertNoClientCallerSource(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return;
  }
  const rec = raw as Record<string, unknown>;
  if ("caller_source" in rec || "callerSource" in rec) {
    throw new InspectValidationError(
      "caller_source is server-hardcoded and cannot be provided in request payload",
    );
  }
}

function collectPayloadStringSecrets(raw: unknown, keys: readonly string[]): string[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return [];
  }
  const rec = raw as Record<string, unknown>;
  return keys.flatMap((k) => (typeof rec[k] === "string" && rec[k].length > 0 ? [rec[k]] : []));
}

function assertStagingDisallowsE2eBaseUrl(policy: TestbenchEnvPolicy, raw: unknown): void {
  if (policy.appEnv !== "staging") {
    return;
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.base_url !== undefined && rec.base_url !== null) {
      throw new StagingReadonlyPolicyError(
        "STAGING_READONLY_POLICY: client base_url override is forbidden in staging",
      );
    }
  }
}

async function handleE2eRoute(params: {
  readonly c: Context;
  readonly policy: TestbenchEnvPolicy;
  readonly regionCode: RegionCode;
  readonly options: TestbenchRunnerOptions;
}): Promise<Response> {
  const parsedBody = await parseJsonBody(params.c);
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
    assertStagingPolicyAllows(params.policy, "/api/e2e/run", parsedBody.data);
    assertStagingDisallowsE2eBaseUrl(params.policy, parsedBody.data);
    const validated = E2eApiRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid E2E run payload";
      return sendErrorJson(params.c, 400, "INVALID_PAYLOAD", issue, knownSecrets);
    }
    const req = validated.data;
    const baseUrl = req.base_url ?? params.options.e2eBaseUrl;
    const bearerToken =
      req.bearer_token ??
      params.options.defaultE2eBearerToken ??
      `ses_e2e_${crypto.randomUUID().slice(0, 12)}`;

    const report = await runE2eClientScenario({
      ...(baseUrl !== undefined ? { baseUrl } : {}),
      ...(params.options.e2eTargetFetch !== undefined
        ? { targetFetch: params.options.e2eTargetFetch }
        : {}),
      bearerToken,
      ...(req.hmac_secret !== undefined ? { hmacSecret: req.hmac_secret } : {}),
      ...(req.apple_iap_secret !== undefined ? { appleIapSecret: req.apple_iap_secret } : {}),
      regionCode: req.region_code ?? params.regionCode,
    });
    return params.c.json(report, 200);
  } catch (err) {
    return mapRunnerError(params.c, err, knownSecrets);
  }
}

async function handleExportToConfigRoute(params: {
  readonly c: Context;
  readonly policy: TestbenchEnvPolicy;
  readonly configDir: string;
}): Promise<Response> {
  try {
    assertStagingPolicyAllows(params.policy, "/local/export-to-config");
    const parsedBody = await parseJsonBody(params.c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const validated = ExportToConfigBodySchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid config export payload";
      return sendErrorJson(params.c, 400, "INVALID_PAYLOAD", issue);
    }
    const result = await exportConfigYamlToLocalDir(params.policy, {
      configDir: params.configDir,
      domain: validated.data.domain,
      relativePath: validated.data.relative_path,
      yamlContent: validated.data.yaml_content,
    });
    return params.c.json(result, 200);
  } catch (err) {
    return mapRunnerError(params.c, err);
  }
}

export function createTestbenchRunnerApp(options: TestbenchRunnerOptions = {}): Hono {
  // Fail-Closed startup check: immediately throws TESTBENCH_PRODUCTION_FORBIDDEN in production.
  const policy = resolveTestbenchEnvPolicy(options.appEnv);
  const regionCode = resolveRegionCode(options.regionCode);
  const configDir = options.configDir ?? resolveDefaultConfigDir();

  const inspectPort =
    options.inspectPort ??
    createTestbenchPipelinePort({
      callerSource: "workbench_inspect",
      allowPromptOverride: policy.capabilities.prompt_override,
    });
  const promptComparePort =
    options.promptComparePort ??
    createTestbenchPipelinePort({
      callerSource: "workbench_prompt_compare",
      allowPromptOverride: policy.capabilities.prompt_compare,
    });

  const app = new Hono();

  app.onError((err, c) => mapRunnerError(c, err));

  app.use("*", (c, next) => {
    if (policy.appEnv !== "local") {
      assertStagingPolicyAllows(policy, c.req.path);
    }
    return next();
  });

  app.get("/healthz", (c) =>
    c.json({
      status: "ok",
      service: "pcr-testbench-runner",
      app_env: policy.appEnv,
      region_code: regionCode,
      capabilities: policy.capabilities,
    }),
  );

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
        policy,
        defaultRegionCode: regionCode,
        rawPayload: parsedBody.data,
        port: inspectPort,
      });
      return c.json(report, 200);
    } catch (err) {
      return mapRunnerError(c, err, knownSecrets);
    }
  });

  app.post("/api/e2e/run", (c) => handleE2eRoute({ c, policy, regionCode, options }));

  app.all("/local/*", (c, next) => {
    if (policy.appEnv !== "local") {
      return sendErrorJson(
        c,
        403,
        "STAGING_READONLY_POLICY",
        `STAGING_READONLY_POLICY: route ${c.req.path} is strictly disabled in staging`,
      );
    }
    return next();
  });

  app.post("/local/prompt-compare", async (c) => {
    try {
      assertStagingPolicyAllows(policy, "/local/prompt-compare");
      const parsedBody = await parseJsonBody(c);
      if ("error" in parsedBody) {
        return parsedBody.error;
      }
      const report = await runPromptCompareMode({
        policy,
        defaultRegionCode: regionCode,
        rawPayload: parsedBody.data,
        port: promptComparePort,
      });
      return c.json(report, 200);
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });

  app.post("/local/export-to-config", (c) => handleExportToConfigRoute({ c, policy, configDir }));

  return app;
}

export function startTestbenchRunnerServer(
  options: StartTestbenchRunnerOptions = {},
): ReturnType<typeof serve> {
  const app = createTestbenchRunnerApp(options);
  const hostname = options.host ?? process.env.PCR_TESTBENCH_HOST ?? "127.0.0.1";
  const port = options.port ?? Number.parseInt(process.env.PCR_TESTBENCH_PORT ?? "8790", 10);
  return serve({ fetch: app.fetch, hostname, port });
}

function isDirectEntrypoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  return path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectEntrypoint()) {
  startTestbenchRunnerServer();
}
