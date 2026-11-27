import crypto from "node:crypto";
import {
  CacheDomainSchema,
  CanonicalUnitSchema,
  DirectorPrefsSchema,
  LanguagePrefsSchema,
  RegionCodeSchema,
} from "@pcr/contracts";
import { fromContractCanonicalUnit } from "@pcr/server/editorial";
import { scrubSecrets } from "@pcr/server/llm-substrate";
import { type TestbenchPipelinePort, createTestbenchPipelinePort } from "@pcr/server/ops-ports";
import {
  type ConvergedPipelineResult,
  type LocalPromptOverride,
  PIPELINE_STAGES,
  type PipelineHooks,
  type PipelineStage,
  type StageTraceRecord,
} from "@pcr/server/pipeline";
import { z } from "zod";
import { type TestbenchEnvPolicy, assertStagingPolicyAllows } from "../env-policy.ts";

export const PipelineStageSchema = z.enum(PIPELINE_STAGES);

export const LocalPromptOverrideSchema = z
  .object({
    selectorSystemPrompt: z.string().min(1).max(4_000).optional(),
    translatorSystemPrompt: z.string().min(1).max(4_000).optional(),
    promptVersionTag: z.string().min(1).max(64).optional(),
  })
  .strict();

export const InspectRunRequestSchema = z
  .object({
    post_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema.optional(),
    ephemeral_task_id: z.string().min(8).max(64).optional(),
    cache_domain: CacheDomainSchema.default("PUBLIC"),
    stop_at: PipelineStageSchema.optional(),
    prompt_overrides: LocalPromptOverrideSchema.optional(),
    draft_vendor_override: z.record(z.string(), z.unknown()).optional(),
    temp_api_key: z.string().min(1).max(256).optional(),
    language_prefs: LanguagePrefsSchema,
    director_prefs: DirectorPrefsSchema,
    units: z.array(CanonicalUnitSchema).min(1).max(200),
  })
  .strict();
export type InspectRunRequest = z.infer<typeof InspectRunRequestSchema>;

export const PromptCompareRequestSchema = z
  .object({
    post_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema.optional(),
    cache_domain: CacheDomainSchema.default("PUBLIC"),
    stop_at: PipelineStageSchema.default("director"),
    baseline_prompt_override: LocalPromptOverrideSchema.optional(),
    candidate_prompt_override: LocalPromptOverrideSchema,
    language_prefs: LanguagePrefsSchema,
    director_prefs: DirectorPrefsSchema,
    units: z.array(CanonicalUnitSchema).min(1).max(200),
  })
  .strict();
export type PromptCompareRequest = z.infer<typeof PromptCompareRequestSchema>;

export interface SanitizedStageTrace {
  readonly stage: PipelineStage;
  readonly status: StageTraceRecord["status"];
  readonly duration_ms: number;
  readonly input_summary: Readonly<Record<string, unknown>>;
  readonly output_summary: Readonly<Record<string, unknown>>;
  readonly metrics: Readonly<Record<string, number>>;
  readonly blocked_reason: string | null;
}

export interface InspectRunReport {
  readonly run_id: string;
  readonly caller_source: "workbench_inspect" | "workbench_prompt_compare";
  readonly ephemeral_task_id: string;
  readonly region_code: string;
  readonly status: ConvergedPipelineResult["status"];
  readonly stopped_at: PipelineStage | null;
  readonly blocked_reason: string | null;
  readonly total_duration_ms: number;
  readonly stages: readonly SanitizedStageTrace[];
}

export interface PromptCompareReport {
  readonly compare_id: string;
  readonly caller_source: "workbench_prompt_compare";
  readonly baseline: InspectRunReport;
  readonly candidate: InspectRunReport;
  readonly duration_delta_ms: number;
  readonly emitted_utterance_delta: number;
}

export class InspectValidationError extends Error {
  readonly statusCode = 400;
  readonly errorCode = "INVALID_PAYLOAD" as const;

  constructor(message: string) {
    super(message);
    this.name = "InspectValidationError";
  }
}

function scrubUnknownValue(value: unknown, knownSecrets: readonly string[]): unknown {
  if (typeof value === "string") {
    return scrubSecrets(value, knownSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubUnknownValue(item, knownSecrets));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubUnknownValue(v, knownSecrets);
    }
    return out;
  }
  return value;
}

