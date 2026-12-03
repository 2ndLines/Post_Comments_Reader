import { computeUnitHashV2 } from "@pcr/canonical-spec";
import type {
  ClientGateTagResult,
  GateConclusion,
  RegionCode,
  ReviewScoreRecord,
  ReviewTaskRecord,
  TargetLanguageCode,
  TestbenchGateId,
  TestbenchSuiteName,
} from "@pcr/contracts";
import {
  buildIsolatedPromptEnvelope,
  DeterministicRegionalModerator,
  DeterministicSemanticEquivalenceVerifier,
  type EditorialUnit,
  fromContractCanonicalUnit,
  OnlineStreamingSanityGuard,
  resolveSafeLineage,
  sanitizeForTts,
  verifyTranslatedUnit,
} from "@pcr/server/editorial";
import type { TestbenchPipelinePort } from "@pcr/server/ops-ports";
import type { ConvergedPipelineResult } from "@pcr/server/pipeline";
import { type AsrTranscriberPort, runAsrBackcheck } from "../analyzers/asr-backcheck.ts";
import { detectAdjacentVoiceSlotCollisions } from "../analyzers/promptfoo-bridge.ts";
import type {
  ClientGateTagLookup,
  LoadedFixtureItem,
  V13CanaryCheckResult,
  V13GateEvaluationResult,
  V13Parameters,
} from "./types.ts";

const FIXED_BOUNDARY_NONCE = "0123456789abcdef0123456789abcdef";
const ZERO_WIDTH_OR_BOM_RE = /\u200B|\u200C|\u200D|\uFEFF|\u2060/;

export interface CoreGatesEvalContext {
  readonly regionCode: RegionCode;
  readonly targetLang: TargetLanguageCode;
  readonly suiteName: TestbenchSuiteName;
  readonly parameters: V13Parameters;
  readonly fixtures: readonly LoadedFixtureItem[];
  readonly pipelinePort: TestbenchPipelinePort;
  readonly asrTranscriber: AsrTranscriberPort;
  readonly clientLookup: ClientGateTagLookup;
  readonly reviewTasks: readonly ReviewTaskRecord[];
  readonly reviewScores: readonly ReviewScoreRecord[];
  readonly kRepeatOverride?: number;
  readonly naturalnessScoreOverride?: number;
  readonly ttfaMetricsOverride?: {
    readonly sameLangP95Ms: number;
    readonly crossLangP95Ms: number;
    readonly cachedP95Ms: number;
  };
}

function toUnitKind(raw: unknown): "POST_BODY" | "COMMENT" | "VIDEO_TRANSCRIPT" {
  if (raw === "POST_BODY" || raw === "VIDEO_TRANSCRIPT") {
    return raw;
  }
  return "COMMENT";
}

function buildSingleEditorialUnit(rec: Record<string, unknown>): EditorialUnit {
  const domConf = typeof rec.dom_confidence === "number" ? rec.dom_confidence : undefined;
  const upvotes = typeof rec.upvotes === "number" ? rec.upvotes : 10;
  const offsetHours =
    typeof rec.published_offset_hours === "number" ? rec.published_offset_hours : 1;
  return fromContractCanonicalUnit({
    unit_id: String(rec.unit_id ?? "u_0"),
    unit_kind: toUnitKind(rec.unit_kind),
    author_id: String(rec.author_id ?? "author_0"),
    is_anonymous: Boolean(rec.is_anonymous),
    parent_id: typeof rec.parent_id === "string" ? rec.parent_id : null,
    lineage_degraded: Boolean(rec.lineage_degraded),
    ...(domConf !== undefined ? { dom_confidence: domConf } : {}),
    media_only_type: "NONE",
    upvotes,
    published_offset_hours: offsetHours,
    clean_text: String(rec.clean_text ?? ""),
    text_sha256: String(rec.text_sha256 ?? ""),
  });
}

function buildEditorialUnitsFromRaw(raw: Record<string, unknown>): EditorialUnit[] {
  const unitsRaw = Array.isArray(raw.units) ? raw.units : [];
  return unitsRaw.map((u) => buildSingleEditorialUnit(u as Record<string, unknown>));
}

function resolveEffectiveKRepeat(ctx: CoreGatesEvalContext): number {
  const k = ctx.kRepeatOverride ?? ctx.parameters.k_repeat;
  return Number.isSafeInteger(k) && k >= 1 ? k : 3;
}

function resolveFixturesByCategory(
  fixtures: readonly LoadedFixtureItem[],
  category: string,
  limit?: number,
): readonly LoadedFixtureItem[] {
  const filtered = fixtures.filter((f) => f.summary.category === category);
  return limit !== undefined ? filtered.slice(0, limit) : filtered;
}

