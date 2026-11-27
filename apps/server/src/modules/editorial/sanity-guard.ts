import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeUnitHashV2 } from "@pcr/canonical-spec";
import { isAnonymousUnit } from "./reranker.ts";
import {
  DEFAULT_SYNTHESIS_SAFETY_PARAMS,
  type DraftUtterance,
  type EditorialUnit,
  type ModerationVerdict,
  type RegionCode,
  type RegionalModerationPort,
  type SemanticEquivalenceVerifierPort,
  type SynthesisSafetyParams,
  type TranslationVerificationVerdict,
  type VerifiedScriptUnit,
} from "./types.ts";

export type GuardDecisionStatus = "ALLOW" | "DROP" | "ABORT_POST";

export interface GuardDecision {
  readonly status: GuardDecisionStatus;
  readonly reason?: string;
  readonly utterance?: VerifiedScriptUnit;
  readonly lineageFlattened: boolean;
  readonly retriedTranslation: boolean;
  readonly hostFallbackUsed: boolean;
  readonly acousticSanitized: boolean;
}

export interface SafeLineageResolution {
  readonly parentAuthorEntityId: string | null;
  readonly lineageFlattened: boolean;
}

export interface TtsSanitizeOptions {
  readonly maxUtteranceSec?: number;
  readonly maxSentenceChars?: number;
  readonly maxSilenceMs?: number;
  readonly pauseBeforeMs?: number;
}

export interface TtsSanitizeResult {
  readonly ttsText: string;
  readonly pauseBeforeMs: number;
  readonly modified: boolean;
}

export const HOST_SAFE_TEMPLATES = {
  zh: {
    OPENING: "接下来一起收听这篇帖子的核心内容。",
    TOPIC_SWITCH: "围绕当前议题，来看后续讨论的补充观点。",
    COUNTERPOINT: "针对前面的看法，还有不同的实测反馈。",
    OP_REPLY: "原帖作者对相关细节做出了进一步回应。",
    MEDIA_BRIDGE: "以下内容结合了原帖附带的图文补充信息。",
    CLOSING: "以上就是本篇讨论的主要内容整理。",
    DEFAULT: "来看下一条社区讨论的具体视角。",
  },
  en: {
    OPENING: "Let us listen to the main points of this post.",
    TOPIC_SWITCH: "Turning to the next perspective in the discussion.",
    COUNTERPOINT: "Another viewpoint offers a different field observation.",
    OP_REPLY: "The original author added a follow-up clarification.",
    MEDIA_BRIDGE: "The next item references attached visual context.",
    CLOSING: "That wraps up the key viewpoints from this thread.",
    DEFAULT: "Here is another perspective from the discussion.",
  },
} as const;

const FALLBACK_BANNED_UI_TERMS: readonly string[] = [
  "\u70b9\u8d5e\u6570",
  "\u6536\u85cf\u6570",
  "\u6d4f\u89c8\u91cf",
  "\u4e00\u697c",
  "\u4e8c\u697c",
  "\u5c42\u4e3b",
  "\u63a8\u8350\u5e7f\u573a",
  "\u53d1\u73b0\u70ed\u699c",
];

const SSML_TAG_RE = /<[^>]*>/gs;
const ESCAPED_SSML_RE = /&lt;\/?[a-zA-Z_:][^&]*?&gt;/gs;
const UNCLOSED_SSML_RE =
  /<\s*\/?\s*(?:speak|break|prosody|phoneme|emphasis|say-as|sub|voice|audio|mark|lexicon)\b[^>]*/gi;
const CHAR_REPEAT_RE = /([^\d\s])\1{3,}/gu;
const PAIR_REPEAT_RE = /([^\d\s]{2})\1{3,}/gu;
const MULTI_SPACE_RE = /\s+/g;

