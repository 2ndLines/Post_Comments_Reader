import type {
  EditorialLanguagePrefs,
  EditorialUnit,
  EmotionTag,
  LanguageRoutingDecision,
  LanguageTier,
  OverrideRejectedReason,
  UnitKind,
} from "./types.ts";

export type DetectorKind =
  | "script_local"
  | "trigram_local"
  | "heuristic_local"
  | "context_fallback_local";

export interface LanguageDetectionDetail {
  readonly lang: string;
  readonly confidence: number;
  readonly detector: DetectorKind;
}

export const TIER1_LANGUAGES: ReadonlySet<string> = new Set([
  "zh-CN",
  "zh-TW",
  "en-US",
  "en-GB",
  "ja-JP",
  "ko-KR",
  "es-ES",
  "fr-FR",
  "de-DE",
]);

export const TIER2_LANGUAGES: ReadonlySet<string> = new Set([
  "pt-BR",
  "it-IT",
  "ru-RU",
  "id-ID",
  "th-TH",
  "vi-VN",
  "ar-SA",
]);

const CANONICAL_LANG_MAP: Readonly<Record<string, string>> = {
  "zh-cn": "zh-CN",
  "zh-tw": "zh-TW",
  "en-us": "en-US",
  "en-gb": "en-GB",
  "ja-jp": "ja-JP",
  "ko-kr": "ko-KR",
  "es-es": "es-ES",
  "fr-fr": "fr-FR",
  "de-de": "de-DE",
  "pt-br": "pt-BR",
  "it-it": "it-IT",
  "ru-ru": "ru-RU",
  "id-id": "id-ID",
  "th-th": "th-TH",
  "vi-vn": "vi-VN",
  "ar-sa": "ar-SA",
  yue: "yue-HK",
  "yue-hk": "yue-HK",
  "zh-hk": "yue-HK",
  ms: "ms-MY",
  "ms-my": "ms-MY",
  zh: "zh-CN",
  en: "en-US",
  ja: "ja-JP",
  ko: "ko-KR",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
  pt: "pt-BR",
  it: "it-IT",
  ru: "ru-RU",
  id: "id-ID",
  th: "th-TH",
  vi: "vi-VN",
  ar: "ar-SA",
  uk: "uk-UA",
  tr: "tr-TR",
  pl: "pl-PL",
  nl: "nl-NL",
  sv: "sv-SE",
  hi: "hi-IN",
  fa: "fa-IR",
};