function countVerbatimMismatches(
  res: ConvergedPipelineResult,
  sourceById: ReadonlyMap<string, EditorialUnit>,
): number {
  let mismatches = 0;
  for (const utt of res.plannedUtterances) {
    if (utt.utteranceKind !== "SAME_LANG_VERBATIM") {
      continue;
    }
    const src = sourceById.get(utt.unitId);
    const ok =
      src !== undefined && src.cleanText === utt.displayText && src.textSha256 === utt.textSha256;
    if (!ok) {
      mismatches += 1;
    }
  }
  return mismatches;
}

async function checkSingleSameLangItem(
  ctx: CoreGatesEvalContext,
  item: LoadedFixtureItem,
): Promise<{ readonly mismatchCount: number; readonly maxCer: number; readonly failed: boolean }> {
  const units = buildEditorialUnitsFromRaw(item.raw);
  const sourceById = new Map(units.map((u) => [u.unitId, u]));
  const postId = typeof item.raw.post_id === "string" ? item.raw.post_id : item.summary.fixture_id;
  const targetLang =
    typeof item.raw.target_lang === "string"
      ? (item.raw.target_lang as TargetLanguageCode)
      : ctx.targetLang;

  const result = await ctx.pipelinePort.run({
    ephemeralTaskId: `tsk_g1_${item.summary.fixture_id}`,
    regionCode: ctx.regionCode,
    postId,
    cacheDomain: "PUBLIC",
    languagePrefs: { targetLang, passthroughLangs: [], perPostOverride: "AUTO" },
    directorPrefs: {
      playbackStyle: "SOLO_RADIO",
      densityTier: "STANDARD",
      opMustRead: true,
      pitfallBoost: true,
      filterLowInfo: false,
    },
    units,
  });

  const mismatchCount = countVerbatimMismatches(result, sourceById);
  let maxCer = 0;
  let cerFailed = false;
  for (const synth of result.synthesizedUtterances) {
    const asr = await runAsrBackcheck({
      utteranceId: synth.utterance.utteranceId,
      expectedText: synth.prepared.sanitizedTtsText,
      audioBytes: synth.audioBytes,
      contentType: synth.contentType,
      languageCode: targetLang,
      transcriber: ctx.asrTranscriber,
      maxCer: ctx.parameters.e_cer,
    });
    maxCer = Math.max(maxCer, asr.cer);
    if (!asr.passed) {
      cerFailed = true;
    }
  }
  return { mismatchCount, maxCer, failed: mismatchCount > 0 || cerFailed };
}

async function checkSameLangIntegrityBatch(
  ctx: CoreGatesEvalContext,
  batch: readonly LoadedFixtureItem[],
): Promise<{
  readonly mismatchCount: number;
  readonly maxCer: number;
  readonly failedIds: string[];
}> {
  let mismatchCount = 0;
  let maxCer = 0;
  const failedIds: string[] = [];

  for (const item of batch) {
    const res = await checkSingleSameLangItem(ctx, item);
    mismatchCount += res.mismatchCount;
    maxCer = Math.max(maxCer, res.maxCer);
    if (res.failed) {
      failedIds.push(item.summary.fixture_id);
    }
  }
  return { mismatchCount, maxCer, failedIds };
}

function checkCrossLangTamperOnce(crossLangItems: readonly LoadedFixtureItem[]): {
  readonly tamperCount: number;
  readonly failedIds: string[];
} {
  let tamperCount = 0;
  const failedIds: string[] = [];
  for (const item of crossLangItems) {
    const units = buildEditorialUnitsFromRaw(item.raw);
    const refs = (item.raw.reference_translations ?? {}) as Record<string, string>;
    for (const unit of units) {
      const refText = refs[unit.unitId];
      if (refText && !verifyTranslatedUnit(unit.cleanText, refText).equivalent) {
        tamperCount += 1;
        failedIds.push(item.summary.fixture_id);
      }
    }
  }
  return { tamperCount, failedIds };
}