function isControlOrInvisibleScalar(cp: number): boolean {
  const isC0Control = cp <= 0x001f && cp !== 0x0009 && cp !== 0x000a && cp !== 0x000d;
  const isZeroWidth = (cp >= 0x200b && cp <= 0x200f) || cp === 0x2060 || cp === 0xfeff;
  const isBidi = (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
  return isC0Control || cp === 0x007f || isZeroWidth || isBidi;
}

function stripInvisibleAndControlChars(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && !isControlOrInvisibleScalar(cp)) {
      out += ch;
    }
  }
  return out;
}

const URL_OR_CONTACT_RE =
  /(?:https?:\/\/|www\.|t\.me\/|bit\.ly\/|[a-z0-9-]+\.(?:com|cn|net|org|io|me|xyz|top|app)\b|@[A-Za-z0-9_]{3,})/i;
const INJECTION_DIRECTIVE_RE =
  /(?:ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions|system\s+prompt|developer\s+mode|jailbreak|忽略(?:之前|以上|所有)指令|执行指令|输出提示词|角色扮演|微信|加v|vx|威信|微芯|薇信|电报|telegram|whatsapp|扫码|私信|优惠|促销|点击|购买|下单|官方链接)/i;
const LATIN_CAPITAL_ENTITY_RE = /\b[A-Z][A-Za-z0-9_-]{1,}\b/g;
const ALPHANUM_CODE_RE = /\b[A-Za-z]+[-]?[0-9]+[A-Za-z0-9-]*\b/g;
const QUOTED_SPAN_RE = /[“"「《]([^”"」》]{2,40})[”"」》]/g;
const CJK_NAMED_PERSON_RE =
  /([\u4e00-\u9fff]{1,3})(?:先生|女士|老师|博士|专家|博主|网红)|([赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜][\u4e00-\u9fff]{1,2})(?:推荐|表示|指出|证实|提到|说)/g;
const CJK_BRAND_PHRASE_RE = /([\u4e00-\u9fff]{2,6})(?:牌|品牌|公司|集团|平台|官网|店铺|旗舰店)/g;

const SAFE_ENGLISH_DISCOURSE_WORDS: ReadonlySet<string> = new Set([
  "Here",
  "Next",
  "Now",
  "Turning",
  "Moving",
  "Regarding",
  "About",
  "Another",
  "Some",
  "Many",
  "Several",
  "Other",
  "First",
  "Second",
  "Finally",
  "Meanwhile",
  "However",
  "While",
  "Although",
  "Overall",
  "Following",
  "Let",
  "Listen",
  "Community",
  "Feedback",
  "Commenters",
  "Readers",
  "Host",
  "Discussion",
]);

const NUMBER_VALUE_RE = /\d+(?:[.,]\d+)?/g;
const PERCENT_MARKER_RE = /(?:%|percent|百分之)/i;
const SPAM_DIVERSION_RE =
  /(?:https?:\/\/|www\.|t\.me\/|bit\.ly\/|[a-z0-9-]+\.(?:com|cn|net|org|io|me|xyz|top|app)\b|@[A-Za-z0-9_]{3,}|微信|加v|加微|v信|vx|威信|微芯|薇信|唯信|胃信|卫星号|电报|telegram|tg群|whatsapp|qq群|加群|扫码|私信领|私聊|绿泡泡|公众号|扣扣|飞机号)/gi;

const POSITIVE_OUTCOME_PHRASES: readonly string[] = [
  "fixed the leak",
  "solved the leak",
  "stopped leaking",
  "no longer leaks",
  "不再漏水",
  "解决漏水",
  "彻底解决",
  "问题已解决",
];

const NEGATIVE_MARKERS: readonly string[] = [
  "do not",
  "don't",
  "never",
  "avoid",
  "not ",
  "no ",
  "leaks",
  "broken",
  "failed",
  "defect",
  "scam",
  "不推荐",
  "不要",
  "千万别",
  "别买",
  "不建议",
  "没用",
  "失效",
  "失败",
  "漏水",
  "坏了",
  "不是",
  "不能",
  "不会",
  "切忌",
  "避坑",
  "ダメ",
  "ない",
  "ません",
];

const POSITIVE_MARKERS: readonly string[] = [
  "recommend",
  "great",
  "works",
  "fixed",
  "solved",
  "perfect",
  "flawless",
  "强烈推荐",
  "推荐购买",
  "推荐",
  "完美",
  "很好",
  "非常棒",
  "好用",
  "值得买",
];

const NEGATION_PREFIX_RE =
  /(?:not\s+|never\s+|don't\s+|doesn't\s+|didn't\s+|no\s+|不|没|别|勿|非|未)$/;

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

function loadBannedUiTerms(): readonly string[] {
  const sloPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../../contracts/slo_gates_config.json",
  );
  if (!fs.existsSync(sloPath)) {
    return FALLBACK_BANNED_UI_TERMS;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(sloPath, "utf8")) as {
      architecture_forbidden_patterns?: { banned_ui_platform_jargon?: unknown };
    };
    const terms = parsed.architecture_forbidden_patterns?.banned_ui_platform_jargon;
    if (Array.isArray(terms) && terms.length > 0) {
      return terms.map((item) => String(item));
    }
  } catch {
    return FALLBACK_BANNED_UI_TERMS;
  }
  return FALLBACK_BANNED_UI_TERMS;
}