const MEDIA_PLACEHOLDER_PATTERN = /^\[(?:仅图片\/视频动态|仅图片|仅视频|image|video)[^\]]*\]$/i;
const URL_OR_MENTION_PATTERN = /https?:\/\/\S+|@[A-Za-z0-9_.-]+/g;
const LATIN_WORD_PATTERN =
  /[A-Za-zÀ-ÿ\u0100-\u024F\u1E00-\u1EFF]+(?:[-'][A-Za-zÀ-ÿ\u0100-\u024F\u1E00-\u1EFF]+)*/g;
const ALPHA_CHAR_PATTERN = /\p{L}/u;

const CHINESE_FUNCTION_CHARS = new Set(
  "的了是在我你他她它这那们很吗呢吧啊哦呀么个说为对把被给让都也就要会能没不",
);
const CANTONESE_EXCLUSIVE_CHARS = new Set("嘅咗喺唔佢啲咁冇嚟嘢嗰乜畀睇");
const CANTONESE_PHRASES: readonly string[] = [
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
const TRADITIONAL_CJK_MARKERS = new Set("體國這為會說時來個們點與學發經實際機關對裡麼繁灣專業設計");
const UKRAINIAN_CYRILLIC_MARKERS = new Set("їієґђћљњјџәғқңөұүһ");
const PERSIAN_URDU_MARKERS = new Set("پچژگکیکٹڈڑںےھ");
const VIETNAMESE_CHARS = new Set(
  "ăâđêôơưĂÂĐÊÔƠƯạảãàáậầẩẫấặằẳẵắẹẻẽèéệềểễếịỉĩìíọỏõòóộồổỗốợờởỡớụủũùúựừửữứỳỷỹýỵ",
);
const TURKISH_CHARS = new Set("ğşışİŞ");
const POLISH_CHARS = new Set("łŁąĄęĘśŚźŹżŻćĆńŃ");
const NORDIC_TIER3_CHARS = new Set("åÅøØæÆ");

const SCRIPT_TABLE: readonly (readonly [number, number, string])[] = [
  [0xac00, 0xd7af, "ko-KR"],
  [0x1100, 0x11ff, "ko-KR"],
  [0x0e00, 0x0e7f, "th-TH"],
  [0x0900, 0x097f, "hi-IN"],
  [0x0980, 0x09ff, "bn-BD"],
  [0x0b80, 0x0bff, "ta-IN"],
  [0x0590, 0x05ff, "he-IL"],
  [0x0370, 0x03ff, "el-GR"],
  [0x10a0, 0x10ff, "ka-GE"],
  [0x0530, 0x058f, "hy-AM"],
  [0x1780, 0x17ff, "km-KH"],
  [0x1000, 0x109f, "my-MM"],
  [0x0e80, 0x0eff, "lo-LA"],
  [0x1200, 0x137f, "am-ET"],
];

interface LatinProfile {
  readonly lang: string;
  readonly stopwords: ReadonlySet<string>;
  readonly trigrams: ReadonlySet<string>;
}

const LATIN_PROFILES: readonly LatinProfile[] = [
  {
    lang: "en-US",
    stopwords: new Set([
      "a",
      "an",
      "and",
      "are",
      "as",
      "at",
      "be",
      "because",
      "been",
      "before",
      "being",
      "between",
      "but",
      "by",
      "can",
      "could",
      "did",
      "do",
      "does",
      "even",
      "for",
      "from",
      "great",
      "had",
      "has",
      "have",
      "how",
      "if",
      "in",
      "into",
      "is",
      "it",
      "just",
      "make",
      "more",
      "most",
      "must",
      "not",
      "of",
      "on",
      "only",
      "or",
      "question",
      "should",
      "so",
      "some",
      "such",
      "than",
      "that",
      "the",
      "their",
      "them",
      "then",
      "there",
      "they",
      "this",
      "through",
      "to",
      "very",
      "was",
      "we",
      "were",
      "what",
      "when",
      "where",
      "which",
      "while",
      "who",
      "why",
      "will",
      "with",
      "would",
      "you",
    ]),
    trigrams: new Set([
      "the",
      "and",
      "ing",
      "ion",
      "tio",
      "ent",
      "ati",
      "for",
      "her",
      "ter",
      "hat",
      "tha",
      "ere",
      "ate",
      "his",
      "con",
      "res",
      "ver",
      "all",
      "ons",
      "nce",
      "men",
      "ith",
      "ted",
      "ers",
      "pro",
      "thi",
      "wit",
      "are",
      "ess",
      "not",
      "ive",
      "was",
      "ect",
      "rea",
      "com",
      "eve",
      "per",
      "int",
      "est",
      "sta",
      "cti",
      "ica",
      "ist",
      "ear",
      "ain",
      "one",
      "our",
      "iti",
      "rat",
    ]),
  },
  {
    lang: "fr-FR",
    stopwords: new Set([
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
      "cet",
      "cette",
      "vraiment",
      "très",
      "mais",
      "sur",
      "sont",
      "plus",
      "nous",
      "vous",
      "tout",
      "comme",
      "aux",
    ]),
    trigrams: new Set([
      "ent",
      "les",
      "ede",
      "des",
      "que",
      "ait",
      "ion",
      "tio",
      "our",
      "pou",
      "une",
      "par",
      "eur",
      "est",
      "ans",
      "dan",
      "men",
      "eme",
      "qui",
      "ant",
      "ont",
      "pas",
      "cet",
      "aim",
      "vra",
      "eff",
    ]),
  },
  {
    lang: "de-DE",
    stopwords: new Set([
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
      "sich",
      "auf",
      "den",
      "dem",
      "von",
      "zu",
      "bei",
      "nach",
      "wie",
      "oder",
      "sind",
      "werden",
    ]),
    trigrams: new Set([
      "ein",
      "ich",
      "nde",
      "die",
      "und",
      "der",
      "che",
      "end",
      "gen",
      "sch",
      "cht",
      "den",
      "ine",
      "nge",
      "nun",
      "ung",
      "das",
      "hen",
      "ind",
      "ver",
      "ber",
      "ter",
      "eit",
      "ste",
      "aus",
    ]),
  },
  {
    lang: "es-ES",
    stopwords: new Set([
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
      "como",
      "este",
      "esta",
      "muy",
      "también",
      "sobre",
      "desde",
      "tiene",
      "entre",
      "todo",
      "cuando",
    ]),
    trigrams: new Set([
      "que",
      "ent",
      "ion",
      "cio",
      "los",
      "ade",
      "est",
      "las",
      "con",
      "par",
      "ara",
      "por",
      "ero",
      "ado",
      "ido",
      "nte",
      "sta",
      "del",
      "una",
      "ien",
      "tra",
      "per",
      "mos",
      "com",
      "res",
    ]),
  },
  {
    lang: "pt-BR",
    stopwords: new Set([
      "não",
      "com",
      "uma",
      "para",
      "mais",
      "muito",
      "isso",
      "você",
      "está",
      "como",
      "mas",
      "por",
      "dos",
      "das",
      "pelo",
      "pela",
      "também",
      "quando",
      "sobre",
      "entre",
      "depois",
      "fazer",
    ]),
    trigrams: new Set([
      "que",
      "ent",
      "ade",
      "com",
      "par",
      "ara",
      "est",
      "dos",
      "não",
      "uma",
      "nte",
      "men",
      "por",
      "ais",
      "mai",
      "ito",
      "mui",
      "ção",
      "ões",
      "sta",
      "das",
      "tem",
      "bem",
      "faz",
    ]),
  },
  {
    lang: "it-IT",
    stopwords: new Set([
      "che",
      "non",
      "per",
      "una",
      "con",
      "sono",
      "della",
      "delle",
      "questo",
      "questa",
      "anche",
      "molto",
      "più",
      "però",
      "perché",
      "quindi",
      "degli",
      "nella",
      "articolo",
      "spiega",
      "conviene",
    ]),
    trigrams: new Set([
      "che",
      "ell",
      "ion",
      "zio",
      "ent",
      "per",
      "lla",
      "ato",
      "con",
      "non",
      "del",
      "gli",
      "est",
      "sto",
      "que",
      "one",
      "men",
      "nte",
      "are",
      "ere",
      "ire",
      "una",
      "ess",
      "tto",
    ]),
  },
  {
    lang: "id-ID",
    stopwords: new Set([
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
      "saja",
      "banget",
      "bantuannya",
      "rupiah",
      "indonesia",
      "kantor",
      "nggak",
      "sangat",
    ]),
    trigrams: new Set([
      "ang",
      "yan",
      "kan",
      "eng",
      "men",
      "ber",
      "dan",
      "nga",
      "gan",
      "ida",
      "dak",
      "tid",
      "unt",
      "ntu",
      "tuk",
      "den",
      "ari",
      "dar",
      "say",
      "aya",
      "kar",
      "are",
      "ren",
      "ena",
    ]),
  },
  {
    lang: "ms-MY",
    stopwords: new Set([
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
      "nasi",
      "sangat",
      "menggunakan",
      "membantu",
      "alat",
      "ini",
      "saya",
    ]),
    trigrams: new Set([
      "ang",
      "kan",
      "eng",
      "men",
      "ker",
      "era",
      "ran",
      "ana",
      "sah",
      "aha",
      "haj",
      "aja",
      "mal",
      "ala",
      "lay",
      "ays",
      "ysi",
      "sia",
      "bol",
      "ole",
      "leh",
      "ban",
      "ant",
      "ntu",
    ]),
  },
  {
    lang: "tr-TR",
    stopwords: new Set(["bu", "ve", "bir", "için", "ile", "çok", "yıllık", "ama", "daha", "gibi"]),
    trigrams: new Set([
      "lar",
      "ler",
      "bir",
      "ini",
      "ind",
      "nde",
      "den",
      "dan",
      "yor",
      "ama",
      "ile",
    ]),
  },
  {
    lang: "pl-PL",
    stopwords: new Set(["jest", "nie", "się", "dla", "oraz", "bardzo", "przez", "wszystkim"]),
    trigrams: new Set(["nie", "prz", "rze", "est", "jes", "czn", "ści", "owa", "wie", "kie"]),
  },
  {
    lang: "nl-NL",
    stopwords: new Set(["het", "een", "van", "niet", "voor", "met", "zijn", "maar", "ook", "dat"]),
    trigrams: new Set(["een", "het", "van", "ver", "oor", "voo", "aar", "ijk", "ing", "sch"]),
  },
];

const MALAY_EXCLUSIVE_WORDS = new Set([
  "kerana",
  "sahaja",
  "awak",
  "encik",
  "ringgit",
  "malaysia",
  "cikgu",
  "pejabat",
  "seronok",
]);
const INDONESIAN_EXCLUSIVE_WORDS = new Set([
  "karena",
  "saja",
  "bisa",
  "rupiah",
  "indonesia",
  "kantor",
  "banget",
  "nggak",
  "bantuannya",
]);

export function canonicalizeLangCode(langCode: string): string {
  const trimmed = langCode.trim();
  return CANONICAL_LANG_MAP[trimmed.toLowerCase()] ?? trimmed;
}

export function classifyLanguageTier(langCode: string): LanguageTier {
  const canonical = canonicalizeLangCode(langCode);
  if (TIER1_LANGUAGES.has(canonical)) {
    return "TIER_1";
  }
  if (TIER2_LANGUAGES.has(canonical)) {
    return "TIER_2";
  }
  return "TIER_3";
}

export function isMediaPlaceholderText(text: string): boolean {
  return MEDIA_PLACEHOLDER_PATTERN.test(text.trim());
}

function countInRanges(text: string, ranges: readonly (readonly [number, number])[]): number {
  let count = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    for (const [lo, hi] of ranges) {
      if (code >= lo && code <= hi) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

function isScriptDominant(scriptCount: number, latinCount: number): boolean {
  if (scriptCount <= 0) {
    return false;
  }
  if (latinCount === 0) {
    return true;
  }
  return scriptCount >= latinCount * 0.35;
}

function classifyCjkVariant(text: string): string {
  let cantoneseHits = 0;
  let tradHits = 0;
  for (const ch of text) {
    if (CANTONESE_EXCLUSIVE_CHARS.has(ch)) {
      cantoneseHits += 1;
    }
    if (TRADITIONAL_CJK_MARKERS.has(ch)) {
      tradHits += 1;
    }
  }
  if (cantoneseHits >= 1 || CANTONESE_PHRASES.some((phrase) => text.includes(phrase))) {
    return "yue-HK";
  }
  return tradHits >= 2 ? "zh-TW" : "zh-CN";
}

function detectScriptTable(text: string, latinCount: number): string | null {
  const kanaCount = countInRanges(text, [
    [0x3041, 0x3096],
    [0x30a1, 0x30fa],
  ]);
  const cjkCount = countInRanges(text, [[0x4e00, 0x9fff]]);
  if (kanaCount > 0 && isScriptDominant(kanaCount + cjkCount, latinCount)) {
    return "ja-JP";
  }
  for (const [lo, hi, lang] of SCRIPT_TABLE) {
    const count = countInRanges(text, [[lo, hi]]);
    if (isScriptDominant(count, latinCount)) {
      return lang;
    }
  }
  return null;
}

function hasAnyCharInSet(text: string, charset: ReadonlySet<string>): boolean {
  for (const ch of text) {
    if (charset.has(ch)) {
      return true;
    }
  }
  return false;
}

const LATIN_SCRIPT_PATTERN = /\p{Script=Latin}/u;
const MODIFIER_LETTER_PATTERN = /\p{Lm}/u;

function countOtherNonLatinLetters(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (
      ALPHA_CHAR_PATTERN.test(ch) &&
      !LATIN_SCRIPT_PATTERN.test(ch) &&
      !MODIFIER_LETTER_PATTERN.test(ch)
    ) {
      count += 1;
    }
  }
  return count;
}

function detectNonLatinScript(text: string): string | null {
  const latinCount = countInRanges(text, [
    [0x41, 0x5a],
    [0x61, 0x7a],
    [0xc0, 0x24f],
  ]);
  const tableHit = detectScriptTable(text, latinCount);
  if (tableHit !== null) {
    return tableHit;
  }
  if (isScriptDominant(countInRanges(text, [[0x4e00, 0x9fff]]), latinCount)) {
    return classifyCjkVariant(text);
  }
  if (isScriptDominant(countInRanges(text, [[0x0400, 0x04ff]]), latinCount)) {
    return hasAnyCharInSet(text.toLowerCase(), UKRAINIAN_CYRILLIC_MARKERS) ? "uk-UA" : "ru-RU";
  }
  if (isScriptDominant(countInRanges(text, [[0x0600, 0x06ff]]), latinCount)) {
    return hasAnyCharInSet(text, PERSIAN_URDU_MARKERS) ? "fa-IR" : "ar-SA";
  }
  if (isScriptDominant(countOtherNonLatinLetters(text), latinCount)) {
    return "und-t3";
  }
  return null;
}

function detectLatinDiacritics(text: string): string | null {
  const lowered = text.toLowerCase();
  if (hasAnyCharInSet(lowered, VIETNAMESE_CHARS)) {
    return "vi-VN";
  }
  if (hasAnyCharInSet(text, TURKISH_CHARS)) {
    return "tr-TR";
  }
  if (hasAnyCharInSet(text, POLISH_CHARS)) {
    return "pl-PL";
  }
  if (hasAnyCharInSet(text, NORDIC_TIER3_CHARS)) {
    return "sv-SE";
  }
  if (text.includes("ß")) {
    return "de-DE";
  }
  if (text.includes("ñ") || text.includes("¿") || text.includes("¡")) {
    return "es-ES";
  }
  if (lowered.includes("ã") || lowered.includes("õ")) {
    return "pt-BR";
  }
  return null;
}

function extractLatinTrigrams(words: readonly string[]): string[] {
  const grams: string[] = [];
  for (const word of words) {
    if (word.length < 3) {
      continue;
    }
    for (let i = 0; i <= word.length - 3; i += 1) {
      grams.push(word.slice(i, i + 3));
    }
  }
  return grams;
}

function disambiguateMalayIndonesian(words: readonly string[], mappedLang: string): string {
  let msHits = 0;
  let idHits = 0;
  for (const word of words) {
    if (MALAY_EXCLUSIVE_WORDS.has(word)) {
      msHits += 1;
    }
    if (INDONESIAN_EXCLUSIVE_WORDS.has(word)) {
      idHits += 1;
    }
  }
  if (msHits > idHits) {
    return "ms-MY";
  }
  if (idHits > msHits) {
    return "id-ID";
  }
  return mappedLang;
}

function scoreSingleLatinProfile(
  profile: LatinProfile,
  words: readonly string[],
  trigrams: readonly string[],
): { readonly stopHits: number; readonly score: number } {
  let stopHits = 0;
  for (const word of words) {
    if (profile.stopwords.has(word)) {
      stopHits += 1;
    }
  }
  let triHits = 0;
  for (const tri of trigrams) {
    if (profile.trigrams.has(tri)) {
      triHits += 1;
    }
  }
  return { stopHits, score: stopHits * 3 + triHits * 0.5 };
}

function scoreLatinProfiles(words: readonly string[]): {
  readonly bestLang: string;
  readonly bestScore: number;
  readonly secondScore: number;
  readonly bestStopHits: number;
} {
  const trigrams = extractLatinTrigrams(words);
  let bestLang = "en-US";
  let bestScore = 0;
  let secondScore = 0;
  let bestStopHits = 0;

  for (const profile of LATIN_PROFILES) {
    const { stopHits, score } = scoreSingleLatinProfile(profile, words, trigrams);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestLang = profile.lang;
      bestStopHits = stopHits;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  return { bestLang, bestScore, secondScore, bestStopHits };
}

function classifyLatinText(candidate: string, words: readonly string[]): LanguageDetectionDetail {
  const firstWord = words[0] ?? "";
  const isShortAcronym =
    words.length === 1 &&
    firstWord.length <= 6 &&
    candidate.trim() === candidate.trim().toUpperCase();
  if (isShortAcronym) {
    return { lang: "en-US", confidence: 0.35, detector: "heuristic_local" };
  }
  const scored = scoreLatinProfiles(words);
  const resolvedLang =
    scored.bestLang === "ms-MY" || scored.bestLang === "id-ID"
      ? disambiguateMalayIndonesian(words, scored.bestLang)
      : scored.bestLang;

  if (scored.bestScore <= 0) {
    return { lang: "en-US", confidence: 0.3, detector: "heuristic_local" };
  }
  const marginRatio = (scored.bestScore - scored.secondScore) / Math.max(1, scored.bestScore);
  const confidence = Math.min(
    0.96,
    0.45 + marginRatio * 0.35 + Math.min(0.2, scored.bestStopHits * 0.05),
  );
  const detector: DetectorKind =
    scored.bestStopHits >= 1 || scored.bestScore >= 2 ? "trigram_local" : "heuristic_local";
  return { lang: resolvedLang, confidence: Number(confidence.toFixed(4)), detector };
}

export function detectTextLanguageDetail(text: string): LanguageDetectionDetail {
  if (isMediaPlaceholderText(text)) {
    return { lang: "und", confidence: 0, detector: "heuristic_local" };
  }
  const stripped = text.replace(URL_OR_MENTION_PATTERN, " ").trim();
  const candidate = ALPHA_CHAR_PATTERN.test(stripped) ? stripped : text.trim();
  if (!candidate || !ALPHA_CHAR_PATTERN.test(candidate)) {
    return { lang: "und", confidence: 0, detector: "heuristic_local" };
  }
  const nonLatin = detectNonLatinScript(candidate);
  if (nonLatin !== null) {
    return { lang: nonLatin, confidence: 0.99, detector: "script_local" };
  }
  const diacritic = detectLatinDiacritics(candidate);
  if (diacritic !== null) {
    return { lang: diacritic, confidence: 0.97, detector: "script_local" };
  }
  const words = Array.from(candidate.matchAll(LATIN_WORD_PATTERN), (m) => m[0].toLowerCase());
  if (words.length === 0) {
    return { lang: "und", confidence: 0, detector: "heuristic_local" };
  }
  return classifyLatinText(candidate, words);
}

export function detectTextLanguage(text: string): string {
  return detectTextLanguageDetail(text).lang;
}

function isAmbiguousPureKanjiShortText(text: string): boolean {
  const cleaned = text.replace(URL_OR_MENTION_PATTERN, " ").trim();
  if (!cleaned || cleaned.length > 12) {
    return false;
  }
  const hasCjk = countInRanges(cleaned, [[0x4e00, 0x9fff]]) > 0;
  const hasKana =
    countInRanges(cleaned, [
      [0x3041, 0x3096],
      [0x30a1, 0x30fa],
    ]) > 0;
  if (!hasCjk || hasKana) {
    return false;
  }
  if (
    hasAnyCharInSet(cleaned, CANTONESE_EXCLUSIVE_CHARS) ||
    CANTONESE_PHRASES.some((p) => cleaned.includes(p))
  ) {
    return false;
  }
  return !hasAnyCharInSet(cleaned, CHINESE_FUNCTION_CHARS);
}

function isReliableCommentVote(
  kind: UnitKind | undefined,
  text: string,
  detail: LanguageDetectionDetail | undefined,
): detail is LanguageDetectionDetail {
  if (detail === undefined || kind !== "COMMENT" || detail.lang === "und") {
    return false;
  }
  if (detail.detector === "heuristic_local" || detail.confidence < 0.75) {
    return false;
  }
  const isCjk = detail.lang === "zh-CN" || detail.lang === "zh-TW";
  return !(isCjk && isAmbiguousPureKanjiShortText(text));
}

function pickTopLanguageVote(
  counts: ReadonlyMap<string, number>,
  primaryLang: string,
): string | null {
  let topCount = 0;
  let winner: string | null = null;
  for (const [lang, cnt] of counts.entries()) {
    if (cnt > topCount || (cnt === topCount && lang === primaryLang)) {
      topCount = cnt;
      winner = lang;
    }
  }
  return winner;
}

function findDominantCommentLanguage(
  unitKinds: readonly UnitKind[],
  texts: readonly string[],
  rawResults: readonly LanguageDetectionDetail[],
  primaryLang: string,
): string | null {
  const counts = new Map<string, number>();
  for (let i = 0; i < rawResults.length; i += 1) {
    const res = rawResults[i];
    if (isReliableCommentVote(unitKinds[i], texts[i] ?? "", res)) {
      counts.set(res.lang, (counts.get(res.lang) ?? 0) + 1);
    }
  }
  return pickTopLanguageVote(counts, primaryLang);
}

function isShortAmbiguousComment(text: string, detail: LanguageDetectionDetail): boolean {
  const cleaned = text.replace(URL_OR_MENTION_PATTERN, " ").trim();
  const words = cleaned.match(LATIN_WORD_PATTERN) ?? [];
  const isShort = cleaned.length <= 16 || words.length <= 2;
  return isShort && (detail.detector === "heuristic_local" || detail.confidence < 0.45);
}

export function refineBatchCommentLanguages(
  unitKinds: readonly UnitKind[],
  texts: readonly string[],
  primaryLang: string,
): LanguageDetectionDetail[] {
  const rawResults = texts.map((txt) => detectTextLanguageDetail(txt));
  const dominantCommentLang = findDominantCommentLanguage(
    unitKinds,
    texts,
    rawResults,
    primaryLang,
  );
  const threadContextLang = dominantCommentLang ?? (primaryLang !== "und" ? primaryLang : null);

  return rawResults.map((detail, idx): LanguageDetectionDetail => {
    const kind = unitKinds[idx];
    const text = texts[idx] ?? "";
    if (kind !== "COMMENT" || isMediaPlaceholderText(text) || threadContextLang === null) {
      return detail;
    }
    if (
      dominantCommentLang === "ja-JP" &&
      (detail.lang === "zh-CN" || detail.lang === "zh-TW") &&
      isAmbiguousPureKanjiShortText(text)
    ) {
      return { lang: "ja-JP", confidence: 0.72, detector: "context_fallback_local" };
    }
    if (isShortAmbiguousComment(text, detail)) {
      return {
        lang: threadContextLang,
        confidence: Math.max(detail.confidence, 0.65),
        detector: "context_fallback_local",
      };
    }
    return detail;
  });
}

export function detectPostSourceLanguage(
  units: readonly EditorialUnit[],
  fallbackLang: string,
): string {
  for (const kind of ["POST_BODY", "VIDEO_TRANSCRIPT"] as const) {
    const combined = units
      .filter((u) => u.unitKind === kind)
      .map((u) => u.cleanText.trim())
      .join(" ")
      .trim();
    if (ALPHA_CHAR_PATTERN.test(combined)) {
      return detectTextLanguage(combined);
    }
  }
  const commentsCombined = units
    .filter((u) => u.unitKind === "COMMENT" && u.cleanText.trim().length > 0)
    .map((u) => u.cleanText.trim())
    .join(" ")
    .trim();
  if (ALPHA_CHAR_PATTERN.test(commentsCombined)) {
    return detectTextLanguage(commentsCombined);
  }
  return canonicalizeLangCode(fallbackLang);
}

function resolveSupportedSource(
  detected: string,
  targetLang: string,
  passthrough: ReadonlySet<string>,
  perPostOverride: EditorialLanguagePrefs["perPostOverride"],
): { readonly needTranslation: boolean; readonly effectiveTargetLang: string } {
  if (perPostOverride === "ORIGINAL_AUDIO") {
    return { needTranslation: false, effectiveTargetLang: detected };
  }
  if (perPostOverride === "TRANSLATED_ONLY") {
    return detected === targetLang
      ? { needTranslation: false, effectiveTargetLang: detected }
      : { needTranslation: true, effectiveTargetLang: targetLang };
  }
  if (detected === targetLang || passthrough.has(detected)) {
    return { needTranslation: false, effectiveTargetLang: detected };
  }
  return { needTranslation: true, effectiveTargetLang: targetLang };
}

export function routeLanguage(
  units: readonly EditorialUnit[],
  prefs: EditorialLanguagePrefs,
): LanguageRoutingDecision {
  const targetLang = canonicalizeLangCode(prefs.targetLang);
  if (classifyLanguageTier(targetLang) === "TIER_3") {
    throw new RangeError(`Unsupported targetLang tier: ${targetLang}`);
  }
  const detectedSourceLang = detectPostSourceLanguage(units, targetLang);
  const sourceTier = classifyLanguageTier(detectedSourceLang);
  const passthrough = new Set(prefs.passthroughLangs.map((c) => canonicalizeLangCode(c)));

  let needTranslation: boolean;
  let effectiveTargetLang: string;
  let overrideRejectedReason: OverrideRejectedReason | null = null;

  if (sourceTier === "TIER_3") {
    overrideRejectedReason =
      prefs.perPostOverride === "ORIGINAL_AUDIO" ? "SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO" : null;
    effectiveTargetLang = targetLang;
    needTranslation = true;
  } else {
    const resolved = resolveSupportedSource(
      detectedSourceLang,
      targetLang,
      passthrough,
      prefs.perPostOverride,
    );
    needTranslation = resolved.needTranslation;
    effectiveTargetLang = resolved.effectiveTargetLang;
  }

  const targetTier = classifyLanguageTier(effectiveTargetLang);
  return {
    detectedSourceLang,
    sourceTier,
    effectiveTargetLang,
    targetTier,
    needTranslation,
    overrideRejectedReason,
    suppressEmotionsToNeutral: targetTier === "TIER_2",
  };
}

export function enforceTierEmotion(
  emotion: EmotionTag,
  decision: LanguageRoutingDecision,
): EmotionTag {
  return decision.suppressEmotionsToNeutral ? "NEUTRAL" : emotion;
}
