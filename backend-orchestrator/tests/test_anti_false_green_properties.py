from __future__ import annotations

import asyncio
import hashlib
import math
import random

from fastapi.testclient import TestClient

from orchestrator.app import create_app
from orchestrator.contracts import (
    AnonymousOrchestrateRequest,
    CanonicalUnitModel,
    DensityTier,
    load_runtime_params,
)
from orchestrator.pipeline import OrchestrationPipeline
from orchestrator.reranker import rerank_comments


def _sha256(unit_id: str, author_id: str, clean_text: str) -> str:
    return hashlib.sha256(f"{unit_id}||{author_id}||{clean_text}".encode()).hexdigest()


def _make_unit(
    unit_id: str,
    *,
    kind: str,
    author_id: str,
    upvotes: int,
    offset_hours: float,
    clean_text: str,
) -> CanonicalUnitModel:
    return CanonicalUnitModel.model_validate(
        {
            "unit_id": unit_id,
            "unit_kind": kind,
            "author_id": author_id,
            "is_anonymous": False,
            "parent_id": None,
            "lineage_degraded": False,
            "media_only_type": "NONE",
            "upvotes": upvotes,
            "published_offset_hours": offset_hours,
            "clean_text": clean_text,
            "text_sha256": _sha256(unit_id, author_id, clean_text),
        }
    )


def test_fastapi_endpoints_streaming_formats_and_error_bounds() -> None:
    client = TestClient(create_app())

    health = client.get("/healthz")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    units = [
        _make_unit(
            "u_post",
            kind="POST_BODY",
            author_id="op_1",
            upvotes=50,
            offset_hours=0.0,
            clean_text="意式半自动咖啡机密封圈更换步骤与避坑注意事项记录。",
        ),
        _make_unit(
            "u_cmt_1",
            kind="COMMENT",
            author_id="auth_1",
            upvotes=20,
            offset_hours=1.0,
            clean_text="实测更换氟橡胶密封圈后不再渗水，日常萃取压力稳定。",
        ),
    ]
    base_payload: dict[str, object] = {
        "ephemeral_task_id": "tsk_app_cov_01",
        "region_code": "CN-Region",
        "post_id": "post_app_cov",
        "target_lang": "zh-CN",
        "passthrough_langs": ["zh-CN"],
        "per_post_override": "AUTO",
        "director_mode": "ROUNDTABLE",
        "density_tier": "STANDARD",
        "op_must_read": True,
        "pitfall_boost": True,
        "filter_low_info": True,
        "units": [u.model_dump(mode="json") for u in units],
    }

    preview = client.post("/internal/v2/plan-preview", json=base_payload)
    assert preview.status_code == 200
    assert preview.json()["fast_track_unit_ids"] == ["u_post"]

    sse_resp = client.post(
        "/internal/v2/streams/plan",
        headers={"Accept": "text/event-stream"},
        json=base_payload,
    )
    assert sse_resp.status_code == 200
    assert "event: verified_draft" in sse_resp.text

    ndjson_resp = client.post(
        "/internal/v2/streams/plan",
        headers={"Accept": "application/x-ndjson"},
        json=base_payload,
    )
    assert ndjson_resp.status_code == 200
    assert "session_meta" in ndjson_resp.text

    bad_tier_payload = {**base_payload, "target_lang": "pl-PL"}
    rejected = client.post("/internal/v2/streams/plan", json=bad_tier_payload)
    assert rejected.status_code == 422


def test_reranker_and_verbatim_integrity_across_randomized_multilingual_corpus() -> None:
    rng = random.Random(20261120)
    params = load_runtime_params()
    sample_phrases = [
        "实测使用半年后密封圈弹性良好，冲煮头零渗水。",
        "Caution: never disassemble the thermal fuse before checking gasket wear.",
        "注意：抽出圧が安定しない場合はガスケットの劣化を点検してください。",
        "踩坑提醒：清理粉碗时切勿使用强碱性溶解剂，会损伤铝合金氧化层。",
        "Replaced the grouphead silicone ring and pressure reached 9 bars.",
        "顶",
    ]
    tiers: tuple[DensityTier, ...] = ("BRIEF", "STANDARD", "DEEP")
    max_by_tier: dict[DensityTier, int] = {
        "BRIEF": params.selection.n_brief,
        "STANDARD": params.selection.n_max,
        "DEEP": params.selection.n_deep,
    }

    for trial in range(35):
        tier = tiers[trial % len(tiers)]
        comment_count = rng.randint(2, 14)
        comments = []
        for idx in range(comment_count):
            upvotes = rng.choice([0, -12, rng.randint(1, 5000)])
            text = rng.choice(sample_phrases) + f" (#sample-{idx})"
            comments.append(
                _make_unit(
                    f"u_rand_{trial}_{idx}",
                    kind="COMMENT",
                    author_id=f"auth_{rng.randint(1, 6)}",
                    upvotes=upvotes,
                    offset_hours=round(rng.uniform(0.0, 240.0), 2),
                    clean_text=text,
                )
            )
        rng.shuffle(comments)

        outcome = rerank_comments(
            comments=comments,
            post_author_id="op_rand",
            density_tier=tier,
            op_must_read=True,
            pitfall_boost=True,
            filter_low_info=True,
            reranker_params=params.reranker,
            selection_params=params.selection,
        )
        assert len(outcome.selected) <= max_by_tier[tier]
        for scored in outcome.selected:
            assert math.isfinite(scored.score)
            assert math.isfinite(scored.d_score)
            assert 0.0 <= scored.u_score <= 1.0

    # Verify 100% verbatim SHA-256 preservation for randomized SAME_LANG pipeline inputs
    pipeline = OrchestrationPipeline()
    for trial in range(10):
        zh_text = f"随机样本实测第{trial}组：不锈钢锅炉加热稳定，换新胶圈后压力达标。"
        post = _make_unit(
            f"u_sv_post_{trial}",
            kind="POST_BODY",
            author_id="op_sv",
            upvotes=200,
            offset_hours=0.0,
            clean_text=zh_text,
        )
        cmt = _make_unit(
            f"u_sv_cmt_{trial}",
            kind="COMMENT",
            author_id="cmt_sv",
            upvotes=40,
            offset_hours=1.5,
            clean_text=f"同语种原音核验样本{trial}：建议每三个月清洗冲煮头分水网。",
        )
        req = AnonymousOrchestrateRequest.model_validate(
            {
                "ephemeral_task_id": f"tsk_prop_sv_{trial:02d}",
                "region_code": "CN-Region",
                "post_id": f"post_sv_{trial}",
                "target_lang": "zh-CN",
                "passthrough_langs": ["zh-CN"],
                "per_post_override": "AUTO",
                "director_mode": "ROUNDTABLE",
                "density_tier": "STANDARD",
                "op_must_read": True,
                "pitfall_boost": True,
                "filter_low_info": True,
                "units": [post.model_dump(mode="json"), cmt.model_dump(mode="json")],
            }
        )
        plan = asyncio.run(pipeline.plan(req))
        expected_by_unit = {post.unit_id: post, cmt.unit_id: cmt}
        for ev in plan.events:
            if ev.utterance_kind == "SAME_LANG_VERBATIM":
                src = expected_by_unit[ev.unit_id]
                assert ev.synthesized_text == src.clean_text
                assert ev.text_sha256 == src.text_sha256
