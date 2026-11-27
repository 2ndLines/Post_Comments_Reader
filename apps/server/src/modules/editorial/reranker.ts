import {
  ANONYMOUS_AUTHOR_SENTINELS,
  DEFAULT_RERANKER_PARAMS,
  DEFAULT_SELECTION_PARAMS,
  type DensityTier,
  type EditorialDirectorPrefs,
  type EditorialUnit,
  type RerankOutcome,
  type RerankerParams,
  type ScoredUnit,
  type SelectionParams,
} from "./types.ts";

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const WHITESPACE_ONLY_PATTERN = /^\s+$/;
const MAX_DECAY_PENALTY = 1 - 1e-12;

const PITFALL_KEYWORDS: readonly string[] = [
  "避坑",
  "踩坑",
  "实测",
  "警告",
  "慎买",
  "慎用",
  "慎入",
  "翻车",
  "千万别",
  "切忌",
  "勘误",
  "更正",
  "纠正",
  "反驳",
  "误区",
  "误导",
  "隐患",
  "缺陷",
  "故障",
  "漏水",
  "渗水",
  "漏电",
  "掉电",
  "烧蚀",
  "恰恰相反",
  "事实上",
  "不属实",
  "别信",
  "不建议",
  "骗局",
  "warning",
  "caution",
  "pitfall",
  "caveat",
  "watch out",
  "be careful",
  "correction",
  "rebuttal",
  "debunk",
  "misleading",
  "inaccurate",
  "contrary",
  "defect",
  "recall",
  "scam",
  "beware",
  "do not buy",
  "don't buy",
  "don't recommend",
  "leaks",
  "failed",
  "注意",
  "実測",
  "検証",
  "落とし穴",
  "地雷",
  "不具合",
  "欠陥",
  "訂正",
  "誤り",
  "おすすめしない",
  "주의",
  "경고",
  "실측",
  "함정",
  "결함",
  "오류",
  "정정",
  "비추천",
  "ระวัง",
  "คำเตือน",
  "ข้อควรระวัง",
  "ทดสอบจริง",
  "ปัญหา",
  "ผิดพลาด",
  "advertencia",
  "corrección",
  "defecto",
  "avertissement",
  "piège",
  "défaut",
  "achtung",
  "warnung",
  "fehler",
  "korrektur",
];

interface UnitVector {
  readonly weights: ReadonlyMap<string, number>;
  readonly isEmpty: boolean;
}

interface PreparedCandidate {
  readonly originalIndex: number;
  readonly unit: EditorialUnit;
  readonly uScore: number;
  readonly dScore: number;
  readonly tScore: number;
  readonly gammaI: number;
  readonly bI: number;
  readonly isOp: boolean;
  readonly vector: UnitVector;
}

interface WeightsAndLimit {
  readonly wU: number;
  readonly wD: number;
  readonly wS: number;
  readonly wT: number;
  readonly limit: number;
}

export interface RerankerCallOptions {
  readonly postAuthorId?: string | null;
  readonly reranker?: Partial<RerankerParams>;
  readonly selection?: Partial<SelectionParams>;
}