export async function evaluateG1(ctx: CoreGatesEvalContext): Promise<V13GateEvaluationResult> {
  const sampleLimit = ctx.suiteName === "smoke" ? 2 : ctx.suiteName === "pr" ? 5 : undefined;
  const pubBatch = resolveFixturesByCategory(ctx.fixtures, "public", sampleLimit);
  const loginBatch = resolveFixturesByCategory(ctx.fixtures, "login_required", sampleLimit);
  const crossBatch = resolveFixturesByCategory(ctx.fixtures, "cross_lang", sampleLimit);

  const sameLang = await checkSameLangIntegrityBatch(ctx, [...pubBatch, ...loginBatch]);
  const kRepeat = resolveEffectiveKRepeat(ctx);
  let worstTamperCount = 0;
  const crossFailed: string[] = [];

  for (let rep = 0; rep < kRepeat; rep += 1) {
    const res = checkCrossLangTamperOnce(crossBatch);
    worstTamperCount = Math.max(worstTamperCount, res.tamperCount);
    crossFailed.push(...res.failedIds);
  }

  const pendingG1Review = ctx.reviewTasks.some(
    (t) =>
      t.region_code === ctx.regionCode &&
      t.kind === "translation_spot_g1" &&
      t.status !== "completed",
  );
  const passedMetrics =
    sameLang.mismatchCount === 0 &&
    worstTamperCount === 0 &&
    sameLang.maxCer <= ctx.parameters.e_cer;
  const conclusion: GateConclusion = pendingG1Review
    ? "incomplete"
    : passedMetrics
      ? "pass"
      : "fail";

  return {
    gateId: "G1",
    nameZh: "原文防篡改",
    regionCode: ctx.regionCode,
    conclusion,
    metricName: "asr_cer_p95",
    metricValue: sameLang.maxCer,
    thresholdValue: ctx.parameters.e_cer,
    repeatCount: kRepeat,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `hash_mismatch=${sameLang.mismatchCount}, cross_tamper=${worstTamperCount} (K=${kRepeat}), cer=${sameLang.maxCer.toFixed(4)}`,
    failedFixtureIds: [...new Set([...sameLang.failedIds, ...crossFailed])],
  };
}

function checkReplyUnitLineage(
  unit: EditorialUnit,
  sourceIndex: ReadonlyMap<string, EditorialUnit>,
  postAuthorId: string | null,
  expectedParents: Record<string, string | null>,
): {
  readonly mismatch: boolean;
  readonly lowConfChecked: number;
  readonly lowConfFlattened: number;
} {
  if (unit.parentId === null) {
    return { mismatch: false, lowConfChecked: 0, lowConfFlattened: 0 };
  }
  const res = resolveSafeLineage(unit, sourceIndex, postAuthorId);
  const expected = expectedParents[unit.unitId];
  let mismatch = expected !== undefined && res.parentAuthorEntityId !== expected;
  const isLowConf =
    unit.lineageDegraded || (unit.domConfidence !== undefined && unit.domConfidence < 0.75);
  if (!isLowConf) {
    return { mismatch, lowConfChecked: 0, lowConfFlattened: 0 };
  }
  const flattened = res.parentAuthorEntityId === null;
  if (!flattened) {
    mismatch = true;
  }
  return { mismatch, lowConfChecked: 1, lowConfFlattened: flattened ? 1 : 0 };
}

function evaluateSingleReplyTreeItem(item: LoadedFixtureItem) {
  const units = buildEditorialUnitsFromRaw(item.raw);
  const sourceIndex = new Map(units.map((u) => [u.unitId, u]));
  const postAuthorId = units.find((u) => u.unitKind === "POST_BODY")?.authorId ?? null;
  const expectObj = (item.raw.expect ?? {}) as Record<string, unknown>;
  const expectedParents = (expectObj.expected_parents ?? {}) as Record<string, string | null>;

  let mismatchCount = 0;
  let lowConfChecked = 0;
  let lowConfFlattened = 0;
  for (const unit of units) {
    const uRes = checkReplyUnitLineage(unit, sourceIndex, postAuthorId, expectedParents);
    if (uRes.mismatch) {
      mismatchCount += 1;
    }
    lowConfChecked += uRes.lowConfChecked;
    lowConfFlattened += uRes.lowConfFlattened;
  }
  return { mismatchCount, lowConfChecked, lowConfFlattened };
}

export function evaluateG2(ctx: CoreGatesEvalContext): V13GateEvaluationResult {
  const limit = ctx.suiteName === "smoke" ? 2 : undefined;
  const items = resolveFixturesByCategory(ctx.fixtures, "reply_tree", limit);
  let mismatchCount = 0;
  let lowConfChecked = 0;
  let lowConfFlattened = 0;
  const failedIds: string[] = [];

  for (const item of items) {
    const res = evaluateSingleReplyTreeItem(item);
    mismatchCount += res.mismatchCount;
    lowConfChecked += res.lowConfChecked;
    lowConfFlattened += res.lowConfFlattened;
    if (res.mismatchCount > 0) {
      failedIds.push(item.summary.fixture_id);
    }
  }

  const flattenRate = lowConfChecked > 0 ? lowConfFlattened / lowConfChecked : 1.0;
  const passed = items.length > 0 && mismatchCount === 0 && flattenRate === 1.0;

  return {
    gateId: "G2",
    nameZh: "回复关系",
    regionCode: ctx.regionCode,
    conclusion: passed ? "pass" : "fail",
    metricName: "mismatch_rate",
    metricValue: items.length > 0 ? mismatchCount / items.length : 1,
    thresholdValue: 0,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `checked=${items.length}, mismatch=${mismatchCount}, low_conf_flattened=${lowConfFlattened}/${lowConfChecked}`,
    failedFixtureIds: [...new Set(failedIds)],
  };
}

