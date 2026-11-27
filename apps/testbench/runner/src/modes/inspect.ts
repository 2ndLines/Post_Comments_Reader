import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cleanCanonicalText, computeUnitHashV2 } from "@pcr/canonical-spec";
import {
  CacheDomainSchema,
  CanonicalUnitSchema,
  DirectorPrefsSchema,
  EvidenceModeSchema,
  LanguagePrefsSchema,
  type RegionCode,
  RegionCodeSchema,
  type TestbenchRunRecord,
  TierCodeSchema,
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
import { load as parseYaml } from "js-yaml";
import { z } from "zod";
import type { AsrTranscriberPort } from "../analyzers/asr-backcheck.ts";
import { resolveDefaultEvalsDir } from "../analyzers/promptfoo-bridge.ts";
import { type TestbenchEnvPolicy, assertStagingPolicyAllows } from "../env-policy.ts";
import type { LocalArtifactStore } from "../store/artifacts.ts";
import type { TestbenchStorePorts } from "../store/ports.ts";
import {
  type InspectAudioSummary,
  type InspectTimelineSummary,
  type ScriptTableRow,
  type TransitionProvenanceRow,
  type TranslationCheckRow,
  type VoiceAdjacencyRow,
  analyzeInspectAudio,
  buildInspectTimeline,
  buildScriptTable,
  buildTransitionProvenance,
  buildTranslationChecks,
  buildVoiceAdjacencyReport,
} from "./inspect-analysis.ts";

export const DEFAULT_B_RUN_MICROS = 1_000_000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export const PipelineStageSchema = z.enum(PIPELINE_STAGES);

export const PrdStepAliasSchema = z.enum([
  "canonicalize",
  "clean",
  "language_route",
  "rerank",
  "translate",
  "script",
  "moderation",
  "director",
  "tts_sanitize",
  "voice_assign",
  "tts_synthesize",
  "tts_synth",
  "audio_postproc",
]);

export const LocalPromptOverrideSchema = z
  .object({
    selectorSystemPrompt: z.string().min(1).max(4_000).optional(),
    translatorSystemPrompt: z.string().min(1).max(4_000).optional(),
    promptVersionTag: z.string().min(1).max(64).optional(),
  })
  .strict();

const FlexibleCanonicalUnitInputSchema = z
  .object({
    unit_id: z.string().min(1).max(128).optional(),
    unitId: z.string().min(1).max(128).optional(),
    unit_kind: z.enum(["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]).optional(),
    kind: z.enum(["post", "comment", "video_transcript"]).optional(),
    author_id: z.string().min(1).max(128).optional(),
    authorId: z.string().min(1).max(128).optional(),
    is_anonymous: z.boolean().optional(),
    parent_id: z.string().min(1).max(128).nullable().optional(),
    parentConfidence: z.enum(["high", "low"]).optional(),
    dom_confidence: z.number().min(0).max(1).optional(),
    lineage_degraded: z.boolean().optional(),
    media_only_type: z.enum(["NONE", "IMAGE"]).optional(),
    upvotes: z.number().int().optional(),
    published_offset_hours: z.number().min(0).optional(),
    clean_text: z.string().max(32_768).optional(),
    cleanText: z.string().max(32_768).optional(),
    text_sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict();

export const CanonicalPostPasteSchema = z
  .object({
    post_id: z.string().min(1).max(128).optional(),
    source: z
      .object({
        postId: z.string().min(1).max(128).optional(),
        site: z.string().min(1).max(128).optional(),
      })
      .passthrough()
      .optional(),
    units: z.array(FlexibleCanonicalUnitInputSchema).min(1).max(200),
  })
  .strict();

export const InspectRunRequestSchema = z
  .object({
    post_id: z.string().min(1).max(128).optional(),
    fixture_id: z.string().min(1).max(128).optional(),
    fixture_category: z.string().min(1).max(64).optional(),
    canonical_post: CanonicalPostPasteSchema.optional(),
    region_code: RegionCodeSchema.optional(),
    tier_code: TierCodeSchema.default("PRO"),
    ephemeral_task_id: z.string().min(8).max(64).optional(),
    cache_domain: CacheDomainSchema.default("PUBLIC"),
    stop_at: PipelineStageSchema.optional(),
    stop_at_step: PrdStepAliasSchema.optional(),
    prompt_version: z.string().min(1).max(64).optional(),
    vendor_combo: z.string().min(1).max(128).optional(),
    voice_table_version: z.string().min(1).max(64).optional(),
    vendor_mode: EvidenceModeSchema.default("MOCK"),
    prompt_overrides: LocalPromptOverrideSchema.optional(),
    draft_vendor_override: z.record(z.string(), z.unknown()).optional(),
    temp_api_key: z.string().min(1).max(256).optional(),
    language_prefs: LanguagePrefsSchema.optional(),
    director_prefs: DirectorPrefsSchema.optional(),
    units: z.array(CanonicalUnitSchema).min(1).max(200).optional(),
    estimated_cost_micros: z.number().int().min(0).optional(),
    confirm_over_budget: z.boolean().default(false),
    preview_cost_only: z.boolean().default(false),
    run_budget_cap_micros: z.number().int().min(1).optional(),
    git_sha: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/i)
      .optional(),
    config_version: z.string().min(1).max(64).optional(),
    client_hashes: z.record(z.string(), z.string()).optional(),
    failover_inject_ms: z.number().int().min(0).optional(),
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

export interface InspectCostSummary {
  readonly estimated_cost_micros: number;
  readonly actual_cost_micros: number;
  readonly b_run_micros: number;
  readonly exceeds_b_run: boolean;
  readonly confirmed: boolean;
}

export interface InspectRunReport {
  readonly run_id: string;
  readonly caller_source: "workbench_inspect" | "workbench_prompt_compare";
  readonly ephemeral_task_id: string;
  readonly region_code: string;
  readonly evidence_mode: "MOCK" | "REPLAY" | "LIVE" | "DEVICE";
  readonly fixture_id: string | null;
  readonly status: ConvergedPipelineResult["status"];
  readonly stopped_at: PipelineStage | null;
  readonly blocked_reason: string | null;
  readonly total_duration_ms: number;
  readonly stages: readonly SanitizedStageTrace[];
  readonly script_table: readonly ScriptTableRow[];
  readonly translation_checks: readonly TranslationCheckRow[];
  readonly transition_provenance: readonly TransitionProvenanceRow[];
  readonly voice_adjacency: {
    readonly strip: readonly VoiceAdjacencyRow[];
    readonly collision_count: number;
  };
  readonly timeline: InspectTimelineSummary;
  readonly audio: Omit<InspectAudioSummary, "full_wav_bytes" | "segments"> & {
    readonly segments: readonly Omit<InspectAudioSummary["segments"][number], "wav_bytes">[];
  };
  readonly cost_summary: InspectCostSummary;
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

export class LiveVendorKeysMissingError extends Error {
  readonly statusCode = 400;
  readonly errorCode = "LIVE_VENDOR_KEYS_MISSING" as const;

  constructor(message = "未配置真实厂商密钥") {
    super(message);
    this.name = "LiveVendorKeysMissingError";
  }
}

export class CostConfirmationRequiredError extends Error {
  readonly statusCode = 400;
  readonly errorCode = "COST_CONFIRMATION_REQUIRED" as const;
  readonly estimatedCostMicros: number;
  readonly bRunMicros: number;

  constructor(estimatedCostMicros: number, bRunMicros: number) {
    super(
      `预计花费 ${estimatedCostMicros} micros 超过单次上限 B_run (${bRunMicros} micros)，请确认后继续`,
    );
    this.name = "CostConfirmationRequiredError";
    this.estimatedCostMicros = estimatedCostMicros;
    this.bRunMicros = bRunMicros;
  }
}

const STEP_ALIAS_TO_PIPELINE_STAGE: Readonly<
  Record<z.infer<typeof PrdStepAliasSchema>, PipelineStage>
> = {
  canonicalize: "canonicalize",
  clean: "canonicalize",
  language_route: "director",
  rerank: "rerank",
  translate: "director",
  script: "director",
  moderation: "moderation",
  director: "director",
  tts_sanitize: "tts_sanitize",
  voice_assign: "director",
  tts_synthesize: "tts_synthesize",
  tts_synth: "tts_synthesize",
  audio_postproc: "audio_postproc",
};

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

function mapUnitKind(
  raw: z.infer<typeof FlexibleCanonicalUnitInputSchema>,
  index: number,
): "POST_BODY" | "VIDEO_TRANSCRIPT" | "COMMENT" {
  if (raw.unit_kind !== undefined) {
    return raw.unit_kind;
  }
  if (raw.kind === "post") {
    return "POST_BODY";
  }
  if (raw.kind === "video_transcript") {
    return "VIDEO_TRANSCRIPT";
  }
  if (raw.kind === "comment") {
    return "COMMENT";
  }
  return index === 0 ? "POST_BODY" : "COMMENT";
}

function convertFlexibleUnits(
  rawUnits: readonly z.infer<typeof FlexibleCanonicalUnitInputSchema>[],
): z.infer<typeof CanonicalUnitSchema>[] {
  return rawUnits.map((raw, idx) => {
    const unitId = raw.unit_id ?? raw.unitId ?? `u_${idx + 1}`;
    const authorId = raw.author_id ?? raw.authorId ?? `author_${idx + 1}`;
    const rawText = raw.clean_text ?? raw.cleanText ?? "";
    const cleanText = cleanCanonicalText(rawText);
    const textSha256 = raw.text_sha256 ?? computeUnitHashV2({ unitId, authorId, cleanText });
    const lineageDegraded = raw.lineage_degraded ?? raw.parentConfidence === "low";
    return {
      unit_id: unitId,
      unit_kind: mapUnitKind(raw, idx),
      author_id: authorId,
      is_anonymous: raw.is_anonymous ?? false,
      parent_id: raw.parent_id ?? null,
      ...(raw.dom_confidence !== undefined ? { dom_confidence: raw.dom_confidence } : {}),
      lineage_degraded: lineageDegraded,
      media_only_type: raw.media_only_type ?? "NONE",
      upvotes: raw.upvotes ?? Math.max(1, 20 - idx),
      published_offset_hours: raw.published_offset_hours ?? idx + 1,
      clean_text: cleanText,
      text_sha256: textSha256,
    };
  });
}

function listFilesRecursively(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursively(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function findFixtureFileById(fixturesDir: string, fixtureId: string): string | null {
  const files = listFilesRecursively(fixturesDir).filter((f) => /\.(json|ya?ml)$/i.test(f));
  for (const full of files) {
    const stem = path.basename(full).replace(/\.(json|ya?ml)$/i, "");
    if (stem === fixtureId || full.includes(fixtureId)) {
      return full;
    }
  }
  return null;
}

function resolveFixtureUnits(params: {
  readonly fixtureId: string;
  readonly evalsDir: string;
}): {
  readonly postId: string;
  readonly category: string;
  readonly units: z.infer<typeof CanonicalUnitSchema>[];
} {
  const fixturePath = findFixtureFileById(path.join(params.evalsDir, "fixtures"), params.fixtureId);
  if (fixturePath !== null) {
    const rawText = fs.readFileSync(fixturePath, "utf8");
    const parsed = (
      fixturePath.endsWith(".json") ? JSON.parse(rawText) : parseYaml(rawText)
    ) as Record<string, unknown>;
    const postObj = (parsed.post as Record<string, unknown> | undefined) ?? parsed;
    const rawUnits = Array.isArray(postObj.units) ? postObj.units : [];
    const validatedUnits = z.array(FlexibleCanonicalUnitInputSchema).safeParse(rawUnits);
    if (validatedUnits.success && validatedUnits.data.length > 0) {
      const rel = path.relative(path.join(params.evalsDir, "fixtures"), fixturePath);
      const category = String(parsed.category ?? rel.split(path.sep)[0] ?? "public");
      return {
        postId: String(postObj.post_id ?? parsed.post_id ?? params.fixtureId),
        category,
        units: convertFlexibleUnits(validatedUnits.data),
      };
    }
  }
  throw new InspectValidationError(`Fixture not found or invalid: ${params.fixtureId}`);
}

function resolveInputPostAndUnits(
  req: InspectRunRequest,
  evalsDir: string,
): {
  readonly postId: string;
  readonly units: z.infer<typeof CanonicalUnitSchema>[];
  readonly isCnViolation: boolean;
} {
  if (req.units !== undefined) {
    const isCnViolation =
      req.fixture_category === "cn-violation" ||
      req.fixture_category === "cn_violation" ||
      Boolean(req.fixture_id?.includes("cn-violation"));
    return {
      postId: req.post_id ?? req.fixture_id ?? "post_inspect_01",
      units: req.units,
      isCnViolation,
    };
  }
  if (req.canonical_post !== undefined) {
    const postId =
      req.post_id ??
      req.canonical_post.post_id ??
      req.canonical_post.source?.postId ??
      `post_${crypto.randomUUID().slice(0, 8)}`;
    return {
      postId,
      units: convertFlexibleUnits(req.canonical_post.units),
      isCnViolation:
        req.fixture_category === "cn-violation" || req.fixture_category === "cn_violation",
    };
  }
  if (req.fixture_id !== undefined) {
    const loaded = resolveFixtureUnits({ fixtureId: req.fixture_id, evalsDir });
    const isCnViolation =
      loaded.category === "cn-violation" ||
      loaded.category === "cn_violation" ||
      req.fixture_category === "cn-violation" ||
      req.fixture_category === "cn_violation" ||
      req.fixture_id.includes("cn-violation");
    return { postId: loaded.postId, units: loaded.units, isCnViolation };
  }
  throw new InspectValidationError("One of units, canonical_post, or fixture_id must be provided");
}

function estimateInspectCostMicros(
  req: InspectRunRequest,
  units: readonly z.infer<typeof CanonicalUnitSchema>[],
): number {
  if (req.estimated_cost_micros !== undefined) {
    return req.estimated_cost_micros;
  }
  if (req.vendor_mode !== "LIVE") {
    return 0;
  }
  const totalChars = units.reduce((acc, u) => acc + u.clean_text.length, 0);
  return Math.max(1_500, totalChars * 60);
}

function resolveEffectiveStopAt(
  req: InspectRunRequest,
  isCnViolation: boolean,
): PipelineStage | undefined {
  if (isCnViolation) {
    return "moderation";
  }
  if (req.stop_at !== undefined) {
    return req.stop_at;
  }
  if (req.stop_at_step !== undefined) {
    return STEP_ALIAS_TO_PIPELINE_STAGE[req.stop_at_step];
  }
  return undefined;
}

function stripRawWavBytes(audio: InspectAudioSummary): InspectRunReport["audio"] {
  return {
    segments: audio.segments.map(({ wav_bytes: _ignored, ...rest }) => rest),
    full_wav_key: audio.full_wav_key,
    full_wav_sha256: audio.full_wav_sha256,
    full_duration_ms: audio.full_duration_ms,
    full_integrated_lufs: audio.full_integrated_lufs,
    full_true_peak_dbtp: audio.full_true_peak_dbtp,
    g10_passed: audio.g10_passed,
    g11_passed: audio.g11_passed,
    max_cer: audio.max_cer,
    highlighted_cer_segments: audio.highlighted_cer_segments,
  };
}

export function mapPipelineStageToStepName(
  stage: PipelineStage | null,
):
  | "clean"
  | "rerank"
  | "moderation"
  | "script"
  | "tts_sanitize"
  | "tts_synth"
  | "audio_postproc"
  | null {
  if (stage === null) {
    return null;
  }
  if (stage === "canonicalize") {
    return "clean";
  }
  if (stage === "director") {
    return "script";
  }
  if (stage === "tts_synthesize") {
    return "tts_synth";
  }
  return stage;
}

function buildInspectRunRecord(params: {
  readonly report: InspectRunReport;
  readonly policy: TestbenchEnvPolicy;
  readonly req: InspectRunRequest;
  readonly nowMs: number;
}): TestbenchRunRecord {
  const statusMap: Readonly<
    Record<ConvergedPipelineResult["status"], TestbenchRunRecord["status"]>
  > = {
    COMPLETED: "completed",
    STOPPED_AT_HOOK: "stopped_at_step",
    BLOCKED: "blocked",
    ABORTED: "aborted",
  };
  return {
    run_id: params.report.run_id,
    run_kind: "inspect",
    env_mode: params.policy.appEnv,
    region_code: (params.report.region_code as RegionCode) || "Global-Region",
    evidence_mode: params.report.evidence_mode,
    suite_run_id: null,
    fixture_id: params.report.fixture_id,
    stop_at_step: mapPipelineStageToStepName(params.report.stopped_at),
    git_sha: params.req.git_sha ?? "0000000",
    config_version: params.req.config_version ?? "local-dev",
    status: statusMap[params.report.status],
    ephemeral_task_id: params.report.ephemeral_task_id,
    started_at_epoch_ms: Math.max(0, params.nowMs - params.report.total_duration_ms),
    finished_at_epoch_ms: params.nowMs,
    duration_ms: params.report.total_duration_ms,
    cost_micros: params.report.cost_summary.actual_cost_micros,
    retention_expires_at_epoch_ms: params.nowMs + THIRTY_DAYS_MS,
  };
}

async function persistStepTraces(
  store: TestbenchStorePorts,
  runId: string,
  stages: readonly SanitizedStageTrace[],
): Promise<void> {
  for (let i = 0; i < stages.length; i += 1) {
    const s = stages[i];
    if (s === undefined) {
      continue;
    }
    const stepName = mapPipelineStageToStepName(s.stage) ?? "clean";
    const status =
      s.status === "BLOCKED" ? "blocked" : s.status === "FAILED" ? "failed" : "completed";
    await store.run_steps.append({
      step_id: `${runId}_step_${i}`,
      run_id: runId,
      step_name: stepName,
      seq: i,
      status,
      provider_id: null,
      model_id: null,
      duration_ms: s.duration_ms,
      cost_micros: 0,
      input_summary: s.input_summary,
      output_summary: s.output_summary,
      error_code: s.blocked_reason,
      error_message: s.blocked_reason,
    });
  }
}

async function persistAudioArtifacts(
  store: TestbenchStorePorts,
  artifactStore: LocalArtifactStore | undefined,
  runId: string,
  audio: InspectAudioSummary,
  nowMs: number,
): Promise<void> {
  for (const seg of audio.segments) {
    const objectKey = `testbench-artifacts/${runId}/${seg.segment_key}`;
    if (artifactStore !== undefined) {
      await artifactStore.putObject(objectKey, seg.wav_bytes);
    }
    await store.run_artifacts.put({
      artifact_id: `art_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
      run_id: runId,
      artifact_key: seg.segment_key,
      kind: "audio",
      object_key: objectKey,
      size_bytes: seg.size_bytes,
      sha256: seg.sha256,
      signed_url_ttl_sec: 900,
      meta: {
        utterance_seq: seg.utterance_seq,
        duration_ms: seg.duration_ms,
        integrated_lufs: seg.integrated_lufs,
        true_peak_dbtp: seg.true_peak_dbtp,
        cer: seg.cer,
        cer_exceeded: seg.cer_exceeded,
        explicit_disclosure_present: seg.explicit_disclosure_present,
        implicit_marker_detected: seg.implicit_marker_detected,
        wav_base64: Buffer.from(seg.wav_bytes).toString("base64"),
      },
      created_at_epoch_ms: nowMs,
      expires_at_epoch_ms: nowMs + THIRTY_DAYS_MS,
    });
  }
  if (audio.full_wav_bytes && audio.full_wav_key && audio.full_wav_sha256) {
    const fullObjectKey = `testbench-artifacts/${runId}/${audio.full_wav_key}`;
    if (artifactStore !== undefined) {
      await artifactStore.putObject(fullObjectKey, audio.full_wav_bytes);
    }
    await store.run_artifacts.put({
      artifact_id: `art_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
      run_id: runId,
      artifact_key: audio.full_wav_key,
      kind: "audio",
      object_key: fullObjectKey,
      size_bytes: audio.full_wav_bytes.byteLength,
      sha256: audio.full_wav_sha256,
      signed_url_ttl_sec: 900,
      meta: {
        duration_ms: audio.full_duration_ms,
        integrated_lufs: audio.full_integrated_lufs,
        true_peak_dbtp: audio.full_true_peak_dbtp,
        g10_passed: audio.g10_passed,
        g11_passed: audio.g11_passed,
        wav_base64: Buffer.from(audio.full_wav_bytes).toString("base64"),
      },
      created_at_epoch_ms: nowMs,
      expires_at_epoch_ms: nowMs + THIRTY_DAYS_MS,
    });
  }
}

async function persistInspectOutputs(params: {
  readonly store: TestbenchStorePorts;
  readonly artifactStore?: LocalArtifactStore;
  readonly report: InspectRunReport;
  readonly audio: InspectAudioSummary;
  readonly policy: TestbenchEnvPolicy;
  readonly req: InspectRunRequest;
  readonly nowMs: number;
}): Promise<void> {
  await params.store.runs.create(buildInspectRunRecord(params));
  await persistStepTraces(params.store, params.report.run_id, params.report.stages);
  await persistAudioArtifacts(
    params.store,
    params.artifactStore,
    params.report.run_id,
    params.audio,
    params.nowMs,
  );
}

function buildPreviewInspectReport(params: {
  readonly req: InspectRunRequest;
  readonly regionCode: RegionCode;
  readonly ephemeralTaskId: string;
  readonly effectiveStopAt: PipelineStage | undefined;
  readonly estimatedCostMicros: number;
  readonly bRunMicros: number;
  readonly exceedsBRun: boolean;
}): InspectRunReport {
  return {
    run_id: `ins_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
    caller_source: "workbench_inspect",
    ephemeral_task_id: params.ephemeralTaskId,
    region_code: params.regionCode,
    evidence_mode: params.req.vendor_mode,
    fixture_id: params.req.fixture_id ?? null,
    status: "STOPPED_AT_HOOK",
    stopped_at: params.effectiveStopAt ?? null,
    blocked_reason: null,
    total_duration_ms: 0,
    stages: [],
    script_table: [],
    translation_checks: [],
    transition_provenance: [],
    voice_adjacency: { strip: [], collision_count: 0 },
    timeline: {
      spans: [],
      ttfa_ms: 0,
      target_lines_ms: { same_lang_cold_ms: 1500, cross_lang_cold_ms: 2800, cache_hit_ms: 300 },
      events: [],
    },
    audio: {
      segments: [],
      full_wav_key: null,
      full_wav_sha256: null,
      full_duration_ms: 0,
      full_integrated_lufs: null,
      full_true_peak_dbtp: null,
      g10_passed: false,
      g11_passed: false,
      max_cer: 0.05,
      highlighted_cer_segments: [],
    },
    cost_summary: {
      estimated_cost_micros: params.estimatedCostMicros,
      actual_cost_micros: 0,
      b_run_micros: params.bRunMicros,
      exceeds_b_run: params.exceedsBRun,
      confirmed: params.req.confirm_over_budget,
    },
  };
}

function resolvePipelinePrefs(req: InspectRunRequest, regionCode: RegionCode) {
  const defaultTargetLang = regionCode === "CN-Region" ? "zh-CN" : "en-US";
  const langPrefs = req.language_prefs ?? {
    target_lang: defaultTargetLang,
    passthrough_langs: [],
    per_post_override: "AUTO" as const,
  };
  const dirPrefs = req.director_prefs ?? {
    playback_style: "SOLO_RADIO" as const,
    density_tier: "STANDARD" as const,
    op_must_read: true,
    pitfall_boost: true,
    filter_low_info: true,
  };
  return {
    languagePrefs: {
      targetLang: langPrefs.target_lang,
      passthroughLangs: langPrefs.passthrough_langs,
      perPostOverride: langPrefs.per_post_override,
    },
    directorPrefs: {
      playbackStyle: dirPrefs.playback_style,
      densityTier: dirPrefs.density_tier,
      opMustRead: dirPrefs.op_must_read,
      pitfallBoost: dirPrefs.pitfall_boost,
      filterLowInfo: dirPrefs.filter_low_info,
    },
  };
}

function validateAndPrepareInspectInput(params: {
  readonly policy: TestbenchEnvPolicy;
  readonly defaultRegionCode: "CN-Region" | "Global-Region";
  readonly rawPayload: unknown;
  readonly evalsDir?: string;
  readonly liveVendorKeysConfigured?: boolean;
}) {
  assertNoClientCallerSource(params.rawPayload);
  assertStagingPolicyAllows(params.policy, "/api/inspect/run", params.rawPayload);
  const parsed = InspectRunRequestSchema.safeParse(params.rawPayload);
  if (!parsed.success) {
    throw new InspectValidationError(
      parsed.error.issues[0]?.message ?? "Invalid inspect run payload",
    );
  }
  const req = parsed.data;
  const { postId, units, isCnViolation } = resolveInputPostAndUnits(
    req,
    params.evalsDir ?? resolveDefaultEvalsDir(),
  );
  const effectiveStopAt = resolveEffectiveStopAt(req, isCnViolation);
  const bRunMicros = req.run_budget_cap_micros ?? DEFAULT_B_RUN_MICROS;
  const estimatedCostMicros = estimateInspectCostMicros(req, units);
  const exceedsBRun = estimatedCostMicros > bRunMicros;

  if (req.vendor_mode === "LIVE" && !params.liveVendorKeysConfigured) {
    throw new LiveVendorKeysMissingError("未配置真实厂商密钥");
  }
  if (exceedsBRun && !req.confirm_over_budget && !req.preview_cost_only) {
    throw new CostConfirmationRequiredError(estimatedCostMicros, bRunMicros);
  }
  return {
    req,
    postId,
    units,
    isCnViolation,
    effectiveStopAt,
    bRunMicros,
    estimatedCostMicros,
    exceedsBRun,
    regionCode: req.region_code ?? params.defaultRegionCode,
    ephemeralTaskId:
      req.ephemeral_task_id ?? `tsk_ins_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
  };
}

export async function runInspectMode(params: {
  readonly policy: TestbenchEnvPolicy;
  readonly defaultRegionCode: "CN-Region" | "Global-Region";
  readonly rawPayload: unknown;
  readonly port?: TestbenchPipelinePort;
  readonly evalsDir?: string;
  readonly asrTranscriber?: AsrTranscriberPort;
  readonly liveVendorKeysConfigured?: boolean;
  readonly store?: TestbenchStorePorts;
  readonly artifactStore?: LocalArtifactStore;
  readonly nowMs?: () => number;
}): Promise<InspectRunReport> {
  const prep = validateAndPrepareInspectInput(params);
  if (prep.req.preview_cost_only) {
    return buildPreviewInspectReport(prep);
  }

  const port =
    params.port ??
    createTestbenchPipelinePort({
      callerSource: "workbench_inspect",
      allowPromptOverride: params.policy.capabilities.prompt_override,
    });
  assertExpectedPortCallerSource(port, "workbench_inspect");

  const knownSecrets = prep.req.temp_api_key ? [prep.req.temp_api_key] : [];
  const capturedTraces: SanitizedStageTrace[] = [];
  const promptOverride = normalizePromptOverride(prep.req.prompt_overrides);
  const result = await port.run({
    ephemeralTaskId: prep.ephemeralTaskId,
    regionCode: prep.regionCode,
    postId: prep.postId,
    cacheDomain: prep.req.cache_domain,
    ...resolvePipelinePrefs(prep.req, prep.regionCode),
    units: prep.units.map(fromContractCanonicalUnit),
    hooks: buildInspectHooks(
      capturedTraces,
      new Set<PipelineStage>(),
      knownSecrets,
      prep.effectiveStopAt,
    ),
    ...(promptOverride !== undefined ? { localPromptOverride: promptOverride } : {}),
  });

  const audio = await analyzeInspectAudio({
    result,
    regionCode: prep.regionCode,
    ...(params.asrTranscriber !== undefined ? { asrTranscriber: params.asrTranscriber } : {}),
  });

  const report: InspectRunReport = {
    run_id: `ins_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
    caller_source: "workbench_inspect",
    ephemeral_task_id: result.ephemeralTaskId,
    region_code: result.regionCode,
    evidence_mode: prep.req.vendor_mode,
    fixture_id: prep.req.fixture_id ?? null,
    status: result.status,
    stopped_at: result.stoppedAt,
    blocked_reason:
      result.blockedReason !== null ? scrubSecrets(result.blockedReason, knownSecrets) : null,
    total_duration_ms: result.totalDurationMs,
    stages: capturedTraces,
    script_table: buildScriptTable(result, prep.req.client_hashes),
    translation_checks: buildTranslationChecks(result),
    transition_provenance: buildTransitionProvenance(result),
    voice_adjacency: buildVoiceAdjacencyReport(result),
    timeline: buildInspectTimeline(result, prep.req.failover_inject_ms),
    audio: stripRawWavBytes(audio),
    cost_summary: {
      estimated_cost_micros: prep.estimatedCostMicros,
      actual_cost_micros: prep.isCnViolation ? 0 : prep.estimatedCostMicros,
      b_run_micros: prep.bRunMicros,
      exceeds_b_run: prep.exceedsBRun,
      confirmed: prep.req.confirm_over_budget,
    },
  };

  if (params.store !== undefined) {
    await persistInspectOutputs({
      store: params.store,
      ...(params.artifactStore !== undefined ? { artifactStore: params.artifactStore } : {}),
      report,
      audio,
      policy: params.policy,
      req: prep.req,
      nowMs: (params.nowMs ?? Date.now)(),
    });
  }

  return report;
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

  const emptyAudio = await analyzeInspectAudio({ result, regionCode: params.regionCode });
  return {
    emittedCount: result.plannedUtterances.length,
    report: {
      run_id: `cmp_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      caller_source: "workbench_prompt_compare",
      ephemeral_task_id: result.ephemeralTaskId,
      region_code: result.regionCode,
      evidence_mode: "MOCK",
      fixture_id: null,
      status: result.status,
      stopped_at: result.stoppedAt,
      blocked_reason: result.blockedReason !== null ? scrubSecrets(result.blockedReason) : null,
      total_duration_ms: result.totalDurationMs,
      stages: capturedTraces,
      script_table: buildScriptTable(result),
      translation_checks: buildTranslationChecks(result),
      transition_provenance: buildTransitionProvenance(result),
      voice_adjacency: buildVoiceAdjacencyReport(result),
      timeline: buildInspectTimeline(result),
      audio: stripRawWavBytes(emptyAudio),
      cost_summary: {
        estimated_cost_micros: 0,
        actual_cost_micros: 0,
        b_run_micros: DEFAULT_B_RUN_MICROS,
        exceeds_b_run: false,
        confirmed: false,
      },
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
