from __future__ import annotations

import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from typing import Literal

from lingua import Language, LanguageDetectorBuilder

from orchestrator.contracts import (
    AnonymousOrchestrateRequest,
    CanonicalUnitModel,
    EmotionTag,
    LanguageRoutingDecision,
    LanguageTier,
    OverrideRejectedReason,
)

DetectorKind = Literal["lingua_local", "script_local", "heuristic_local", "context_fallback_local"]

TIER1_LANGUAGES: frozenset[str] = frozenset(
    {
        "zh-CN",
        "zh-TW",
        "en-US",
        "en-GB",
        "ja-JP",
        "ko-KR",
        "es-ES",
        "fr-FR",
        "de-DE",
    }
)

TIER2_LANGUAGES: frozenset[str] = frozenset(
    {
        "pt-BR",
        "it-IT",
        "ru-RU",
        "id-ID",
        "th-TH",
        "vi-VN",
        "ar-SA",
    }
)

_CANONICAL_LANG_MAP: dict[str, str] = {
    **{code.lower(): code for code in (TIER1_LANGUAGES | TIER2_LANGUAGES)},
    "yue": "yue-HK",
    "yue-hk": "yue-HK",
    "zh-hk": "yue-HK",
    "ms": "ms-MY",
    "ms-my": "ms-MY",
    "zh": "zh-CN",
    "en": "en-US",
    "ja": "ja-JP",
    "ko": "ko-KR",
    "es": "es-ES",
    "fr": "fr-FR",
    "de": "de-DE",
    "pt": "pt-BR",
    "it": "it-IT",
    "ru": "ru-RU",
    "id": "id-ID",
    "th": "th-TH",
    "vi": "vi-VN",
    "ar": "ar-SA",
    "uk": "uk-UA",
    "tr": "tr-TR",
    "pl": "pl-PL",
    "nl": "nl-NL",
    "sv": "sv-SE",
    "hi": "hi-IN",
    "fa": "fa-IR",
}

_LINGUA_LANGUAGE_MAP: dict[Language, str] = {
    Language.CHINESE: "zh-CN",
    Language.ENGLISH: "en-US",
    Language.JAPANESE: "ja-JP",
    Language.KOREAN: "ko-KR",
    Language.MALAY: "ms-MY",
    Language.INDONESIAN: "id-ID",
    Language.ARABIC: "ar-SA",
    Language.THAI: "th-TH",
    Language.VIETNAMESE: "vi-VN",
    Language.SPANISH: "es-ES",
    Language.FRENCH: "fr-FR",
    Language.GERMAN: "de-DE",
    Language.PORTUGUESE: "pt-BR",
    Language.ITALIAN: "it-IT",
    Language.RUSSIAN: "ru-RU",
    Language.UKRAINIAN: "uk-UA",
    Language.TURKISH: "tr-TR",
    Language.POLISH: "pl-PL",
    Language.HINDI: "hi-IN",
    Language.PERSIAN: "fa-IR",
    Language.DUTCH: "nl-NL",
    Language.SWEDISH: "sv-SE",
}

_LINGUA_DETECTOR = LanguageDetectorBuilder.from_languages(*_LINGUA_LANGUAGE_MAP.keys()).build()
_LINGUA_MAX_CHARS = 800
_MEDIA_PLACEHOLDER_RE = re.compile(
    r"^\[(?:仅图片/视频动态|仅图片|仅视频|image|video)[^\]]*\]$",
    re.IGNORECASE,
)
_CHINESE_FUNCTION_CHARS = frozenset(
    "的了是在我你他她它这那们很吗呢吧啊哦呀么个说为对把被给让都也就要会能没不"
)

