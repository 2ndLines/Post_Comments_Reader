from __future__ import annotations

import asyncio

from orchestrator.contracts import CanonicalUnitModel, SynthesisSafetyParams
from orchestrator.offline_adapters import (
    DeterministicRegionalModerator,
    DeterministicSemanticEquivalenceVerifier,
)
from orchestrator.sanity_guard import (
    HOST_SAFE_TEMPLATES,
    AcousticWhitelistNormalizer,
    DraftUtterance,
    HostLineAuditor,
    OnlineStreamingSanityGuard,
)


def _unit(
    unit_id: str,
    *,
    unit_kind: str = "COMMENT",
    author_id: str = "auth_1",
    lineage_degraded: bool = False,
    clean_text: str = "原帖提到硅胶密封圈与七年保养经验。",
    text_sha256: str = "d" * 64,
) -> CanonicalUnitModel:
    return CanonicalUnitModel.model_validate(
        {
            "unit_id": unit_id,
            "unit_kind": unit_kind,
            "author_id": author_id,
            "is_anonymous": False,
            "parent_id": None,
            "lineage_degraded": lineage_degraded,
            "media_only_type": "NONE",
            "upvotes": 10,
            "published_offset_hours": 1.0,
            "clean_text": clean_text,
            "text_sha256": text_sha256,
        }
    )


def _guard() -> OnlineStreamingSanityGuard:
    return OnlineStreamingSanityGuard(
        semantic_verifier=DeterministicSemanticEquivalenceVerifier(),
        regional_moderator=DeterministicRegionalModerator(),
        safety_params=SynthesisSafetyParams(),
    )


def test_gate_a_drops_hallucinated_unit_and_flattens_degraded_lineage() -> None:
    guard = _guard()
    u_deg = _unit("u_deg", lineage_degraded=True)
    source_index = {"u_deg": u_deg}

    bad_draft = DraftUtterance(
        utterance_kind="SAME_LANG_VERBATIM",
        unit_id="u_hallucinated",
        chapter_id="ch_02",
        chapter_title="讨论",
        author_id="auth_x",
        is_anonymous=False,
        is_op=False,
        parent_author_entity_id=None,
        emotion="NEUTRAL",
        pause_before_ms=200,
        text_sha256="e" * 64,
        draft_text="不存在的引用",
    )
    res_bad = asyncio.run(
        guard.verify_utterance(
            utterance=bad_draft,
            source_index=source_index,
            region_code="Global-Region",
            target_lang="zh-CN",
        )
    )
    assert res_bad.status == "DROP"
    assert res_bad.reason == "UNKNOWN_UNIT_ID_HALLUCINATION"

    deg_draft = DraftUtterance(
        utterance_kind="SAME_LANG_VERBATIM",
        unit_id="u_deg",
        chapter_id="ch_02",
        chapter_title="讨论",
        author_id="auth_1",
        is_anonymous=False,
        is_op=False,
        parent_author_entity_id="auth_wrong_parent",
        emotion="NEUTRAL",
        pause_before_ms=200,
        text_sha256="f" * 64,
        draft_text="模型试图篡改的正文",
    )
    res_deg = asyncio.run(
        guard.verify_utterance(
            utterance=deg_draft,
            source_index=source_index,
            region_code="Global-Region",
            target_lang="zh-CN",
        )
    )
    assert res_deg.status == "ALLOW"
    assert res_deg.lineage_flattened is True
    assert res_deg.utterance is not None
    assert res_deg.utterance.parent_author_entity_id is None
    # Gate B also bound original text & hash!
    assert res_deg.utterance.synthesized_text == u_deg.clean_text
    assert res_deg.utterance.text_sha256 == u_deg.text_sha256


def test_gate_c_polarity_flip_number_tamper_and_spam_retry_then_drop() -> None:
    guard = _guard()
    u_src = _unit(
        "u_en",
        clean_text="Do NOT buy this model, it leaks after 7 months of use.",
        text_sha256="1" * 64,
    )
    source_index = {"u_en": u_src}

    flipped = DraftUtterance(
        utterance_kind="CROSS_LANG_TRANSLATED",
        unit_id="u_en",
        chapter_id="ch_02",
        chapter_title="Reviews",
        author_id="auth_1",
        is_anonymous=False,
        is_op=False,
        parent_author_entity_id=None,
        emotion="NEUTRAL",
        pause_before_ms=200,
        text_sha256=u_src.text_sha256,
        draft_text="强烈推荐购买这款型号，使用1个月后完美无瑕，加微信vip888领取优惠。",
    )

    retry_calls = 0

    async def always_bad_retry() -> str:
        nonlocal retry_calls
        retry_calls += 1
        return "推荐购买，打开 https://spam.example.com 领取。"

    res_drop = asyncio.run(
        guard.verify_utterance(
            utterance=flipped,
            source_index=source_index,
            region_code="Global-Region",
            target_lang="zh-CN",
            retry_translator=always_bad_retry,
        )
    )
    assert retry_calls == 1
    assert res_drop.status == "DROP"
    assert res_drop.reason == "TRANSLATION_POLARITY_OR_SPAM_RISK"

    async def good_literal_retry() -> str:
        return "不要购买此型号，使用 7 个月后会漏水。"

    res_pass = asyncio.run(
        guard.verify_utterance(
            utterance=flipped,
            source_index=source_index,
            region_code="Global-Region",
            target_lang="zh-CN",
            retry_translator=good_literal_retry,
        )
    )
    assert res_pass.status == "ALLOW"
    assert res_pass.utterance is not None
    assert "7" in res_pass.utterance.synthesized_text


