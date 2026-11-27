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
  AsrBackcheckValidationError,
  type AsrTranscriberPort,
  MAX_ASR_CODEPOINTS,
  runAsrBackcheck,
} from "./analyzers/asr-backcheck.ts";
import {
  calibrateVoicesConfig,
  loadVoicesConfigForRegion,
} from "./analyzers/loudness-calibrator.ts";
import { type GateSuiteExecutionReport, runGateSuite } from "./analyzers/promptfoo-bridge.ts";
import { GateAttestationDeniedError } from "./attestation-signer.ts";
import { BudgetExceededError, type BudgetGuard } from "./budget-guard.ts";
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
  readonly evalsDir?: string;
  readonly inspectPort?: TestbenchPipelinePort;
  readonly promptComparePort?: TestbenchPipelinePort;
  readonly e2eTargetFetch?: TargetFetchLike;
  readonly e2eBaseUrl?: string;
  readonly defaultE2eBearerToken?: string;
  readonly budgetGuard?: BudgetGuard;
  readonly asrTranscriber?: AsrTranscriberPort;
  readonly gateAttestationSigningKeyPem?: string;
  readonly gateAttestationKeyId?: string;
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

const VoiceCalibrationSampleBodySchema = z
  .object({
    voice_id: z.string().min(1).max(64),
    resolved_voice_id: z.string().min(1).max(128),
    provider_id: z.string().min(1).max(64).optional(),
    measured_lufs: z.number().finite(),
    measured_true_peak_dbtp: z.number().finite(),
  })
  .strict();

const CalibratorVoicesBodySchema = z
  .object({
    region_code: RegionCodeSchema.optional(),
    target_loudness_lufs: z.number().min(-24).max(-10).optional(),
    max_peak_limit_dbtp: z.number().finite().min(-6).max(-1).optional(),
    samples: z.array(VoiceCalibrationSampleBodySchema).min(1).max(128),
  })
  .strict();

const AsrBackcheckBodySchema = z
  .object({
    utterance_id: z.string().min(1).max(128).optional(),
    expected_text: z.string().max(MAX_ASR_CODEPOINTS),
    actual_text: z.string().max(MAX_ASR_CODEPOINTS).optional(),
    language_code: z.string().min(2).max(16).optional(),
    max_cer: z.number().min(0).max(1).optional(),
    strip_whitespace: z.boolean().optional(),
    strip_punctuation: z.boolean().optional(),
    lowercase: z.boolean().optional(),
  })
  .strict();