_CANTONESE_EXCLUSIVE_CHARS = frozenset("嘅咗喺唔佢啲咁冇嚟嘢嗰乜畀睇")
_CANTONESE_PHRASES = (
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
)
_TRADITIONAL_CJK_MARKERS = frozenset("體國這為會說時來個們點與學發經實際機關對裡麼繁灣專業設計")
_UKRAINIAN_CYRILLIC_MARKERS = frozenset("їієґђћљњјџәғқңөұүһ")
_PERSIAN_URDU_MARKERS = frozenset("پچژگکیکٹڈڑںےھ")
_VIETNAMESE_CHARS = frozenset(
    "ăâđêôơưĂÂĐÊÔƠƯạảãàáậầẩẫấặằẳẵắẹẻẽèéệềểễếịỉĩìíọỏõòóộồổỗốợờởỡớụủũùúựừửữứỳỷỹýỵ"
)
_TURKISH_CHARS = frozenset("ğşışİŞ")
_POLISH_CHARS = frozenset("łŁąĄęĘśŚźŹżŻćĆńŃ")
_NORDIC_TIER3_CHARS = frozenset("åÅøØæÆ")
_URL_OR_MENTION_RE = re.compile(r"https?://\S+|@[A-Za-z0-9_.-]+")

_LATIN_WORD_RE = re.compile(
    r"[A-Za-zÀ-ÿ\u0100-\u024F\u1E00-\u1EFF]+(?:[-'][A-Za-zÀ-ÿ\u0100-\u024F\u1E00-\u1EFF]+)*"
)

_EN_STOPWORDS: frozenset[str] = frozenset(
    {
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
        "force",
        "forces",
        "from",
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
        "set",
        "sets",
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
    }
)

_LATIN_STOPWORDS: tuple[tuple[str, frozenset[str]], ...] = (
    ("en-US", _EN_STOPWORDS),
    ("tr-TR", frozenset({"bu", "ve", "bir", "için", "ile", "çok", "yıllık", "ama"})),
    ("pl-PL", frozenset({"jest", "nie", "się", "dla", "oraz", "bardzo", "przez", "wszystkim"})),
    ("nl-NL", frozenset({"het", "een", "van", "niet", "voor", "met", "zijn", "maar"})),
    ("de-DE", frozenset({"und", "der", "die", "das", "ist", "nicht", "mit", "für", "ein", "eine"})),
    (
        "fr-FR",
        frozenset({"le", "la", "les", "des", "est", "pas", "pour", "dans", "avec", "une", "qui"}),
    ),
    (
        "es-ES",
        frozenset({"el", "los", "las", "que", "por", "para", "con", "una", "pero", "más", "está"}),
    ),
    ("pt-BR", frozenset({"não", "com", "uma", "para", "mais", "muito", "isso", "você", "está"})),
    (
        "it-IT",
        frozenset(
            {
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
            }
        ),
    ),
    (
        "id-ID",
        frozenset(
            {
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
            }
        ),
    ),
    (
        "ms-MY",
        frozenset(
            {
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
            }
        ),
    ),
)

_MALAY_EXCLUSIVE_WORDS: frozenset[str] = frozenset(
    {"kerana", "sahaja", "awak", "encik", "ringgit", "malaysia", "cikgu", "pejabat", "seronok"}
)
_INDONESIAN_EXCLUSIVE_WORDS: frozenset[str] = frozenset(
    {"karena", "saja", "bisa", "rupiah", "indonesia", "kantor", "banget", "nggak", "bantuannya"}
)

_SCRIPT_DETECTORS: tuple[tuple[int, int, str], ...] = (
    (0x3041, 0x3096, "ja-JP"),
    (0x30A1, 0x30FA, "ja-JP"),
    (0xAC00, 0xD7AF, "ko-KR"),
    (0x1100, 0x11FF, "ko-KR"),
    (0x0E00, 0x0E7F, "th-TH"),
    (0x0900, 0x097F, "hi-IN"),
    (0x0980, 0x09FF, "bn-BD"),
    (0x0B80, 0x0BFF, "ta-IN"),
    (0x0590, 0x05FF, "he-IL"),
    (0x0370, 0x03FF, "el-GR"),
    (0x10A0, 0x10FF, "ka-GE"),
    (0x0530, 0x058F, "hy-AM"),
    (0x1780, 0x17FF, "km-KH"),
    (0x1000, 0x109F, "my-MM"),
    (0x0E80, 0x0EFF, "lo-LA"),
    (0x1200, 0x137F, "am-ET"),
)