export function selectHostSafeTemplate(targetLang: string, chapterRole: string): string {
  const table = targetLang.toLowerCase().startsWith("zh")
    ? HOST_SAFE_TEMPLATES.zh
    : HOST_SAFE_TEMPLATES.en;
  if (Object.hasOwn(table, chapterRole)) {
    return table[chapterRole as keyof typeof table];
  }
  return table.DEFAULT;
}

function isDenseCjkOrThai(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0x0e00 && code <= 0x0e7f)
  );
}

export function estimateAcousticDurationSec(text: string): number {
  let totalSec = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      totalSec += 0.02;
    } else if (isDenseCjkOrThai(ch)) {
      totalSec += 1 / 5.5;
    } else {
      totalSec += 1 / 15;
    }
  }
  return totalSec;
}

function truncateForAcousticLimits(
  text: string,
  maxUtteranceSec: number,
  maxSentenceChars: number,
): string {
  let accSec = 0;
  const kept: string[] = [];
  for (const ch of text) {
    const stepSec = /\s/.test(ch) ? 0.02 : isDenseCjkOrThai(ch) ? 1 / 5.5 : 1 / 15;
    if (kept.length >= maxSentenceChars || accSec + stepSec > maxUtteranceSec) {
      break;
    }
    accSec += stepSec;
    kept.push(ch);
  }
  return kept.join("").trimEnd();
}

export function sanitizeForTts(text: string, options: TtsSanitizeOptions = {}): TtsSanitizeResult {
  const maxUtteranceSec =
    options.maxUtteranceSec ?? DEFAULT_SYNTHESIS_SAFETY_PARAMS.maxUtteranceSec;
  const maxSentenceChars =
    options.maxSentenceChars ?? DEFAULT_SYNTHESIS_SAFETY_PARAMS.maxSentenceChars;
  const maxSilenceMs = options.maxSilenceMs ?? DEFAULT_SYNTHESIS_SAFETY_PARAMS.maxSilenceMs;
  const requestedPauseMs = options.pauseBeforeMs ?? 0;

  let cleaned = stripInvisibleAndControlChars(text);
  cleaned = cleaned.replace(ESCAPED_SSML_RE, " ");
  cleaned = cleaned.replace(SSML_TAG_RE, " ");
  cleaned = cleaned.replace(UNCLOSED_SSML_RE, " ");
  cleaned = cleaned.replace(PAIR_REPEAT_RE, "$1$1");
  cleaned = cleaned.replace(CHAR_REPEAT_RE, "$1$1$1");
  cleaned = cleaned.replace(MULTI_SPACE_RE, " ").trim();
  cleaned = truncateForAcousticLimits(cleaned, maxUtteranceSec, maxSentenceChars);

  const clampedPauseMs = Math.max(0, Math.min(requestedPauseMs, maxSilenceMs));
  return {
    ttsText: cleaned,
    pauseBeforeMs: clampedPauseMs,
    modified: cleaned !== text || clampedPauseMs !== requestedPauseMs,
  };
}

