import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CallerSourceSchema,
  type CanonicalUnit,
  DensityTierSchema,
  EmotionTagSchema,
  MediaOnlyTypeSchema,
  type OverrideRejectedReason,
  PerPostOverrideSchema,
  PlaybackStyleSchema,
  RegionCodeSchema,
  Sha256HexSchema,
  UnitKindSchema,
  type UtteranceKind,
} from "@pcr/contracts";
import { z } from "zod";

export type {
  CallerSource,
  DensityTier,
  EmotionTag,
  MediaOnlyType,
  OverrideRejectedReason,
  PerPostOverride,
  PlaybackStyle,
  RegionCode,
  Sha256Hex,
  UnitKind,
  UtteranceKind,
} from "@pcr/contracts";

export type LanguageTier = "TIER_1" | "TIER_2" | "TIER_3";

export const ANONYMOUS_AUTHOR_SENTINELS: ReadonlySet<string> = new Set([
  "anonymous",
  "anon",
  "unknown",
  "[deleted]",
  "deleted",
  "匿名用户",
]);

export const EditorialUnitSchema = z
  .object({
    unitId: z.string().min(1).max(128),
    unitKind: UnitKindSchema,
    authorId: z.string().min(1).max(128),
    isAnonymous: z.boolean(),
    parentId: z.string().min(1).max(128).nullable(),
    domConfidence: z.number().min(0).max(1).optional(),
    lineageDegraded: z.boolean(),
    mediaOnlyType: MediaOnlyTypeSchema,
    upvotes: z.number().int(),
    publishedOffsetHours: z.number().min(0),
    cleanText: z.string().max(32768),
    textSha256: Sha256HexSchema,
  })
  .strict();
export type EditorialUnit = z.infer<typeof EditorialUnitSchema>;

export const EditorialLanguagePrefsSchema = z
  .object({
    targetLang: z.string().min(2).max(16),
    passthroughLangs: z.array(z.string().min(2).max(16)).max(16),
    perPostOverride: PerPostOverrideSchema,
  })
  .strict();
export type EditorialLanguagePrefs = z.infer<typeof EditorialLanguagePrefsSchema>;

export const EditorialDirectorPrefsSchema = z
  .object({
    playbackStyle: PlaybackStyleSchema,
    densityTier: DensityTierSchema,
    opMustRead: z.boolean(),
    pitfallBoost: z.boolean(),
    filterLowInfo: z.boolean(),
  })
  .strict();
export type EditorialDirectorPrefs = z.infer<typeof EditorialDirectorPrefsSchema>;

export const PipelineCallerSourceSchema = z.union([
  CallerSourceSchema,
  z.enum([
    "prod_client",
    "prod_warmup",
    "workbench_inspect",
    "workbench_e2e",
    "workbench_prompt_compare",
  ]),
]);

export interface LocalPromptOverride {
  readonly selectorSystemPrompt?: string;
  readonly translatorSystemPrompt?: string;
  readonly promptVersionTag?: string;
}

export const EditorialContextSchema = z
  .object({
    ephemeralTaskId: z.string().min(8).max(64),
    regionCode: RegionCodeSchema,
    postId: z.string().min(1).max(128),
    callerSource: PipelineCallerSourceSchema.default("client_stream_plan"),
    languagePrefs: EditorialLanguagePrefsSchema,
    directorPrefs: EditorialDirectorPrefsSchema,
    units: z.array(EditorialUnitSchema).min(1).max(200),
  })
  .strict();
export type EditorialContext = z.infer<typeof EditorialContextSchema>;

/** Physical schema lock: LLM selection output MUST NEVER contain comment body text. */
export const SameLangSelectionItemSchema = z
  .object({
    unitId: z.string().min(1).max(128),
    emotion: EmotionTagSchema,
    chapterTitle: z.string().min(1).max(60),
    hostTransitionBefore: z.string().max(200).nullable(),
  })
  .strict();
export type SameLangSelectionItem = z.infer<typeof SameLangSelectionItemSchema>;

