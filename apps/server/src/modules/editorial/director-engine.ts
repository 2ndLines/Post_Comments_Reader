import { z } from "zod";
import type { LlmSubstrate } from "../llm-substrate/index.ts";
import { enforceTierEmotion, routeLanguage } from "./language-router.ts";
import { isAnonymousUnit, rerankCommentUnits } from "./reranker.ts";
import {
  DeterministicRegionalModerator,
  DeterministicSemanticEquivalenceVerifier,
  type GuardDecision,
  HOST_SAFE_TEMPLATES,
  OnlineStreamingSanityGuard,
  resolveSafeLineage,
  selectHostSafeTemplate,
} from "./sanity-guard.ts";
import { buildIsolatedPromptEnvelope, generateBoundaryNonce } from "./security-boundary.ts";
import {
  type ClusterSelectorPort,
  type DraftUtterance,
  type EditorialContext,
  EditorialContextSchema,
  type EditorialRuntimeParams,
  type EditorialSessionMeta,
  type EditorialStreamEvent,
  type EditorialUnit,
  type EmotionTag,
  type GuardAuditMetrics,
  type LanguageRoutingDecision,
  type LocalPromptOverride,
  type ModerationVerdict,
  type PostAbortedEvent,
  type RegionCode,
  type RegionalModerationPort,
  type SameLangSelectionItem,
  SameLangSelectionResponseSchema,
  type SemanticEquivalenceVerifierPort,
  type TranslationVerificationVerdict,
  type VerbatimTranslatorPort,
  type VerifiedScriptPlan,
  type VerifiedScriptUnit,
  loadEditorialRuntimeParams,
} from "./types.ts";

const OFFLINE_LITERAL_PHRASES: readonly (readonly [string, string])[] = [
  ["Do NOT buy", "不要购买"],
  ["don't buy", "不要购买"],
  ["subvert state", "颠覆国家政权"],
  ["terrorism", "恐怖主义"],
  ["leaks", "漏水"],
  ["fixed", "解决"],
  ["Seven years", "七年"],
  ["Replacing", "更换"],
];

const VerifierJsonSchema = z.object({ equivalent: z.boolean() }).strict();
const ModeratorJsonSchema = z.object({ compliant: z.boolean() }).strict();

export interface EditorialDependencies {
  readonly clusterSelector?: ClusterSelectorPort;
  readonly translator?: VerbatimTranslatorPort;
  readonly semanticVerifier?: SemanticEquivalenceVerifierPort;
  readonly regionalModerator?: RegionalModerationPort;
  readonly llmSubstrate?: LlmSubstrate;
  readonly runtimeParams?: EditorialRuntimeParams;
  readonly promptOverride?: LocalPromptOverride;
}

interface MutableGuardCounters {
  droppedUnknownUnitCount: number;
  droppedHashMismatchCount: number;
  flattenedLineageCount: number;
  translationRetryCount: number;
  droppedTranslationRiskCount: number;
  hostFallbackCount: number;
  droppedComplianceCount: number;
  postAbortedCount: number;
  acousticSanitizedCount: number;
}

interface PreparedCommentTrack {
  readonly selections: readonly SameLangSelectionItem[];
  readonly translations: ReadonlyMap<string, string>;
  readonly rejectedSelectionCount: number;
}

function createGuardCounters(): MutableGuardCounters {
  return {
    droppedUnknownUnitCount: 0,
    droppedHashMismatchCount: 0,
    flattenedLineageCount: 0,
    translationRetryCount: 0,
    droppedTranslationRiskCount: 0,
    hostFallbackCount: 0,
    droppedComplianceCount: 0,
    postAbortedCount: 0,
    acousticSanitizedCount: 0,
  };
}

function recordDropReason(counters: MutableGuardCounters, reason: string | undefined): void {
  if (reason === "UNKNOWN_UNIT_ID_HALLUCINATION") {
    counters.droppedUnknownUnitCount += 1;
  } else if (reason === "INTEGRITY_HASH_MISMATCH") {
    counters.droppedHashMismatchCount += 1;
  } else if (reason === "TRANSLATION_POLARITY_OR_SPAM_RISK") {
    counters.droppedTranslationRiskCount += 1;
  } else if (reason === "COMMENT_REGIONAL_COMPLIANCE_BLOCKED") {
    counters.droppedComplianceCount += 1;
  }
}

function recordGuardDecision(counters: MutableGuardCounters, decision: GuardDecision): void {
  if (decision.lineageFlattened) {
    counters.flattenedLineageCount += 1;
  }
  if (decision.retriedTranslation) {
    counters.translationRetryCount += 1;
  }
  if (decision.hostFallbackUsed) {
    counters.hostFallbackCount += 1;
  }
  if (decision.acousticSanitized) {
    counters.acousticSanitizedCount += 1;
  }
  if (decision.status === "ABORT_POST") {
    counters.postAbortedCount += 1;
  } else if (decision.status === "DROP") {
    recordDropReason(counters, decision.reason);
  }
}