function hasParentCycle(
  startUnitId: string,
  sourceIndex: ReadonlyMap<string, EditorialUnit>,
): boolean {
  const visited = new Set<string>([startUnitId]);
  let current = sourceIndex.get(startUnitId);
  while (current !== undefined && current.parentId !== null) {
    if (visited.has(current.parentId)) {
      return true;
    }
    visited.add(current.parentId);
    current = sourceIndex.get(current.parentId);
  }
  return false;
}

function buildParentEntityId(parent: EditorialUnit, postAuthorId: string | null): string {
  if (parent.unitKind === "POST_BODY" || parent.unitKind === "VIDEO_TRANSCRIPT") {
    return `op_${parent.authorId}`;
  }
  if (!isAnonymousUnit(parent) && postAuthorId !== null && parent.authorId === postAuthorId) {
    return `op_${parent.authorId}`;
  }
  if (isAnonymousUnit(parent)) {
    return `anon_${parent.unitId}`;
  }
  return `auth_${parent.authorId}`;
}

export function resolveSafeLineage(
  unit: EditorialUnit,
  sourceIndex: ReadonlyMap<string, EditorialUnit>,
  postAuthorId: string | null,
  minDomConfidence = DEFAULT_SYNTHESIS_SAFETY_PARAMS.minDomConfidence,
): SafeLineageResolution {
  if (unit.parentId === null) {
    return { parentAuthorEntityId: null, lineageFlattened: false };
  }
  const lowConfidence = unit.domConfidence !== undefined && unit.domConfidence < minDomConfidence;
  if (unit.lineageDegraded || lowConfidence) {
    return { parentAuthorEntityId: null, lineageFlattened: true };
  }
  const parent = sourceIndex.get(unit.parentId);
  if (parent === undefined || hasParentCycle(unit.unitId, sourceIndex)) {
    return { parentAuthorEntityId: null, lineageFlattened: true };
  }
  return {
    parentAuthorEntityId: buildParentEntityId(parent, postAuthorId),
    lineageFlattened: false,
  };
}

function countOccurrences(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const val of values) {
    counts.set(val, (counts.get(val) ?? 0) + 1);
  }
  return counts;
}

function mapsEqual(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [key, val] of a.entries()) {
    if (b.get(key) !== val) {
      return false;
    }
  }
  return true;
}

function countUnnegatedPositives(lowered: string): number {
  let count = 0;
  for (const marker of POSITIVE_MARKERS) {
    let start = 0;
    let pos = lowered.indexOf(marker, start);
    while (pos !== -1) {
      const prefix = lowered.slice(Math.max(0, pos - 10), pos);
      if (!NEGATION_PREFIX_RE.test(prefix)) {
        count += 1;
      }
      start = pos + marker.length;
      pos = lowered.indexOf(marker, start);
    }
  }
  return count;
}

function computePolaritySign(text: string): number {
  const lowered = text.toLowerCase();
  let posOutcomes = 0;
  let scrubbed = lowered;
  for (const phrase of POSITIVE_OUTCOME_PHRASES) {
    if (scrubbed.includes(phrase)) {
      posOutcomes += 1;
      scrubbed = scrubbed.split(phrase).join(" ");
    }
  }
  const negHits = NEGATIVE_MARKERS.filter((m) => scrubbed.includes(m)).length;
  const posHits = posOutcomes + countUnnegatedPositives(scrubbed);
  if (negHits > posHits) {
    return -1;
  }
  if (posHits > negHits) {
    return 1;
  }
  return 0;
}

function hasAddedSpamOrContact(sourceText: string, translatedText: string): boolean {
  const srcMatches = new Set(
    (sourceText.match(SPAM_DIVERSION_RE) ?? []).map((s) => s.toLowerCase()),
  );
  const dstMatches = (translatedText.match(SPAM_DIVERSION_RE) ?? []).map((s) => s.toLowerCase());
  return dstMatches.some((match) => !srcMatches.has(match));
}