export const SameLangSelectionResponseSchema = z
  .object({
    selections: z.array(SameLangSelectionItemSchema).min(1),
  })
  .strict();
export type SameLangSelectionResponse = z.infer<typeof SameLangSelectionResponseSchema>;

export interface SelectionParams {
  readonly nBrief: number;
  readonly nMin: number;
  readonly nMax: number;
  readonly nDeep: number;
}

export interface RerankerParams {
  readonly wU: number;
  readonly wD: number;
  readonly wS: number;
  readonly wT: number;
  readonly lSat: number;
  readonly thetaBrief: number;
  readonly thetaJunk: number;
  readonly betaOp: number;
  readonly betaWarn: number;
  readonly halfLifeHours: number;
  readonly deepWU: number;
  readonly deepWD: number;
  readonly deepWS: number;
  readonly deepWT: number;
}

export interface SynthesisSafetyParams {
  readonly kVoice: number;
  readonly maxUtteranceSec: number;
  readonly maxSilenceMs: number;
  readonly pauseTurnMs: number;
  readonly pauseTopicMs: number;
  readonly pauseNarrativeMs: number;
  readonly minDomConfidence: number;
  readonly maxSentenceChars: number;
}

export interface EditorialRuntimeParams {
  readonly selection: SelectionParams;
  readonly reranker: RerankerParams;
  readonly synthesis: SynthesisSafetyParams;
}

export const DEFAULT_SELECTION_PARAMS: SelectionParams = {
  nBrief: 3,
  nMin: 8,
  nMax: 12,
  nDeep: 20,
};

export const DEFAULT_RERANKER_PARAMS: RerankerParams = {
  wU: 0.35,
  wD: 0.35,
  wS: 0.2,
  wT: 0.1,
  lSat: 60,
  thetaBrief: 0.45,
  thetaJunk: 0.15,
  betaOp: 1.5,
  betaWarn: 1.35,
  halfLifeHours: 72.0,
  deepWU: 0.15,
  deepWD: 0.45,
  deepWS: 0.35,
  deepWT: 0.05,
};

export const DEFAULT_SYNTHESIS_SAFETY_PARAMS: SynthesisSafetyParams = {
  kVoice: 4,
  maxUtteranceSec: 45,
  maxSilenceMs: 1200,
  pauseTurnMs: 200,
  pauseTopicMs: 350,
  pauseNarrativeMs: 550,
  minDomConfidence: 0.85,
  maxSentenceChars: 360,
};

export const DEFAULT_EDITORIAL_RUNTIME_PARAMS: EditorialRuntimeParams = {
  selection: DEFAULT_SELECTION_PARAMS,
  reranker: DEFAULT_RERANKER_PARAMS,
  synthesis: DEFAULT_SYNTHESIS_SAFETY_PARAMS,
};

export interface LanguageRoutingDecision {
  readonly detectedSourceLang: string;
  readonly sourceTier: LanguageTier;
  readonly effectiveTargetLang: string;
  readonly targetTier: LanguageTier;
  readonly needTranslation: boolean;
  readonly overrideRejectedReason: OverrideRejectedReason | null;
  readonly suppressEmotionsToNeutral: boolean;
}

export interface ScoredUnit {
  readonly unit: EditorialUnit;
  readonly score: number;
  readonly uScore: number;
  readonly dScore: number;
  readonly vScore: number;
  readonly tScore: number;
  readonly gammaI: number;
  readonly bI: number;
  readonly isOp: boolean;
}

export interface RerankOutcome {
  readonly selected: readonly ScoredUnit[];
  readonly filteredOutUnitIds: readonly string[];
}

export interface ModerationVerdict {
  readonly compliant: boolean;
  readonly reason?: string;
}

export interface TranslationVerificationVerdict {
  readonly equivalent: boolean;
  readonly reason?: string;
}

export interface DraftUtterance {
  readonly utteranceKind: UtteranceKind;
  readonly unitId: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly authorId: string;
  readonly isAnonymous: boolean;
  readonly isOp: boolean;
  readonly parentAuthorEntityId: string | null;
  readonly emotion: z.infer<typeof EmotionTagSchema>;
  readonly pauseBeforeMs: number;
  readonly textSha256: string;
  readonly draftText: string;
  readonly chapterRole?: string;
}

