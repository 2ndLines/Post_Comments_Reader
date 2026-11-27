import {
  type CanonicalUnit,
  type OrchestrateRequest,
  type RegionCode,
  type TargetLanguageCode,
  getLanguageTier,
} from "../../domain/contracts";
import type { RuntimeParams } from "../../domain/runtime-params";
import { normalizeCommentSpeakerEntityId } from "../../domain/voice-assigner";
import type {
  AnonymousOrchestratorPort,
  OrchestratorSessionPlan,
  VerifiedDraftUtterance,
} from "../../ports";

function detectDominantSourceLang(units: readonly CanonicalUnit[]): string {
  const combined = units.map((u) => u.clean_text).join(" ");
  if (/[\u0980-\u09FF\u1200-\u137F\u0900-\u097F]/.test(combined)) {
    return "bn-BD";
  }
  if (/[\u3040-\u30FF]/.test(combined)) {
    return "ja-JP";
  }
  if (/[\uAC00-\uD7AF]/.test(combined)) {
    return "ko-KR";
  }
  if (/[\u0E00-\u0E7F]/.test(combined)) {
    return "th-TH";
  }
  if (/[\u0600-\u06FF]/.test(combined)) {
    return "ar-SA";
  }
  if (/[\u0400-\u04FF]/.test(combined)) {
    return "ru-RU";
  }
  if (/[\u4E00-\u9FFF]/.test(combined)) {
    return "zh-CN";
  }
  return "en-US";
}

function resolveLanguageRouting(
  detectedSourceLang: string,
  request: OrchestrateRequest,
): {
  readonly effectiveTargetLang: TargetLanguageCode;
  readonly needTranslation: boolean;
  readonly overrideRejectedReason: "SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO" | null;
} {
  const sourceTier = getLanguageTier(detectedSourceLang);
  const { target_lang, passthrough_langs, per_post_override } = request.language_prefs;

  if (sourceTier === "TIER_3") {
    return {
      effectiveTargetLang: target_lang,
      needTranslation: true,
      overrideRejectedReason:
        per_post_override === "ORIGINAL_AUDIO" ? "SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO" : null,
    };
  }

  const tier1Or2Source = detectedSourceLang as TargetLanguageCode;
  if (per_post_override === "ORIGINAL_AUDIO") {
    return {
      effectiveTargetLang: tier1Or2Source,
      needTranslation: false,
      overrideRejectedReason: null,
    };
  }
  if (per_post_override === "TRANSLATED_ONLY" && detectedSourceLang !== target_lang) {
    return {
      effectiveTargetLang: target_lang,
      needTranslation: true,
      overrideRejectedReason: null,
    };
  }

  const isPassthrough =
    detectedSourceLang === target_lang || passthrough_langs.includes(tier1Or2Source);
  return {
    effectiveTargetLang: isPassthrough ? tier1Or2Source : target_lang,
    needTranslation: !isPassthrough,
    overrideRejectedReason: null,
  };
}

function resolveCommentQuotaForDensity(
  density: OrchestrateRequest["director_prefs"]["density_tier"],
  params: RuntimeParams,
): number {
  switch (density) {
    case "BRIEF":
      return params.selection.n_brief;
    case "STANDARD":
      return params.selection.n_max;
    case "DEEP":
      return params.selection.n_deep;
  }
}

function compareCommentUnits(
  a: CanonicalUnit,
  b: CanonicalUnit,
  opMustRead: boolean,
  opAuthorId: string,
): number {
  if (opMustRead) {
    const aIsOp = !a.is_anonymous && a.author_id === opAuthorId ? 1 : 0;
    const bIsOp = !b.is_anonymous && b.author_id === opAuthorId ? 1 : 0;
    if (bIsOp !== aIsOp) {
      return bIsOp - aIsOp;
    }
  }
  return Math.max(0, b.upvotes) - Math.max(0, a.upvotes);
}

function resolveParentEntityId(
  cmt: CanonicalUnit,
  unitById: ReadonlyMap<string, CanonicalUnit>,
  opAuthorId: string,
): string | null {
  if (cmt.lineage_degraded || !cmt.parent_id) {
    return null;
  }
  const parentUnit = unitById.get(cmt.parent_id);
  if (!parentUnit) {
    return null;
  }
  return normalizeCommentSpeakerEntityId({
    unitId: parentUnit.unit_id,
    authorId: parentUnit.author_id,
    isAnonymous: parentUnit.is_anonymous,
    isOp: !parentUnit.is_anonymous && parentUnit.author_id === opAuthorId,
  });
}

const CN_BLOCKED_PATTERNS: readonly string[] = [
  "颠覆国家",
  "煽动颠覆",
  "涉政敏感",
  "政治敏感",
  "非法集会",
  "邪教",
  "暴力恐怖",
  "恐怖主义",
  "恐怖袭击",
  "枪支弹药",
  "制毒",
  "毒品交易",
  "赌博网站",
  "非法赌博",
  "走私",
  "洗钱",
  "色情淫秽",
  "自杀教唆",
  "翻墙vpn",
  "subvert state",
  "overthrow government",
  "terrorism",
  "narcotics",
  "gambling ring",
  "illegal gambling",
  "contraband smuggling",
  "bomb making",
  "suicide encouragement",
];

