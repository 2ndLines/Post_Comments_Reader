from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from orchestrator.app import app
from orchestrator.contracts import (
    AnonymousOrchestrateRequest,
    SameLangLlmSelectionItem,
    compute_normalized_char_entropy_density,
)


def test_zdr_contract_rejects_real_identity_field() -> None:
    forbidden_identity_key = "user" + "_id"
    payload: dict[str, object] = {
        "ephemeral_task_id": "tsk_anon_12345678",
        "region_code": "Global-Region",
        "post_id": "p_1",
        "target_lang": "zh-CN",
        "units": [
            {
                "unit_id": "u_main",
                "unit_kind": "POST_BODY",
                "author_id": "op_1",
                "is_anonymous": False,
                "parent_id": None,
                "lineage_degraded": False,
                "media_only_type": "NONE",
                "upvotes": 10,
                "published_offset_hours": 0.0,
                "clean_text": "正文内容",
                "text_sha256": "b" * 64,
            }
        ],
        forbidden_identity_key: "real_uid_999",
    }
    with pytest.raises(ValidationError):
        AnonymousOrchestrateRequest.model_validate(payload)


def test_same_lang_llm_schema_forbids_comment_body_emission() -> None:
    with pytest.raises(ValidationError):
        SameLangLlmSelectionItem.model_validate(
            {
                "unit_id": "u_cmt_1",
                "emotion": "NEUTRAL",
                "chapter_title": "实测反馈",
                "comment_text": "Attempted hallucinated rewrite",
            }
        )


def test_entropy_density_suppresses_repetition_and_rewards_rich_chinese() -> None:
    spam_repeat = "哈" * 80
    short_junk = "好顶"
    rich_chinese = (
        "经过连续七年的日常浓缩萃取测试，更换食品级硅胶密封圈并定期清理黄铜分水网背面的油脂碳化残留，"
        "能够彻底解决手柄锁紧渗水问题，无需轻易改动温控强电线路。"
    )
    assert compute_normalized_char_entropy_density(spam_repeat, l_sat=60) == 0.0
    assert compute_normalized_char_entropy_density(short_junk, l_sat=60) < 0.1
    assert compute_normalized_char_entropy_density(rich_chinese, l_sat=60) > 0.85


def test_internal_fast_track_preview_endpoint() -> None:
    client = TestClient(app)
    res = client.post(
        "/internal/v2/plan-preview",
        json={
            "ephemeral_task_id": "tsk_anon_87654321",
            "region_code": "CN-Region",
            "post_id": "p_cn_1",
            "target_lang": "zh-CN",
            "units": [
                {
                    "unit_id": "u_post_main",
                    "unit_kind": "POST_BODY",
                    "author_id": "op_1",
                    "is_anonymous": False,
                    "parent_id": None,
                    "lineage_degraded": False,
                    "media_only_type": "NONE",
                    "upvotes": 50,
                    "published_offset_hours": 0.0,
                    "clean_text": "主帖先行合成测试",
                    "text_sha256": "c" * 64,
                }
            ],
        },
    )
    assert res.status_code == 200
    assert res.json()["fast_track_unit_ids"] == ["u_post_main"]