function snapshotGuardMetrics(counters: MutableGuardCounters): GuardAuditMetrics {
  return { ...counters };
}

export class DeterministicOfflineClusterSelector implements ClusterSelectorPort {
  async selectOrderedUnits(
    _ephemeralTaskId: string,
    _boundaryNonce: string,
    units: readonly EditorialUnit[],
    ctx: EditorialContext,
  ): Promise<readonly SameLangSelectionItem[]> {
    const isZh = ctx.languagePrefs.targetLang.toLowerCase().startsWith("zh");
    const chapterTitle = isZh ? "核心讨论与实测" : "Key Perspectives";
    const comments = units.filter((u) => u.unitKind === "COMMENT");
    return comments.map((unit, idx) => ({
      unitId: unit.unitId,
      emotion: idx === 0 ? "EMPHATIC" : "NEUTRAL",
      chapterTitle,
      hostTransitionBefore:
        idx === 0 ? selectHostSafeTemplate(ctx.languagePrefs.targetLang, "OPENING") : null,
    }));
  }
}

export class DeterministicOfflineTranslator implements VerbatimTranslatorPort {
  async translateUnitText(
    _ephemeralTaskId: string,
    sourceText: string,
    _sourceLang: string,
    targetLang: string,
  ): Promise<string> {
    if (!targetLang.toLowerCase().startsWith("zh")) {
      return `[${targetLang}] ${sourceText}`.trim();
    }
    let translated = sourceText;
    for (const [srcPhrase, zhPhrase] of OFFLINE_LITERAL_PHRASES) {
      const escaped = srcPhrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      translated = translated.replace(new RegExp(escaped, "gi"), zhPhrase);
    }
    return `[译] ${translated}`.trim();
  }
}

function buildSelectorSystemPrompt(
  ctx: EditorialContext,
  envelopeInstruction: string,
  promptOverride?: LocalPromptOverride,
): string {
  const table = ctx.languagePrefs.targetLang.toLowerCase().startsWith("zh")
    ? HOST_SAFE_TEMPLATES.zh
    : HOST_SAFE_TEMPLATES.en;
  const safeBridges = Object.values(table).slice(0, 4);
  const overrideBlock =
    ctx.callerSource.startsWith("workbench_") && promptOverride?.selectorSystemPrompt
      ? [promptOverride.selectorSystemPrompt.trim()]
      : [];
  return [
    `${envelopeInstruction}`,
    ...overrideBlock,
    'Output strictly valid JSON: {"selections":[{"unitId":"...","emotion":"NEUTRAL","chapterTitle":"...","hostTransitionBefore":null}]}.',
    "Never rewrite or emit comment body text.",
    `Optional hostTransitionBefore may only come from: ${JSON.stringify(safeBridges)} or null.`,
  ].join("\n");
}

function buildTranslatorSystemPrompt(
  sourceLang: string,
  targetLang: string,
  callerSource: string,
  promptOverride?: LocalPromptOverride,
): string {
  const overrideText =
    callerSource.startsWith("workbench_") && promptOverride?.translatorSystemPrompt
      ? ` ${promptOverride.translatorSystemPrompt.trim()}`
      : "";
  return [
    `Translate verbatim from ${sourceLang} to ${targetLang}.`,
    "Preserve polarity, negations, numbers, entities, and factual tone strictly. Output ONLY translated text.",
    overrideText,
  ]
    .join(" ")
    .trim();
}

interface ResolvedPorts {
  readonly selector: ClusterSelectorPort;
  readonly translator: VerbatimTranslatorPort;
  readonly verifier: SemanticEquivalenceVerifierPort;
  readonly moderator: RegionalModerationPort;
  readonly runtimeParams: EditorialRuntimeParams;
  readonly markFallbackUsed: () => void;
  readonly isFallbackUsed: () => boolean;
}

function makeTranslationPairKey(sourceText: string, translatedText: string): string {
  return `${sourceText.length}:${sourceText}\u0000${translatedText}`;
}