export interface VerifiedScriptUnit {
  readonly event: "verified_draft";
  readonly ephemeralTaskId: string;
  readonly utteranceSeq: number;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly utteranceKind: UtteranceKind;
  readonly unitId: string;
  readonly authorId: string;
  readonly isAnonymous: boolean;
  readonly isOp: boolean;
  readonly parentAuthorEntityId: string | null;
  readonly emotion: z.infer<typeof EmotionTagSchema>;
  readonly pauseBeforeMs: number;
  readonly textSha256: string;
  readonly displayText: string;
  readonly ttsText: string;
}

export interface EditorialSessionMeta {
  readonly event: "session_meta";
  readonly ephemeralTaskId: string;
  readonly regionCode: z.infer<typeof RegionCodeSchema>;
  readonly detectedSourceLang: string;
  readonly effectiveTargetLang: string;
  readonly needTranslation: boolean;
  readonly overrideRejectedReason: OverrideRejectedReason | null;
  readonly suppressEmotionsToNeutral: boolean;
}

export interface PostAbortedEvent {
  readonly event: "post_aborted";
  readonly ephemeralTaskId: string;
  readonly reason: string;
  readonly abortedUnitId: string;
}

export interface GuardAuditMetrics {
  readonly droppedUnknownUnitCount: number;
  readonly droppedHashMismatchCount: number;
  readonly flattenedLineageCount: number;
  readonly translationRetryCount: number;
  readonly droppedTranslationRiskCount: number;
  readonly hostFallbackCount: number;
  readonly droppedComplianceCount: number;
  readonly postAbortedCount: number;
  readonly acousticSanitizedCount: number;
}

export interface PlanCompletedEvent {
  readonly event: "plan_completed";
  readonly ephemeralTaskId: string;
  readonly emittedCount: number;
  readonly guardMetrics: GuardAuditMetrics;
}

export type EditorialStreamEvent =
  | EditorialSessionMeta
  | VerifiedScriptUnit
  | PostAbortedEvent
  | PlanCompletedEvent;

export interface VerifiedScriptPlan {
  readonly ephemeralTaskId: string;
  readonly status: "COMPLETED" | "ABORTED";
  readonly abortReason: string | null;
  readonly sessionMeta: EditorialSessionMeta;
  readonly units: readonly VerifiedScriptUnit[];
  readonly guardMetrics: GuardAuditMetrics;
  readonly fallbackUsed: boolean;
}

export interface ClusterSelectorPort {
  selectOrderedUnits(
    ephemeralTaskId: string,
    boundaryNonce: string,
    units: readonly EditorialUnit[],
    ctx: EditorialContext,
    signal?: AbortSignal,
  ): Promise<readonly SameLangSelectionItem[]>;
}

export interface VerbatimTranslatorPort {
  translateUnitText(
    ephemeralTaskId: string,
    sourceText: string,
    sourceLang: string,
    targetLang: string,
    signal?: AbortSignal,
  ): Promise<string>;
}

export interface SemanticEquivalenceVerifierPort {
  verifyNoPolarityFlipOrSpam(
    sourceText: string,
    translatedText: string,
  ): Promise<TranslationVerificationVerdict>;
}

export interface RegionalModerationPort {
  checkPreTtsCompliance(
    regionCode: z.infer<typeof RegionCodeSchema>,
    text: string,
  ): Promise<ModerationVerdict>;
}

export function fromContractCanonicalUnit(raw: CanonicalUnit): EditorialUnit {
  const base: EditorialUnit = {
    unitId: raw.unit_id,
    unitKind: raw.unit_kind,
    authorId: raw.author_id,
    isAnonymous: raw.is_anonymous,
    parentId: raw.parent_id,
    lineageDegraded: raw.lineage_degraded,
    mediaOnlyType: raw.media_only_type,
    upvotes: raw.upvotes,
    publishedOffsetHours: raw.published_offset_hours,
    cleanText: raw.clean_text,
    textSha256: raw.text_sha256,
  };
  if (raw.dom_confidence !== undefined) {
    return { ...base, domConfidence: raw.dom_confidence };
  }
  return base;
}