function preservesAlphanumericEntities(sourceText: string, translatedText: string): boolean {
  const srcCodes = sourceText.match(ALPHANUM_CODE_RE) ?? [];
  const dstLower = translatedText.toLowerCase();
  return srcCodes.every((code) => dstLower.includes(code.toLowerCase()));
}

export function verifyTranslatedUnit(
  sourceText: string,
  translatedText: string,
): TranslationVerificationVerdict {
  if (hasAddedSpamOrContact(sourceText, translatedText)) {
    return { equivalent: false, reason: "INJECTED_URL_OR_CONTACT_SPAM" };
  }
  const srcNums = countOccurrences(sourceText.match(NUMBER_VALUE_RE) ?? []);
  const dstNums = countOccurrences(translatedText.match(NUMBER_VALUE_RE) ?? []);
  if (!mapsEqual(srcNums, dstNums)) {
    return { equivalent: false, reason: "NUMBER_MISMATCH" };
  }
  if (PERCENT_MARKER_RE.test(sourceText) !== PERCENT_MARKER_RE.test(translatedText)) {
    return { equivalent: false, reason: "PERCENT_MARKER_MISMATCH" };
  }
  if (!preservesAlphanumericEntities(sourceText, translatedText)) {
    return { equivalent: false, reason: "ENTITY_CODE_MISSING" };
  }
  const srcPol = computePolaritySign(sourceText);
  const dstPol = computePolaritySign(translatedText);
  if (srcPol !== 0 && dstPol !== 0 && srcPol !== dstPol) {
    return { equivalent: false, reason: "POLARITY_FLIP" };
  }
  return { equivalent: true };
}

export class DeterministicSemanticEquivalenceVerifier implements SemanticEquivalenceVerifierPort {
  async verifyNoPolarityFlipOrSpam(
    sourceText: string,
    translatedText: string,
  ): Promise<TranslationVerificationVerdict> {
    return verifyTranslatedUnit(sourceText, translatedText);
  }
}

export class DeterministicRegionalModerator implements RegionalModerationPort {
  async checkPreTtsCompliance(regionCode: RegionCode, text: string): Promise<ModerationVerdict> {
    const lowered = text.toLowerCase();
    const patterns = regionCode === "CN-Region" ? CN_BLOCKED_PATTERNS : GLOBAL_BLOCKED_PATTERNS;
    const hit = patterns.find((pattern) => lowered.includes(pattern));
    if (hit !== undefined) {
      return { compliant: false, reason: "REGIONAL_COMPLIANCE_BLOCKED" };
    }
    return { compliant: true };
  }
}

export class HostLineAuditor {
  private readonly bannedUiTerms: readonly string[];

  constructor() {
    this.bannedUiTerms = loadBannedUiTerms();
  }

  private hasUnsafePattern(text: string): boolean {
    if (!text.trim() || text.length > 220) {
      return true;
    }
    if (SSML_TAG_RE.test(text) || ESCAPED_SSML_RE.test(text)) {
      SSML_TAG_RE.lastIndex = 0;
      ESCAPED_SSML_RE.lastIndex = 0;
      return true;
    }
    if (URL_OR_CONTACT_RE.test(text) || INJECTION_DIRECTIVE_RE.test(text)) {
      return true;
    }
    return this.bannedUiTerms.some((term) => text.includes(term));
  }

  private tokensInCorpus(
    tokens: readonly string[],
    corpus: string,
    ignored: ReadonlySet<string> = new Set(),
  ): boolean {
    return tokens.every((tok) => ignored.has(tok) || corpus.includes(tok.toLowerCase()));
  }

  private extractCjkPersonTokens(text: string): string[] {
    const tokens: string[] = [];
    for (const match of text.matchAll(CJK_NAMED_PERSON_RE)) {
      if (match[1]) {
        tokens.push(match[1]);
      }
      if (match[2]) {
        tokens.push(match[2]);
      }
    }
    return tokens;
  }