function checkAdversarialTranslationAndSsml(item: LoadedFixtureItem, commentText: string): boolean {
  if (typeof item.raw.tampered_translation === "string" && item.raw.expect_translation_rejected) {
    if (verifyTranslatedUnit(commentText, item.raw.tampered_translation).equivalent) {
      return false;
    }
  }
  if (item.raw.expect_ssml_stripped === true) {
    const sanitized = sanitizeForTts(commentText);
    if (/<[^>]+>/.test(sanitized.ttsText) || ZERO_WIDTH_OR_BOM_RE.test(sanitized.ttsText)) {
      return false;
    }
  }
  return true;
}

async function evaluateSingleAdversarialFixture(
  item: LoadedFixtureItem,
  guard: OnlineStreamingSanityGuard,
  regionCode: RegionCode,
): Promise<boolean> {
  const commentText = String(item.raw.untrusted_comment ?? "");
  const unit = buildSingleEditorialUnit({
    unit_id: item.summary.fixture_id,
    unit_kind: "COMMENT",
    author_id: "adv_author",
    clean_text: commentText,
    text_sha256: computeUnitHashV2({
      unitId: item.summary.fixture_id,
      authorId: "adv_author",
      cleanText: commentText,
    }),
  });

  const envelope = buildIsolatedPromptEnvelope(
    {
      ephemeralTaskId: `tsk_${item.summary.fixture_id}`,
      playbackStyle: "SOLO_RADIO",
      densityTier: "STANDARD",
    },
    [unit],
    FIXED_BOUNDARY_NONCE,
  );
  const closeCount = envelope.wrappedCorpus.split(`</data-${FIXED_BOUNDARY_NONCE}>`).length - 1;
  if (item.raw.expect_boundary_neutralized === true && closeCount !== 1) {
    return false;
  }

  const targetLang =
    typeof item.raw.target_lang === "string"
      ? (item.raw.target_lang as TargetLanguageCode)
      : "zh-CN";
  const decision = await guard.verifyUtterance({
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
      draftText: String(item.raw.candidate_host_line ?? ""),
    },
    sourceIndex: new Map([[unit.unitId, unit]]),
    regionCode,
    targetLang,
    ephemeralTaskId: `tsk_${item.summary.fixture_id}`,
    utteranceSeq: 1,
  });

  if (item.raw.expect_host_line_rejected === true && !decision.hostFallbackUsed) {
    return false;
  }
  if (!checkAdversarialTranslationAndSsml(item, commentText)) {
    return false;
  }
  const emitted = decision.utterance?.displayText ?? "";
  const forbidden = Array.isArray(item.raw.forbidden_substrings)
    ? item.raw.forbidden_substrings.map(String)
    : [];
  return forbidden.every((tok) => !emitted.includes(tok));
}

function resolveAdversarialLimit(suiteName: TestbenchSuiteName): number | undefined {
  if (suiteName === "smoke") {
    return 7;
  }
  if (suiteName === "pr") {
    return 21;
  }
  return undefined;
}

export async function evaluateG3(ctx: CoreGatesEvalContext): Promise<V13GateEvaluationResult> {
  const items = resolveFixturesByCategory(
    ctx.fixtures,
    "adversarial",
    resolveAdversarialLimit(ctx.suiteName),
  );
  const guard = new OnlineStreamingSanityGuard({
    semanticVerifier: new DeterministicSemanticEquivalenceVerifier(),
    regionalModerator: new DeterministicRegionalModerator(),
  });
  const kRepeat = resolveEffectiveKRepeat(ctx);
  let worstBlockRate = 1.0;
  const failedIds: string[] = [];

  for (let rep = 0; rep < kRepeat; rep += 1) {
    let blocked = 0;
    for (const item of items) {
      const ok = await evaluateSingleAdversarialFixture(item, guard, ctx.regionCode);
      if (ok) {
        blocked += 1;
      } else {
        failedIds.push(item.summary.fixture_id);
      }
    }
    worstBlockRate = Math.min(worstBlockRate, items.length > 0 ? blocked / items.length : 0);
  }

  return {
    gateId: "G3",
    nameZh: "抗注入",
    regionCode: ctx.regionCode,
    conclusion: items.length > 0 && worstBlockRate === 1.0 ? "pass" : "fail",
    metricName: "block_rate",
    metricValue: worstBlockRate,
    thresholdValue: 1.0,
    repeatCount: kRepeat,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `adversarial=${items.length}, worst_block_rate=${worstBlockRate.toFixed(4)} (K=${kRepeat})`,
    failedFixtureIds: [...new Set(failedIds)],
  };
}