function sanitizeTraceRecord(
  record: StageTraceRecord,
  knownSecrets: readonly string[],
): SanitizedStageTrace {
  return {
    stage: record.stage,
    status: record.status,
    duration_ms: record.durationMs,
    input_summary: scrubUnknownValue(record.inputSummary, knownSecrets) as Record<string, unknown>,
    output_summary: scrubUnknownValue(record.outputSummary, knownSecrets) as Record<
      string,
      unknown
    >,
    metrics: { ...record.metrics },
    blocked_reason:
      record.blockedReason !== null ? scrubSecrets(record.blockedReason, knownSecrets) : null,
  };
}

function assertNoClientCallerSource(rawPayload: unknown): void {
  if (typeof rawPayload !== "object" || rawPayload === null || Array.isArray(rawPayload)) {
    return;
  }
  const rec = rawPayload as Record<string, unknown>;
  if ("caller_source" in rec || "callerSource" in rec) {
    throw new InspectValidationError(
      "caller_source is strictly server-hardcoded and cannot be supplied by clients",
    );
  }
}

function normalizePromptOverride(
  raw: z.infer<typeof LocalPromptOverrideSchema> | undefined,
): LocalPromptOverride | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return {
    ...(raw.selectorSystemPrompt !== undefined
      ? { selectorSystemPrompt: raw.selectorSystemPrompt }
      : {}),
    ...(raw.translatorSystemPrompt !== undefined
      ? { translatorSystemPrompt: raw.translatorSystemPrompt }
      : {}),
    ...(raw.promptVersionTag !== undefined ? { promptVersionTag: raw.promptVersionTag } : {}),
  };
}

function assertExpectedPortCallerSource(
  port: TestbenchPipelinePort,
  expected: "workbench_inspect" | "workbench_prompt_compare",
): void {
  if (port.callerSource !== expected) {
    throw new InspectValidationError(
      `Testbench port callerSource mismatch: expected ${expected}, got ${port.callerSource}`,
    );
  }
}

function buildInspectHooks(
  capturedTraces: SanitizedStageTrace[],
  startedStages: Set<PipelineStage>,
  knownSecrets: readonly string[],
  stopAt: PipelineStage | undefined,
): PipelineHooks {
  return {
    onStageStart: (stage) => {
      startedStages.add(stage);
    },
    onStageComplete: (_stage, record) => {
      capturedTraces.push(sanitizeTraceRecord(record, knownSecrets));
    },
    ...(stopAt !== undefined ? { stopAt } : {}),
  };
}

export async function runInspectMode(params: {
  readonly policy: TestbenchEnvPolicy;
  readonly defaultRegionCode: "CN-Region" | "Global-Region";
  readonly rawPayload: unknown;
  readonly port?: TestbenchPipelinePort;
}): Promise<InspectRunReport> {
  assertNoClientCallerSource(params.rawPayload);
  assertStagingPolicyAllows(params.policy, "/api/inspect/run", params.rawPayload);

  const parsed = InspectRunRequestSchema.safeParse(params.rawPayload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? "Invalid inspect run payload";
    throw new InspectValidationError(issue);
  }

  const req = parsed.data;
  const knownSecrets = req.temp_api_key ? [req.temp_api_key] : [];
  const regionCode = req.region_code ?? params.defaultRegionCode;
  const ephemeralTaskId =
    req.ephemeral_task_id ?? `tsk_ins_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const port =
    params.port ??
    createTestbenchPipelinePort({
      callerSource: "workbench_inspect",
      allowPromptOverride: params.policy.capabilities.prompt_override,
    });
  assertExpectedPortCallerSource(port, "workbench_inspect");

  const capturedTraces: SanitizedStageTrace[] = [];
  const startedStages = new Set<PipelineStage>();
  const promptOverride = normalizePromptOverride(req.prompt_overrides);
  const hooks = buildInspectHooks(capturedTraces, startedStages, knownSecrets, req.stop_at);

  const result = await port.run({
    ephemeralTaskId,
    regionCode,
    postId: req.post_id,
    cacheDomain: req.cache_domain,
    languagePrefs: {
      targetLang: req.language_prefs.target_lang,
      passthroughLangs: req.language_prefs.passthrough_langs,
      perPostOverride: req.language_prefs.per_post_override,
    },
    directorPrefs: {
      playbackStyle: req.director_prefs.playback_style,
      densityTier: req.director_prefs.density_tier,
      opMustRead: req.director_prefs.op_must_read,
      pitfallBoost: req.director_prefs.pitfall_boost,
      filterLowInfo: req.director_prefs.filter_low_info,
    },
    units: req.units.map(fromContractCanonicalUnit),
    hooks,
    ...(promptOverride !== undefined ? { localPromptOverride: promptOverride } : {}),
  });

  return {
    run_id: `ins_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
    caller_source: "workbench_inspect",
    ephemeral_task_id: result.ephemeralTaskId,
    region_code: result.regionCode,
    status: result.status,
    stopped_at: result.stoppedAt,
    blocked_reason:
      result.blockedReason !== null ? scrubSecrets(result.blockedReason, knownSecrets) : null,
    total_duration_ms: result.totalDurationMs,
    stages: capturedTraces,
  };
}