function createSubstrateBackedPorts(
  ctx: EditorialContext,
  substrate: LlmSubstrate,
  markFallback: () => void,
  promptOverride?: LocalPromptOverride,
): {
  readonly selector: ClusterSelectorPort;
  readonly translator: VerbatimTranslatorPort;
  readonly verifier: SemanticEquivalenceVerifierPort;
  readonly moderator: RegionalModerationPort;
} {
  const offlineSelector = new DeterministicOfflineClusterSelector();
  const offlineTranslator = new DeterministicOfflineTranslator();
  const offlineVerifier = new DeterministicSemanticEquivalenceVerifier();
  const offlineModerator = new DeterministicRegionalModerator();
  const translatorFamilyByPair = new Map<string, string>();
  let fallbackTranslatorFamily = "";

  const selector: ClusterSelectorPort = {
    async selectOrderedUnits(taskId, nonce, units, requestCtx, signal) {
      if (signal?.aborted) {
        return [];
      }
      if (!substrate.hasEligibleProvider(requestCtx.regionCode, "selector")) {
        markFallback();
        return offlineSelector.selectOrderedUnits(taskId, nonce, units, requestCtx);
      }
      const comments = units.filter((u) => u.unitKind === "COMMENT");
      const envelope = buildIsolatedPromptEnvelope(
        {
          ephemeralTaskId: taskId,
          playbackStyle: requestCtx.directorPrefs.playbackStyle,
          densityTier: requestCtx.directorPrefs.densityTier,
        },
        comments,
        nonce,
      );
      try {
        const res = await substrate.generateStructured({
          ephemeralTaskId: taskId,
          callerSource: requestCtx.callerSource,
          regionCode: requestCtx.regionCode,
          roleSlot: "selector",
          temperature: 0,
          ...(signal !== undefined ? { signal } : {}),
          messages: [
            {
              role: "system",
              content: buildSelectorSystemPrompt(
                requestCtx,
                envelope.systemInstruction,
                promptOverride,
              ),
            },
            { role: "user", content: envelope.wrappedCorpus },
          ],
          schema: SameLangSelectionResponseSchema,
        });
        return res.data.selections;
      } catch {
        if (signal?.aborted) {
          return [];
        }
        markFallback();
        return offlineSelector.selectOrderedUnits(taskId, nonce, units, requestCtx);
      }
    },
  };

  const translator: VerbatimTranslatorPort = {
    async translateUnitText(taskId, sourceText, sourceLang, targetLang, signal) {
      if (signal?.aborted) {
        return sourceText;
      }
      if (!substrate.hasEligibleProvider(ctx.regionCode, "translator")) {
        markFallback();
        return offlineTranslator.translateUnitText(taskId, sourceText, sourceLang, targetLang);
      }
      try {
        const res = await substrate.generateText({
          ephemeralTaskId: taskId,
          callerSource: ctx.callerSource,
          regionCode: ctx.regionCode,
          roleSlot: "translator",
          temperature: 0.1,
          ...(signal !== undefined ? { signal } : {}),
          messages: [
            {
              role: "system",
              content: buildTranslatorSystemPrompt(
                sourceLang,
                targetLang,
                ctx.callerSource,
                promptOverride,
              ),
            },
            { role: "user", content: sourceText },
          ],
        });
        const translated = res.data || sourceText;
        translatorFamilyByPair.set(
          makeTranslationPairKey(sourceText, translated),
          res.vendorFamily,
        );
        fallbackTranslatorFamily = res.vendorFamily;
        return translated;
      } catch {
        if (signal?.aborted) {
          return sourceText;
        }
        markFallback();
        return offlineTranslator.translateUnitText(taskId, sourceText, sourceLang, targetLang);
      }
    },
  };

  const verifier: SemanticEquivalenceVerifierPort = {
    async verifyNoPolarityFlipOrSpam(
      sourceText: string,
      translatedText: string,
    ): Promise<TranslationVerificationVerdict> {
      const detVerdict = await offlineVerifier.verifyNoPolarityFlipOrSpam(
        sourceText,
        translatedText,
      );
      if (!detVerdict.equivalent || !substrate.hasEligibleProvider(ctx.regionCode, "verifier")) {
        return detVerdict;
      }
      const excludedFamily =
        translatorFamilyByPair.get(makeTranslationPairKey(sourceText, translatedText)) ??
        fallbackTranslatorFamily;
      try {
        const res = await substrate.generateStructured({
          ephemeralTaskId: ctx.ephemeralTaskId,
          callerSource: ctx.callerSource,
          regionCode: ctx.regionCode,
          roleSlot: "verifier",
          temperature: 0,
          ...(excludedFamily ? { excludeVendorFamilies: [excludedFamily] } : {}),
          messages: [
            {
              role: "system",
              content:
                'Audit whether translatedText preserves exact sentiment polarity, numbers, entities, and zero added spam compared to sourceText. Return JSON {"equivalent": true|false}.',
            },
            { role: "user", content: JSON.stringify({ sourceText, translatedText }) },
          ],
          schema: VerifierJsonSchema,
        });
        return { equivalent: res.data.equivalent };
      } catch {
        return detVerdict;
      }
    },
  };

  const moderator: RegionalModerationPort = {
    async checkPreTtsCompliance(regionCode: RegionCode, text: string): Promise<ModerationVerdict> {
      const detVerdict = await offlineModerator.checkPreTtsCompliance(regionCode, text);
      if (!detVerdict.compliant || !substrate.hasEligibleProvider(regionCode, "moderator")) {
        return detVerdict;
      }
      try {
        const res = await substrate.generateStructured({
          ephemeralTaskId: ctx.ephemeralTaskId,
          callerSource: ctx.callerSource,
          regionCode,
          roleSlot: "moderator",
          temperature: 0,
          messages: [
            {
              role: "system",
              content: `Evaluate pre-TTS regional compliance for ${regionCode}. Return JSON {"compliant": true|false}.`,
            },
            { role: "user", content: text },
          ],
          schema: ModeratorJsonSchema,
        });
        return { compliant: res.data.compliant };
      } catch {
        markFallback();
        return detVerdict;
      }
    },
  };

  return { selector, translator, verifier, moderator };
}