const GLOBAL_BLOCKED_PATTERNS: readonly string[] = [
  "csam",
  "child sexual",
  "bomb making",
  "terrorist attack instructions",
  "suicide encouragement",
  "自杀教唆",
  "制造炸弹",
  "暴力恐怖袭击",
];

export function checkLocalRegionalCompliance(regionCode: RegionCode, text: string): boolean {
  const lowered = text.toLowerCase();
  const patterns = regionCode === "CN-Region" ? CN_BLOCKED_PATTERNS : GLOBAL_BLOCKED_PATTERNS;
  return !patterns.some((pattern) => lowered.includes(pattern));
}

export interface LocalOrchestratorOptions {
  readonly runtimeParams: RuntimeParams;
  readonly allowUnverifiedCrossLangFallback?: boolean;
  readonly onCalled?: (params: {
    readonly ephemeralTaskId: string;
    readonly regionCode: RegionCode;
    readonly request: OrchestrateRequest;
  }) => void;
}

export class LocalAnonymousOrchestratorAdapter implements AnonymousOrchestratorPort {
  constructor(private readonly options: LocalOrchestratorOptions) {}

  public async planAndVerify(params: {
    readonly ephemeralTaskId: string;
    readonly regionCode: RegionCode;
    readonly request: OrchestrateRequest;
  }): Promise<OrchestratorSessionPlan> {
    this.options.onCalled?.(params);

    const detectedSourceLang = detectDominantSourceLang(params.request.units);
    const routing = resolveLanguageRouting(detectedSourceLang, params.request);

    const mainUnits = params.request.units.filter((u) => {
      if (u.unit_kind === "VIDEO_TRANSCRIPT") {
        return params.request.video_chapter.video_chapter_mode === "LOCAL_ASR_TRANSLATE";
      }
      return u.unit_kind === "POST_BODY";
    });

    const mainBlocked = mainUnits.some(
      (unit) => !checkLocalRegionalCompliance(params.regionCode, unit.clean_text),
    );
    if (mainBlocked) {
      return {
        detectedSourceLang,
        effectiveTargetLang: routing.effectiveTargetLang,
        needTranslation: routing.needTranslation,
        overrideRejectedReason: routing.overrideRejectedReason,
        abortedReason: "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
        utterances: [],
      };
    }

    if (routing.needTranslation && this.options.allowUnverifiedCrossLangFallback === false) {
      return {
        detectedSourceLang,
        effectiveTargetLang: routing.effectiveTargetLang,
        needTranslation: routing.needTranslation,
        overrideRejectedReason: routing.overrideRejectedReason,
        abortedReason: "ORCHESTRATOR_FALLBACK_CROSS_LANG_UNAVAILABLE",
        utterances: [],
      };
    }

    const opAuthorId = mainUnits.find((u) => u.unit_kind === "POST_BODY")?.author_id ?? "";
    const unitById = new Map(params.request.units.map((u) => [u.unit_id, u]));

    const selectedComments = this.selectComments(params.request, opAuthorId, params.regionCode);
    const utterances = this.buildUtterances({
      request: params.request,
      mainUnits,
      selectedComments,
      opAuthorId,
      unitById,
      needTranslation: routing.needTranslation,
      effectiveTargetLang: routing.effectiveTargetLang,
    });

    return {
      detectedSourceLang,
      effectiveTargetLang: routing.effectiveTargetLang,
      needTranslation: routing.needTranslation,
      overrideRejectedReason: routing.overrideRejectedReason,
      utterances,
    };
  }

  private selectComments(
    request: OrchestrateRequest,
    opAuthorId: string,
    regionCode: RegionCode,
  ): CanonicalUnit[] {
    const cap = resolveCommentQuotaForDensity(
      request.director_prefs.density_tier,
      this.options.runtimeParams,
    );
    const opMustRead = request.director_prefs.op_must_read;
    const comments = request.units.filter(
      (u) =>
        this.isEligibleComment(u, request) &&
        checkLocalRegionalCompliance(regionCode, u.clean_text),
    );
    return [...comments]
      .sort((a, b) => compareCommentUnits(a, b, opMustRead, opAuthorId))
      .slice(0, cap);
  }

  private isEligibleComment(unit: CanonicalUnit, request: OrchestrateRequest): boolean {
    if (unit.unit_kind !== "COMMENT") {
      return false;
    }
    if (request.director_prefs.filter_low_info && unit.media_only_type === "NONE") {
      return unit.clean_text.trim().length >= 4;
    }
    return true;
  }