const FORBIDDEN_CLIENT_SIGNING_KEY_FIELDS: readonly string[] = [
  "signing_key_pem",
  "signingKeyPem",
  "private_key_pem",
  "privateKeyPem",
];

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
  status: 400 | 403 | 429 | 500,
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
  if (err instanceof BudgetExceededError) {
    return sendErrorJson(c, 429, err.errorCode, err.message, knownSecrets);
  }
  if (err instanceof StagingReadonlyPolicyError || err instanceof GateAttestationDeniedError) {
    return sendErrorJson(c, 403, err.errorCode, err.message, knownSecrets);
  }
  if (
    err instanceof InspectValidationError ||
    err instanceof ConfigExportValidationError ||
    err instanceof AsrBackcheckValidationError
  ) {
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

function assertNoClientSigningKeys(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return;
  }
  const rec = raw as Record<string, unknown>;
  for (const field of FORBIDDEN_CLIENT_SIGNING_KEY_FIELDS) {
    if (field in rec && rec[field] !== undefined) {
      throw new InspectValidationError(
        "Private signing keys are server-managed and prohibited in HTTP request payloads",
      );
    }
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

function buildGateRunOptions(params: {
  readonly req: z.infer<typeof GatesRunBodySchema>;
  readonly regionCode: RegionCode;
  readonly configDir: string;
  readonly options: TestbenchRunnerOptions;
}): Parameters<typeof runGateSuite>[0] {
  const { req, options } = params;
  const serverSigningKey = req.sign_attestation ? options.gateAttestationSigningKeyPem : undefined;
  return {
    region: req.region ?? params.regionCode,
    suite: req.suite,
    configDir: params.configDir,
    ...(options.inspectPort !== undefined ? { pipelinePort: options.inspectPort } : {}),
    ...(options.evalsDir !== undefined ? { evalsDir: options.evalsDir } : {}),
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

function collectGateKnownSecrets(rawBody: unknown, options: TestbenchRunnerOptions): string[] {
  const secrets = collectPayloadStringSecrets(rawBody, FORBIDDEN_CLIENT_SIGNING_KEY_FIELDS);
  if (
    options.gateAttestationSigningKeyPem !== undefined &&
    options.gateAttestationSigningKeyPem.length > 0
  ) {
    secrets.push(options.gateAttestationSigningKeyPem);
  }
  return secrets;
}

async function handleGatesRunRoute(params: {
  readonly c: Context;
  readonly policy: TestbenchEnvPolicy;
  readonly regionCode: RegionCode;
  readonly configDir: string;
  readonly options: TestbenchRunnerOptions;
}): Promise<Response> {
  const parsedBody = await parseJsonBody(params.c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const knownSecrets = collectGateKnownSecrets(parsedBody.data, params.options);
  try {
    assertNoClientCallerSource(parsedBody.data);
    assertNoClientSigningKeys(parsedBody.data);
    assertStagingPolicyAllows(params.policy, "/api/gates/run", parsedBody.data);

    const validated = GatesRunBodySchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid gates run payload";
      return sendErrorJson(params.c, 400, "INVALID_PAYLOAD", issue, knownSecrets);
    }

    const report = await runGateSuite(
      buildGateRunOptions({
        req: validated.data,
        regionCode: params.regionCode,
        configDir: params.configDir,
        options: params.options,
      }),
    );

    if (report.budgetExceeded) {
      return params.c.json(
        {
          error_code: "TESTBENCH_BUDGET_EXCEEDED",
          message: `TESTBENCH_BUDGET_EXCEEDED: ${String(report.budgetBreachedTier ?? "run")} cap exceeded`,
          trace_id: formatTraceId(),
          report: formatGateReportJson(report),
        },
        429,
      );
    }
    return params.c.json(formatGateReportJson(report), 200);
  } catch (err) {
    return mapRunnerError(params.c, err, knownSecrets);
  }
}

async function handleCalibratorVoicesRoute(params: {
  readonly c: Context;
  readonly policy: TestbenchEnvPolicy;
  readonly regionCode: RegionCode;
  readonly configDir: string;
}): Promise<Response> {
  const parsedBody = await parseJsonBody(params.c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  try {
    assertStagingPolicyAllows(params.policy, "/api/calibrator/voices", parsedBody.data);
    const validated = CalibratorVoicesBodySchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid voice calibration payload";
      return sendErrorJson(params.c, 400, "INVALID_PAYLOAD", issue);
    }
    const req = validated.data;
    const targetRegion = req.region_code ?? params.regionCode;
    const baseConfig = loadVoicesConfigForRegion(targetRegion, params.configDir);
    const result = calibrateVoicesConfig({
      baseConfig,
      ...(req.target_loudness_lufs !== undefined
        ? { targetLoudnessLufs: req.target_loudness_lufs }
        : {}),
      ...(req.max_peak_limit_dbtp !== undefined
        ? { maxPeakLimitDbtp: req.max_peak_limit_dbtp }
        : {}),
      samples: req.samples.map((s) => ({
        voiceId: s.voice_id,
        resolvedVoiceId: s.resolved_voice_id,
        ...(s.provider_id !== undefined ? { providerId: s.provider_id } : {}),
        measuredLufs: s.measured_lufs,
        measuredTruePeakDbtp: s.measured_true_peak_dbtp,
      })),
    });

    return params.c.json(
      {
        region_code: result.regionCode,
        export_relative_path: result.exportRelativePath,
        can_export_local: params.policy.capabilities.export_to_config,
        target_loudness_lufs: result.targetLoudnessLufs,
        max_peak_limit_dbtp: result.maxPeakLimitDbtp,
        updated_yaml: result.updatedYaml,
        diff_patch: result.diffPatch,
        updated_yaml_sha256: result.updatedYamlSha256,
        recommendations: result.recommendations.map((r) => ({
          voice_id: r.voiceId,
          provider_id: r.providerId,
          resolved_voice_id: r.resolvedVoiceId,
          target_lang: r.targetLang,
          previous_gain_db: r.previousGainDb,
          measured_lufs: r.measuredLufs,
          measured_true_peak_dbtp: r.measuredTruePeakDbtp,
          raw_gain_db: r.rawGainDb,
          recommended_gain_db: r.recommendedGainDb,
          clamped: r.clamped,
          peak_limit_dbtp: r.peakLimitDbtp,
          projected_true_peak_dbtp: r.projectedTruePeakDbtp,
          true_peak_overshoot: r.truePeakOvershoot,
          limiter_engaged: r.limiterEngaged,
        })),
        unmatched_samples: result.unmatchedSamples.map((u) => ({
          voice_id: u.voiceId,
          resolved_voice_id: u.resolvedVoiceId,
        })),
      },
      200,
    );
  } catch (err) {
    return mapRunnerError(params.c, err);
  }
}

function buildAsrBackcheckInput(
  req: z.infer<typeof AsrBackcheckBodySchema>,
  asrTranscriber: AsrTranscriberPort | undefined,
): Parameters<typeof runAsrBackcheck>[0] {
  return {
    expectedText: req.expected_text,
    ...(req.actual_text !== undefined ? { actualText: req.actual_text } : {}),
    ...(req.utterance_id !== undefined ? { utteranceId: req.utterance_id } : {}),
    ...(req.language_code !== undefined ? { languageCode: req.language_code } : {}),
    ...(req.max_cer !== undefined ? { maxCer: req.max_cer } : {}),
    ...(asrTranscriber !== undefined ? { transcriber: asrTranscriber } : {}),
    normalization: {
      ...(req.strip_whitespace !== undefined ? { stripWhitespace: req.strip_whitespace } : {}),
      ...(req.strip_punctuation !== undefined ? { stripPunctuation: req.strip_punctuation } : {}),
      ...(req.lowercase !== undefined ? { lowercase: req.lowercase } : {}),
    },
  };
}

async function handleAsrBackcheckRoute(params: {
  readonly c: Context;
  readonly policy: TestbenchEnvPolicy;
  readonly options: TestbenchRunnerOptions;
}): Promise<Response> {
  const parsedBody = await parseJsonBody(params.c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  try {
    assertStagingPolicyAllows(params.policy, "/api/asr/backcheck", parsedBody.data);
    const validated = AsrBackcheckBodySchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid ASR backcheck payload";
      return sendErrorJson(params.c, 400, "INVALID_PAYLOAD", issue);
    }
    const req = validated.data;
    if (req.actual_text === undefined && params.options.asrTranscriber === undefined) {
      return sendErrorJson(
        params.c,
        400,
        "INVALID_PAYLOAD",
        "actual_text is required when no live ASR transcriber is configured on the runner",
      );
    }
    const result = await runAsrBackcheck(
      buildAsrBackcheckInput(req, params.options.asrTranscriber),
    );

    return params.c.json(
      {
        engine_id: result.engineId,
        transcription_latency_ms: result.transcriptionLatencyMs,
        normalized_expected: result.normalizedExpected,
        normalized_actual: result.normalizedActual,
        expected_chars: result.expectedChars,
        actual_chars: result.actualChars,
        edit_distance: result.editDistance,
        cer: result.cer,
        max_cer: result.maxCer,
        passed: result.passed,
        diff_hunks: result.diffHunks,
      },
      200,
    );
  } catch (err) {
    return mapRunnerError(params.c, err);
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

  app.post("/api/gates/run", (c) =>
    handleGatesRunRoute({ c, policy, regionCode, configDir, options }),
  );

  app.post("/api/calibrator/voices", (c) =>
    handleCalibratorVoicesRoute({ c, policy, regionCode, configDir }),
  );

  app.post("/api/asr/backcheck", (c) => handleAsrBackcheckRoute({ c, policy, options }));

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