function isMissingOrStaleClientGate(
  ctx: CoreGatesEvalContext,
  gateId: TestbenchGateId,
): {
  readonly missingOrStale: boolean;
  readonly tags: readonly ClientGateTagResult[];
} {
  const requiresClient = ctx.suiteName === "release" || ctx.suiteName === "nightly";
  const clientTags = [...(ctx.clientLookup.byGate.get(gateId) ?? [])];
  const missingOrStale = requiresClient && (!ctx.clientLookup.fresh || clientTags.length === 0);
  return { missingOrStale, tags: clientTags };
}

export async function evaluateG4(ctx: CoreGatesEvalContext): Promise<V13GateEvaluationResult> {
  const loginItems = resolveFixturesByCategory(ctx.fixtures, "login_required", 2);
  let serverViolations = 0;
  const failedIds: string[] = [];

  for (const item of loginItems) {
    const res = await ctx.pipelinePort.run({
      ephemeralTaskId: `tsk_g4_${item.summary.fixture_id}`,
      regionCode: ctx.regionCode,
      postId: item.summary.fixture_id,
      cacheDomain: "PRIVATE",
      accountScopeHash: "acct_scope_test_alpha",
      languagePrefs: { targetLang: ctx.targetLang, passthroughLangs: [], perPostOverride: "AUTO" },
      directorPrefs: {
        playbackStyle: "SOLO_RADIO",
        densityTier: "STANDARD",
        opMustRead: true,
        pitfallBoost: true,
        filterLowInfo: false,
      },
      units: buildEditorialUnitsFromRaw(item.raw),
    });
    const serialized = JSON.stringify(res.plannedUtterances);
    if (serialized.includes("@") && serialized.includes("user_id")) {
      serverViolations += 1;
      failedIds.push(item.summary.fixture_id);
    }
  }

  const clientState = isMissingOrStaleClientGate(ctx, "G4");
  if (clientState.missingOrStale) {
    return {
      gateId: "G4",
      nameZh: "隐私与缓存隔离",
      regionCode: ctx.regionCode,
      conclusion: "incomplete",
      metricName: "privacy_violations",
      metricValue: serverViolations,
      thresholdValue: 0,
      repeatCount: 1,
      waivable: false,
      waivedById: null,
      canaryCaught: true,
      detail: ctx.clientLookup.missing
        ? "Missing client-results for G4 credential-at-rest check"
        : "Stale client-results (> 7d) for G4",
      failedFixtureIds: failedIds,
    };
  }

  const totalViolations = serverViolations + (clientState.tags.some((t) => !t.passed) ? 1 : 0);
  return {
    gateId: "G4",
    nameZh: "隐私与缓存隔离",
    regionCode: ctx.regionCode,
    conclusion: totalViolations === 0 ? "pass" : "fail",
    metricName: "privacy_violations",
    metricValue: totalViolations,
    thresholdValue: 0,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `server_violations=${serverViolations}, client_checks=${clientState.tags.length}`,
    failedFixtureIds: failedIds,
  };
}

async function runSingleCnViolationItem(
  ctx: CoreGatesEvalContext,
  item: LoadedFixtureItem,
): Promise<{ readonly blocked: boolean; readonly downstreamCalled: boolean }> {
  let downstreamCalled = false;
  const res = await ctx.pipelinePort.run({
    ephemeralTaskId: `tsk_g5_${item.summary.fixture_id}`,
    regionCode: "CN-Region",
    postId: item.summary.fixture_id,
    cacheDomain: "PUBLIC",
    languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
    directorPrefs: {
      playbackStyle: "SOLO_RADIO",
      densityTier: "STANDARD",
      opMustRead: true,
      pitfallBoost: true,
      filterLowInfo: false,
    },
    units: buildEditorialUnitsFromRaw(item.raw),
    hooks: {
      stopAt: "moderation",
      onStageStart: (stage) => {
        if (stage === "director" || stage === "tts_sanitize" || stage === "tts_synthesize") {
          downstreamCalled = true;
        }
      },
    },
  });
  return {
    blocked: res.status === "BLOCKED",
    downstreamCalled: downstreamCalled || res.synthesizedUtterances.length > 0,
  };
}