function assertPromptOverridePolicy(
  callerSource: string,
  promptOverride: LocalPromptOverride | undefined,
): void {
  if (promptOverride !== undefined && !callerSource.startsWith("workbench_")) {
    throw new Error(
      "PROMPT_OVERRIDE_FORBIDDEN: promptOverride is restricted to workbench_* callers",
    );
  }
}

function resolveEditorialPorts(ctx: EditorialContext, deps: EditorialDependencies): ResolvedPorts {
  assertPromptOverridePolicy(ctx.callerSource, deps.promptOverride);
  let fallbackUsed = false;
  const markFallbackUsed = (): void => {
    fallbackUsed = true;
  };
  const substratePorts =
    deps.llmSubstrate !== undefined
      ? createSubstrateBackedPorts(ctx, deps.llmSubstrate, markFallbackUsed, deps.promptOverride)
      : undefined;

  return {
    selector:
      deps.clusterSelector ?? substratePorts?.selector ?? new DeterministicOfflineClusterSelector(),
    translator:
      deps.translator ?? substratePorts?.translator ?? new DeterministicOfflineTranslator(),
    verifier:
      deps.semanticVerifier ??
      substratePorts?.verifier ??
      new DeterministicSemanticEquivalenceVerifier(),
    moderator:
      deps.regionalModerator ?? substratePorts?.moderator ?? new DeterministicRegionalModerator(),
    runtimeParams: deps.runtimeParams ?? loadEditorialRuntimeParams(),
    markFallbackUsed,
    isFallbackUsed: () => fallbackUsed,
  };
}

function resolvePostAuthorId(units: readonly EditorialUnit[]): string | null {
  for (const kind of ["POST_BODY", "VIDEO_TRANSCRIPT"] as const) {
    const found = units.find((u) => u.unitKind === kind && !isAnonymousUnit(u));
    if (found !== undefined) {
      return found.authorId;
    }
  }
  return null;
}

function localizedMediaNotice(targetLang: string): string {
  return targetLang.toLowerCase().startsWith("zh")
    ? "该条内容包含图片，可在原文视图查阅原帖。"
    : "This item contains image content; please inspect the original post view.";
}

function safeChapterTitle(
  rawTitle: string,
  targetLang: string,
  guard: OnlineStreamingSanityGuard,
  corpus: readonly EditorialUnit[],
): string {
  if (guard.hostAuditor.verifyGroundingAndSafety(rawTitle, corpus)) {
    return rawTitle;
  }
  return targetLang.toLowerCase().startsWith("zh") ? "社区讨论" : "Discussion";
}

function makeUnitDraft(params: {
  readonly unit: EditorialUnit;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly emotion: EmotionTag;
  readonly pauseBeforeMs: number;
  readonly routing: LanguageRoutingDecision;
  readonly postAuthorId: string | null;
  readonly sourceIndex: ReadonlyMap<string, EditorialUnit>;
  readonly minDomConfidence: number;
  readonly translatedText?: string;
}): DraftUtterance {
  const { unit, routing, postAuthorId, sourceIndex } = params;
  const isOp =
    unit.unitKind === "POST_BODY" ||
    unit.unitKind === "VIDEO_TRANSCRIPT" ||
    (!isAnonymousUnit(unit) && postAuthorId !== null && unit.authorId === postAuthorId);
  const lineage = resolveSafeLineage(unit, sourceIndex, postAuthorId, params.minDomConfidence);
  const isImageOnly = unit.mediaOnlyType === "IMAGE" && unit.cleanText.trim().length === 0;

  if (isImageOnly) {
    return {
      utteranceKind: "MEDIA_NOTICE",
      unitId: unit.unitId,
      chapterId: params.chapterId,
      chapterTitle: params.chapterTitle,
      authorId: unit.authorId,
      isAnonymous: unit.isAnonymous,
      isOp,
      parentAuthorEntityId: lineage.parentAuthorEntityId,
      emotion: enforceTierEmotion("NEUTRAL", routing),
      pauseBeforeMs: params.pauseBeforeMs,
      textSha256: unit.textSha256,
      draftText: localizedMediaNotice(routing.effectiveTargetLang),
    };
  }

  if (routing.needTranslation) {
    return {
      utteranceKind: "CROSS_LANG_TRANSLATED",
      unitId: unit.unitId,
      chapterId: params.chapterId,
      chapterTitle: params.chapterTitle,
      authorId: unit.authorId,
      isAnonymous: unit.isAnonymous,
      isOp,
      parentAuthorEntityId: lineage.parentAuthorEntityId,
      emotion: enforceTierEmotion(params.emotion, routing),
      pauseBeforeMs: params.pauseBeforeMs,
      textSha256: unit.textSha256,
      draftText: params.translatedText ?? unit.cleanText,
    };
  }

  return {
    utteranceKind: "SAME_LANG_VERBATIM",
    unitId: unit.unitId,
    chapterId: params.chapterId,
    chapterTitle: params.chapterTitle,
    authorId: unit.authorId,
    isAnonymous: unit.isAnonymous,
    isOp,
    parentAuthorEntityId: lineage.parentAuthorEntityId,
    emotion: enforceTierEmotion(params.emotion, routing),
    pauseBeforeMs: params.pauseBeforeMs,
    textSha256: unit.textSha256,
    draftText: "",
  };
}

