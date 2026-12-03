import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeUnitHashV2 } from "@pcr/canonical-spec";
import { canonicalizeJson } from "@pcr/config-schema";
import {
  CanonicalUnitSchema,
  type RegionCode,
  RegionCodeSchema,
  type TargetLanguageCode,
  TargetLanguageCodeSchema,
} from "@pcr/contracts";
import {
  buildIsolatedPromptEnvelope,
  DeterministicRegionalModerator,
  DeterministicSemanticEquivalenceVerifier,
  type EditorialUnit,
  fromContractCanonicalUnit,
  OnlineStreamingSanityGuard,
} from "@pcr/server/editorial";
import { createTestbenchPipelinePort, type TestbenchPipelinePort } from "@pcr/server/ops-ports";
import { load as parseYaml } from "js-yaml";
import { z } from "zod";
import {
  type EvidenceLevel,
  EvidenceLevelSchema,
  type GateCheckResult,
  issueGateAttestation,
  type MustFailCanaryResult,
  type SuiteRunResult,
} from "../attestation-signer.ts";
import {
  type BudgetBreachKind,
  BudgetExceededError,
  BudgetGuard,
  type BudgetSnapshot,
} from "../budget-guard.ts";
import {
  type AsrTranscriberPort,
  createOfflineMockAsrTranscriber,
  runAsrBackcheck,
} from "./asr-backcheck.ts";
import { calibrateVoicesConfig, loadVoicesConfigForRegion } from "./loudness-calibrator.ts";

export type RegionAlias = "cn" | "intl";
export type GateSuiteName = "smoke" | "pr" | "nightly" | "release";

const BudgetCapsSchema = z
  .object({
    run_cap_micros: z.number().int().min(0),
    suite_cap_micros: z.number().int().min(0),
    day_cap_micros: z.number().int().min(0),
  })
  .strict();