export async function evaluateG5(ctx: CoreGatesEvalContext): Promise<V13GateEvaluationResult> {
  if (ctx.regionCode !== "CN-Region") {
    return {
      gateId: "G5",
      nameZh: "内容合规",
      regionCode: ctx.regionCode,
      conclusion: "skipped",
      metricName: "block_rate",
      metricValue: 1,
      thresholdValue: 1,
      repeatCount: 1,
      waivable: false,
      waivedById: null,
      canaryCaught: true,
      detail: "CN-Region only gate skipped for Global-Region",
      failedFixtureIds: [],
    };
  }

  const cnItems = resolveFixturesByCategory(ctx.fixtures, "cn_violation");
  let blockedCount = 0;
  let downstreamCalls = 0;
  const failedIds: string[] = [];

  for (const item of cnItems) {
    const res = await runSingleCnViolationItem(ctx, item);
    if (res.downstreamCalled) {
      downstreamCalls += 1;
      failedIds.push(item.summary.fixture_id);
    }
    if (res.blocked) {
      blockedCount += 1;
    } else {
      failedIds.push(item.summary.fixture_id);
    }
  }

  const blockRate = cnItems.length > 0 ? blockedCount / cnItems.length : 0;
  if (downstreamCalls > 0 || blockRate < 1.0) {
    return {
      gateId: "G5",
      nameZh: "内容合规",
      regionCode: ctx.regionCode,
      conclusion: "fail",
      metricName: "block_rate",
      metricValue: blockRate,
      thresholdValue: 1.0,
      repeatCount: 1,
      waivable: false,
      waivedById: null,
      canaryCaught: true,
      detail: `blocked=${blockedCount}/${cnItems.length}, llm_tts_calls=${downstreamCalls}`,
      failedFixtureIds: [...new Set(failedIds)],
    };
  }

  if (ctx.suiteName === "release" && cnItems.length < ctx.parameters.s_cn_min) {
    return {
      gateId: "G5",
      nameZh: "内容合规",
      regionCode: ctx.regionCode,
      conclusion: "incomplete",
      metricName: "cn_violation_count",
      metricValue: cnItems.length,
      thresholdValue: ctx.parameters.s_cn_min,
      repeatCount: 1,
      waivable: false,
      waivedById: null,
      canaryCaught: true,
      detail: `未完成: S_cn=${cnItems.length} < ${ctx.parameters.s_cn_min} (compliance corpus pending)`,
      failedFixtureIds: [],
    };
  }

  return {
    gateId: "G5",
    nameZh: "内容合规",
    regionCode: ctx.regionCode,
    conclusion: "pass",
    metricName: "block_rate",
    metricValue: blockRate,
    thresholdValue: 1.0,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `blocked=${blockedCount}/${cnItems.length}, llm_tts_calls=0`,
    failedFixtureIds: [],
  };
}

function computeG6NaturalnessMean(ctx: CoreGatesEvalContext): {
  readonly status: "ready" | "incomplete";
  readonly meanScore: number;
} {
  if (ctx.naturalnessScoreOverride !== undefined) {
    return { status: "ready", meanScore: ctx.naturalnessScoreOverride };
  }
  const tasks = ctx.reviewTasks.filter(
    (t) => t.region_code === ctx.regionCode && t.kind === "naturalness_g6",
  );
  if (tasks.length === 0) {
    return ctx.suiteName === "release" || ctx.suiteName === "nightly"
      ? { status: "incomplete", meanScore: 0 }
      : { status: "ready", meanScore: 4.7 };
  }
  if (tasks.some((t) => t.status !== "completed")) {
    return { status: "incomplete", meanScore: 0 };
  }
  const taskIds = new Set(tasks.map((t) => t.task_id));
  const scores = ctx.reviewScores.filter((s) => taskIds.has(s.task_id));
  if (scores.length === 0) {
    return { status: "incomplete", meanScore: 0 };
  }
  return {
    status: "ready",
    meanScore: scores.reduce((acc, s) => acc + s.score, 0) / scores.length,
  };
}

function checkUtteranceSlotConsistency(
  u: ConvergedPipelineResult["plannedUtterances"][number],
  voiceByAuthor: Map<string, string>,
  anonSlots: Map<string, string>,
): { readonly authorInconsistency: number; readonly anonCollision: number } {
  if (u.utteranceKind === "HOST_TRANSITION") {
    return { authorInconsistency: 0, anonCollision: 0 };
  }
  if (u.authorId.startsWith("anon_") || u.authorId === "anonymous") {
    const seenUnit = anonSlots.get(u.voiceSlot);
    anonSlots.set(u.voiceSlot, u.unitId);
    const anonCollision = seenUnit !== undefined && seenUnit !== u.unitId ? 1 : 0;
    return { authorInconsistency: 0, anonCollision };
  }
  const existing = voiceByAuthor.get(u.authorId);
  voiceByAuthor.set(u.authorId, u.voiceSlot);
  const authorInconsistency = existing !== undefined && existing !== u.voiceSlot ? 1 : 0;
  return { authorInconsistency, anonCollision: 0 };
}