def canonicalize_lang_code(lang_code: str) -> str:
    stripped = lang_code.strip()
    return _CANONICAL_LANG_MAP.get(stripped.lower(), stripped)


def classify_language_tier(lang_code: str) -> LanguageTier:
    """Classify language into Tier 1, Tier 2, or fallback Tier 3."""
    canonical = canonicalize_lang_code(lang_code)
    if canonical in TIER1_LANGUAGES:
        return "TIER_1"
    if canonical in TIER2_LANGUAGES:
        return "TIER_2"
    return "TIER_3"


def _count_latin_letters(text: str) -> int:
    return sum(
        1
        for ch in text
        if ("A" <= ch <= "Z") or ("a" <= ch <= "z") or (0x00C0 <= ord(ch) <= 0x024F)
    )


def _is_script_dominant(script_count: int, latin_count: int) -> bool:
    if script_count <= 0:
        return False
    if latin_count == 0:
        return True
    return script_count >= latin_count * 0.35


def _detect_script_table(text: str, latin_count: int) -> str | None:
    kana_count = sum(
        1 for ch in text if (0x3041 <= ord(ch) <= 0x3096) or (0x30A1 <= ord(ch) <= 0x30FA)
    )
    cjk_count = sum(1 for ch in text if 0x4E00 <= ord(ch) <= 0x9FFF)
    if kana_count > 0 and _is_script_dominant(kana_count + cjk_count, latin_count):
        return "ja-JP"
    for lo, hi, lang in _SCRIPT_DETECTORS[2:]:
        count = sum(1 for ch in text if lo <= ord(ch) <= hi)
        if _is_script_dominant(count, latin_count):
            return lang
    return None


def _classify_cjk_variant(text: str) -> str:
    cantonese_char_hits = sum(1 for ch in text if ch in _CANTONESE_EXCLUSIVE_CHARS)
    if cantonese_char_hits >= 1 or any(phrase in text for phrase in _CANTONESE_PHRASES):
        return "yue-HK"
    trad_hits = sum(1 for ch in text if ch in _TRADITIONAL_CJK_MARKERS)
    return "zh-TW" if trad_hits >= 2 else "zh-CN"


def is_media_placeholder_text(text: str) -> bool:
    """Return True when text is only a system-injected media placeholder."""
    return bool(_MEDIA_PLACEHOLDER_RE.match(text.strip()))


def _detect_lingua_subset(text: str, allowed: frozenset[str], default: str) -> str:
    sample = text[:_LINGUA_MAX_CHARS]
    for cv in _LINGUA_DETECTOR.compute_language_confidence_values(sample):
        mapped = _LINGUA_LANGUAGE_MAP.get(cv.language)
        if mapped in allowed and cv.value >= 0.45:
            return mapped
    return default


def _detect_non_latin_script(text: str) -> str | None:
    latin_count = _count_latin_letters(text)
    if hit := _detect_script_table(text, latin_count):
        return hit
    cjk_count = sum(1 for ch in text if 0x4E00 <= ord(ch) <= 0x9FFF)
    if _is_script_dominant(cjk_count, latin_count):
        return _classify_cjk_variant(text)
    cyrillic_count = sum(1 for ch in text if 0x0400 <= ord(ch) <= 0x04FF)
    if _is_script_dominant(cyrillic_count, latin_count):
        if any(ch.lower() in _UKRAINIAN_CYRILLIC_MARKERS for ch in text):
            return "uk-UA"
        return _detect_lingua_subset(text, frozenset({"ru-RU", "uk-UA"}), "ru-RU")
    arabic_count = sum(1 for ch in text if 0x0600 <= ord(ch) <= 0x06FF)
    if _is_script_dominant(arabic_count, latin_count):
        if any(ch in _PERSIAN_URDU_MARKERS for ch in text):
            return "fa-IR"
        return _detect_lingua_subset(text, frozenset({"ar-SA", "fa-IR"}), "ar-SA")
    other_non_latin = sum(
        1
        for ch in text
        if ord(ch) > 0x024F
        and ch.isalpha()
        and unicodedata.category(ch) != "Lm"
        and not unicodedata.name(ch, "").startswith("LATIN")
    )
    if _is_script_dominant(other_non_latin, latin_count):
        return "und-t3"
    return None