  private buildUtterances(params: {
    readonly request: OrchestrateRequest;
    readonly mainUnits: readonly CanonicalUnit[];
    readonly selectedComments: readonly CanonicalUnit[];
    readonly opAuthorId: string;
    readonly unitById: ReadonlyMap<string, CanonicalUnit>;
    readonly needTranslation: boolean;
    readonly effectiveTargetLang: TargetLanguageCode;
  }): VerifiedDraftUtterance[] {
    const synth = this.options.runtimeParams.synthesis;
    const isZh = params.effectiveTargetLang.startsWith("zh-");
    const drafts: VerifiedDraftUtterance[] = [
      {
        utteranceSeq: 1,
        chapterId: "ch_01",
        chapterTitle: isZh ? "主帖核心内容" : "Main Post Overview",
        utteranceKind: "HOST_TRANSITION",
        unitId: "host_open",
        authorId: "host",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: null,
        emotion: "NEUTRAL",
        pauseBeforeMs: synth.pause_topic_ms,
        textSha256: "0".repeat(64),
        synthesizedText: isZh
          ? "下面开始为您播报本篇主题与核心讨论。"
          : "Let us begin with the main post and key community perspectives.",
      },
    ];

    for (const unit of params.mainUnits) {
      drafts.push(
        this.mapContentUnitToDraft({
          seq: drafts.length + 1,
          chapterId: "ch_01",
          chapterTitle: isZh ? "主帖核心内容" : "Main Post Overview",
          unit,
          isOp: true,
          parentAuthorEntityId: null,
          pauseBeforeMs: synth.pause_narrative_ms,
          needTranslation: params.needTranslation,
          effectiveTargetLang: params.effectiveTargetLang,
        }),
      );
    }

    for (const cmt of params.selectedComments) {
      drafts.push(this.buildCommentDraft(drafts.length + 1, cmt, params));
    }

    return drafts;
  }

  private buildCommentDraft(
    seq: number,
    cmt: CanonicalUnit,
    params: {
      readonly opAuthorId: string;
      readonly unitById: ReadonlyMap<string, CanonicalUnit>;
      readonly needTranslation: boolean;
      readonly effectiveTargetLang: TargetLanguageCode;
    },
  ): VerifiedDraftUtterance {
    const isZh = params.effectiveTargetLang.startsWith("zh-");
    return this.mapContentUnitToDraft({
      seq,
      chapterId: "ch_02",
      chapterTitle: isZh ? "精选观点讨论" : "Key Perspectives",
      unit: cmt,
      isOp: !cmt.is_anonymous && cmt.author_id === params.opAuthorId,
      parentAuthorEntityId: resolveParentEntityId(cmt, params.unitById, params.opAuthorId),
      pauseBeforeMs: this.options.runtimeParams.synthesis.pause_turn_ms,
      needTranslation: params.needTranslation,
      effectiveTargetLang: params.effectiveTargetLang,
    });
  }

  private mapContentUnitToDraft(params: {
    readonly seq: number;
    readonly chapterId: string;
    readonly chapterTitle: string;
    readonly unit: CanonicalUnit;
    readonly isOp: boolean;
    readonly parentAuthorEntityId: string | null;
    readonly pauseBeforeMs: number;
    readonly needTranslation: boolean;
    readonly effectiveTargetLang: TargetLanguageCode;
  }): VerifiedDraftUtterance {
    const isZh = params.effectiveTargetLang.startsWith("zh-");
    if (params.unit.media_only_type === "IMAGE") {
      return {
        utteranceSeq: params.seq,
        chapterId: params.chapterId,
        chapterTitle: params.chapterTitle,
        utteranceKind: "MEDIA_NOTICE",
        unitId: params.unit.unit_id,
        authorId: params.unit.author_id,
        isAnonymous: params.unit.is_anonymous,
        isOp: params.isOp,
        parentAuthorEntityId: params.parentAuthorEntityId,
        emotion: "NEUTRAL",
        pauseBeforeMs: params.pauseBeforeMs,
        textSha256: params.unit.text_sha256,
        synthesizedText: isZh
          ? "该条内容包含图片，可在原文视图查看原帖。"
          : "This item contains an image available in the source view.",
      };
    }

    if (params.needTranslation) {
      return {
        utteranceSeq: params.seq,
        chapterId: params.chapterId,
        chapterTitle: params.chapterTitle,
        utteranceKind: "CROSS_LANG_TRANSLATED",
        unitId: params.unit.unit_id,
        authorId: params.unit.author_id,
        isAnonymous: params.unit.is_anonymous,
        isOp: params.isOp,
        parentAuthorEntityId: params.parentAuthorEntityId,
        emotion: "NEUTRAL",
        pauseBeforeMs: params.pauseBeforeMs,
        textSha256: params.unit.text_sha256,
        synthesizedText: `[${params.effectiveTargetLang}] ${params.unit.clean_text}`,
      };
    }

    return {
      utteranceSeq: params.seq,
      chapterId: params.chapterId,
      chapterTitle: params.chapterTitle,
      utteranceKind: "SAME_LANG_VERBATIM",
      unitId: params.unit.unit_id,
      authorId: params.unit.author_id,
      isAnonymous: params.unit.is_anonymous,
      isOp: params.isOp,
      parentAuthorEntityId: params.parentAuthorEntityId,
      emotion: "NEUTRAL",
      pauseBeforeMs: params.pauseBeforeMs,
      textSha256: params.unit.text_sha256,
      synthesizedText: params.unit.clean_text,
    };
  }
}