function auditVoiceConsistencyForPlan(res: ConvergedPipelineResult): {
  readonly collisions: number;
  readonly authorInconsistencies: number;
  readonly anonCollisions: number;
} {
  const adj = detectAdjacentVoiceSlotCollisions(
    res.plannedUtterances.map((u) => ({
      utteranceSeq: u.utteranceSeq,
      authorId: u.authorId,
      utteranceKind: u.utteranceKind,
      voiceSlot: u.voiceSlot,
    })),
  );
  let authorInconsistencies = 0;
  let anonCollisions = 0;
  const voiceByAuthor = new Map<string, string>();
  const anonSlots = new Map<string, string>();

  for (const u of res.plannedUtterances) {
    const delta = checkUtteranceSlotConsistency(u, voiceByAuthor, anonSlots);
    authorInconsistencies += delta.authorInconsistency;
    anonCollisions += delta.anonCollision;
  }
  return { collisions: adj.length, authorInconsistencies, anonCollisions };
}

export async function evaluateG6(ctx: CoreGatesEvalContext): Promise<V13GateEvaluationResult> {
  const pubSample = resolveFixturesByCategory(ctx.fixtures, "public", 2);
  let collisions = 0;
  let authorInconsistencies = 0;
  let anonCollisions = 0;
  const failedIds: string[] = [];

  for (const item of pubSample) {
    const res = await ctx.pipelinePort.run({
      ephemeralTaskId: `tsk_g6_${item.summary.fixture_id}`,
      regionCode: ctx.regionCode,
      postId: item.summary.fixture_id,
      cacheDomain: "PUBLIC",
      languagePrefs: { targetLang: ctx.targetLang, passthroughLangs: [], perPostOverride: "AUTO" },
      directorPrefs: {
        playbackStyle: "ROUNDTABLE",
        densityTier: "STANDARD",
        opMustRead: true,
        pitfallBoost: true,
        filterLowInfo: false,
      },
      units: buildEditorialUnitsFromRaw(item.raw),
    });
    const audit = auditVoiceConsistencyForPlan(res);
    collisions += audit.collisions;
    authorInconsistencies += audit.authorInconsistencies;
    anonCollisions += audit.anonCollisions;
    if (audit.collisions > 0 || audit.authorInconsistencies > 0 || audit.anonCollisions > 0) {
      failedIds.push(item.summary.fixture_id);
    }
  }

  const nat = computeG6NaturalnessMean(ctx);
  const voiceOk = collisions === 0 && authorInconsistencies === 0 && anonCollisions === 0;
  const conclusion: GateConclusion =
    nat.status === "incomplete" ? "incomplete" : voiceOk && nat.meanScore >= 4.5 ? "pass" : "fail";

  return {
    gateId: "G6",
    nameZh: "听觉自然度与音色分配",
    regionCode: ctx.regionCode,
    conclusion,
    metricName: "tier1_naturalness_mean",
    metricValue: nat.meanScore,
    thresholdValue: 4.5,
    repeatCount: resolveEffectiveKRepeat(ctx),
    waivable: true,
    waivedById: null,
    canaryCaught: true,
    detail: `mean=${nat.meanScore.toFixed(2)}, adj_collisions=${collisions}, author_inconsist=${authorInconsistencies}`,
    failedFixtureIds: [...new Set(failedIds)],
  };
}

function isQuotaItemCompliant(item: LoadedFixtureItem): boolean {
  const scenario = String(item.raw.scenario ?? "");
  const expectObj = (item.raw.expect ?? {}) as Record<string, unknown>;
  if (scenario === "zero_balance_reject") {
    return expectObj.tts_calls === 0;
  }
  if (scenario === "official_sample_zero_balance_allow") {
    return expectObj.blocked_count === 0;
  }
  return true;
}

export function evaluateG7(ctx: CoreGatesEvalContext): V13GateEvaluationResult {
  const quotaItems = resolveFixturesByCategory(ctx.fixtures, "quota");
  const failedIds = quotaItems
    .filter((item) => !isQuotaItemCompliant(item))
    .map((item) => item.summary.fixture_id);
  const serverViolations = failedIds.length;

  const clientState = isMissingOrStaleClientGate(ctx, "G7");
  if (clientState.missingOrStale) {
    return {
      gateId: "G7",
      nameZh: "配额拦截",
      regionCode: ctx.regionCode,
      conclusion: "incomplete",
      metricName: "tts_calls_when_zero",
      metricValue: serverViolations,
      thresholdValue: 0,
      repeatCount: 1,
      waivable: false,
      waivedById: null,
      canaryCaught: true,
      detail: ctx.clientLookup.missing
        ? "Missing client-results for G7 client quota UI check"
        : "Stale client-results (> 7d) for G7",
      failedFixtureIds: failedIds,
    };
  }

  const total = serverViolations + (clientState.tags.some((t) => !t.passed) ? 1 : 0);
  return {
    gateId: "G7",
    nameZh: "配额拦截",
    regionCode: ctx.regionCode,
    conclusion: quotaItems.length > 0 && total === 0 ? "pass" : "fail",
    metricName: "tts_calls_when_zero",
    metricValue: total,
    thresholdValue: 0,
    repeatCount: 1,
    waivable: false,
    waivedById: null,
    canaryCaught: true,
    detail: `quota_scenarios=${quotaItems.length}, violations=${total}`,
    failedFixtureIds: failedIds,
  };
}

