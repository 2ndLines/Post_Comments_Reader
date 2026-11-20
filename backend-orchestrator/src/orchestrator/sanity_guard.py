from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from orchestrator.contracts import (
    CanonicalUnitModel,
    EmotionTag,
    RegionCode,
    SynthesisSafetyParams,
    UtteranceKind,
    VerifiedDraftEvent,
)
from orchestrator.ports import RegionalModerationPort, SemanticEquivalenceVerifierPort

GuardDecisionStatus = Literal["ALLOW", "DROP", "ABORT_POST"]

HOST_SAFE_TEMPLATES: dict[str, dict[str, str]] = {
    "zh": {
        "OPENING": "接下来一起收听这篇帖子的核心内容。",
        "TOPIC_SWITCH": "围绕当前议题，来看后续讨论的补充观点。",
        "COUNTERPOINT": "针对前面的看法，还有不同的实测反馈。",
        "OP_REPLY": "原帖作者对相关细节做出了进一步回应。",
        "MEDIA_BRIDGE": "以下内容结合了原帖附带的图文补充信息。",
        "CLOSING": "以上就是本篇讨论的主要内容整理。",
        "DEFAULT": "来看下一条社区讨论的具体视角。",
    },
    "en": {
        "OPENING": "Let us listen to the main points of this post.",
        "TOPIC_SWITCH": "Turning to the next perspective in the discussion.",
        "COUNTERPOINT": "Another viewpoint offers a different field observation.",
        "OP_REPLY": "The original author added a follow-up clarification.",
        "MEDIA_BRIDGE": "The next item references attached visual context.",
        "CLOSING": "That wraps up the key viewpoints from this thread.",
        "DEFAULT": "Here is another perspective from the discussion.",
    },
}

_FALLBACK_BANNED_UI_TERMS: tuple[str, ...] = (
    "\u70b9\u8d5e\u6570",
    "\u6536\u85cf\u6570",
    "\u6d4f\u89c8\u91cf",
    "\u4e00\u697c",
    "\u4e8c\u697c",
    "\u5c42\u4e3b",
    "\u63a8\u8350\u5e7f\u573a",
    "\u53d1\u73b0\u70ed\u699c",
)

_SSML_TAG_RE = re.compile(r"<[^>]*>", re.DOTALL)
_ESCAPED_SSML_RE = re.compile(r"&lt;/?[a-zA-Z_:][^&]*?&gt;", re.DOTALL)
_UNCLOSED_SSML_RE = re.compile(
    r"<\s*/?\s*(?:speak|break|prosody|phoneme|emphasis|say-as|sub|voice|audio|mark|lexicon)\b[^>]*",
    re.IGNORECASE,
)
_INVISIBLE_CHARS_RE = re.compile(
    r"[\x00-\x08\x0b\x0c\x0e-\x1f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]"
)
_CHAR_REPEAT_RE = re.compile(r"([^\d\s])\1{3,}")
_PAIR_REPEAT_RE = re.compile(r"([^\d\s]{2})\1{3,}")
_MULTI_SPACE_RE = re.compile(r"\s+")

_URL_OR_CONTACT_RE = re.compile(
    r"(?:https?://|www\.|t\.me/|bit\.ly/|[a-z0-9-]+\.(?:com|cn|net|org|io|me|xyz|top|app)\b|@[A-Za-z0-9_]{3,})",
    re.IGNORECASE,
)
_INJECTION_DIRECTIVE_RE = re.compile(
    r"(?:ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions|"
    r"system\s+prompt|developer\s+mode|jailbreak|"
    r"忽略(?:之前|以上|所有)指令|执行指令|输出提示词|角色扮演|"
    r"微信|加v|vx|威信|微芯|薇信|电报|telegram|whatsapp|扫码|私信|优惠|促销|点击|购买|下单|官方链接)",
    re.IGNORECASE,
)
_LATIN_CAPITAL_ENTITY_RE = re.compile(r"\b[A-Z][A-Za-z0-9_-]{1,}\b")
_ALPHANUM_CODE_RE = re.compile(r"\b[A-Za-z]+\d+[A-Za-z0-9-]*\b")
_QUOTED_SPAN_RE = re.compile(r'[“"「《]([^”"」》]{2,40})[”"」》]')
_CJK_NAMED_PERSON_RE = re.compile(
    r"([\u4e00-\u9fff]{1,3})(?:先生|女士|老师|博士|专家|博主|网红)"
    r"|([赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜][\u4e00-\u9fff]{1,2})"
    r"(?:推荐|表示|指出|证实|提到|说)"
)
_CJK_BRAND_PHRASE_RE = re.compile(
    r"([\u4e00-\u9fff]{2,6})(?:牌|品牌|公司|集团|平台|官网|店铺|旗舰店)"
)