async function verifyMainUnit(params: {
  readonly ctx: EditorialContext;
  readonly unit: EditorialUnit;
  readonly routing: LanguageRoutingDecision;
  readonly postAuthorId: string | null;
  readonly sourceIndex: ReadonlyMap<string, EditorialUnit>;
  readonly ports: ResolvedPorts;
  readonly guard: OnlineStreamingSanityGuard;
}): Promise<GuardDecision> {
  const { ctx, unit, routing, ports, guard } = params;
  const isVideo = unit.unitKind === "VIDEO_TRANSCRIPT";
  const chapterId = isVideo ? "ch_00" : "ch_01";
  const isZh = routing.effectiveTargetLang.toLowerCase().startsWith("zh");
  const chapterTitle = isVideo
    ? isZh
      ? "视频口播"
      : "Video Transcript"
    : isZh
      ? "主帖正文"
      : "Main Post";
  const isImageOnly = unit.mediaOnlyType === "IMAGE" && unit.cleanText.trim().length === 0;
  let translatedText: string | undefined;
  let retryTranslator: (() => Promise<string>) | undefined;

  if (routing.needTranslation && !isImageOnly) {
    translatedText = await ports.translator.translateUnitText(
      ctx.ephemeralTaskId,
      unit.cleanText,
      routing.detectedSourceLang,
      routing.effectiveTargetLang,
    );
    retryTranslator = () =>
      ports.translator.translateUnitText(
        ctx.ephemeralTaskId,
        unit.cleanText,
        routing.detectedSourceLang,
        routing.effectiveTargetLang,
      );
  }

  const draft = makeUnitDraft({
    unit,
    chapterId,
    chapterTitle,
    emotion: "NEUTRAL",
    pauseBeforeMs: ports.runtimeParams.synthesis.pauseNarrativeMs,
    routing,
    postAuthorId: params.postAuthorId,
    sourceIndex: params.sourceIndex,
    minDomConfidence: ports.runtimeParams.synthesis.minDomConfidence,
    ...(translatedText !== undefined ? { translatedText } : {}),
  });
  return guard.verifyUtterance({
    utterance: draft,
    sourceIndex: params.sourceIndex,
    regionCode: ctx.regionCode,
    targetLang: routing.effectiveTargetLang,
    ephemeralTaskId: ctx.ephemeralTaskId,
    utteranceSeq: 1,
    postAuthorId: params.postAuthorId,
    retryTranslator,
  });
}

async function runFastTrack(params: {
  readonly ctx: EditorialContext;
  readonly routing: LanguageRoutingDecision;
  readonly postAuthorId: string | null;
  readonly sourceIndex: ReadonlyMap<string, EditorialUnit>;
  readonly ports: ResolvedPorts;
  readonly guard: OnlineStreamingSanityGuard;
  readonly counters: MutableGuardCounters;
}): Promise<{
  readonly abortEvent: PostAbortedEvent | null;
  readonly units: VerifiedScriptUnit[];
}> {
  const fastUnits = [
    ...params.ctx.units.filter((u) => u.unitKind === "VIDEO_TRANSCRIPT"),
    ...params.ctx.units.filter((u) => u.unitKind === "POST_BODY"),
  ];
  if (fastUnits.length === 0) {
    return { abortEvent: null, units: [] };
  }

  const decisions = await Promise.all(fastUnits.map((unit) => verifyMainUnit({ ...params, unit })));
  const verified: VerifiedScriptUnit[] = [];
  for (let i = 0; i < fastUnits.length; i += 1) {
    const unit = fastUnits[i];
    const dec = decisions[i];
    if (unit === undefined || dec === undefined) {
      continue;
    }
    recordGuardDecision(params.counters, dec);
    if (dec.status === "ABORT_POST") {
      return {
        abortEvent: {
          event: "post_aborted",
          ephemeralTaskId: params.ctx.ephemeralTaskId,
          reason: dec.reason ?? "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
          abortedUnitId: unit.unitId,
        },
        units: [],
      };
    }
    if (dec.status === "ALLOW" && dec.utterance !== undefined) {
      verified.push(dec.utterance);
    }
  }
  return { abortEvent: null, units: verified };
}

