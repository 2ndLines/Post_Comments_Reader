import type { CanonicalUnit } from "../../domain/contracts";

export interface LocalLidUnitInput {
  readonly unit_id: string;
  readonly unit_kind: CanonicalUnit["unit_kind"];
  readonly text: string;
}

export interface LocalLidBatchResult {
  readonly primaryLang: string;
  readonly unitLanguages: Readonly<Record<string, string>>;
  readonly detectorEngine: "orchestrator_lingua_local" | "bff_local_fallback";
}

const DEFAULT_LID_TIMEOUT_MS = 2500;
const URL_OR_MENTION_RE = /https?:\/\/\S+|@[A-Za-z0-9_.-]+/g;
const MEDIA_PLACEHOLDER_RE = /^\[(?:仅图片\/视频动态|仅图片|仅视频|image|video)[^\]]*\]$/i;
const LATIN_WORD_RE =
  /[A-Za-zÀ-ÿ\u0100-\u024F\u1E00-\u1EFF]+(?:[-'][A-Za-zÀ-ÿ\u0100-\u024F\u1E00-\u1EFF]+)*/g;

const CANTONESE_CHAR_RE = /[嘅咗喺唔佢啲咁冇嚟嘢嗰乜畀睇]/;
const CANTONESE_PHRASES = [
  "點解",
  "係咪",
  "邊度",
  "幾時",
  "仲有",
  "唔好",
  "唔係",
  "講緊",
  "多謝",
  "冇問題",
];
const TRADITIONAL_CJK_RE = /[體國這為會說時來個們點與學發經實際機關對裡麼繁灣專業設計]/g;
const VIETNAMESE_CHAR_RE =
  /[ăâđêôơưĂÂĐÊÔƠƯạảãàáậầẩẫấặằẳẵắẹẻẽèéệềểễếịỉĩìíọỏõòóộồổỗốợờởỡớụủũùúựừửữứỳỷỹýỵ]/;
const TURKISH_CHAR_RE = /[ğşışİŞ]/;
const POLISH_CHAR_RE = /[łŁąĄęĘśŚźŹżŻćĆńŃ]/;
const PERSIAN_CHAR_RE = /[پچژگکیٹڈڑںےھ]/;
const UKRAINIAN_CHAR_RE = /[їієґЇІЄҐ]/;

const STOPWORD_TABLE: readonly { readonly lang: string; readonly words: ReadonlySet<string> }[] = [
  {
    lang: "en-US",
    words: new Set([
      "the",
      "and",
      "that",
      "this",
      "with",
      "for",
      "from",
      "have",
      "are",
      "was",
      "not",
      "but",
      "you",
      "they",
      "what",
      "when",
      "how",
      "question",
      "great",
      "just",
      "more",
      "will",
      "can",
      "about",
      "into",
    ]),
  },
  {
    lang: "fr-FR",
    words: new Set([
      "le",
      "la",
      "les",
      "des",
      "est",
      "pas",
      "pour",
      "dans",
      "avec",
      "une",
      "qui",
      "mais",
      "très",
      "cette",
      "cet",
      "vraiment",
    ]),
  },
  {
    lang: "de-DE",
    words: new Set([
      "und",
      "der",
      "die",
      "das",
      "ist",
      "nicht",
      "mit",
      "für",
      "ein",
      "eine",
      "auch",
      "aber",
      "sehr",
      "wie",
    ]),
  },
  {
    lang: "es-ES",
    words: new Set([
      "el",
      "los",
      "las",
      "que",
      "por",
      "para",
      "con",
      "una",
      "pero",
      "más",
      "está",
      "muy",
      "como",
      "este",
    ]),
  },
  {
    lang: "pt-BR",
    words: new Set([
      "não",
      "com",
      "uma",
      "para",
      "mais",
      "muito",
      "isso",
      "você",
      "está",
      "também",
      "como",
      "pelo",
    ]),
  },
  {
    lang: "it-IT",
    words: new Set([
      "che",
      "non",
      "per",
      "una",
      "con",
      "sono",
      "della",
      "questo",
      "questa",
      "anche",
      "molto",
      "però",
      "perché",
    ]),
  },
  {
    lang: "ms-MY",
    words: new Set([
      "kerana",
      "sahaja",
      "awak",
      "encik",
      "ringgit",
      "malaysia",
      "boleh",
      "cikgu",
      "pejabat",
      "seronok",
    ]),
  },
  {
    lang: "id-ID",
    words: new Set([
      "yang",
      "dan",
      "tidak",
      "ini",
      "itu",
      "untuk",
      "dengan",
      "dari",
      "saya",
      "karena",
      "bisa",
      "terima",
      "kasih",
      "banyak",
      "bantuannya",
    ]),
  },
];

function classifyCjkFallback(text: string): string {
  if (CANTONESE_CHAR_RE.test(text) || CANTONESE_PHRASES.some((p) => text.includes(p))) {
    return "yue-HK";
  }
  const tradMatches = text.match(TRADITIONAL_CJK_RE) ?? [];
  return tradMatches.length >= 2 ? "zh-TW" : "zh-CN";
}

const SIMPLE_SCRIPT_RULES: readonly { readonly pattern: RegExp; readonly lang: string }[] = [
  { pattern: /[\uAC00-\uD7AF\u1100-\u11FF]/g, lang: "ko-KR" },
  { pattern: /[\u0E00-\u0E7F]/g, lang: "th-TH" },
  { pattern: /[\u0900-\u097F]/g, lang: "hi-IN" },
];

function isScriptDominant(scriptCount: number, latinCount: number): boolean {
  if (scriptCount <= 0) return false;
  return latinCount === 0 || scriptCount >= latinCount * 0.35;
}

function countPattern(text: string, pattern: RegExp): number {
  return (text.match(pattern) ?? []).length;
}

function detectNonLatinScriptFallback(text: string): string | null {
  const latinCount = countPattern(text, /[A-Za-z\u00C0-\u024F]/g);
  const kanaCount = countPattern(text, /[\u3041-\u3096\u30A1-\u30FA]/g);
  const cjkCount = countPattern(text, /[\u4E00-\u9FFF]/g);
  if (kanaCount > 0 && isScriptDominant(kanaCount + cjkCount, latinCount)) {
    return "ja-JP";
  }
  for (const rule of SIMPLE_SCRIPT_RULES) {
    if (isScriptDominant(countPattern(text, rule.pattern), latinCount)) return rule.lang;
  }
  if (isScriptDominant(cjkCount, latinCount)) return classifyCjkFallback(text);
  if (isScriptDominant(countPattern(text, /[\u0400-\u04FF]/g), latinCount)) {
    return UKRAINIAN_CHAR_RE.test(text) ? "uk-UA" : "ru-RU";
  }
  if (isScriptDominant(countPattern(text, /[\u0600-\u06FF]/g), latinCount)) {
    return PERSIAN_CHAR_RE.test(text) ? "fa-IR" : "ar-SA";
  }
  return null;
}

function detectLatinDiacriticFallback(text: string): string | null {
  if (VIETNAMESE_CHAR_RE.test(text)) return "vi-VN";
  if (TURKISH_CHAR_RE.test(text)) return "tr-TR";
  if (POLISH_CHAR_RE.test(text)) return "pl-PL";
  if (text.includes("ß")) return "de-DE";
  if (/[ñ¿¡]/.test(text)) return "es-ES";
  if (/[ãõ]/i.test(text)) return "pt-BR";
  return null;
}

function matchStopwordLanguage(words: readonly string[]): string {
  let bestLang = "en-US";
  let bestHits = 0;
  for (const entry of STOPWORD_TABLE) {
    const hits = words.reduce((acc, w) => acc + (entry.words.has(w) ? 1 : 0), 0);
    if (hits > bestHits) {
      bestHits = hits;
      bestLang = entry.lang;
    }
  }
  return bestLang;
}

export function detectSingleTextLanguageFallback(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || MEDIA_PLACEHOLDER_RE.test(trimmed)) {
    return "und";
  }
  const cleaned = trimmed.replace(URL_OR_MENTION_RE, " ").trim();
  const candidate = /\p{L}/u.test(cleaned) ? cleaned : trimmed;
  if (!/\p{L}/u.test(candidate)) {
    return "und";
  }
  const direct = detectNonLatinScriptFallback(candidate) ?? detectLatinDiacriticFallback(candidate);
  if (direct) return direct;

  const words = (candidate.match(LATIN_WORD_RE) ?? []).map((w) => w.toLowerCase());
  return words.length === 0 ? "und" : matchStopwordLanguage(words);
}

function pickPrimaryLanguageByKind(
  units: readonly LocalLidUnitInput[],
  kind: LocalLidUnitInput["unit_kind"],
): string | null {
  const combined = units
    .filter((u) => u.unit_kind === kind)
    .map((u) => u.text.trim())
    .join(" ")
    .trim();
  if (!/\p{L}/u.test(combined)) {
    return null;
  }
  const detected = detectSingleTextLanguageFallback(combined);
  return detected === "und" ? null : detected;
}

export function detectUnitsLanguagesFallback(
  units: readonly LocalLidUnitInput[],
  fallbackLang = "en-US",
): LocalLidBatchResult {
  const unitLanguages: Record<string, string> = {};
  for (const unit of units) {
    unitLanguages[unit.unit_id] = detectSingleTextLanguageFallback(unit.text);
  }
  const firstKnownUnitLang = units
    .map((u) => unitLanguages[u.unit_id])
    .find((lang): lang is string => Boolean(lang && lang !== "und"));
  const primaryLang =
    pickPrimaryLanguageByKind(units, "POST_BODY") ??
    pickPrimaryLanguageByKind(units, "VIDEO_TRANSCRIPT") ??
    firstKnownUnitLang ??
    fallbackLang;

  return {
    primaryLang,
    unitLanguages,
    detectorEngine: "bff_local_fallback",
  };
}

function parseOrchestratorLidPayload(
  raw: unknown,
  units: readonly LocalLidUnitInput[],
  fallbackLang: string,
): LocalLidBatchResult | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const rec = raw as {
    primary_lang?: unknown;
    unit_languages?: unknown;
  };
  if (typeof rec.primary_lang !== "string" || !Array.isArray(rec.unit_languages)) {
    return null;
  }
  const unitLanguages: Record<string, string> = {};
  for (const item of rec.unit_languages) {
    if (
      typeof item === "object" &&
      item !== null &&
      typeof (item as { unit_id?: unknown }).unit_id === "string" &&
      typeof (item as { detected_lang?: unknown }).detected_lang === "string"
    ) {
      const row = item as { unit_id: string; detected_lang: string };
      unitLanguages[row.unit_id] = row.detected_lang;
    }
  }
  for (const u of units) {
    if (!unitLanguages[u.unit_id]) {
      unitLanguages[u.unit_id] = detectSingleTextLanguageFallback(u.text);
    }
  }
  return {
    primaryLang: rec.primary_lang.trim() || fallbackLang,
    unitLanguages,
    detectorEngine: "orchestrator_lingua_local",
  };
}

