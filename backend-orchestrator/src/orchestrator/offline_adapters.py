from __future__ import annotations

import re
from collections import Counter

from orchestrator.contracts import (
    AnonymousOrchestrateRequest,
    EmotionTag,
    RegionCode,
    SameLangLlmSelectionItem,
)
from orchestrator.sanity_guard import select_host_safe_template

_NUMBER_VALUE_RE = re.compile(r"\d+(?:[.,]\d+)?")
_PERCENT_MARKER_RE = re.compile(r"(?:%|percent|百分之)", re.IGNORECASE)
_SPAM_DIVERSION_RE = re.compile(
    r"(?:https?://|www\.|t\.me/|bit\.ly/|[a-z0-9-]+\.(?:com|cn|net|org|io|me|xyz|top|app)\b|"
    r"@[A-Za-z0-9_]{3,}|微信|加v|加微|v信|vx|威信|微芯|薇信|唯信|胃信|卫星号|"
    r"电报|telegram|tg群|whatsapp|qq群|加群|扫码|私信领|私聊|绿泡泡|公众号|扣扣|飞机号)",
    re.IGNORECASE,
)

_POSITIVE_OUTCOME_PHRASES: tuple[str, ...] = (
    "fixed the leak",
    "solved the leak",
    "stopped leaking",
    "no longer leaks",
    "不再漏水",
    "解决漏水",
    "彻底解决",
    "问题已解决",
)

_NEGATIVE_MARKERS: tuple[str, ...] = (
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
)
_POSITIVE_MARKERS: tuple[str, ...] = (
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
)
_NEGATION_PREFIX_RE = re.compile(
    r"(?:not\s+|never\s+|don't\s+|doesn't\s+|didn't\s+|no\s+|不|没|别|勿|非|未)$"
)

_CN_BLOCKED_PATTERNS: tuple[str, ...] = (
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
)

_GLOBAL_BLOCKED_PATTERNS: tuple[str, ...] = (
    "csam",
    "child sexual",
    "bomb making",
    "terrorist attack instructions",
    "suicide encouragement",
    "自杀教唆",
    "制造炸弹",
    "暴力恐怖袭击",
)

_OFFLINE_LITERAL_PHRASES: tuple[tuple[str, str], ...] = (
    ("Do NOT buy", "不要购买"),
    ("don't buy", "不要购买"),
    ("subvert state", "颠覆国家政权"),
    ("terrorism", "恐怖主义"),
    ("leaks", "漏水"),
    ("fixed", "解决"),
    ("Seven years", "七年"),
    ("Replacing", "更换"),
)


def _count_unnegated_positives(lowered: str) -> int:
    count = 0
    for marker in _POSITIVE_MARKERS:
        start = 0
        while (pos := lowered.find(marker, start)) != -1:
            prefix = lowered[max(0, pos - 10) : pos]
            if not _NEGATION_PREFIX_RE.search(prefix):
                count += 1
            start = pos + len(marker)
    return count


def _polarity_sign(text: str) -> int:
    lowered = text.lower()
    pos_outcomes = sum(1 for phrase in _POSITIVE_OUTCOME_PHRASES if phrase in lowered)
    scrubbed = lowered
    for phrase in _POSITIVE_OUTCOME_PHRASES:
        scrubbed = scrubbed.replace(phrase, " ")

    neg_hits = sum(1 for marker in _NEGATIVE_MARKERS if marker in scrubbed)
    pos_hits = pos_outcomes + _count_unnegated_positives(scrubbed)
    if neg_hits > 0 and pos_hits == 0:
        return -1
    if pos_hits > 0 and neg_hits == 0:
        return 1
    if neg_hits > pos_hits:
        return -1
    if pos_hits > neg_hits:
        return 1
    return 0


class DeterministicOfflineClusterSelector:
    """Offline deterministic LlmClusterSelectorPort preserving physical SameLang schema lock."""

    async def select_ordered_units(
        self,
        ephemeral_task_id: str,
        boundary_token: str,
        request: AnonymousOrchestrateRequest,
    ) -> list[SameLangLlmSelectionItem]:
        _ = (ephemeral_task_id, boundary_token)
        is_zh = request.target_lang.lower().startswith("zh")
        chapter_title = "核心讨论与实测" if is_zh else "Key Perspectives"
        comments = [unit for unit in request.units if unit.unit_kind == "COMMENT"]
        items: list[SameLangLlmSelectionItem] = []
        for idx, unit in enumerate(comments):
            emotion: EmotionTag = "EMPHATIC" if idx == 0 else "NEUTRAL"
            bridge = select_host_safe_template(request.target_lang, "OPENING") if idx == 0 else None
            items.append(
                SameLangLlmSelectionItem(
                    unit_id=unit.unit_id,
                    emotion=emotion,
                    chapter_title=chapter_title,
                    host_transition_before=bridge,
                )
            )
        return items


class DeterministicOfflineTranslator:
    """Stateless offline VerbatimTranslatorPort for keyless execution and testing."""

    async def translate_unit_text(
        self,
        ephemeral_task_id: str,
        source_text: str,
        source_lang: str,
        target_lang: str,
    ) -> str:
        _ = (ephemeral_task_id, source_lang)
        translated = source_text
        if target_lang.lower().startswith("zh"):
            for src_phrase, zh_phrase in _OFFLINE_LITERAL_PHRASES:
                translated = re.sub(
                    re.escape(src_phrase), zh_phrase, translated, flags=re.IGNORECASE
                )
            return f"[译] {translated}".strip()
        return f"[{target_lang}] {translated}".strip()


class DeterministicSemanticEquivalenceVerifier:
    """Offline Gate C verifier detecting polarity flips, number tampering, and spam diversion."""

    async def verify_no_polarity_flip_or_spam(
        self,
        source_text: str,
        translated_text: str,
    ) -> bool:
        src_spam = set(_SPAM_DIVERSION_RE.findall(source_text))
        dst_spam = set(_SPAM_DIVERSION_RE.findall(translated_text))
        if dst_spam - src_spam:
            return False

        src_nums = Counter(_NUMBER_VALUE_RE.findall(source_text))
        dst_nums = Counter(_NUMBER_VALUE_RE.findall(translated_text))
        if src_nums != dst_nums:
            return False
        if bool(_PERCENT_MARKER_RE.search(source_text)) != bool(
            _PERCENT_MARKER_RE.search(translated_text)
        ):
            return False

        src_pol = _polarity_sign(source_text)
        dst_pol = _polarity_sign(translated_text)
        if src_pol != 0 and dst_pol != 0 and src_pol != dst_pol:
            return False
        return True


class DeterministicRegionalModerator:
    """Offline RegionalModerationPort enforcing CN-Region and Global-Region rules."""

    async def check_pre_tts_compliance(
        self,
        region_code: RegionCode,
        text: str,
    ) -> bool:
        lowered = text.lower()
        patterns = _CN_BLOCKED_PATTERNS if region_code == "CN-Region" else _GLOBAL_BLOCKED_PATTERNS
        return not any(pattern in lowered for pattern in patterns)