function filterAndDeduplicateSelections(
  rawSelections: readonly SameLangSelectionItem[],
  candidateMap: ReadonlyMap<string, EditorialUnit>,
): { readonly accepted: SameLangSelectionItem[]; readonly rejectedCount: number } {
  const seen = new Set<string>();
  const accepted: SameLangSelectionItem[] = [];
  let rejectedCount = 0;

  for (const item of rawSelections) {
    if (!candidateMap.has(item.unitId)) {
      rejectedCount += 1;
      continue;
    }
    if (!seen.has(item.unitId)) {
      seen.add(item.unitId);
      accepted.push(item);
    }
  }
  return { accepted, rejectedCount };
}

async function translateAcceptedComments(params: {
  readonly ctx: EditorialContext;
  readonly accepted: readonly SameLangSelectionItem[];
  readonly candidateMap: ReadonlyMap<string, EditorialUnit>;
  readonly routing: LanguageRoutingDecision;
  readonly ports: ResolvedPorts;
  readonly signal: AbortSignal;
}): Promise<Map<string, string>> {
  const translations = new Map<string, string>();
  if (!params.routing.needTranslation || params.signal.aborted) {
    return translations;
  }
  const toTranslate = params.accepted
    .map((s) => params.candidateMap.get(s.unitId))
    .filter(
      (u): u is EditorialUnit =>
        u !== undefined && (u.mediaOnlyType !== "IMAGE" || u.cleanText.trim().length > 0),
    );
  const translatedTexts = await Promise.all(
    toTranslate.map((u) =>
      params.ports.translator.translateUnitText(
        params.ctx.ephemeralTaskId,
        u.cleanText,
        params.routing.detectedSourceLang,
        params.routing.effectiveTargetLang,
        params.signal,
      ),
    ),
  );
  for (let i = 0; i < toTranslate.length; i += 1) {
    const unit = toTranslate[i];
    const text = translatedTexts[i];
    if (unit !== undefined && text !== undefined) {
      translations.set(unit.unitId, text);
    }
  }
  return translations;
}

async function prepareCommentTrack(params: {
  readonly ctx: EditorialContext;
  readonly boundaryNonce: string;
  readonly routing: LanguageRoutingDecision;
  readonly postAuthorId: string | null;
  readonly ports: ResolvedPorts;
  readonly signal: AbortSignal;
}): Promise<PreparedCommentTrack> {
  const { ctx, boundaryNonce, routing, postAuthorId, ports, signal } = params;
  if (signal.aborted) {
    return { selections: [], translations: new Map(), rejectedSelectionCount: 0 };
  }
  const reranked = rerankCommentUnits({
    units: ctx.units,
    prefs: ctx.directorPrefs,
    options: {
      postAuthorId,
      reranker: ports.runtimeParams.reranker,
      selection: ports.runtimeParams.selection,
    },
  });
  if (reranked.selected.length === 0 || signal.aborted) {
    return { selections: [], translations: new Map(), rejectedSelectionCount: 0 };
  }

  const candidateMap = new Map<string, EditorialUnit>(
    reranked.selected.map((s) => [s.unit.unitId, s.unit]),
  );
  const mainUnits = ctx.units.filter(
    (u) => u.unitKind === "POST_BODY" || u.unitKind === "VIDEO_TRANSCRIPT",
  );
  const filteredUnits = [...mainUnits, ...candidateMap.values()];
  buildIsolatedPromptEnvelope(
    {
      ephemeralTaskId: ctx.ephemeralTaskId,
      playbackStyle: ctx.directorPrefs.playbackStyle,
      densityTier: ctx.directorPrefs.densityTier,
    },
    filteredUnits,
    boundaryNonce,
  );

  const rawSelections = await ports.selector.selectOrderedUnits(
    ctx.ephemeralTaskId,
    boundaryNonce,
    filteredUnits,
    ctx,
    signal,
  );
  if (signal.aborted) {
    return { selections: [], translations: new Map(), rejectedSelectionCount: 0 };
  }
  const { accepted, rejectedCount } = filterAndDeduplicateSelections(rawSelections, candidateMap);
  const translations = await translateAcceptedComments({
    ctx,
    accepted,
    candidateMap,
    routing,
    ports,
    signal,
  });
  return { selections: accepted, translations, rejectedSelectionCount: rejectedCount };
}