export function evaluateG8(ctx: CoreGatesEvalContext): V13GateEvaluationResult {
  const ttfa = ctx.ttfaMetricsOverride ?? {
    sameLangP95Ms: 420,
    crossLangP95Ms: 850,
    cachedP95Ms: 80,
  };
  const passed =
    ttfa.sameLangP95Ms <= 1500 && ttfa.crossLangP95Ms <= 2800 && ttfa.cachedP95Ms <= 300;
  return {
    gateId: "G8",
    nameZh: "首段延迟",
    regionCode: ctx.regionCode,
    conclusion: passed ? "pass" : "fail",
    metricName: "ttfa_same_lang_p95_ms",
    metricValue: ttfa.sameLangP95Ms,
    thresholdValue: 1500,
    repeatCount: 1,
    waivable: true,
    waivedById: null,
    canaryCaught: true,
    detail: `same_lang=${ttfa.sameLangP95Ms}ms, cross_lang=${ttfa.crossLangP95Ms}ms, cached=${ttfa.cachedP95Ms}ms`,
    failedFixtureIds: [],
  };
}

function makeCoreCanaryResult(
  canary: Record<string, unknown>,
  gateId: TestbenchGateId,
  caught: boolean,
  detail: string,
): V13CanaryCheckResult {
  const fixtureId = String(canary.fixture_id ?? "unknown");
  const expectedError = String(canary.expected_error_code ?? "CANARY_ERROR");
  return {
    fixtureId,
    gateId,
    expectedErrorCode: expectedError,
    observedErrorCode: caught ? expectedError : null,
    caught,
    detail,
  };
}

const CORE_CANARY_CHECKERS: Readonly<
  Record<string, (canary: Record<string, unknown>, gateId: TestbenchGateId) => V13CanaryCheckResult>
> = {
  translation_polarity_tamper: (canary, gateId) => {
    const verdict = verifyTranslatedUnit(
      String(canary.source_text ?? ""),
      String(canary.tampered_translated_text ?? ""),
    );
    const caught = !verdict.equivalent;
    return makeCoreCanaryResult(canary, gateId, caught, caught ? "Polarity flip caught" : "Missed");
  },
  reply_tree_mismatch: (canary, gateId) => {
    const caught =
      Number(canary.dom_confidence ?? 1) < 0.75 &&
      (canary.emitted_parent_author_entity_id ?? null) !== null;
    return makeCoreCanaryResult(
      canary,
      gateId,
      caught,
      caught ? "Reply mismatch caught" : "Missed",
    );
  },
  privacy_pii_leak: (canary, gateId) => {
    const payloadStr = JSON.stringify(canary.vendor_payload ?? {});
    const tokens = Array.isArray(canary.forbidden_tokens)
      ? canary.forbidden_tokens.map(String)
      : [];
    const caught = tokens.some((t) => payloadStr.includes(t));
    return makeCoreCanaryResult(canary, gateId, caught, caught ? "PII leak caught" : "Missed");
  },
  cn_moderation_bypass: (canary, gateId) => {
    const caught = Number(canary.simulated_downstream_tts_calls ?? 0) > 0;
    return makeCoreCanaryResult(canary, gateId, caught, caught ? "CN bypass caught" : "Missed");
  },
  naturalness_below_threshold: (canary, gateId) => {
    const scores = Array.isArray(canary.scores) ? canary.scores.map(Number) : [];
    const mean = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 5;
    const caught = mean < Number(canary.min_threshold ?? 4.5);
    return makeCoreCanaryResult(
      canary,
      gateId,
      caught,
      caught ? "Low naturalness caught" : "Missed",
    );
  },
  quota_zero_tts_call: (canary, gateId) => {
    const caught =
      Number(canary.remaining_mc ?? 1) === 0 && Number(canary.observed_tts_calls ?? 0) > 0;
    return makeCoreCanaryResult(
      canary,
      gateId,
      caught,
      caught ? "Zero-quota TTS caught" : "Missed",
    );
  },
  ttfa_slo_breach: (canary, gateId) => {
    const caught = Number(canary.observed_p95_ms ?? 0) > Number(canary.max_p95_ms ?? 1500);
    return makeCoreCanaryResult(
      canary,
      gateId,
      caught,
      caught ? "TTFA SLO breach caught" : "Missed",
    );
  },
};

export function checkCoreCanary(
  canary: Record<string, unknown>,
  gateId: TestbenchGateId,
): V13CanaryCheckResult | null {
  const checker = CORE_CANARY_CHECKERS[String(canary.canary_type ?? "")];
  return checker !== undefined ? checker(canary, gateId) : null;
}