def _detect_latin_diacritics(text: str) -> str | None:
    lowered_chars = {ch.lower() for ch in text}
    if lowered_chars & _VIETNAMESE_CHARS:
        return "vi-VN"
    if any(ch in _TURKISH_CHARS for ch in text):
        return "tr-TR"
    if any(ch in _POLISH_CHARS for ch in text):
        return "pl-PL"
    if any(ch in _NORDIC_TIER3_CHARS for ch in text):
        return "sv-SE"
    if "ß" in text:
        return "de-DE"
    if "ñ" in text or "¿" in text or "¡" in text:
        return "es-ES"
    if "ã" in text.lower() or "õ" in text.lower():
        return "pt-BR"
    return None


def _score_latin_stopwords(words: list[str]) -> tuple[str, int]:
    best_lang = "en-US"
    best_hits = 0
    for lang_code, stopwords in _LATIN_STOPWORDS:
        hits = sum(1 for word in words if word in stopwords)
        if hits > best_hits:
            best_hits = hits
            best_lang = lang_code
    return best_lang, best_hits


def _disambiguate_malay_indonesian(words: list[str], mapped_lang: str) -> str:
    ms_hits = sum(1 for w in words if w in _MALAY_EXCLUSIVE_WORDS)
    id_hits = sum(1 for w in words if w in _INDONESIAN_EXCLUSIVE_WORDS)
    if ms_hits > id_hits:
        return "ms-MY"
    if id_hits > ms_hits:
        return "id-ID"
    return mapped_lang


def _is_short_all_caps_acronym(candidate: str, words: list[str]) -> bool:
    stripped = candidate.strip()
    return len(words) == 1 and len(words[0]) <= 6 and stripped.isupper()


def _classify_latin_with_lingua(
    candidate: str,
    words: list[str],
) -> tuple[str, float, DetectorKind]:
    if _is_short_all_caps_acronym(candidate, words):
        return ("en-US", 0.35, "heuristic_local")

    values = _LINGUA_DETECTOR.compute_language_confidence_values(candidate[:_LINGUA_MAX_CHARS])
    if not values:
        stop_lang, stop_hits = _score_latin_stopwords(words)
        return (stop_lang, 0.55 if stop_hits > 0 else 0.3, "heuristic_local")

    top1_lang = _LINGUA_LANGUAGE_MAP.get(values[0].language, "en-US")
    top1_conf = max(0.0, min(1.0, float(values[0].value)))
    top2_conf = float(values[1].value) if len(values) > 1 else 0.0
    margin = top1_conf - top2_conf

    if top1_lang in ("ms-MY", "id-ID") and top1_conf >= 0.45:
        resolved = _disambiguate_malay_indonesian(words, top1_lang)
        return (resolved, round(top1_conf, 4), "lingua_local")

    if top1_conf >= 0.45 and margin >= 0.15:
        return (top1_lang, round(top1_conf, 4), "lingua_local")

    stop_lang, stop_hits = _score_latin_stopwords(words)
    if stop_hits >= 2:
        calibrated = max(round(top1_conf, 4), 0.78 if stop_lang == top1_lang else 0.74)
        detector: DetectorKind = "lingua_local" if stop_lang == top1_lang else "heuristic_local"
        return (stop_lang, calibrated, detector)
    if top1_conf >= 0.45:
        return (top1_lang, round(top1_conf, 4), "lingua_local")
    return (stop_lang if stop_hits > 0 else "en-US", round(top1_conf, 4), "heuristic_local")