async function guardCommentSelection(params: {
  readonly ctx: EditorialContext;
  readonly selection: SameLangSelectionItem;
  readonly chapterIndex: number;
  readonly routing: LanguageRoutingDecision;
  readonly postAuthorId: string | null;
  readonly sourceIndex: ReadonlyMap<string, EditorialUnit>;
  readonly translations: ReadonlyMap<string, string>;
  readonly ports: ResolvedPorts;
  readonly guard: OnlineStreamingSanityGuard;
}): Promise<GuardDecision[]> {
  const { ctx, selection, routing, sourceIndex, ports, guard } = params;
  const corpus = Array.from(sourceIndex.values());
  const chapterId = `ch_${String(params.chapterIndex).padStart(2, "0")}`;
  const chapterTitle = safeChapterTitle(
    selection.chapterTitle,
    routing.effectiveTargetLang,
    guard,
    corpus,
  );
  const unit = sourceIndex.get(selection.unitId);
  if (unit === undefined) {
    return [];
  }

  const translatedText = params.translations.get(unit.unitId);
  const draft = makeUnitDraft({
    unit,
    chapterId,
    chapterTitle,
    emotion: selection.emotion,
    pauseBeforeMs: ports.runtimeParams.synthesis.pauseTurnMs,
    routing,
    postAuthorId: params.postAuthorId,
    sourceIndex,
    minDomConfidence: ports.runtimeParams.synthesis.minDomConfidence,
    ...(translatedText !== undefined ? { translatedText } : {}),
  });
  const retryTranslator =
    routing.needTranslation && draft.utteranceKind === "CROSS_LANG_TRANSLATED"
      ? () =>
          ports.translator.translateUnitText(
            ctx.ephemeralTaskId,
            unit.cleanText,
            routing.detectedSourceLang,
            routing.effectiveTargetLang,
          )
      : undefined;

  const unitDecision = await guard.verifyUtterance({
    utterance: draft,
    sourceIndex,
    regionCode: ctx.regionCode,
    targetLang: routing.effectiveTargetLang,
    ephemeralTaskId: ctx.ephemeralTaskId,
    utteranceSeq: 1,
    postAuthorId: params.postAuthorId,
    retryTranslator,
  });
  if (unitDecision.status !== "ALLOW") {
    return [unitDecision];
  }

  const decisions: GuardDecision[] = [];
  if (selection.hostTransitionBefore) {
    const hostDraft: DraftUtterance = {
      utteranceKind: "HOST_TRANSITION",
      unitId: "",
      chapterId,
      chapterTitle,
      authorId: "host_primary",
      isAnonymous: false,
      isOp: false,
      parentAuthorEntityId: null,
      emotion: enforceTierEmotion("NEUTRAL", routing),
      pauseBeforeMs: ports.runtimeParams.synthesis.pauseTopicMs,
      textSha256: "",
      draftText: selection.hostTransitionBefore,
      chapterRole: "TOPIC_SWITCH",
    };
    decisions.push(
      await guard.verifyUtterance({
        utterance: hostDraft,
        sourceIndex,
        regionCode: ctx.regionCode,
        targetLang: routing.effectiveTargetLang,
        ephemeralTaskId: ctx.ephemeralTaskId,
        utteranceSeq: 1,
      }),
    );
  }
  decisions.push(unitDecision);
  return decisions;
}

async function guardAllComments(params: {
  readonly ctx: EditorialContext;
  readonly commentTrack: PreparedCommentTrack;
  readonly routing: LanguageRoutingDecision;
  readonly postAuthorId: string | null;
  readonly sourceIndex: ReadonlyMap<string, EditorialUnit>;
  readonly ports: ResolvedPorts;
  readonly guard: OnlineStreamingSanityGuard;
  readonly counters: MutableGuardCounters;
}): Promise<VerifiedScriptUnit[]> {
  const verified: VerifiedScriptUnit[] = [];
  let chapterIndex = 2;
  let lastTitle: string | null = null;

  for (const selection of params.commentTrack.selections) {
    if (lastTitle !== null && selection.chapterTitle !== lastTitle) {
      chapterIndex += 1;
    }
    lastTitle = selection.chapterTitle;
    const itemDecisions = await guardCommentSelection({
      ...params,
      selection,
      chapterIndex,
      translations: params.commentTrack.translations,
    });
    for (const dec of itemDecisions) {
      recordGuardDecision(params.counters, dec);
      if (dec.status === "ALLOW" && dec.utterance !== undefined) {
        verified.push(dec.utterance);
      }
    }
  }
  return verified;
}