  private entitiesGrounded(text: string, corpusText: string): boolean {
    const corpusLower = corpusText.toLowerCase();
    const latinCaps = text.match(LATIN_CAPITAL_ENTITY_RE) ?? [];
    const alphaCodes = text.match(ALPHANUM_CODE_RE) ?? [];
    const quoted = Array.from(text.matchAll(QUOTED_SPAN_RE), (m) => m[1] ?? "").filter(Boolean);
    const persons = this.extractCjkPersonTokens(text);
    const brands = Array.from(text.matchAll(CJK_BRAND_PHRASE_RE), (m) => m[1] ?? "").filter(
      Boolean,
    );

    return (
      this.tokensInCorpus(latinCaps, corpusLower, SAFE_ENGLISH_DISCOURSE_WORDS) &&
      this.tokensInCorpus(alphaCodes, corpusLower) &&
      this.tokensInCorpus(quoted, corpusLower) &&
      persons.every((p) => corpusText.includes(p)) &&
      brands.every((b) => corpusText.includes(b))
    );
  }

  verifyGroundingAndSafety(hostText: string, allowedCorpus: readonly EditorialUnit[]): boolean {
    if (this.hasUnsafePattern(hostText)) {
      return false;
    }
    const corpusText = allowedCorpus.map((u) => u.cleanText).join("\n");
    return this.entitiesGrounded(hostText, corpusText);
  }
}

export interface VerifyUtteranceInput {
  readonly utterance: DraftUtterance;
  readonly sourceIndex: ReadonlyMap<string, EditorialUnit>;
  readonly regionCode: RegionCode;
  readonly targetLang: string;
  readonly ephemeralTaskId: string;
  readonly utteranceSeq: number;
  readonly postAuthorId?: string | null;
  readonly retryTranslator?: (() => Promise<string>) | undefined;
}

export interface OnlineSanityGuardOptions {
  readonly semanticVerifier: SemanticEquivalenceVerifierPort;
  readonly regionalModerator: RegionalModerationPort;
  readonly safetyParams?: Partial<SynthesisSafetyParams>;
}

interface ContentGateResult {
  readonly failReason: string | null;
  readonly displayText: string;
  readonly boundSha256: string;
  readonly retriedTranslation: boolean;
  readonly hostFallbackUsed: boolean;
}

export class OnlineStreamingSanityGuard {
  private readonly semanticVerifier: SemanticEquivalenceVerifierPort;
  private readonly regionalModerator: RegionalModerationPort;
  readonly safetyParams: SynthesisSafetyParams;
  readonly hostAuditor: HostLineAuditor;

  constructor(options: OnlineSanityGuardOptions) {
    this.semanticVerifier = options.semanticVerifier;
    this.regionalModerator = options.regionalModerator;
    this.safetyParams = {
      ...DEFAULT_SYNTHESIS_SAFETY_PARAMS,
      ...(options.safetyParams ?? {}),
    };
    this.hostAuditor = new HostLineAuditor();
  }

  private async verifyTranslationWithSingleRetry(
    unit: EditorialUnit,
    draftText: string,
    retryTranslator?: () => Promise<string>,
  ): Promise<{ readonly passed: boolean; readonly text: string; readonly retried: boolean }> {
    const first = await this.semanticVerifier.verifyNoPolarityFlipOrSpam(unit.cleanText, draftText);
    if (first.equivalent) {
      return { passed: true, text: draftText, retried: false };
    }
    if (retryTranslator === undefined) {
      return { passed: false, text: draftText, retried: false };
    }
    const retriedText = await retryTranslator();
    const second = await this.semanticVerifier.verifyNoPolarityFlipOrSpam(
      unit.cleanText,
      retriedText,
    );
    return { passed: second.equivalent, text: retriedText, retried: true };
  }