export async function detectUnitsLanguagesViaLocalService(params: {
  readonly orchestratorUrl?: string | undefined;
  readonly fetchImpl: typeof fetch;
  readonly units: readonly LocalLidUnitInput[];
  readonly fallbackLang?: string;
}): Promise<LocalLidBatchResult> {
  const fallbackLang = params.fallbackLang ?? "en-US";
  if (params.units.length === 0) {
    return {
      primaryLang: fallbackLang,
      unitLanguages: {},
      detectorEngine: "bff_local_fallback",
    };
  }

  const baseUrl = params.orchestratorUrl?.trim().replace(/\/+$/, "") ?? "";
  if (!baseUrl) {
    return detectUnitsLanguagesFallback(params.units, fallbackLang);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_LID_TIMEOUT_MS);
  try {
    const resp = await params.fetchImpl(`${baseUrl}/internal/v2/language/detect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        units: params.units.map((u) => ({
          unit_id: u.unit_id,
          unit_kind: u.unit_kind,
          text: u.text,
        })),
        fallback_lang: fallbackLang,
      }),
      signal: controller.signal,
    });
    if (resp.ok) {
      const parsed = parseOrchestratorLidPayload(await resp.json(), params.units, fallbackLang);
      if (parsed) {
        return parsed;
      }
    }
  } catch {
    // Fall back to deterministic BFF local detector if orchestrator is unreachable
  } finally {
    clearTimeout(timer);
  }

  return detectUnitsLanguagesFallback(params.units, fallbackLang);
}