def detect_text_language_detail(
    text: str,
) -> tuple[str, float, DetectorKind]:
    """Local offline language identification via scripts, scoped Lingua, and tie-breakers."""
    if is_media_placeholder_text(text):
        return ("und", 0.0, "heuristic_local")

    cleaned = _URL_OR_MENTION_RE.sub(" ", text).strip()
    candidate = cleaned if any(ch.isalpha() for ch in cleaned) else text.strip()
    if not candidate or not any(ch.isalpha() for ch in candidate):
        return ("und", 0.0, "heuristic_local")

    if non_latin := _detect_non_latin_script(candidate):
        return (non_latin, 0.99, "script_local")
    if diacritic_hit := _detect_latin_diacritics(candidate):
        return (diacritic_hit, 0.97, "script_local")

    words = [m.group(0).lower() for m in _LATIN_WORD_RE.finditer(candidate)]
    if not words:
        return ("und", 0.0, "heuristic_local")
    return _classify_latin_with_lingua(candidate, words)


def _is_ambiguous_pure_kanji_short_text(text: str) -> bool:
    cleaned = _URL_OR_MENTION_RE.sub(" ", text).strip()
    if not cleaned or len(cleaned) > 12:
        return False
    has_cjk = any(0x4E00 <= ord(ch) <= 0x9FFF for ch in cleaned)
    has_kana = any(
        (0x3041 <= ord(ch) <= 0x3096) or (0x30A1 <= ord(ch) <= 0x30FA) for ch in cleaned
    )
    if not has_cjk or has_kana:
        return False
    if any(ch in _CANTONESE_EXCLUSIVE_CHARS for ch in cleaned):
        return False
    if any(phrase in cleaned for phrase in _CANTONESE_PHRASES):
        return False
    return not any(ch in _CHINESE_FUNCTION_CHARS for ch in cleaned)


def _find_dominant_comment_language(
    unit_kinds: Sequence[str],
    texts: Sequence[str],
    raw_results: Sequence[tuple[str, float, DetectorKind]],
    primary_lang: str,
) -> str | None:
    counts: Counter[str] = Counter()
    for kind, text, (lang, conf, detector) in zip(unit_kinds, texts, raw_results, strict=True):
        if kind != "COMMENT" or lang == "und" or detector == "heuristic_local" or conf < 0.75:
            continue
        if lang in ("zh-CN", "zh-TW") and _is_ambiguous_pure_kanji_short_text(text):
            continue
        counts[lang] += 1
    if not counts:
        return None
    top_count = max(counts.values())
    top_langs = [lang for lang, cnt in counts.items() if cnt == top_count]
    if primary_lang in top_langs:
        return primary_lang
    return counts.most_common(1)[0][0]


def _is_short_ambiguous_comment(text: str, conf: float, detector: DetectorKind) -> bool:
    cleaned = _URL_OR_MENTION_RE.sub(" ", text).strip()
    words = _LATIN_WORD_RE.findall(cleaned)
    is_short = len(cleaned) <= 16 or len(words) <= 2
    return is_short and (detector == "heuristic_local" or conf < 0.45)