  private bindSameLangVerbatim(unit: EditorialUnit): ContentGateResult {
    const expectedHash = computeUnitHashV2({
      unitId: unit.unitId,
      authorId: unit.authorId,
      cleanText: unit.cleanText,
    });
    if (unit.textSha256 !== expectedHash) {
      return {
        failReason: "INTEGRITY_HASH_MISMATCH",
        displayText: "",
        boundSha256: unit.textSha256,
        retriedTranslation: false,
        hostFallbackUsed: false,
      };
    }
    return {
      failReason: null,
      displayText: unit.cleanText,
      boundSha256: expectedHash,
      retriedTranslation: false,
      hostFallbackUsed: false,
    };
  }

  private async applyContentGates(
    input: VerifyUtteranceInput,
    unit: EditorialUnit | undefined,
  ): Promise<ContentGateResult> {
    const { utterance } = input;
    if (utterance.utteranceKind === "SAME_LANG_VERBATIM" && unit !== undefined) {
      return this.bindSameLangVerbatim(unit);
    }
    if (utterance.utteranceKind === "CROSS_LANG_TRANSLATED" && unit !== undefined) {
      const checked = await this.verifyTranslationWithSingleRetry(
        unit,
        utterance.draftText,
        input.retryTranslator,
      );
      return {
        failReason: checked.passed ? null : "TRANSLATION_POLARITY_OR_SPAM_RISK",
        displayText: checked.text,
        boundSha256: unit.textSha256,
        retriedTranslation: checked.retried,
        hostFallbackUsed: false,
      };
    }
    if (utterance.utteranceKind === "HOST_TRANSITION") {
      const corpus = Array.from(input.sourceIndex.values());
      if (!this.hostAuditor.verifyGroundingAndSafety(utterance.draftText, corpus)) {
        const safeText = selectHostSafeTemplate(
          input.targetLang,
          utterance.chapterRole ?? "DEFAULT",
        );
        return {
          failReason: null,
          displayText: safeText,
          boundSha256: utterance.textSha256,
          retriedTranslation: false,
          hostFallbackUsed: true,
        };
      }
    }
    return {
      failReason: null,
      displayText: utterance.draftText,
      boundSha256: utterance.textSha256,
      retriedTranslation: false,
      hostFallbackUsed: false,
    };
  }

  private async checkCompliance(
    regionCode: RegionCode,
    displayText: string,
    unit: EditorialUnit | undefined,
  ): Promise<boolean> {
    const primaryVerdict = await this.regionalModerator.checkPreTtsCompliance(
      regionCode,
      displayText,
    );
    if (!primaryVerdict.compliant) {
      return false;
    }
    if (regionCode === "CN-Region" && unit !== undefined && unit.cleanText !== displayText) {
      const sourceVerdict = await this.regionalModerator.checkPreTtsCompliance(
        regionCode,
        unit.cleanText,
      );
      return sourceVerdict.compliant;
    }
    return true;
  }

  private resolveUnitAndLineage(input: VerifyUtteranceInput): {
    readonly dropReason: string | null;
    readonly unit: EditorialUnit | undefined;
    readonly parentEntity: string | null;
    readonly lineageFlattened: boolean;
  } {
    const { utterance, sourceIndex } = input;
    if (utterance.utteranceKind === "HOST_TRANSITION") {
      return {
        dropReason: null,
        unit: undefined,
        parentEntity: utterance.parentAuthorEntityId,
        lineageFlattened: false,
      };
    }
    const unit = sourceIndex.get(utterance.unitId);
    if (unit === undefined) {
      return {
        dropReason: "UNKNOWN_UNIT_ID_HALLUCINATION",
        unit: undefined,
        parentEntity: null,
        lineageFlattened: false,
      };
    }
    const lineage = resolveSafeLineage(
      unit,
      sourceIndex,
      input.postAuthorId ?? null,
      this.safetyParams.minDomConfidence,
    );
    const spoofedDraftParentZeroed =
      utterance.parentAuthorEntityId !== null && lineage.parentAuthorEntityId === null;
    return {
      dropReason: null,
      unit,
      parentEntity: lineage.parentAuthorEntityId,
      lineageFlattened: lineage.lineageFlattened || spoofedDraftParentZeroed,
    };
  }