function clampUnitInterval(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function isAnonymousUnit(unit: EditorialUnit): boolean {
  if (unit.isAnonymous) {
    return true;
  }
  return ANONYMOUS_AUTHOR_SENTINELS.has(unit.authorId.trim().toLowerCase());
}

export function detectPitfallOrRebuttal(text: string): boolean {
  const lowered = text.toLowerCase();
  return PITFALL_KEYWORDS.some((keyword) => lowered.includes(keyword));
}

export function extractVisibleGraphemes(text: string): string[] {
  const graphemes: string[] = [];
  for (const seg of GRAPHEME_SEGMENTER.segment(text)) {
    if (!WHITESPACE_ONLY_PATTERN.test(seg.segment)) {
      graphemes.push(seg.segment);
    }
  }
  return graphemes;
}

export function computeGraphemeEntropyDensity(cleanText: string, lSat: number): number {
  if (lSat <= 0) {
    throw new RangeError("lSat must be positive");
  }
  const graphemes = extractVisibleGraphemes(cleanText);
  const totalCount = graphemes.length;
  if (totalCount < 2) {
    return 0;
  }
  const counts = new Map<string, number>();
  for (const grapheme of graphemes) {
    counts.set(grapheme, (counts.get(grapheme) ?? 0) + 1);
  }
  let entropy = 0;
  for (const cnt of counts.values()) {
    const prob = cnt / totalCount;
    entropy -= prob * Math.log(prob);
  }
  const normalizedEntropy = entropy / Math.log(totalCount);
  const saturation = Math.min(1, totalCount / lSat);
  return clampUnitInterval(normalizedEntropy * saturation);
}

function extractGraphemeNgramCounts(text: string): Map<string, number> {
  const compact = extractVisibleGraphemes(text).map((g) => g.toLowerCase());
  const len = compact.length;
  const counts = new Map<string, number>();
  if (len === 0) {
    return counts;
  }
  if (len === 1) {
    const first = compact[0];
    if (first !== undefined) {
      counts.set(first, 1);
    }
    return counts;
  }
  for (let i = 0; i < len - 1; i += 1) {
    const bigram = `${compact[i] ?? ""}${compact[i + 1] ?? ""}`;
    counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
    if (i < len - 2) {
      const trigram = `${bigram}${compact[i + 2] ?? ""}`;
      counts.set(trigram, (counts.get(trigram) ?? 0) + 1);
    }
  }
  return counts;
}

function buildNormalizedVector(text: string): UnitVector {
  const counts = extractGraphemeNgramCounts(text);
  if (counts.size === 0) {
    return { weights: new Map(), isEmpty: true };
  }
  let sumSq = 0;
  for (const val of counts.values()) {
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  if (norm <= 0) {
    return { weights: new Map(), isEmpty: true };
  }
  const weights = new Map<string, number>();
  for (const [gram, val] of counts.entries()) {
    weights.set(gram, val / norm);
  }
  return { weights, isEmpty: false };
}

function cosineSimilarity(vecA: UnitVector, vecB: UnitVector): number {
  if (vecA.isEmpty && vecB.isEmpty) {
    return 1;
  }
  if (vecA.isEmpty || vecB.isEmpty) {
    return 0;
  }
  const [smaller, larger] = vecA.weights.size <= vecB.weights.size ? [vecA, vecB] : [vecB, vecA];
  let dot = 0;
  for (const [key, weightA] of smaller.weights.entries()) {
    const weightB = larger.weights.get(key);
    if (weightB !== undefined) {
      dot += weightA * weightB;
    }
  }
  return clampUnitInterval(dot);
}

export function computeCharNgramCosine(textA: string, textB: string): number {
  return cosineSimilarity(buildNormalizedVector(textA), buildNormalizedVector(textB));
}

export function computeUpvotesScore(upvotes: number, upvotesMax: number): number {
  if (upvotesMax <= 0) {
    return 0;
  }
  const nonNeg = Math.max(0, upvotes);
  return clampUnitInterval(Math.log1p(nonNeg) / Math.log1p(upvotesMax));
}

export function computeTimeDecayPenalty(
  publishedOffsetHours: number,
  halfLifeHours: number,
): number {
  const dtHours = Math.max(0, publishedOffsetHours);
  const rawDecay = 1 - Math.exp((-Math.LN2 * dtHours) / Math.max(1e-6, halfLifeHours));
  return Math.max(0, Math.min(rawDecay, MAX_DECAY_PENALTY));
}

function resolveWeightsAndLimit(
  densityTier: DensityTier,
  rParams: RerankerParams,
  sParams: SelectionParams,
): WeightsAndLimit {
  if (densityTier === "BRIEF") {
    return {
      wU: rParams.wU,
      wD: rParams.wD,
      wS: rParams.wS,
      wT: rParams.wT,
      limit: sParams.nBrief,
    };
  }
  if (densityTier === "DEEP") {
    return {
      wU: rParams.deepWU,
      wD: rParams.deepWD,
      wS: rParams.deepWS,
      wT: rParams.deepWT,
      limit: sParams.nDeep,
    };
  }
  return {
    wU: rParams.wU,
    wD: rParams.wD,
    wS: rParams.wS,
    wT: rParams.wT,
    limit: Math.max(sParams.nMin, sParams.nMax),
  };
}

function resolvePostAuthorFromUnits(units: readonly EditorialUnit[]): string | null {
  for (const kind of ["POST_BODY", "VIDEO_TRANSCRIPT"] as const) {
    const found = units.find((u) => u.unitKind === kind && !isAnonymousUnit(u));
    if (found !== undefined) {
      return found.authorId;
    }
  }
  return null;
}

function shouldFilterComment(
  unit: EditorialUnit,
  dScore: number,
  prefs: EditorialDirectorPrefs,
  rParams: RerankerParams,
): boolean {
  const lowInfoDrop =
    prefs.filterLowInfo && dScore < rParams.thetaJunk && unit.mediaOnlyType === "NONE";
  const briefDrop = prefs.densityTier === "BRIEF" && dScore < rParams.thetaBrief;
  return lowInfoDrop || briefDrop;
}

function buildPreparedCandidates(
  units: readonly EditorialUnit[],
  postAuthorId: string | null,
  prefs: EditorialDirectorPrefs,
  rParams: RerankerParams,
): { readonly prepared: PreparedCandidate[]; readonly filteredOut: string[] } {
  const comments = units.filter((u) => u.unitKind === "COMMENT");
  const kept: { index: number; unit: EditorialUnit; dScore: number }[] = [];
  const filteredOut: string[] = [];

  for (let i = 0; i < comments.length; i += 1) {
    const unit = comments[i];
    if (unit === undefined) {
      continue;
    }
    const dScore = computeGraphemeEntropyDensity(unit.cleanText, rParams.lSat);
    if (shouldFilterComment(unit, dScore, prefs, rParams)) {
      filteredOut.push(unit.unitId);
    } else {
      kept.push({ index: i, unit, dScore });
    }
  }

  let upvotesMax = 0;
  for (const item of kept) {
    upvotesMax = Math.max(upvotesMax, Math.max(0, item.unit.upvotes));
  }

  const prepared = kept.map(({ index, unit, dScore }): PreparedCandidate => {
    const isOp = !isAnonymousUnit(unit) && postAuthorId !== null && unit.authorId === postAuthorId;
    const bI = prefs.opMustRead && isOp ? rParams.betaOp : 0;
    const gammaI =
      prefs.pitfallBoost && detectPitfallOrRebuttal(unit.cleanText) ? rParams.betaWarn : 1;
    return {
      originalIndex: index,
      unit,
      uScore: computeUpvotesScore(unit.upvotes, upvotesMax),
      dScore,
      tScore: computeTimeDecayPenalty(unit.publishedOffsetHours, rParams.halfLifeHours),
      gammaI,
      bI,
      isOp,
      vector: buildNormalizedVector(unit.cleanText),
    };
  });
  return { prepared, filteredOut };
}

function isBetterCandidate(
  scoreA: number,
  candA: PreparedCandidate,
  scoreB: number,
  candB: PreparedCandidate,
): boolean {
  if (scoreA !== scoreB) {
    return scoreA > scoreB;
  }
  if (candA.originalIndex !== candB.originalIndex) {
    return candA.originalIndex < candB.originalIndex;
  }
  return candA.unit.unitId.localeCompare(candB.unit.unitId) < 0;
}

function pickNextMmrCandidate(
  remaining: readonly PreparedCandidate[],
  selectedCount: number,
  maxSims: ReadonlyMap<string, number>,
  weights: WeightsAndLimit,
): { readonly bestIdx: number; readonly scored: ScoredUnit } {
  let bestIdx = 0;
  let bestCand = remaining[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestVScore = 1;

  for (let i = 0; i < remaining.length; i += 1) {
    const cand = remaining[i];
    if (cand === undefined) {
      continue;
    }
    const maxSim = maxSims.get(cand.unit.unitId) ?? 0;
    const vScore = selectedCount === 0 ? 1 : clampUnitInterval(1 - maxSim);
    const totalScore =
      weights.wU * cand.uScore +
      weights.wD * cand.gammaI * cand.dScore +
      weights.wS * vScore -
      weights.wT * cand.tScore +
      cand.bI;

    if (bestCand === undefined || isBetterCandidate(totalScore, cand, bestScore, bestCand)) {
      bestIdx = i;
      bestCand = cand;
      bestScore = totalScore;
      bestVScore = vScore;
    }
  }

  const winner = bestCand as PreparedCandidate;
  return {
    bestIdx,
    scored: {
      unit: winner.unit,
      score: bestScore,
      uScore: winner.uScore,
      dScore: winner.dScore,
      vScore: bestVScore,
      tScore: winner.tScore,
      gammaI: winner.gammaI,
      bI: winner.bI,
      isOp: winner.isOp,
    },
  };
}

function updateMaxSimilarities(
  remaining: readonly PreparedCandidate[],
  chosen: PreparedCandidate,
  maxSims: Map<string, number>,
): void {
  for (const cand of remaining) {
    const sim = cosineSimilarity(cand.vector, chosen.vector);
    const prev = maxSims.get(cand.unit.unitId) ?? 0;
    if (sim > prev) {
      maxSims.set(cand.unit.unitId, sim);
    }
  }
}

export function rerankCommentUnits(input: {
  readonly units: readonly EditorialUnit[];
  readonly prefs: EditorialDirectorPrefs;
  readonly options?: RerankerCallOptions;
}): RerankOutcome {
  const rParams: RerankerParams = { ...DEFAULT_RERANKER_PARAMS, ...input.options?.reranker };
  const sParams: SelectionParams = { ...DEFAULT_SELECTION_PARAMS, ...input.options?.selection };
  const postAuthorId =
    input.options?.postAuthorId !== undefined
      ? input.options.postAuthorId
      : resolvePostAuthorFromUnits(input.units);
  const weights = resolveWeightsAndLimit(input.prefs.densityTier, rParams, sParams);
  const { prepared, filteredOut } = buildPreparedCandidates(
    input.units,
    postAuthorId,
    input.prefs,
    rParams,
  );

  const remaining = [...prepared];
  const maxSims = new Map<string, number>();
  const selected: ScoredUnit[] = [];

  while (remaining.length > 0 && selected.length < weights.limit) {
    const { bestIdx, scored } = pickNextMmrCandidate(remaining, selected.length, maxSims, weights);
    const chosen = remaining.splice(bestIdx, 1)[0];
    selected.push(scored);
    if (chosen === undefined) {
      break;
    }
    updateMaxSimilarities(remaining, chosen, maxSims);
  }

  return { selected, filteredOutUnitIds: filteredOut };
}

export function computePriorityScores(
  units: readonly EditorialUnit[],
  prefs: EditorialDirectorPrefs,
  params?: RerankerCallOptions,
): readonly ScoredUnit[] {
  const input = params !== undefined ? { units, prefs, options: params } : { units, prefs };
  return rerankCommentUnits(input).selected;
}