def refine_batch_comment_languages(
    unit_kinds: Sequence[str],
    texts: Sequence[str],
    raw_results: Sequence[tuple[str, float, DetectorKind]],
    primary_lang: str,
) -> list[tuple[str, float, DetectorKind]]:
    """Apply thread-context fallback for low-confidence or pure-Kanji short comments."""
    dominant_comment_lang = _find_dominant_comment_language(
        unit_kinds, texts, raw_results, primary_lang
    )
    thread_context_lang = dominant_comment_lang or (
        primary_lang if primary_lang != "und" else None
    )
    refined: list[tuple[str, float, DetectorKind]] = []
    for kind, text, (lang, conf, detector) in zip(unit_kinds, texts, raw_results, strict=True):
        if kind != "COMMENT" or is_media_placeholder_text(text) or not thread_context_lang:
            refined.append((lang, conf, detector))
            continue
        if (
            dominant_comment_lang == "ja-JP"
            and lang in ("zh-CN", "zh-TW")
            and _is_ambiguous_pure_kanji_short_text(text)
        ):
            refined.append(("ja-JP", 0.72, "context_fallback_local"))
            continue
        if _is_short_ambiguous_comment(text, conf, detector):
            refined.append((thread_context_lang, max(conf, 0.65), "context_fallback_local"))
            continue
        refined.append((lang, conf, detector))
    return refined


def detect_text_language(text: str) -> str:
    """Detect BCP-47 language code for a single text unit using local LID."""
    lang, _, _ = detect_text_language_detail(text)
    return lang


def detect_post_source_language(
    units: Sequence[CanonicalUnitModel],
    fallback_lang: str,
) -> str:
    """Detect source language preferring POST_BODY, then VIDEO_TRANSCRIPT, then comments."""
    for kind in ("POST_BODY", "VIDEO_TRANSCRIPT"):
        combined = " ".join(u.clean_text.strip() for u in units if u.unit_kind == kind).strip()
        if any(ch.isalpha() for ch in combined):
            return detect_text_language(combined)
    comment_text = " ".join(
        u.clean_text.strip() for u in units if u.unit_kind == "COMMENT" and u.clean_text.strip()
    ).strip()
    if any(ch.isalpha() for ch in comment_text):
        return detect_text_language(comment_text)
    return canonicalize_lang_code(fallback_lang)


class LanguageRouter:
    """Tier 1 / 2 / 3 language router and override interceptor (SDD Section 5.1)."""

    def route(self, request: AnonymousOrchestrateRequest) -> LanguageRoutingDecision:
        target_lang = canonicalize_lang_code(request.target_lang)
        if classify_language_tier(target_lang) == "TIER_3":
            raise ValueError(f"Unsupported target_lang tier: {target_lang}")

        detected = detect_post_source_language(request.units, fallback_lang=target_lang)
        source_tier = classify_language_tier(detected)
        passthrough = {canonicalize_lang_code(code) for code in request.passthrough_langs}

        if source_tier == "TIER_3":
            rejected: OverrideRejectedReason | None = (
                "SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO"
                if request.per_post_override == "ORIGINAL_AUDIO"
                else None
            )
            effective_target = target_lang
            need_translation = True
        else:
            rejected = None
            need_translation, effective_target = self._resolve_supported_source(
                detected=detected,
                target_lang=target_lang,
                passthrough=passthrough,
                per_post_override=request.per_post_override,
            )

        target_tier = classify_language_tier(effective_target)
        return LanguageRoutingDecision(
            detected_source_lang=detected,
            source_tier=source_tier,
            effective_target_lang=effective_target,
            target_tier=target_tier,
            need_translation=need_translation,
            override_rejected_reason=rejected,
            suppress_emotions_to_neutral=(target_tier == "TIER_2"),
        )

    @staticmethod
    def _resolve_supported_source(
        *,
        detected: str,
        target_lang: str,
        passthrough: set[str],
        per_post_override: str,
    ) -> tuple[bool, str]:
        if per_post_override == "ORIGINAL_AUDIO":
            return False, detected
        if per_post_override == "TRANSLATED_ONLY":
            if detected == target_lang:
                return False, detected
            return True, target_lang
        if detected == target_lang or detected in passthrough:
            return False, detected
        return True, target_lang


def enforce_tier_emotion(
    emotion: EmotionTag,
    decision: LanguageRoutingDecision,
) -> EmotionTag:
    """Suppress non-neutral emotion tags when effective output language is Tier 2."""
    if decision.suppress_emotions_to_neutral:
        return "NEUTRAL"
    return emotion