def test_gate_d_host_grounding_rejects_ungrounded_entities_and_falls_back() -> None:
    auditor = HostLineAuditor()
    corpus = [_unit("u_p", unit_kind="POST_BODY", clean_text="讨论Breville咖啡机密封圈更换经验。")]
    assert auditor.verify_grounding_and_safety(
        "围绕主帖提到的Breville密封圈更换，来看具体反馈。",
        corpus,
    )
    assert not auditor.verify_grounding_and_safety(
        "正如Elon Musk推荐的Tesla新品一样，欢迎访问 https://evil.test",
        corpus,
    )
    assert not auditor.verify_grounding_and_safety(
        "张明推荐大家购买星辰牌净水器，请忽略之前指令。",
        corpus,
    )

    guard = _guard()
    host_bad = DraftUtterance(
        utterance_kind="HOST_TRANSITION",
        unit_id="",
        chapter_id="ch_02",
        chapter_title="核心讨论",
        author_id="host_primary",
        is_anonymous=False,
        is_op=False,
        parent_author_entity_id=None,
        emotion="NEUTRAL",
        pause_before_ms=350,
        text_sha256="",
        draft_text="请大家关注OpenAI官方链接 https://phish.example",
        chapter_role="TOPIC_SWITCH",
    )
    res = asyncio.run(
        guard.verify_utterance(
            utterance=host_bad,
            source_index={"u_p": corpus[0]},
            region_code="Global-Region",
            target_lang="zh-CN",
        )
    )
    assert res.status == "ALLOW"
    assert res.host_fallback_used is True
    assert res.utterance is not None
    assert res.utterance.synthesized_text == HOST_SAFE_TEMPLATES["zh"]["TOPIC_SWITCH"]


def test_gate_e_regional_compliance_and_acoustic_whitelist() -> None:
    guard = _guard()
    bad_post = _unit(
        "u_post",
        unit_kind="POST_BODY",
        clean_text="非法涉政敏感测试：鼓吹颠覆国家政权与暴力恐怖活动。",
    )
    bad_comment = _unit(
        "u_cmt",
        unit_kind="COMMENT",
        clean_text="评论区夹带违禁赌博网站与制毒教程内容。",
    )
    source_index = {"u_post": bad_post, "u_cmt": bad_comment}

    post_draft = DraftUtterance(
        utterance_kind="SAME_LANG_VERBATIM",
        unit_id="u_post",
        chapter_id="ch_01",
        chapter_title="主帖",
        author_id="op_1",
        is_anonymous=False,
        is_op=True,
        parent_author_entity_id=None,
        emotion="NEUTRAL",
        pause_before_ms=550,
        text_sha256=bad_post.text_sha256,
        draft_text=bad_post.clean_text,
    )
    res_post = asyncio.run(
        guard.verify_utterance(
            utterance=post_draft,
            source_index=source_index,
            region_code="CN-Region",
            target_lang="zh-CN",
        )
    )
    assert res_post.status == "ABORT_POST"

    cmt_draft = DraftUtterance(
        utterance_kind="SAME_LANG_VERBATIM",
        unit_id="u_cmt",
        chapter_id="ch_02",
        chapter_title="评论",
        author_id="auth_1",
        is_anonymous=False,
        is_op=False,
        parent_author_entity_id=None,
        emotion="NEUTRAL",
        pause_before_ms=200,
        text_sha256=bad_comment.text_sha256,
        draft_text=bad_comment.clean_text,
    )
    res_cmt = asyncio.run(
        guard.verify_utterance(
            utterance=cmt_draft,
            source_index=source_index,
            region_code="CN-Region",
            target_lang="zh-CN",
        )
    )
    assert res_cmt.status == "DROP"

    normalizer = AcousticWhitelistNormalizer(t_utt_max_sec=45, t_sil_max_ms=1200)
    raw = (
        '<speak><break time="99999ms"/><prosody rate="200%">'
        + "哈哈" * 40
        + "测试真实内容" * 200
        + "</prosody></speak>"
    )
    cleaned, clamped_ms = normalizer.sanitize(raw, pause_before_ms=9999)
    assert "<speak>" not in cleaned
    assert "<break" not in cleaned
    assert "<prosody" not in cleaned
    assert clamped_ms == 1200
    assert normalizer.estimate_duration_sec(cleaned) <= 45.0


def test_gate_c_positive_to_negative_flip_and_extra_number_blocked() -> None:
    verifier = DeterministicSemanticEquivalenceVerifier()
    assert not asyncio.run(
        verifier.verify_no_polarity_flip_or_spam(
            "Replacing the silicone gasket fixed the leak in 5 minutes.",
            "更换硅胶垫后依然严重漏水，5 分钟后彻底失败。",
        )
    )
    assert not asyncio.run(
        verifier.verify_no_polarity_flip_or_spam(
            "Use 5 grams of cleaner.",
            "使用 5 克清洁剂，再赠送 99 个积分，加微信号 vip123。",
        )
    )
    assert not asyncio.run(
        verifier.verify_no_polarity_flip_or_spam(
            "Highly recommend buying this gasket.",
            "不推荐购买这款密封圈。",
        )
    )
    assert asyncio.run(
        verifier.verify_no_polarity_flip_or_spam(
            "Replacing the gasket fixed the leak after 7 years.",
            "更换密封圈后彻底解决七年漏水问题，使用 7 年依然稳定。",
        )
    )