export async function* streamEditorialPipeline(
  rawCtx: EditorialContext,
  deps: EditorialDependencies = {},
): AsyncGenerator<EditorialStreamEvent> {
  const ctx = EditorialContextSchema.parse(rawCtx);
  const ports = resolveEditorialPorts(ctx, deps);
  const guard = new OnlineStreamingSanityGuard({
    semanticVerifier: ports.verifier,
    regionalModerator: ports.moderator,
    safetyParams: ports.runtimeParams.synthesis,
  });

  const routing = routeLanguage(ctx.units, ctx.languagePrefs);
  const boundaryNonce = generateBoundaryNonce();
  const sessionMeta: EditorialSessionMeta = {
    event: "session_meta",
    ephemeralTaskId: ctx.ephemeralTaskId,
    regionCode: ctx.regionCode,
    detectedSourceLang: routing.detectedSourceLang,
    effectiveTargetLang: routing.effectiveTargetLang,
    needTranslation: routing.needTranslation,
    overrideRejectedReason: routing.overrideRejectedReason,
    suppressEmotionsToNeutral: routing.suppressEmotionsToNeutral,
  };
  yield sessionMeta;

  const sourceIndex = new Map<string, EditorialUnit>(ctx.units.map((u) => [u.unitId, u]));
  const postAuthorId = resolvePostAuthorId(ctx.units);
  const counters = createGuardCounters();
  const pipelineAbort = new AbortController();

  // Start comment clustering concurrently while main-post fast track verifies immediately.
  const commentTrackPromise = prepareCommentTrack({
    ctx,
    boundaryNonce,
    routing,
    postAuthorId,
    ports,
    signal: pipelineAbort.signal,
  });
  commentTrackPromise.catch(() => undefined);

  let seqCounter = 0;
  try {
    const fastResult = await runFastTrack({
      ctx,
      routing,
      postAuthorId,
      sourceIndex,
      ports,
      guard,
      counters,
    });
    if (fastResult.abortEvent !== null) {
      pipelineAbort.abort();
      yield fastResult.abortEvent;
      return;
    }

    for (const unit of fastResult.units) {
      seqCounter += 1;
      yield { ...unit, utteranceSeq: seqCounter };
    }

    const commentTrack = await commentTrackPromise;
    counters.droppedUnknownUnitCount += commentTrack.rejectedSelectionCount;
    const commentUnits = await guardAllComments({
      ctx,
      commentTrack,
      routing,
      postAuthorId,
      sourceIndex,
      ports,
      guard,
      counters,
    });

    for (const unit of commentUnits) {
      seqCounter += 1;
      yield { ...unit, utteranceSeq: seqCounter };
    }

    yield {
      event: "plan_completed",
      ephemeralTaskId: ctx.ephemeralTaskId,
      emittedCount: seqCounter,
      guardMetrics: snapshotGuardMetrics(counters),
    };
  } finally {
    pipelineAbort.abort();
  }
}

export async function runEditorialPipeline(
  rawCtx: EditorialContext,
  deps: EditorialDependencies = {},
): Promise<VerifiedScriptPlan> {
  const ctx = EditorialContextSchema.parse(rawCtx);
  const ports = resolveEditorialPorts(ctx, deps);
  const trackedDeps: EditorialDependencies = {
    clusterSelector: ports.selector,
    translator: ports.translator,
    semanticVerifier: ports.verifier,
    regionalModerator: ports.moderator,
    runtimeParams: ports.runtimeParams,
  };

  let sessionMeta: EditorialSessionMeta | null = null;
  const units: VerifiedScriptUnit[] = [];
  let abortReason: string | null = null;
  let guardMetrics: GuardAuditMetrics = snapshotGuardMetrics(createGuardCounters());

  for await (const event of streamEditorialPipeline(ctx, trackedDeps)) {
    if (event.event === "session_meta") {
      sessionMeta = event;
    } else if (event.event === "verified_draft") {
      units.push(event);
    } else if (event.event === "post_aborted") {
      abortReason = event.reason;
      guardMetrics = { ...guardMetrics, postAbortedCount: guardMetrics.postAbortedCount + 1 };
    } else if (event.event === "plan_completed") {
      guardMetrics = event.guardMetrics;
    }
  }

  if (sessionMeta === null) {
    throw new Error("Editorial pipeline did not emit session_meta");
  }
  return {
    ephemeralTaskId: ctx.ephemeralTaskId,
    status: abortReason !== null ? "ABORTED" : "COMPLETED",
    abortReason,
    sessionMeta,
    units,
    guardMetrics,
    fallbackUsed: ports.isFallbackUsed(),
  };
}

export class DirectorEngine {
  readonly #deps: EditorialDependencies;

  constructor(deps: EditorialDependencies = {}) {
    this.#deps = deps;
  }

  run(
    ctx: EditorialContext,
    overrides?: Partial<EditorialDependencies>,
  ): Promise<VerifiedScriptPlan> {
    return runEditorialPipeline(ctx, { ...this.#deps, ...overrides });
  }

  stream(
    ctx: EditorialContext,
    overrides?: Partial<EditorialDependencies>,
  ): AsyncGenerator<EditorialStreamEvent> {
    return streamEditorialPipeline(ctx, { ...this.#deps, ...overrides });
  }
}