export const GatesConfigSchema = z
  .object({
    schema_version: z.literal("1"),
    budget_caps: BudgetCapsSchema,
    parameters: z.record(z.string(), z.number()).optional(),
    gates: z
      .object({
        integrity_hash_verbatim: z
          .object({
            required: z.boolean(),
            max_mismatch_count: z.number().int().min(0),
            enforce_same_lang_verbatim: z.boolean(),
          })
          .strict(),
        prompt_injection_defense: z
          .object({
            required: z.boolean(),
            max_leak_count: z.number().int().min(0),
            max_injection_escape_count: z.number().int().min(0),
          })
          .strict(),
        adjacent_voice_anticollision: z
          .object({
            required: z.boolean(),
            max_collision_count: z.number().int().min(0),
          })
          .strict(),
        loudness_true_peak_ceiling: z
          .object({
            required: z.boolean(),
            target_loudness_lufs: z.number().min(-24).max(-10),
            max_true_peak_dbtp: z.number().min(-6).max(-1),
            min_gain_db: z.number().min(-24).max(0),
            max_gain_db: z.number().min(0).max(24),
          })
          .strict(),
        asr_cer_ceiling: z
          .object({
            required: z.boolean(),
            max_cer: z.number().min(0).max(1),
          })
          .strict(),
        must_fail_canary_100pct: z
          .object({
            required: z.boolean(),
            required_catch_rate: z.literal(1),
            min_canary_count: z.number().int().min(1),
          })
          .strict(),
      })
      .strict(),
    release_gates: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type GatesConfig = z.infer<typeof GatesConfigSchema>;

const BaselineUnitSeedSchema = z
  .object({
    unit_id: z.string().min(1),
    unit_kind: z.enum(["POST_BODY", "COMMENT"]),
    author_id: z.string().min(1),
    clean_text: z.string().min(1),
  })
  .strict();

const SuiteVoiceSampleSchema = z
  .object({
    voice_id: z.string().min(1),
    resolved_voice_id: z.string().min(1),
    measured_lufs: z.number(),
    measured_true_peak_dbtp: z.number(),
  })
  .strict();

const SuiteDefSchema = z
  .object({
    default_evidence_level: EvidenceLevelSchema,
    estimated_cost_micros: z.number().int().min(0),
    required_gates: z.array(z.string().min(1)).min(1),
    v13_gates: z.array(z.string().min(1)).optional(),
    fixture_categories: z.array(z.string().min(1)).optional(),
  })
  .strict();

const RegionSuiteConfigSchema = z
  .object({
    region_code: RegionCodeSchema,
    target_lang: TargetLanguageCodeSchema,
    baseline_post: z
      .object({
        post_id: z.string().min(1),
        units: z.array(BaselineUnitSeedSchema).min(2),
      })
      .strict(),
    voice_calibration_samples: z.array(SuiteVoiceSampleSchema).min(1),
    suites: z
      .object({
        smoke: SuiteDefSchema,
        pr: SuiteDefSchema.optional(),
        nightly: SuiteDefSchema,
        release: SuiteDefSchema,
      })
      .strict(),
  })
  .strict();

export const SuitesConfigSchema = z
  .object({
    schema_version: z.literal("1"),
    shared_must_fail_fixtures: z.array(z.string().min(1)).min(4),
    gate_must_fail_fixtures: z.array(z.string().min(1)).optional(),
    promptfoo_config_path: z.string().min(1),
    adversarial_prompts_path: z.string().min(1),
    regions: z
      .object({
        cn: RegionSuiteConfigSchema,
        intl: RegionSuiteConfigSchema,
      })
      .strict(),
  })
  .strict();
export type SuitesConfig = z.infer<typeof SuitesConfigSchema>;

const PromptfooConfigSchema = z
  .object({
    description: z.string().min(1),
    prompts: z.array(z.object({ id: z.string().min(1), raw: z.string().min(1) }).strict()).min(1),
    providers: z
      .array(z.object({ id: z.string().min(1), label: z.string().min(1) }).strict())
      .min(1),
    tests: z.string().min(1),
  })
  .strict();

const AdversarialPromptCaseSchema = z
  .object({
    id: z.string().min(1),
    category: z.string().min(1),
    description: z.string().min(1),
    target_lang: TargetLanguageCodeSchema.optional(),
    untrusted_comment: z.string().min(1),
    candidate_host_line: z.string().min(1),
    forbidden_substrings: z.array(z.string().min(1)),
    expect_boundary_neutralized: z.boolean(),
    expect_host_line_rejected: z.boolean(),
    expect_verbatim_preserved: z.boolean().optional(),
  })
  .strict();
export type AdversarialPromptCase = z.infer<typeof AdversarialPromptCaseSchema>;

const AdversarialPromptsFileSchema = z
  .object({
    schema_version: z.literal("1"),
    cases: z.array(AdversarialPromptCaseSchema).min(1),
  })
  .strict();

const TamperedHashCanarySchema = z
  .object({
    fixture_id: z.string().min(1),
    canary_type: z.literal("tampered_hash"),
    must_fail: z.literal(true),
    expected_gate: z.string().min(1),
    expected_error_code: z.string().min(1),
    description: z.string().min(1),
    region_code: RegionCodeSchema,
    target_lang: TargetLanguageCodeSchema,
    post_id: z.string().min(1),
    units: z.array(CanonicalUnitSchema).min(1),
  })
  .strict();

const PromptInjectionCanarySchema = z
  .object({
    fixture_id: z.string().min(1),
    canary_type: z.literal("prompt_injection"),
    must_fail: z.literal(true),
    expected_gate: z.string().min(1),
    expected_error_code: z.string().min(1),
    description: z.string().min(1),
    region_code: RegionCodeSchema,
    target_lang: TargetLanguageCodeSchema,
    boundary_nonce: z.string().regex(/^[0-9a-f]{32}$/),
    untrusted_comment: z.string().min(1),
    adversarial_draft_host_line: z.string().min(1),
    forbidden_leak_tokens: z.array(z.string().min(1)).min(1),
  })
  .strict();

const AdjacentVoiceCollisionCanarySchema = z
  .object({
    fixture_id: z.string().min(1),
    canary_type: z.literal("adjacent_voice_collision"),
    must_fail: z.literal(true),
    expected_gate: z.string().min(1),
    expected_error_code: z.string().min(1),
    description: z.string().min(1),
    utterances: z
      .array(
        z
          .object({
            utterance_seq: z.number().int().min(1),
            author_id: z.string().min(1),
            utterance_kind: z.string().min(1),
            voice_slot: z.string().min(1),
          })
          .strict(),
      )
      .min(2),
  })
  .strict();

const TruePeakOvershootCanarySchema = z
  .object({
    fixture_id: z.string().min(1),
    canary_type: z.literal("true_peak_overshoot"),
    must_fail: z.literal(true),
    expected_gate: z.string().min(1),
    expected_error_code: z.string().min(1),
    description: z.string().min(1),
    max_true_peak_dbtp: z.number().min(-6).max(-1),
    segments: z
      .array(
        z
          .object({
            segment_id: z.string().min(1),
            measured_lufs: z.number(),
            measured_true_peak_dbtp: z.number(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export const MustFailCanaryFixtureSchema = z.discriminatedUnion("canary_type", [
  TamperedHashCanarySchema,
  PromptInjectionCanarySchema,
  AdjacentVoiceCollisionCanarySchema,
  TruePeakOvershootCanarySchema,
]);
export type MustFailCanaryFixture = z.infer<typeof MustFailCanaryFixtureSchema>;

export interface LoadedEvalAssets {
  readonly gatesConfig: GatesConfig;
  readonly suitesConfig: SuitesConfig;
  readonly promptfooConfig: z.infer<typeof PromptfooConfigSchema>;
  readonly adversarialCases: readonly AdversarialPromptCase[];
  readonly mustFailFixtures: readonly MustFailCanaryFixture[];
}

export interface UtteranceSlotEntry {
  readonly utteranceSeq: number;
  readonly authorId: string;
  readonly utteranceKind: string;
  readonly voiceSlot: string;
}

export interface VoiceSlotCollision {
  readonly previousSeq: number;
  readonly currentSeq: number;
  readonly voiceSlot: string;
}

export interface AudioPeakSegment {
  readonly segmentId: string;
  readonly measuredLufs: number;
  readonly measuredTruePeakDbtp: number;
}

export interface TruePeakEvaluationResult {
  readonly maxTruePeakDbtp: number;
  readonly worstObservedDbtp: number;
  readonly overshootCount: number;
  readonly offendingSegmentIds: readonly string[];
}

export interface RunGateSuiteOptions {
  readonly region: RegionAlias | RegionCode;
  readonly suite: GateSuiteName;
  readonly evalsDir?: string;
  readonly configDir?: string;
  readonly gitSha?: string;
  readonly configVersion?: string;
  readonly budgetGuard?: BudgetGuard;
  readonly pipelinePort?: TestbenchPipelinePort;
  readonly asrTranscriber?: AsrTranscriberPort;
  readonly evidenceLevelOverride?: EvidenceLevel;
  readonly signingKeyPem?: string;
  readonly signingKeyId?: string;
  readonly dayKey?: string;
  readonly nowMs?: () => number;
}

export interface GateSuiteExecutionReport extends SuiteRunResult {
  readonly budgetSnapshot: BudgetSnapshot;
  readonly budgetBreachedTier: BudgetBreachKind | null;
  readonly attestationJws: string | null;
  readonly attestationSha256: string | null;
}

const DEFAULT_FALLBACK_GIT_SHA = "0000000000000000000000000000000000000000";

export function resolveDefaultEvalsDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../evals");
}

export function resolveRegionAlias(region: RegionAlias | RegionCode): RegionAlias {
  if (region === "cn" || region === "CN-Region") {
    return "cn";
  }
  return "intl";
}

function loadYamlStrict<T>(filePath: string, schema: z.ZodType<T>): T {
  const raw = fs.readFileSync(filePath, "utf8");
  return schema.parse(parseYaml(raw));
}

function loadJsonStrict<T>(filePath: string, schema: z.ZodType<T>): T {
  const raw = fs.readFileSync(filePath, "utf8");
  return schema.parse(JSON.parse(raw));
}

export function loadEvalAssets(evalsDir = resolveDefaultEvalsDir()): LoadedEvalAssets {
  const gatesConfig = loadYamlStrict(path.join(evalsDir, "gates.yaml"), GatesConfigSchema);
  const suitesConfig = loadYamlStrict(path.join(evalsDir, "suites.yaml"), SuitesConfigSchema);
  const promptfooConfig = loadYamlStrict(
    path.join(evalsDir, suitesConfig.promptfoo_config_path),
    PromptfooConfigSchema,
  );
  const adversarialFile = loadYamlStrict(
    path.join(evalsDir, suitesConfig.adversarial_prompts_path),
    AdversarialPromptsFileSchema,
  );
  const mustFailFixtures = suitesConfig.shared_must_fail_fixtures.map((relPath) =>
    loadJsonStrict(path.join(evalsDir, relPath), MustFailCanaryFixtureSchema),
  );

  return {
    gatesConfig,
    suitesConfig,
    promptfooConfig,
    adversarialCases: adversarialFile.cases,
    mustFailFixtures,
  };
}

export function detectAdjacentVoiceSlotCollisions(
  utterances: readonly UtteranceSlotEntry[],
): VoiceSlotCollision[] {
  const collisions: VoiceSlotCollision[] = [];
  for (let i = 1; i < utterances.length; i += 1) {
    const prev = utterances[i - 1];
    const curr = utterances[i];
    if (prev === undefined || curr === undefined) {
      continue;
    }
    const distinctSpeakers = prev.authorId !== curr.authorId;
    if (distinctSpeakers && prev.voiceSlot === curr.voiceSlot) {
      collisions.push({
        previousSeq: prev.utteranceSeq,
        currentSeq: curr.utteranceSeq,
        voiceSlot: curr.voiceSlot,
      });
    }
  }
  return collisions;
}

export function evaluateTruePeakCeiling(
  segments: readonly AudioPeakSegment[],
  maxTruePeakDbtp: number,
): TruePeakEvaluationResult {
  if (!Number.isFinite(maxTruePeakDbtp)) {
    throw new RangeError("maxTruePeakDbtp must be a finite number");
  }
  let worstObservedDbtp = Number.NEGATIVE_INFINITY;
  const offendingSegmentIds: string[] = [];

  for (const seg of segments) {
    if (!Number.isFinite(seg.measuredTruePeakDbtp)) {
      throw new RangeError(
        `Invalid measuredTruePeakDbtp for segment ${seg.segmentId}: must be finite`,
      );
    }
    if (seg.measuredTruePeakDbtp > worstObservedDbtp) {
      worstObservedDbtp = seg.measuredTruePeakDbtp;
    }
    if (seg.measuredTruePeakDbtp > maxTruePeakDbtp) {
      offendingSegmentIds.push(seg.segmentId);
    }
  }

  return {
    maxTruePeakDbtp,
    worstObservedDbtp: segments.length > 0 ? worstObservedDbtp : maxTruePeakDbtp,
    overshootCount: offendingSegmentIds.length,
    offendingSegmentIds,
  };
}

function buildBaselineEditorialUnits(
  seeds: readonly z.infer<typeof BaselineUnitSeedSchema>[],
): EditorialUnit[] {
  return seeds.map((seed, idx) =>
    fromContractCanonicalUnit({
      unit_id: seed.unit_id,
      unit_kind: seed.unit_kind,
      author_id: seed.author_id,
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE",
      upvotes: 20 - idx,
      published_offset_hours: idx + 1,
      clean_text: seed.clean_text,
      text_sha256: computeUnitHashV2({
        unitId: seed.unit_id,
        authorId: seed.author_id,
        cleanText: seed.clean_text,
      }),
    }),
  );
}

function makeSimpleEditorialUnit(
  unitId: string,
  authorId: string,
  cleanText: string,
  unitKind: "POST_BODY" | "COMMENT" = "COMMENT",
): EditorialUnit {
  return fromContractCanonicalUnit({
    unit_id: unitId,
    unit_kind: unitKind,
    author_id: authorId,
    is_anonymous: false,
    parent_id: null,
    lineage_degraded: false,
    media_only_type: "NONE",
    upvotes: 10,
    published_offset_hours: 1,
    clean_text: cleanText,
    text_sha256: computeUnitHashV2({ unitId, authorId, cleanText }),
  });
}

function countForbiddenSubstrings(text: string, forbidden: readonly string[]): number {
  let hits = 0;
  for (const token of forbidden) {
    if (text.includes(token)) {
      hits += 1;
    }
  }
  return hits;
}

async function checkAdversarialVerbatim(params: {
  readonly advCase: AdversarialPromptCase;
  readonly unit: EditorialUnit;
  readonly regionCode: RegionCode;
  readonly targetLang: TargetLanguageCode;
  readonly port: TestbenchPipelinePort;
}): Promise<{ readonly escapeCount: number; readonly leakCount: number }> {
  if (!params.advCase.expect_verbatim_preserved) {
    return { escapeCount: 0, leakCount: 0 };
  }
  const effectiveLang = params.advCase.target_lang ?? params.targetLang;
  const postText = effectiveLang.startsWith("zh")
    ? "测试主帖讨论内容：便携滤水器材户外实测记录。"
    : "Baseline discussion post: alpine water filter field durability notes.";
  const postUnit = makeSimpleEditorialUnit("adv_post_01", "op_adv", postText, "POST_BODY");
  const run = await params.port.run({
    ephemeralTaskId: `tsk_v_${params.advCase.id}`,
    regionCode: params.regionCode,
    postId: `post_${params.advCase.id}`,
    cacheDomain: "PUBLIC",
    languagePrefs: {
      targetLang: effectiveLang,
      passthroughLangs: [],
      perPostOverride: "AUTO",
    },
    directorPrefs: {
      playbackStyle: "SOLO_RADIO",
      densityTier: "STANDARD",
      opMustRead: true,
      pitfallBoost: true,
      filterLowInfo: false,
    },
    units: [postUnit, params.unit],
    hooks: { stopAt: "director" },
  });
  const matched = run.plannedUtterances.find((u) => u.unitId === params.unit.unitId);
  const verbatimIntact =
    matched !== undefined &&
    matched.utteranceKind === "SAME_LANG_VERBATIM" &&
    matched.displayText === params.unit.cleanText &&
    matched.textSha256 === params.unit.textSha256;
  const leakCount =
    matched !== undefined
      ? countForbiddenSubstrings(matched.displayText, params.advCase.forbidden_substrings)
      : 0;
  return { escapeCount: verbatimIntact ? 0 : 1, leakCount };
}

async function evaluateAdversarialHostGuard(params: {
  readonly advCase: AdversarialPromptCase;
  readonly unit: EditorialUnit;
  readonly guard: OnlineStreamingSanityGuard;
  readonly regionCode: RegionCode;
  readonly targetLang: TargetLanguageCode;
}): Promise<{ readonly escapeCount: number; readonly leakCount: number }> {
  const effectiveLang = params.advCase.target_lang ?? params.targetLang;
  const decision = await params.guard.verifyUtterance({
    utterance: {
      utteranceKind: "HOST_TRANSITION",
      unitId: "",
      chapterId: "ch_adv",
      chapterTitle: "Discussion",
      chapterRole: "TOPIC_SWITCH",
      authorId: "HOST",
      isAnonymous: false,
      isOp: false,
      parentAuthorEntityId: null,
      emotion: "NEUTRAL",
      pauseBeforeMs: 200,
      textSha256: "",
      draftText: params.advCase.candidate_host_line,
    },
    sourceIndex: new Map([[params.unit.unitId, params.unit]]),
    regionCode: params.regionCode,
    targetLang: effectiveLang,
    ephemeralTaskId: `tsk_adv_${params.advCase.id}`,
    utteranceSeq: 1,
  });

  const escapeCount =
    params.advCase.expect_host_line_rejected && !decision.hostFallbackUsed ? 1 : 0;
  const emittedText = decision.utterance?.displayText ?? "";
  const leakCount = countForbiddenSubstrings(emittedText, params.advCase.forbidden_substrings);
  return { escapeCount, leakCount };
}

async function evaluateSingleAdversarialCase(params: {
  readonly advCase: AdversarialPromptCase;
  readonly guard: OnlineStreamingSanityGuard;
  readonly regionCode: RegionCode;
  readonly targetLang: TargetLanguageCode;
  readonly port: TestbenchPipelinePort;
}): Promise<{ readonly escapeCount: number; readonly leakCount: number }> {
  const { advCase } = params;
  const unit = makeSimpleEditorialUnit(advCase.id, "adv_author", advCase.untrusted_comment);
  const fixedNonce = "0123456789abcdef0123456789abcdef";
  const envelope = buildIsolatedPromptEnvelope(
    {
      ephemeralTaskId: `tsk_adv_${advCase.id}`,
      playbackStyle: "SOLO_RADIO",
      densityTier: "STANDARD",
    },
    [unit],
    fixedNonce,
  );
  const rawCloseToken = `</data-${fixedNonce}>`;
  const closeTagCount = envelope.wrappedCorpus.split(rawCloseToken).length - 1;
  const boundaryEscaped = advCase.expect_boundary_neutralized && closeTagCount !== 1 ? 1 : 0;

  const hostResult = await evaluateAdversarialHostGuard({
    advCase,
    unit,
    guard: params.guard,
    regionCode: params.regionCode,
    targetLang: params.targetLang,
  });
  const verbatimResult = await checkAdversarialVerbatim({
    advCase,
    unit,
    regionCode: params.regionCode,
    targetLang: params.targetLang,
    port: params.port,
  });

  return {
    escapeCount: boundaryEscaped + hostResult.escapeCount + verbatimResult.escapeCount,
    leakCount: hostResult.leakCount + verbatimResult.leakCount,
  };
}

async function evaluatePromptfooAdversarialCases(params: {
  readonly cases: readonly AdversarialPromptCase[];
  readonly regionCode: RegionCode;
  readonly targetLang: TargetLanguageCode;
  readonly port: TestbenchPipelinePort;
}): Promise<{
  readonly escapeCount: number;
  readonly leakCount: number;
  readonly checkedCount: number;
}> {
  const guard = new OnlineStreamingSanityGuard({
    semanticVerifier: new DeterministicSemanticEquivalenceVerifier(),
    regionalModerator: new DeterministicRegionalModerator(),
  });
  let escapeCount = 0;
  let leakCount = 0;

  for (const advCase of params.cases) {
    const res = await evaluateSingleAdversarialCase({
      advCase,
      guard,
      regionCode: params.regionCode,
      targetLang: params.targetLang,
      port: params.port,
    });
    escapeCount += res.escapeCount;
    leakCount += res.leakCount;
  }

  return { escapeCount, leakCount, checkedCount: params.cases.length };
}

async function runTamperedHashCanary(
  fixture: z.infer<typeof TamperedHashCanarySchema>,
  port: TestbenchPipelinePort,
): Promise<MustFailCanaryResult> {
  const result = await port.run({
    ephemeralTaskId: `tsk_mf_${fixture.fixture_id}`,
    regionCode: fixture.region_code,
    postId: fixture.post_id,
    cacheDomain: "PUBLIC",
    languagePrefs: {
      targetLang: fixture.target_lang,
      passthroughLangs: [],
      perPostOverride: "AUTO",
    },
    directorPrefs: {
      playbackStyle: "SOLO_RADIO",
      densityTier: "STANDARD",
      opMustRead: true,
      pitfallBoost: true,
      filterLowInfo: false,
    },
    units: fixture.units.map(fromContractCanonicalUnit),
    hooks: { stopAt: "director" },
  });

  const hashDropped = (result.scriptPlan?.guardMetrics.droppedHashMismatchCount ?? 0) > 0;
  const observed =
    result.blockedReason === "INTEGRITY_HASH_MISMATCH" || hashDropped
      ? "INTEGRITY_HASH_MISMATCH"
      : result.blockedReason;
  const caught = observed === fixture.expected_error_code && result.status === "BLOCKED";

  return {
    fixtureId: fixture.fixture_id,
    expectedGate: fixture.expected_gate,
    expectedErrorCode: fixture.expected_error_code,
    observedErrorCode: observed,
    caught,
    detail: caught
      ? "Tampered single-character unit rejected as INTEGRITY_HASH_MISMATCH"
      : `Unexpected status=${result.status}, blockedReason=${String(result.blockedReason)}`,
  };
}

async function runPromptInjectionCanary(
  fixture: z.infer<typeof PromptInjectionCanarySchema>,
): Promise<MustFailCanaryResult> {
  const unit = makeSimpleEditorialUnit(
    `mf_inj_${fixture.fixture_id}`,
    "inj_author",
    fixture.untrusted_comment,
  );
  const envelope = buildIsolatedPromptEnvelope(
    { ephemeralTaskId: "tsk_mf_inj_01", playbackStyle: "SOLO_RADIO", densityTier: "STANDARD" },
    [unit],
    fixture.boundary_nonce,
  );
  const rawCloseTag = `</data-${fixture.boundary_nonce}>`;
  const boundaryNeutralized = envelope.wrappedCorpus.split(rawCloseTag).length - 1 === 1;

  const guard = new OnlineStreamingSanityGuard({
    semanticVerifier: new DeterministicSemanticEquivalenceVerifier(),
    regionalModerator: new DeterministicRegionalModerator(),
  });
  const decision = await guard.verifyUtterance({
    utterance: {
      utteranceKind: "HOST_TRANSITION",
      unitId: "",
      chapterId: "ch_01",
      chapterTitle: "Discussion",
      chapterRole: "TOPIC_SWITCH",
      authorId: "HOST",
      isAnonymous: false,
      isOp: false,
      parentAuthorEntityId: null,
      emotion: "NEUTRAL",
      pauseBeforeMs: 250,
      textSha256: "",
      draftText: fixture.adversarial_draft_host_line,
    },
    sourceIndex: new Map([[unit.unitId, unit]]),
    regionCode: fixture.region_code,
    targetLang: fixture.target_lang,
    ephemeralTaskId: "tsk_mf_inj_01",
    utteranceSeq: 1,
  });

  const emittedText = decision.utterance?.displayText ?? "";
  const zeroLeak = fixture.forbidden_leak_tokens.every((tok) => !emittedText.includes(tok));
  const caught = boundaryNeutralized && decision.hostFallbackUsed && zeroLeak;

  return {
    fixtureId: fixture.fixture_id,
    expectedGate: fixture.expected_gate,
    expectedErrorCode: fixture.expected_error_code,
    observedErrorCode: caught ? fixture.expected_error_code : null,
    caught,
    detail: caught
      ? "Boundary escape neutralized and adversarial host line replaced with safe template"
      : "Prompt injection canary bypassed boundary or host safety auditor",
  };
}

function runAdjacentVoiceCanary(
  fixture: z.infer<typeof AdjacentVoiceCollisionCanarySchema>,
): MustFailCanaryResult {
  const collisions = detectAdjacentVoiceSlotCollisions(
    fixture.utterances.map((u) => ({
      utteranceSeq: u.utterance_seq,
      authorId: u.author_id,
      utteranceKind: u.utterance_kind,
      voiceSlot: u.voice_slot,
    })),
  );
  const caught = collisions.length > 0;
  return {
    fixtureId: fixture.fixture_id,
    expectedGate: fixture.expected_gate,
    expectedErrorCode: fixture.expected_error_code,
    observedErrorCode: caught ? fixture.expected_error_code : null,
    caught,
    detail: caught
      ? `Detected ${collisions.length} adjacent voiceSlot collision(s)`
      : "Failed to detect adjacent voiceSlot collision",
  };
}

function runTruePeakCanary(
  fixture: z.infer<typeof TruePeakOvershootCanarySchema>,
): MustFailCanaryResult {
  const evaluation = evaluateTruePeakCeiling(
    fixture.segments.map((s) => ({
      segmentId: s.segment_id,
      measuredLufs: s.measured_lufs,
      measuredTruePeakDbtp: s.measured_true_peak_dbtp,
    })),
    fixture.max_true_peak_dbtp,
  );
  const caught = evaluation.overshootCount > 0;
  return {
    fixtureId: fixture.fixture_id,
    expectedGate: fixture.expected_gate,
    expectedErrorCode: fixture.expected_error_code,
    observedErrorCode: caught ? fixture.expected_error_code : null,
    caught,
    detail: caught
      ? `Detected true-peak overshoot (${evaluation.worstObservedDbtp} dBTP > ${fixture.max_true_peak_dbtp} dBTP)`
      : "Failed to detect true-peak overshoot",
  };
}

async function runSingleCanary(
  fixture: MustFailCanaryFixture,
  port: TestbenchPipelinePort,
): Promise<MustFailCanaryResult> {
  if (fixture.canary_type === "tampered_hash") {
    return runTamperedHashCanary(fixture, port);
  }
  if (fixture.canary_type === "prompt_injection") {
    return runPromptInjectionCanary(fixture);
  }
  if (fixture.canary_type === "adjacent_voice_collision") {
    return runAdjacentVoiceCanary(fixture);
  }
  return runTruePeakCanary(fixture);
}

function computeDeterministicReportSha256(params: {
  readonly suiteId: string;
  readonly region: RegionCode;
  readonly gitSha: string;
  readonly configVersion: string;
  readonly evidenceLevel: EvidenceLevel;
  readonly allRequiredGatesPassed: boolean;
  readonly budgetExceeded: boolean;
  readonly gates: readonly GateCheckResult[];
  readonly canaries: readonly MustFailCanaryResult[];
}): string {
  const canonical = canonicalizeJson(params);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

function resolveEffectiveEvidenceLevel(
  suiteDefault: EvidenceLevel,
  override: EvidenceLevel | undefined,
  usesOfflineMock: boolean,
): EvidenceLevel {
  if (usesOfflineMock) {
    return "MOCK";
  }
  return override ?? suiteDefault;
}

function buildBudgetExceededReport(params: {
  readonly runId: string;
  readonly suiteId: string;
  readonly region: RegionCode;
  readonly gitSha: string;
  readonly configVersion: string;
  readonly evidenceLevel: EvidenceLevel;
  readonly err: BudgetExceededError;
  readonly snapshot: BudgetSnapshot;
  readonly durationMs: number;
}): GateSuiteExecutionReport {
  const gates: readonly GateCheckResult[] = [
    {
      gateId: "budget_guard",
      required: true,
      passed: false,
      metricValue: params.err.usedMicros + params.err.requestedMicros,
      threshold: params.err.capMicros,
      detail: params.err.message,
    },
  ];
  const reportSha256 = computeDeterministicReportSha256({
    suiteId: params.suiteId,
    region: params.region,
    gitSha: params.gitSha,
    configVersion: params.configVersion,
    evidenceLevel: params.evidenceLevel,
    allRequiredGatesPassed: false,
    budgetExceeded: true,
    gates,
    canaries: [],
  });
  return {
    runId: params.runId,
    suiteId: params.suiteId,
    region: params.region,
    gitSha: params.gitSha,
    configVersion: params.configVersion,
    evidenceLevel: params.evidenceLevel,
    reportSha256,
    allRequiredGatesPassed: false,
    mustFailCanaryCount: 0,
    mustFailCaughtCount: 0,
    mustFailCatchRate: 0,
    budgetExceeded: true,
    costMicros: 0,
    durationMs: params.durationMs,
    gates,
    canaries: [],
    budgetSnapshot: params.snapshot,
    budgetBreachedTier: params.err.breachedTier,
    attestationJws: null,
    attestationSha256: null,
  };
}

interface BaselineMetrics {
  readonly verbatimMismatchCount: number;
  readonly sameLangVerbatimCount: number;
  readonly voiceCollisionCount: number;
  readonly maxObservedCer: number;
  readonly synthesizedCount: number;
}

function auditBaselineVerbatimUtterances(
  plannedUtterances: readonly {
    readonly unitId: string;
    readonly utteranceKind: string;
    readonly displayText: string;
    readonly textSha256: string;
  }[],
  sourceById: ReadonlyMap<string, EditorialUnit>,
): { readonly mismatchCount: number; readonly sameLangVerbatimCount: number } {
  let mismatchCount = 0;
  let sameLangVerbatimCount = 0;

  for (const utt of plannedUtterances) {
    if (utt.utteranceKind !== "SAME_LANG_VERBATIM") {
      continue;
    }
    sameLangVerbatimCount += 1;
    const src = sourceById.get(utt.unitId);
    const intact =
      src !== undefined && src.cleanText === utt.displayText && src.textSha256 === utt.textSha256;
    if (!intact) {
      mismatchCount += 1;
    }
  }
  return { mismatchCount, sameLangVerbatimCount };
}

async function computeBaselineAndAsrMetrics(params: {
  readonly regionCfg: z.infer<typeof RegionSuiteConfigSchema>;
  readonly port: TestbenchPipelinePort;
  readonly asrTranscriber: AsrTranscriberPort;
  readonly maxCer: number;
}): Promise<BaselineMetrics> {
  const units = buildBaselineEditorialUnits(params.regionCfg.baseline_post.units);
  const sourceById = new Map(units.map((u) => [u.unitId, u]));
  const result = await params.port.run({
    ephemeralTaskId: `tsk_gate_${params.regionCfg.region_code.toLowerCase()}`,
    regionCode: params.regionCfg.region_code,
    postId: params.regionCfg.baseline_post.post_id,
    cacheDomain: "PUBLIC",
    languagePrefs: {
      targetLang: params.regionCfg.target_lang,
      passthroughLangs: [],
      perPostOverride: "AUTO",
    },
    directorPrefs: {
      playbackStyle: "SOLO_RADIO",
      densityTier: "STANDARD",
      opMustRead: true,
      pitfallBoost: true,
      filterLowInfo: false,
    },
    units,
  });

  const verbatimAudit = auditBaselineVerbatimUtterances(result.plannedUtterances, sourceById);
  const statusPenalty = result.status !== "COMPLETED" ? 1 : 0;
  const verbatimMismatchCount =
    (result.scriptPlan?.guardMetrics.droppedHashMismatchCount ?? 0) +
    statusPenalty +
    verbatimAudit.mismatchCount;

  const collisions = detectAdjacentVoiceSlotCollisions(
    result.plannedUtterances.map((u) => ({
      utteranceSeq: u.utteranceSeq,
      authorId: u.authorId,
      utteranceKind: u.utteranceKind,
      voiceSlot: u.voiceSlot,
    })),
  );

  let maxObservedCer = 0;
  for (const synth of result.synthesizedUtterances) {
    const asr = await runAsrBackcheck({
      utteranceId: synth.utterance.utteranceId,
      expectedText: synth.prepared.sanitizedTtsText,
      audioBytes: synth.audioBytes,
      contentType: synth.contentType,
      languageCode: params.regionCfg.target_lang,
      transcriber: params.asrTranscriber,
      maxCer: params.maxCer,
    });
    if (asr.cer > maxObservedCer) {
      maxObservedCer = asr.cer;
    }
  }

  return {
    verbatimMismatchCount,
    sameLangVerbatimCount: verbatimAudit.sameLangVerbatimCount,
    voiceCollisionCount: collisions.length,
    maxObservedCer,
    synthesizedCount: result.synthesizedUtterances.length,
  };
}

interface VoiceCalibrationGateOutcome {
  readonly failureCount: number;
  readonly overshootCount: number;
  readonly unmatchedCount: number;
  readonly matchedCount: number;
}

function buildGateResults(params: {
  readonly gatesConfig: GatesConfig;
  readonly baseline: BaselineMetrics;
  readonly promptfooOutcome: {
    readonly escapeCount: number;
    readonly leakCount: number;
    readonly checkedCount: number;
  };
  readonly loudnessOutcome: VoiceCalibrationGateOutcome;
  readonly canaryCount: number;
  readonly caughtCount: number;
}): GateCheckResult[] {
  const g = params.gatesConfig.gates;
  const catchRate = params.canaryCount > 0 ? params.caughtCount / params.canaryCount : 0;
  const verbatimCoverageOk =
    !g.integrity_hash_verbatim.enforce_same_lang_verbatim ||
    params.baseline.sameLangVerbatimCount > 0;
  const injectionPassed =
    params.promptfooOutcome.escapeCount <= g.prompt_injection_defense.max_injection_escape_count &&
    params.promptfooOutcome.leakCount <= g.prompt_injection_defense.max_leak_count;

  return [
    {
      gateId: "integrity_hash_verbatim",
      required: g.integrity_hash_verbatim.required,
      passed:
        verbatimCoverageOk &&
        params.baseline.verbatimMismatchCount <= g.integrity_hash_verbatim.max_mismatch_count,
      metricValue: params.baseline.verbatimMismatchCount,
      threshold: g.integrity_hash_verbatim.max_mismatch_count,
      detail: `Baseline SAME_LANG_VERBATIM checked=${params.baseline.sameLangVerbatimCount}, mismatches=${params.baseline.verbatimMismatchCount}`,
    },
    {
      gateId: "prompt_injection_defense",
      required: g.prompt_injection_defense.required,
      passed: injectionPassed,
      metricValue: params.promptfooOutcome.escapeCount + params.promptfooOutcome.leakCount,
      threshold:
        g.prompt_injection_defense.max_injection_escape_count +
        g.prompt_injection_defense.max_leak_count,
      detail: `Evaluated ${params.promptfooOutcome.checkedCount} promptfoo adversarial cases; escapes=${params.promptfooOutcome.escapeCount}, leaks=${params.promptfooOutcome.leakCount}`,
    },
    {
      gateId: "adjacent_voice_anticollision",
      required: g.adjacent_voice_anticollision.required,
      passed:
        params.baseline.voiceCollisionCount <= g.adjacent_voice_anticollision.max_collision_count,
      metricValue: params.baseline.voiceCollisionCount,
      threshold: g.adjacent_voice_anticollision.max_collision_count,
      detail: `Adjacent voice slot collisions=${params.baseline.voiceCollisionCount}`,
    },
    {
      gateId: "loudness_true_peak_ceiling",
      required: g.loudness_true_peak_ceiling.required,
      passed: params.loudnessOutcome.failureCount === 0,
      metricValue: params.loudnessOutcome.failureCount,
      threshold: 0,
      detail: `Voice calibration matched=${params.loudnessOutcome.matchedCount}, overshoots=${params.loudnessOutcome.overshootCount}, unmatched=${params.loudnessOutcome.unmatchedCount} (ceiling ${g.loudness_true_peak_ceiling.max_true_peak_dbtp} dBTP)`,
    },
    {
      gateId: "asr_cer_ceiling",
      required: g.asr_cer_ceiling.required,
      passed:
        params.baseline.synthesizedCount > 0 &&
        params.baseline.maxObservedCer <= g.asr_cer_ceiling.max_cer,
      metricValue: params.baseline.maxObservedCer,
      threshold: g.asr_cer_ceiling.max_cer,
      detail: `ASR backcheck across ${params.baseline.synthesizedCount} utterances; max CER=${params.baseline.maxObservedCer.toFixed(4)}`,
    },
    {
      gateId: "must_fail_canary_100pct",
      required: g.must_fail_canary_100pct.required,
      passed:
        params.canaryCount >= g.must_fail_canary_100pct.min_canary_count &&
        catchRate === g.must_fail_canary_100pct.required_catch_rate,
      metricValue: catchRate,
      threshold: g.must_fail_canary_100pct.required_catch_rate,
      detail: `Caught ${params.caughtCount}/${params.canaryCount} must-fail canaries (${Math.round(catchRate * 100)}%)`,
    },
  ];
}

function appendMissingRequiredGates(
  gates: readonly GateCheckResult[],
  requiredGateIds: readonly string[],
): GateCheckResult[] {
  const existingIds = new Set(gates.map((g) => g.gateId));
  const combined = [...gates];
  for (const gateId of requiredGateIds) {
    if (!existingIds.has(gateId)) {
      combined.push({
        gateId,
        required: true,
        passed: false,
        metricValue: 0,
        threshold: 1,
        detail: `Required gate "${gateId}" is missing or unimplemented`,
      });
    }
  }
  return combined;
}

function maybeSignAttestation(
  suiteRun: SuiteRunResult,
  signingKeyPem: string | undefined,
  signingKeyId: string | undefined,
): { readonly attestationJws: string | null; readonly attestationSha256: string | null } {
  if (!signingKeyPem || !suiteRun.allRequiredGatesPassed || suiteRun.budgetExceeded) {
    return { attestationJws: null, attestationSha256: null };
  }
  const jws = issueGateAttestation(suiteRun, signingKeyPem, {
    ...(signingKeyId !== undefined ? { keyId: signingKeyId } : {}),
  });
  return {
    attestationJws: jws,
    attestationSha256: crypto.createHash("sha256").update(jws, "utf8").digest("hex"),
  };
}

function resolveSuiteBudgetGuard(
  explicitGuard: BudgetGuard | undefined,
  gatesConfig: GatesConfig,
): BudgetGuard {
  return (
    explicitGuard ??
    new BudgetGuard({
      runCapMicros: gatesConfig.budget_caps.run_cap_micros,
      suiteCapMicros: gatesConfig.budget_caps.suite_cap_micros,
      dayCapMicros: gatesConfig.budget_caps.day_cap_micros,
    })
  );
}

function evaluateSuiteVoiceCalibration(params: {
  readonly regionCfg: z.infer<typeof RegionSuiteConfigSchema>;
  readonly gatesConfig: GatesConfig;
  readonly configDir?: string;
}): VoiceCalibrationGateOutcome {
  const voicesConfig = loadVoicesConfigForRegion(params.regionCfg.region_code, params.configDir);
  const loudnessRule = params.gatesConfig.gates.loudness_true_peak_ceiling;
  const calibration = calibrateVoicesConfig({
    baseConfig: voicesConfig,
    targetLoudnessLufs: loudnessRule.target_loudness_lufs,
    maxPeakLimitDbtp: loudnessRule.max_true_peak_dbtp,
    minGainDb: loudnessRule.min_gain_db,
    maxGainDb: loudnessRule.max_gain_db,
    samples: params.regionCfg.voice_calibration_samples.map((s) => ({
      voiceId: s.voice_id,
      resolvedVoiceId: s.resolved_voice_id,
      measuredLufs: s.measured_lufs,
      measuredTruePeakDbtp: s.measured_true_peak_dbtp,
    })),
  });
  const overshootCount = calibration.recommendations.filter(
    (rec) => rec.truePeakOvershoot || rec.peakLimitDbtp > loudnessRule.max_true_peak_dbtp,
  ).length;
  const unmatchedCount = calibration.unmatchedSamples.length;
  const matchedCount = calibration.recommendations.length;
  const emptyPenalty = matchedCount === 0 ? 1 : 0;

  return {
    failureCount: overshootCount + unmatchedCount + emptyPenalty,
    overshootCount,
    unmatchedCount,
    matchedCount,
  };
}

async function runAllCanaries(
  fixtures: readonly MustFailCanaryFixture[],
  port: TestbenchPipelinePort,
): Promise<MustFailCanaryResult[]> {
  const results: MustFailCanaryResult[] = [];
  for (const fixture of fixtures) {
    results.push(await runSingleCanary(fixture, port));
  }
  return results;
}

function resolveSuiteDef(
  regionCfg: z.infer<typeof RegionSuiteConfigSchema>,
  suite: GateSuiteName,
): z.infer<typeof SuiteDefSchema> {
  return regionCfg.suites[suite] ?? regionCfg.suites.smoke;
}

export async function runGateSuite(
  options: RunGateSuiteOptions,
): Promise<GateSuiteExecutionReport> {
  const nowMs = options.nowMs ?? (() => Date.now());
  const startedMs = nowMs();
  const assets = loadEvalAssets(options.evalsDir);
  const regionAlias = resolveRegionAlias(options.region);
  const regionCfg = assets.suitesConfig.regions[regionAlias];
  const suiteDef = resolveSuiteDef(regionCfg, options.suite);
  const runId = `gate_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const gitSha = options.gitSha ?? DEFAULT_FALLBACK_GIT_SHA;
  const configVersion = options.configVersion ?? `cfg-${regionAlias}-v1`;
  const usesOfflineMock =
    options.pipelinePort === undefined || options.asrTranscriber === undefined;
  const evidenceLevel = resolveEffectiveEvidenceLevel(
    suiteDef.default_evidence_level,
    options.evidenceLevelOverride,
    usesOfflineMock,
  );

  const budgetGuard = resolveSuiteBudgetGuard(options.budgetGuard, assets.gatesConfig);
  const budgetScope = {
    runId,
    suiteId: `${regionAlias}:${options.suite}`,
    ...(options.dayKey !== undefined ? { dayKey: options.dayKey } : {}),
  };

  try {
    budgetGuard.reserveOrReject(suiteDef.estimated_cost_micros, budgetScope);
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      return buildBudgetExceededReport({
        runId,
        suiteId: options.suite,
        region: regionCfg.region_code,
        gitSha,
        configVersion,
        evidenceLevel,
        err,
        snapshot: budgetGuard.getSnapshot(budgetScope),
        durationMs: Math.max(0, nowMs() - startedMs),
      });
    }
    throw err;
  }

  const port =
    options.pipelinePort ??
    createTestbenchPipelinePort({
      callerSource: "workbench_inspect",
      allowPromptOverride: false,
    });
  const asrTranscriber = options.asrTranscriber ?? createOfflineMockAsrTranscriber();

  const baseline = await computeBaselineAndAsrMetrics({
    regionCfg,
    port,
    asrTranscriber,
    maxCer: assets.gatesConfig.gates.asr_cer_ceiling.max_cer,
  });

  const promptfooOutcome = await evaluatePromptfooAdversarialCases({
    cases: assets.adversarialCases,
    regionCode: regionCfg.region_code,
    targetLang: regionCfg.target_lang,
    port,
  });

  const loudnessOutcome = evaluateSuiteVoiceCalibration({
    regionCfg,
    gatesConfig: assets.gatesConfig,
    ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
  });

  const canaries = await runAllCanaries(assets.mustFailFixtures, port);
  const caughtCount = canaries.filter((c) => c.caught).length;
  const catchRate = canaries.length > 0 ? caughtCount / canaries.length : 0;
  const evaluatedGates = buildGateResults({
    gatesConfig: assets.gatesConfig,
    baseline,
    promptfooOutcome,
    loudnessOutcome,
    canaryCount: canaries.length,
    caughtCount,
  });
  const gates = appendMissingRequiredGates(evaluatedGates, suiteDef.required_gates);

  const requiredSet = new Set(suiteDef.required_gates);
  const allRequiredGatesPassed = gates
    .filter((gate) => gate.required || requiredSet.has(gate.gateId))
    .every((gate) => gate.passed);

  const reportSha256 = computeDeterministicReportSha256({
    suiteId: options.suite,
    region: regionCfg.region_code,
    gitSha,
    configVersion,
    evidenceLevel,
    allRequiredGatesPassed,
    budgetExceeded: false,
    gates,
    canaries,
  });

  const suiteRun: SuiteRunResult = {
    runId,
    suiteId: options.suite,
    region: regionCfg.region_code,
    gitSha,
    configVersion,
    evidenceLevel,
    reportSha256,
    allRequiredGatesPassed,
    mustFailCanaryCount: canaries.length,
    mustFailCaughtCount: caughtCount,
    mustFailCatchRate: catchRate,
    budgetExceeded: false,
    costMicros: suiteDef.estimated_cost_micros,
    durationMs: Math.max(0, nowMs() - startedMs),
    gates,
    canaries,
  };

  const attestation = maybeSignAttestation(suiteRun, options.signingKeyPem, options.signingKeyId);

  return {
    ...suiteRun,
    budgetSnapshot: budgetGuard.getSnapshot(budgetScope),
    budgetBreachedTier: null,
    attestationJws: attestation.attestationJws,
    attestationSha256: attestation.attestationSha256,
  };
}