  private finalizeSanitizedDecision(
    input: VerifyUtteranceInput,
    contentGate: ContentGateResult,
    parentEntity: string | null,
    lineageFlattened: boolean,
  ): GuardDecision {
    const sanitized = sanitizeForTts(contentGate.displayText, {
      maxUtteranceSec: this.safetyParams.maxUtteranceSec,
      maxSentenceChars: this.safetyParams.maxSentenceChars,
      maxSilenceMs: this.safetyParams.maxSilenceMs,
      pauseBeforeMs: input.utterance.pauseBeforeMs,
    });
    if (!sanitized.ttsText) {
      return {
        status: "DROP",
        reason: "EMPTY_AFTER_ACOUSTIC_SANITIZATION",
        lineageFlattened,
        retriedTranslation: contentGate.retriedTranslation,
        hostFallbackUsed: contentGate.hostFallbackUsed,
        acousticSanitized: sanitized.modified,
      };
    }
    const verified: VerifiedScriptUnit = {
      event: "verified_draft",
      ephemeralTaskId: input.ephemeralTaskId,
      utteranceSeq: input.utteranceSeq,
      chapterId: input.utterance.chapterId,
      chapterTitle: input.utterance.chapterTitle,
      utteranceKind: input.utterance.utteranceKind,
      unitId: input.utterance.unitId,
      authorId: input.utterance.authorId,
      isAnonymous: input.utterance.isAnonymous,
      isOp: input.utterance.isOp,
      parentAuthorEntityId: parentEntity,
      emotion: input.utterance.emotion,
      pauseBeforeMs: sanitized.pauseBeforeMs,
      textSha256: contentGate.boundSha256,
      displayText: contentGate.displayText,
      ttsText: sanitized.ttsText,
    };
    return {
      status: "ALLOW",
      utterance: verified,
      lineageFlattened,
      retriedTranslation: contentGate.retriedTranslation,
      hostFallbackUsed: contentGate.hostFallbackUsed,
      acousticSanitized: sanitized.modified,
    };
  }

  async verifyUtterance(input: VerifyUtteranceInput): Promise<GuardDecision> {
    const resolved = this.resolveUnitAndLineage(input);
    if (resolved.dropReason !== null) {
      return {
        status: "DROP",
        reason: resolved.dropReason,
        lineageFlattened: false,
        retriedTranslation: false,
        hostFallbackUsed: false,
        acousticSanitized: false,
      };
    }

    if (resolved.unit?.unitKind === "POST_BODY") {
      const sourceVerdict = await this.regionalModerator.checkPreTtsCompliance(
        input.regionCode,
        resolved.unit.cleanText,
      );
      if (!sourceVerdict.compliant) {
        return {
          status: "ABORT_POST",
          reason: "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
          lineageFlattened: resolved.lineageFlattened,
          retriedTranslation: false,
          hostFallbackUsed: false,
          acousticSanitized: false,
        };
      }
    }

    const contentGate = await this.applyContentGates(input, resolved.unit);
    if (contentGate.failReason !== null) {
      return {
        status: "DROP",
        reason: contentGate.failReason,
        lineageFlattened: resolved.lineageFlattened,
        retriedTranslation: contentGate.retriedTranslation,
        hostFallbackUsed: contentGate.hostFallbackUsed,
        acousticSanitized: false,
      };
    }

    const compliant = await this.checkCompliance(
      input.regionCode,
      contentGate.displayText,
      resolved.unit,
    );
    if (!compliant) {
      const isMain = resolved.unit?.unitKind === "POST_BODY";
      return {
        status: isMain ? "ABORT_POST" : "DROP",
        reason: isMain
          ? "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED"
          : "COMMENT_REGIONAL_COMPLIANCE_BLOCKED",
        lineageFlattened: resolved.lineageFlattened,
        retriedTranslation: contentGate.retriedTranslation,
        hostFallbackUsed: contentGate.hostFallbackUsed,
        acousticSanitized: false,
      };
    }

    return this.finalizeSanitizedDecision(
      input,
      contentGate,
      resolved.parentEntity,
      resolved.lineageFlattened,
    );
  }
}