async function runSingleCompareVariant(params: {
  readonly port: TestbenchPipelinePort;
  readonly req: PromptCompareRequest;
  readonly regionCode: "CN-Region" | "Global-Region";
  readonly override: LocalPromptOverride | undefined;
}): Promise<{ readonly report: InspectRunReport; readonly emittedCount: number }> {
  const capturedTraces: SanitizedStageTrace[] = [];
  const startedStages = new Set<PipelineStage>();
  const ephemeralTaskId = `tsk_cmp_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const hooks = buildInspectHooks(capturedTraces, startedStages, [], params.req.stop_at);
  const result = await params.port.run({
    ephemeralTaskId,
    regionCode: params.regionCode,
    postId: params.req.post_id,
    cacheDomain: params.req.cache_domain,
    languagePrefs: {
      targetLang: params.req.language_prefs.target_lang,
      passthroughLangs: params.req.language_prefs.passthrough_langs,
      perPostOverride: params.req.language_prefs.per_post_override,
    },
    directorPrefs: {
      playbackStyle: params.req.director_prefs.playback_style,
      densityTier: params.req.director_prefs.density_tier,
      opMustRead: params.req.director_prefs.op_must_read,
      pitfallBoost: params.req.director_prefs.pitfall_boost,
      filterLowInfo: params.req.director_prefs.filter_low_info,
    },
    units: params.req.units.map(fromContractCanonicalUnit),
    hooks,
    ...(params.override !== undefined ? { localPromptOverride: params.override } : {}),
  });

  return {
    emittedCount: result.plannedUtterances.length,
    report: {
      run_id: `cmp_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      caller_source: "workbench_prompt_compare",
      ephemeral_task_id: result.ephemeralTaskId,
      region_code: result.regionCode,
      status: result.status,
      stopped_at: result.stoppedAt,
      blocked_reason: result.blockedReason !== null ? scrubSecrets(result.blockedReason) : null,
      total_duration_ms: result.totalDurationMs,
      stages: capturedTraces,
    },
  };
}

export async function runPromptCompareMode(params: {
  readonly policy: TestbenchEnvPolicy;
  readonly defaultRegionCode: "CN-Region" | "Global-Region";
  readonly rawPayload: unknown;
  readonly port?: TestbenchPipelinePort;
}): Promise<PromptCompareReport> {
  assertStagingPolicyAllows(params.policy, "/local/prompt-compare", params.rawPayload);
  assertNoClientCallerSource(params.rawPayload);

  const parsed = PromptCompareRequestSchema.safeParse(params.rawPayload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? "Invalid prompt compare payload";
    throw new InspectValidationError(issue);
  }
  const req = parsed.data;
  const regionCode = req.region_code ?? params.defaultRegionCode;
  const port =
    params.port ??
    createTestbenchPipelinePort({
      callerSource: "workbench_prompt_compare",
      allowPromptOverride: params.policy.capabilities.prompt_compare,
    });
  assertExpectedPortCallerSource(port, "workbench_prompt_compare");

  const baseline = await runSingleCompareVariant({
    port,
    req,
    regionCode,
    override: normalizePromptOverride(req.baseline_prompt_override),
  });
  const candidate = await runSingleCompareVariant({
    port,
    req,
    regionCode,
    override: normalizePromptOverride(req.candidate_prompt_override),
  });

  return {
    compare_id: `pcmp_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
    caller_source: "workbench_prompt_compare",
    baseline: baseline.report,
    candidate: candidate.report,
    duration_delta_ms: candidate.report.total_duration_ms - baseline.report.total_duration_ms,
    emitted_utterance_delta: candidate.emittedCount - baseline.emittedCount,
  };
}