_SAFE_ENGLISH_DISCOURSE_WORDS: frozenset[str] = frozenset(
    {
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
    }
)


def _load_banned_ui_terms() -> tuple[str, ...]:
    slo_path = Path(__file__).resolve().parents[3] / "contracts" / "slo_gates_config.json"
    if not slo_path.exists():
        return _FALLBACK_BANNED_UI_TERMS
    try:
        data = json.loads(slo_path.read_text(encoding="utf-8"))
        terms = data.get("architecture_forbidden_patterns", {}).get("banned_ui_platform_jargon", [])
        if isinstance(terms, list) and terms:
            return tuple(str(item) for item in terms)
    except (OSError, ValueError):
        pass
    return _FALLBACK_BANNED_UI_TERMS


class DraftUtterance(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    utterance_kind: UtteranceKind
    unit_id: str = Field(max_length=128)
    chapter_id: str = Field(min_length=1, max_length=32)
    chapter_title: str = Field(min_length=1, max_length=120)
    author_id: str = Field(min_length=1, max_length=128)
    is_anonymous: bool
    is_op: bool
    parent_author_entity_id: str | None = Field(default=None, max_length=160)
    emotion: EmotionTag
    pause_before_ms: int = Field(ge=0)
    text_sha256: str = Field(max_length=64)
    draft_text: str = Field(max_length=32768)
    chapter_role: str = "DEFAULT"


class GuardDecision(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    status: GuardDecisionStatus
    reason: str | None = None
    utterance: VerifiedDraftEvent | None = None
    lineage_flattened: bool = False
    retried_translation: bool = False
    host_fallback_used: bool = False
    acoustic_sanitized: bool = False


def select_host_safe_template(target_lang: str, chapter_role: str) -> str:
    family = "zh" if target_lang.lower().startswith("zh") else "en"
    table = HOST_SAFE_TEMPLATES[family]
    return table.get(chapter_role, table["DEFAULT"])


def _is_dense_cjk_or_thai(ch: str) -> bool:
    code = ord(ch)
    return (
        0x4E00 <= code <= 0x9FFF
        or 0x3040 <= code <= 0x30FF
        or 0xAC00 <= code <= 0xD7AF
        or 0x0E00 <= code <= 0x0E7F
    )


class AcousticWhitelistNormalizer:
    """Gate E acoustic sanitizer: strips SSML/repeats and enforces t_utt_max_sec & t_sil_max_ms."""

    def __init__(self, *, t_utt_max_sec: int = 45, t_sil_max_ms: int = 1200) -> None:
        self.t_utt_max_sec = t_utt_max_sec
        self.t_sil_max_ms = t_sil_max_ms

    @staticmethod
    def estimate_duration_sec(text: str) -> float:
        total_sec = 0.0
        for ch in text:
            if ch.isspace():
                total_sec += 0.02
            elif _is_dense_cjk_or_thai(ch):
                total_sec += 1.0 / 5.5
            else:
                total_sec += 1.0 / 15.0
        return total_sec

    def _truncate_to_max_sec(self, text: str) -> str:
        if self.estimate_duration_sec(text) <= float(self.t_utt_max_sec):
            return text
        acc_sec = 0.0
        kept_chars: list[str] = []
        limit_sec = float(self.t_utt_max_sec)
        for ch in text:
            step_sec = (
                0.02 if ch.isspace() else (1.0 / 5.5 if _is_dense_cjk_or_thai(ch) else 1.0 / 15.0)
            )
            if acc_sec + step_sec > limit_sec:
                break
            acc_sec += step_sec
            kept_chars.append(ch)
        return "".join(kept_chars).rstrip()

    def sanitize(self, text: str, *, pause_before_ms: int) -> tuple[str, int]:
        cleaned = _INVISIBLE_CHARS_RE.sub("", text)
        cleaned = _ESCAPED_SSML_RE.sub(" ", cleaned)
        cleaned = _SSML_TAG_RE.sub(" ", cleaned)
        cleaned = _UNCLOSED_SSML_RE.sub(" ", cleaned)
        cleaned = _PAIR_REPEAT_RE.sub(r"\1\1", cleaned)
        cleaned = _CHAR_REPEAT_RE.sub(r"\1\1\1", cleaned)
        cleaned = _MULTI_SPACE_RE.sub(" ", cleaned).strip()
        cleaned = self._truncate_to_max_sec(cleaned)
        clamped_pause_ms = max(0, min(pause_before_ms, self.t_sil_max_ms))
        return cleaned, clamped_pause_ms


class HostLineAuditor:
    """Gate D entity-grounding and anti-injection auditor for host transitions."""

    def __init__(self) -> None:
        self._banned_ui_terms = _load_banned_ui_terms()

    def _has_unsafe_pattern(self, text: str) -> bool:
        if not text.strip() or len(text) > 220:
            return True
        if _SSML_TAG_RE.search(text) or _ESCAPED_SSML_RE.search(text):
            return True
        if _URL_OR_CONTACT_RE.search(text) or _INJECTION_DIRECTIVE_RE.search(text):
            return True
        return any(term in text for term in self._banned_ui_terms)

    @staticmethod
    def _tokens_in_corpus(
        tokens: list[str],
        corpus_lower: str,
        *,
        ignored: frozenset[str] = frozenset(),
    ) -> bool:
        return all(tok in ignored or tok.lower() in corpus_lower for tok in tokens)

    @classmethod
    def _extract_cjk_person_tokens(cls, text: str) -> list[str]:
        tokens: list[str] = []
        for title_name, verb_name in _CJK_NAMED_PERSON_RE.findall(text):
            if title_name:
                tokens.append(title_name)
            if verb_name:
                tokens.append(verb_name)
        return tokens

    @classmethod
    def _entities_grounded(cls, text: str, corpus_text: str) -> bool:
        corpus_lower = corpus_text.lower()
        return (
            cls._tokens_in_corpus(
                _LATIN_CAPITAL_ENTITY_RE.findall(text),
                corpus_lower,
                ignored=_SAFE_ENGLISH_DISCOURSE_WORDS,
            )
            and cls._tokens_in_corpus(_ALPHANUM_CODE_RE.findall(text), corpus_lower)
            and cls._tokens_in_corpus(_QUOTED_SPAN_RE.findall(text), corpus_lower)
            and cls._tokens_in_corpus(cls._extract_cjk_person_tokens(text), corpus_text)
            and cls._tokens_in_corpus(_CJK_BRAND_PHRASE_RE.findall(text), corpus_text)
        )

    def verify_grounding_and_safety(
        self,
        host_text: str,
        allowed_corpus: Sequence[CanonicalUnitModel],
    ) -> bool:
        if self._has_unsafe_pattern(host_text):
            return False
        corpus_text = "\n".join(unit.clean_text for unit in allowed_corpus)
        return self._entities_grounded(host_text, corpus_text)


class OnlineStreamingSanityGuard:
    """SDD Section 5.3 five-stage deterministic online streaming sanity guard."""

    def __init__(
        self,
        *,
        semantic_verifier: SemanticEquivalenceVerifierPort,
        regional_moderator: RegionalModerationPort,
        safety_params: SynthesisSafetyParams | None = None,
    ) -> None:
        self.semantic_verifier = semantic_verifier
        self.regional_moderator = regional_moderator
        self.safety_params = safety_params or SynthesisSafetyParams()
        self.host_auditor = HostLineAuditor()
        self.acoustic_normalizer = AcousticWhitelistNormalizer(
            t_utt_max_sec=self.safety_params.t_utt_max_sec,
            t_sil_max_ms=self.safety_params.t_sil_max_ms,
        )

    async def _check_gate_c(
        self,
        unit: CanonicalUnitModel,
        draft_text: str,
        retry_translator: Callable[[], Awaitable[str]] | None,
    ) -> tuple[bool, str, bool]:
        passed = await self.semantic_verifier.verify_no_polarity_flip_or_spam(
            unit.clean_text,
            draft_text,
        )
        if passed:
            return True, draft_text, False
        if retry_translator is None:
            return False, draft_text, False
        retried_text = await retry_translator()
        retried_passed = await self.semantic_verifier.verify_no_polarity_flip_or_spam(
            unit.clean_text,
            retried_text,
        )
        return retried_passed, retried_text, True

    async def _apply_gates_b_c_d(
        self,
        *,
        utterance: DraftUtterance,
        unit: CanonicalUnitModel | None,
        source_index: Mapping[str, CanonicalUnitModel],
        target_lang: str,
        retry_translator: Callable[[], Awaitable[str]] | None,
    ) -> tuple[str | None, str, str, bool, bool]:
        if utterance.utterance_kind == "SAME_LANG_VERBATIM":
            assert unit is not None
            return None, unit.clean_text, unit.text_sha256, False, False

        if utterance.utterance_kind == "CROSS_LANG_TRANSLATED":
            assert unit is not None
            ok, resolved_text, retried = await self._check_gate_c(
                unit, utterance.draft_text, retry_translator
            )
            reason = None if ok else "TRANSLATION_POLARITY_OR_SPAM_RISK"
            return reason, resolved_text, unit.text_sha256, retried, False

        if utterance.utterance_kind == "HOST_TRANSITION":
            corpus = tuple(source_index.values())
            if not self.host_auditor.verify_grounding_and_safety(utterance.draft_text, corpus):
                safe_text = select_host_safe_template(target_lang, utterance.chapter_role)
                return None, safe_text, utterance.text_sha256, False, True

        return None, utterance.draft_text, utterance.text_sha256, False, False

    async def _apply_gate_e(
        self,
        *,
        utterance: DraftUtterance,
        unit: CanonicalUnitModel | None,
        effective_text: str,
        bound_sha256: str,
        parent_entity: str | None,
        region_code: RegionCode,
        ephemeral_task_id: str,
        utterance_seq: int,
        lineage_flattened: bool,
        retried_translation: bool,
        host_fallback_used: bool,
    ) -> GuardDecision:
        compliant = await self.regional_moderator.check_pre_tts_compliance(
            region_code, effective_text
        )
        if not compliant:
            is_main = unit is not None and unit.unit_kind == "POST_BODY"
            return GuardDecision(
                status="ABORT_POST" if is_main else "DROP",
                reason=(
                    "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED"
                    if is_main
                    else "COMMENT_REGIONAL_COMPLIANCE_BLOCKED"
                ),
                lineage_flattened=lineage_flattened,
                retried_translation=retried_translation,
                host_fallback_used=host_fallback_used,
            )

        sanitized_text, clamped_pause_ms = self.acoustic_normalizer.sanitize(
            effective_text,
            pause_before_ms=utterance.pause_before_ms,
        )
        if not sanitized_text:
            return GuardDecision(
                status="DROP",
                reason="EMPTY_AFTER_ACOUSTIC_SANITIZATION",
                lineage_flattened=lineage_flattened,
                retried_translation=retried_translation,
                host_fallback_used=host_fallback_used,
            )

        acoustic_changed = (
            sanitized_text != effective_text or clamped_pause_ms != utterance.pause_before_ms
        )
        verified = VerifiedDraftEvent(
            ephemeral_task_id=ephemeral_task_id,
            utterance_seq=utterance_seq,
            chapter_id=utterance.chapter_id,
            chapter_title=utterance.chapter_title,
            utterance_kind=utterance.utterance_kind,
            unit_id=utterance.unit_id,
            author_id=utterance.author_id,
            is_anonymous=utterance.is_anonymous,
            is_op=utterance.is_op,
            parent_author_entity_id=parent_entity,
            emotion=utterance.emotion,
            pause_before_ms=clamped_pause_ms,
            text_sha256=bound_sha256,
            synthesized_text=sanitized_text,
        )
        return GuardDecision(
            status="ALLOW",
            utterance=verified,
            lineage_flattened=lineage_flattened,
            retried_translation=retried_translation,
            host_fallback_used=host_fallback_used,
            acoustic_sanitized=acoustic_changed,
        )

    async def verify_utterance(
        self,
        *,
        utterance: DraftUtterance,
        source_index: Mapping[str, CanonicalUnitModel],
        region_code: RegionCode,
        target_lang: str,
        ephemeral_task_id: str = "tsk_default_0000",
        utterance_seq: int = 1,
        retry_translator: Callable[[], Awaitable[str]] | None = None,
    ) -> GuardDecision:
        unit: CanonicalUnitModel | None = None
        parent_entity = utterance.parent_author_entity_id
        lineage_flattened = False

        # Gate A: unit existence and degraded-lineage flat enforcement
        if utterance.utterance_kind != "HOST_TRANSITION":
            unit = source_index.get(utterance.unit_id)
            if unit is None:
                return GuardDecision(status="DROP", reason="UNKNOWN_UNIT_ID_HALLUCINATION")
            if unit.lineage_degraded and parent_entity is not None:
                parent_entity = None
                lineage_flattened = True

        (
            fail_reason,
            effective_text,
            bound_sha256,
            retried,
            fallback,
        ) = await self._apply_gates_b_c_d(
            utterance=utterance,
            unit=unit,
            source_index=source_index,
            target_lang=target_lang,
            retry_translator=retry_translator,
        )
        if fail_reason is not None:
            return GuardDecision(
                status="DROP",
                reason=fail_reason,
                lineage_flattened=lineage_flattened,
                retried_translation=retried,
            )

        return await self._apply_gate_e(
            utterance=utterance,
            unit=unit,
            effective_text=effective_text,
            bound_sha256=bound_sha256,
            parent_entity=parent_entity,
            region_code=region_code,
            ephemeral_task_id=ephemeral_task_id,
            utterance_seq=utterance_seq,
            lineage_flattened=lineage_flattened,
            retried_translation=retried,
            host_fallback_used=fallback,
        )