function readNum(raw: Record<string, unknown> | undefined, key: string, fallback: number): number {
  const value = raw?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asObj(val: unknown): Record<string, unknown> | undefined {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

export function loadEditorialRuntimeParams(configPath?: string): EditorialRuntimeParams {
  const defaultPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../../contracts/runtime_params.default.json",
  );
  const target = configPath ?? defaultPath;
  if (!fs.existsSync(target)) {
    return DEFAULT_EDITORIAL_RUNTIME_PARAMS;
  }
  try {
    const parsed = asObj(JSON.parse(fs.readFileSync(target, "utf8")));
    const sel = asObj(parsed?.selection);
    const rer = asObj(parsed?.reranker);
    const syn = asObj(parsed?.synthesis);
    const ing = asObj(parsed?.ingestion);
    return {
      selection: {
        nBrief: readNum(sel, "n_brief", DEFAULT_SELECTION_PARAMS.nBrief),
        nMin: readNum(sel, "n_min", DEFAULT_SELECTION_PARAMS.nMin),
        nMax: readNum(sel, "n_max", DEFAULT_SELECTION_PARAMS.nMax),
        nDeep: readNum(sel, "n_deep", DEFAULT_SELECTION_PARAMS.nDeep),
      },
      reranker: {
        ...DEFAULT_RERANKER_PARAMS,
        wU: readNum(rer, "w_u", DEFAULT_RERANKER_PARAMS.wU),
        wD: readNum(rer, "w_d", DEFAULT_RERANKER_PARAMS.wD),
        wS: readNum(rer, "w_s", DEFAULT_RERANKER_PARAMS.wS),
        wT: readNum(rer, "w_t", DEFAULT_RERANKER_PARAMS.wT),
        lSat: readNum(rer, "l_sat", DEFAULT_RERANKER_PARAMS.lSat),
        thetaBrief: readNum(rer, "theta_brief", DEFAULT_RERANKER_PARAMS.thetaBrief),
        thetaJunk: readNum(rer, "theta_junk", DEFAULT_RERANKER_PARAMS.thetaJunk),
        betaOp: readNum(rer, "beta_op", DEFAULT_RERANKER_PARAMS.betaOp),
        betaWarn: readNum(rer, "beta_warn", DEFAULT_RERANKER_PARAMS.betaWarn),
        halfLifeHours: readNum(rer, "t_half_hours", DEFAULT_RERANKER_PARAMS.halfLifeHours),
      },
      synthesis: {
        ...DEFAULT_SYNTHESIS_SAFETY_PARAMS,
        kVoice: readNum(syn, "k_voice", DEFAULT_SYNTHESIS_SAFETY_PARAMS.kVoice),
        maxUtteranceSec: readNum(
          syn,
          "t_utt_max_sec",
          DEFAULT_SYNTHESIS_SAFETY_PARAMS.maxUtteranceSec,
        ),
        maxSilenceMs: readNum(syn, "t_sil_max_ms", DEFAULT_SYNTHESIS_SAFETY_PARAMS.maxSilenceMs),
        pauseTurnMs: readNum(syn, "pause_turn_ms", DEFAULT_SYNTHESIS_SAFETY_PARAMS.pauseTurnMs),
        pauseTopicMs: readNum(syn, "pause_topic_ms", DEFAULT_SYNTHESIS_SAFETY_PARAMS.pauseTopicMs),
        pauseNarrativeMs: readNum(
          syn,
          "pause_narrative_ms",
          DEFAULT_SYNTHESIS_SAFETY_PARAMS.pauseNarrativeMs,
        ),
        minDomConfidence: readNum(
          ing,
          "tau_lineage",
          DEFAULT_SYNTHESIS_SAFETY_PARAMS.minDomConfidence,
        ),
      },
    };
  } catch {
    return DEFAULT_EDITORIAL_RUNTIME_PARAMS;
  }
}
