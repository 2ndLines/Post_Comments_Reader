from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient

from orchestrator.app import create_app
from orchestrator.cleaning import compute_unit_sha256


def _billing_cny() -> dict[str, Any]:
    return {
        "currency": "CNY",
        "billing_mode": "PER_1M_TOKENS",
        "input_price_per_1m_tokens": 2.0,
        "cached_input_price_per_1m_tokens": 0.5,
        "output_price_per_1m_tokens": 8.0,
        "price_per_call": 0.0,
    }


def test_testing_clean_html_ctrl_bidi_lineage_media_and_sha256(tmp_path: Path) -> None:
    client = TestClient(create_app(data_dir=tmp_path / "clean-data"))
    res = client.post(
        "/internal/v2/testing/clean",
        json={
            "tau_lineage": 0.85,
            "raw_items": [
                {
                    "unit_id": "u_post_01",
                    "unit_kind": "POST_BODY",
                    "author_id": "op_master",
                    "raw_text": (
                        "<script>alert(1)</script><p>实测<b>咖啡机</b>\u200b\u202e"
                        "&amp;密封圈&lt;break time='9s'/&gt;更换记录\x07</p>"
                    ),
                    "dom_confidence": 0.98,
                },
                {
                    "unit_id": "u_cmt_low_conf",
                    "unit_kind": "COMMENT",
                    "author_id": "reader_a",
                    "parent_id": "u_post_01",
                    "dom_confidence": 0.60,
                    "raw_text": "低置信度父级引用应自动降级为扁平评论。",
                },
                {
                    "unit_id": "u_cmt_img",
                    "unit_kind": "COMMENT",
                    "author_id": "reader_b",
                    "has_image": True,
                    "raw_text": "<img src='https://cdn.example/a.jpg'/>[图片]",
                },
            ],
        },
    )
    assert res.status_code == 200
    body = res.json()
    units = {u["unit_id"]: u for u in body["cleaned_units"]}
    reports = {r["unit_id"]: r for r in body["cleaning_report"]}

    u_main = units["u_post_01"]
    assert "<script>" not in u_main["clean_text"]
    assert "\u200b" not in u_main["clean_text"]
    assert "\u202e" not in u_main["clean_text"]
    assert "实测咖啡机&密封圈" in u_main["clean_text"]
    expected_sha = hashlib.sha256(
        f"u_post_01||op_master||{u_main['clean_text']}".encode()
    ).hexdigest()
    assert u_main["text_sha256"] == expected_sha
    assert reports["u_post_01"]["stripped_html_or_ctrl"] is True

    u_low = units["u_cmt_low_conf"]
    assert u_low["parent_id"] is None
    assert u_low["lineage_degraded"] is True
    assert reports["u_cmt_low_conf"]["lineage_degraded"] is True

    u_img = units["u_cmt_img"]
    assert u_img["clean_text"] == ""
    assert u_img["media_only_type"] == "IMAGE"
    assert u_img["text_sha256"] == compute_unit_sha256("u_cmt_img", "reader_b", "")


def test_testing_translate_cloud_sanity_region_isolation_and_offline(tmp_path: Path) -> None:
    def mock_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode("utf-8"))
        user_msg = payload["messages"][-1]["content"]
        if "equivalent" in payload["messages"][0]["content"]:
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps({"equivalent": True})}}]},
            )
        if "compliant" in payload["messages"][0]["content"]:
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps({"compliant": True})}}]},
            )
        if "Do NOT buy" in user_msg:
            # Deliberate polarity flip to verify Gate C catches it in testing/translate!
            flipped = "强烈推荐购买，完美好用。"
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": flipped}}],
                    "usage": {"prompt_tokens": 30, "completion_tokens": 10},
                },
            )
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "更换硅胶圈耐温 220 度表现稳定。"}}],
                "usage": {"prompt_tokens": 25, "completion_tokens": 12},
            },
        )

    client = TestClient(
        create_app(
            data_dir=tmp_path / "trans-data",
            llm_transport=httpx.MockTransport(mock_handler),
        )
    )

    # Offline fallback before any vendor is added
    off_res = client.post(
        "/internal/v2/testing/translate",
        json={
            "region_code": "CN-Region",
            "source_lang": "en-US",
            "target_lang": "zh-CN",
            "items": [{"unit_id": "t1", "clean_text": "Replacing gasket fixed leaks."}],
        },
    )
    assert off_res.status_code == 200
    assert off_res.json()["vendor_used"] == "deterministic-offline"

    # Add CN vendor
    client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "ds_cn_trans",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek CN",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-cn-trans-key",
            "model_id": "deepseek-flash",
            "billing": _billing_cny(),
        },
    )

    # Cross-region call specifying CN vendor from Global-Region -> 403
    cross_res = client.post(
        "/internal/v2/testing/translate",
        json={
            "region_code": "Global-Region",
            "vendor_id": "ds_cn_trans",
            "source_lang": "en-US",
            "target_lang": "zh-CN",
            "items": [{"unit_id": "t1", "clean_text": "Hello world."}],
        },
    )
    assert cross_res.status_code == 403
    assert "REGION_ISOLATION_MISMATCH" in cross_res.text

    # Same-region cloud call with Gate C detection
    cloud_res = client.post(
        "/internal/v2/testing/translate",
        json={
            "region_code": "CN-Region",
            "vendor_id": "ds_cn_trans",
            "source_lang": "en-US",
            "target_lang": "zh-CN",
            "items": [
                {"unit_id": "t_ok", "clean_text": "Silicone ring rated 220 degrees works fine."},
                {"unit_id": "t_flip", "clean_text": "Do NOT buy this kettle, it leaks."},
            ],
        },
    )
    assert cloud_res.status_code == 200
    c_body = cloud_res.json()
    assert c_body["vendor_used"] == "ds_cn_trans"
    assert c_body["usage"]["input_tokens"] == 55
    assert c_body["cost"]["amount"] > 0
    by_uid = {r["unit_id"]: r for r in c_body["results"]}
    assert by_uid["t_ok"]["sanity_passed"] is True
    assert by_uid["t_flip"]["sanity_passed"] is False
    assert by_uid["t_flip"]["guard_reason"] == "TRANSLATION_POLARITY_OR_SPAM_RISK"


def test_multi_batch_session_over_200_comments_verbatim_lock_and_cloud_streams_plan(
    tmp_path: Path,
) -> None:
    data_dir = tmp_path / "session-data"
    client = TestClient(create_app(data_dir=data_dir))

    # Create session with main post + pure image + first 90 comments
    initial_items: list[dict[str, Any]] = [
        {
            "unit_id": "u_post_main",
            "unit_kind": "POST_BODY",
            "author_id": "op_author",
            "raw_text": "主帖复盘：家用半自动咖啡机连续五年除垢与密封圈实测经验分享。",
            "upvotes": 180,
        },
        {
            "unit_id": "u_img_01",
            "unit_kind": "COMMENT",
            "author_id": "img_reader",
            "has_image": True,
            "raw_text": "[图片]",
            "upvotes": 30,
        },
    ]
    for i in range(1, 91):
        initial_items.append(
            {
                "unit_id": f"u_c_{i:03d}",
                "unit_kind": "COMMENT",
                "author_id": "op_author" if i == 1 else f"reader_{i % 7}",
                "raw_text": (
                    f"第 {i} 条实测避坑反馈：食品级硅胶圈在高温蒸汽下"
                    f"哈哈哈哈寿命提升显著，编号 {i}。"
                ),
                "upvotes": 200 - (i % 40),
                "published_offset_hours": float(i % 24),
            }
        )

    s_res = client.post(
        "/internal/v2/director/sessions",
        json={
            "post_id": "post_big_250",
            "source_domain": "bbs.example.com",
            "initial_units": initial_items,
        },
    )
    assert s_res.status_code == 200
    sid = s_res.json()["session"]["session_id"]
    assert s_res.json()["session"]["total_units"] == 92

    # Batch 2: append 90 more comments + 2 duplicate unit_ids
    batch2 = [
        {
            "unit_id": f"u_c_{i:03d}",
            "unit_kind": "COMMENT",
            "author_id": f"reader_{i % 9}",
            "raw_text": f"第二批深度技术补充观点 {i}：建议每季度检查冲煮头分水网螺丝扭矩。",
            "upvotes": 95,
        }
        for i in range(89, 181)
    ]
    b2_res = client.post(
        f"/internal/v2/director/sessions/{sid}/batches",
        json={"raw_items": batch2, "tau_lineage": 0.85},
    )
    assert b2_res.status_code == 200
    assert b2_res.json()["deduplicated_count"] == 2
    assert b2_res.json()["total_units"] == 182

    # Batch 3: append 75 more comments -> total > 250 units!
    batch3 = [
        {
            "unit_id": f"u_c_{i:03d}",
            "unit_kind": "COMMENT",
            "author_id": f"reader_{i % 11}",
            "raw_text": f"第三批长期跟踪警告 {i}：切忌使用强酸除垢剂以免腐蚀黄铜锅炉部件。",
            "upvotes": 120,
        }
        for i in range(181, 256)
    ]
    b3_res = client.post(
        f"/internal/v2/director/sessions/{sid}/batches",
        json={"raw_items": batch3},
    )
    assert b3_res.status_code == 200
    assert b3_res.json()["total_units"] == 257
    assert b3_res.json()["session"]["batch_count"] == 3

    # Reboot app to verify batch_sessions.json persistence
    reboot_client = TestClient(create_app(data_dir=data_dir))
    fetched = reboot_client.get(f"/internal/v2/director/sessions/{sid}")
    assert fetched.status_code == 200
    session_obj = fetched.json()["session"]
    assert session_obj["total_units"] == 257
    orig_units_by_id = {u["unit_id"]: u for u in session_obj["units"]}

    # Offline generate-script (no cloud vendor configured -> explicit fallback_to_offline: True)
    gen_off = reboot_client.post(
        f"/internal/v2/director/sessions/{sid}/generate-script",
        json={
            "region_code": "CN-Region",
            "target_lang": "zh-CN",
            "passthrough_langs": ["zh-CN"],
            "director_prefs": {
                "mode": "ROUNDTABLE",
                "density_tier": "DEEP",
                "op_must_read": True,
                "pitfall_boost": True,
                "filter_low_info": True,
            },
        },
    )
    assert gen_off.status_code == 200
    script_off = gen_off.json()
    assert script_off["fallback_to_offline"] is True
    assert script_off["fallback_reason"] == "NO_ACTIVE_CLOUD_VENDOR_FOR_REGION"
    lines = script_off["lines"]
    assert len(lines) >= 10

    # Verify 100% SAME_LANG_VERBATIM zero tampering & exact text_sha256 match
    verbatim_lines = [ln for ln in lines if ln["utterance_kind"] == "SAME_LANG_VERBATIM"]
    assert len(verbatim_lines) >= 8
    for ln in verbatim_lines:
        orig_u = orig_units_by_id[ln["unit_id"]]
        assert ln["editable_text"] is False
        assert ln["display_text"] == orig_u["clean_text"]
        assert ln["source_clean_text"] == orig_u["clean_text"]
        assert ln["text_sha256"] == orig_u["text_sha256"]
        recomputed_sha = compute_unit_sha256(
            ln["unit_id"], ln["author_id"], ln["display_text"]
        )
        assert recomputed_sha == ln["text_sha256"]

    host_lines = [ln for ln in lines if ln["utterance_kind"] == "HOST_TRANSITION"]
    assert len(host_lines) >= 1
    assert all(ln["editable_text"] is True for ln in host_lines)

    # Verify cloud generate-script + /internal/v2/streams/plan use active vendor & prompts
    observed_sys_prompts: list[str] = []

    def cloud_selector_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        sys_text = body["messages"][0]["content"]
        observed_sys_prompts.append(sys_text)
        if "compliant" in sys_text:
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps({"compliant": True})}}]},
            )
        bridge_txt = "来看下一条社区讨论的具体视角。"
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "selections": [
                                        {
                                            "unit_id": "u_c_001",
                                            "emotion": "EMPHATIC",
                                            "chapter_title": "实测反馈",
                                            "host_transition_before": bridge_txt,
                                        },
                                        {
                                            "unit_id": "u_img_01",
                                            "emotion": "NEUTRAL",
                                            "chapter_title": "实测反馈",
                                            "host_transition_before": None,
                                        },
                                    ]
                                }
                            )
                        }
                    }
                ],
                "usage": {"prompt_tokens": 420, "completion_tokens": 85},
            },
        )

    cloud_client = TestClient(
        create_app(data_dir=data_dir, llm_transport=httpx.MockTransport(cloud_selector_handler))
    )
    cloud_client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "ds_cn_active",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek CN Active",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-cn-active-1111",
            "model_id": "deepseek-flash",
            "billing": _billing_cny(),
        },
    )
    cloud_client.post(
        "/internal/v2/prompts",
        json={
            "target": "director",
            "action": "create",
            "version_id": "v_dir_custom_marker",
            "label": "Custom Marker V2",
            "system_prompt_body": "【自定义标记编导策略_MARKER_77】重点提炼实测避坑结论。",
            "activate": True,
        },
    )

    gen_cloud = cloud_client.post(
        f"/internal/v2/director/sessions/{sid}/generate-script",
        json={"region_code": "CN-Region", "target_lang": "zh-CN", "passthrough_langs": ["zh-CN"]},
    )
    assert gen_cloud.status_code == 200
    sc_cloud = gen_cloud.json()
    assert sc_cloud["fallback_to_offline"] is False
    assert sc_cloud["fallback_reason"] is None
    assert sc_cloud["llm_vendor_used"] == "ds_cn_active"
    assert sc_cloud["prompt_version_id"] == "v_dir_custom_marker"
    assert any(ln["utterance_kind"] == "MEDIA_NOTICE" for ln in sc_cloud["lines"])
    assert any("MARKER_77" in sp for sp in observed_sys_prompts)

    # Verify /internal/v2/streams/plan also uses active vendor + active director prompt
    observed_sys_prompts.clear()
    plan_res = cloud_client.post(
        "/internal/v2/streams/plan",
        json={
            "ephemeral_task_id": "tsk_wired_plan_01",
            "region_code": "CN-Region",
            "post_id": "p_wired",
            "target_lang": "zh-CN",
            "passthrough_langs": ["zh-CN"],
            "units": [
                orig_units_by_id["u_post_main"],
                orig_units_by_id["u_c_001"],
            ],
        },
    )
    assert plan_res.status_code == 200
    assert plan_res.json()["status"] == "COMPLETED"
    assert any("MARKER_77" in sp for sp in observed_sys_prompts)


def test_prompts_versioning_rollback_benchmarks_and_evolve_prompt_422_guard(
    tmp_path: Path,
) -> None:
    def evolve_llm_handler(_req: httpx.Request) -> httpx.Response:
        reply_obj = {
            "analysis_summary": "云端对比归因：人工精简了冗余评论并强化了反转过渡词。",
            "detected_deltas": ["剔除了冗余单元 u_cmt_2", "优化了主持人串场词"],
            "candidate_system_prompt": "新版进化编导提示词：优先保留高信息密度避坑实测并压缩套话。",
            "recommended_inference_params": {
                "temperature": 0.12,
                "top_p": 0.88,
                "max_tokens": 2048,
                "thinking_mode": "disabled",
                "thinking_budget_tokens": 0,
                "seed": None,
            },
        }
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": json.dumps(reply_obj, ensure_ascii=False)}}],
                "usage": {"prompt_tokens": 310, "completion_tokens": 95},
            },
        )

    data_dir = tmp_path / "prompts-data"
    client = TestClient(
        create_app(data_dir=data_dir, llm_transport=httpx.MockTransport(evolve_llm_handler))
    )

    init_prompts = client.get("/internal/v2/prompts").json()
    seed_id = init_prompts["director"]["active_version_id"]
    assert seed_id == "v_director_seed_01"
    assert "untrusted_data" in init_prompts["director"]["protocol_suffix_readonly"]
    assert len(init_prompts["translator"]["versions"]) == 1

    # Rollback when only 1 version exists -> 422
    assert (
        client.post(
            "/internal/v2/prompts",
            json={"target": "director", "action": "rollback"},
        ).status_code
        == 422
    )

    # Create v2 (activated) and v3 (activated), then rollback -> v2, then activate seed
    r_v2 = client.post(
        "/internal/v2/prompts",
        json={
            "target": "director",
            "action": "create",
            "version_id": "v_dir_02",
            "label": "v2.0 精简版",
            "system_prompt_body": "v2 编导提示词正文",
            "activate": True,
        },
    )
    assert r_v2.status_code == 200
    assert r_v2.json()["director"]["active_version_id"] == "v_dir_02"

    r_v3 = client.post(
        "/internal/v2/prompts",
        json={
            "target": "director",
            "action": "create",
            "version_id": "v_dir_03",
            "label": "v3.0 实验版",
            "system_prompt_body": "v3 编导提示词正文",
            "activate": True,
        },
    )
    assert r_v3.json()["director"]["active_version_id"] == "v_dir_03"

    rolled = client.post(
        "/internal/v2/prompts",
        json={"target": "director", "action": "rollback"},
    )
    assert rolled.status_code == 200
    assert rolled.json()["director"]["active_version_id"] == "v_dir_02"

    activated = client.post(
        "/internal/v2/prompts",
        json={"target": "director", "action": "activate", "version_id": seed_id},
    )
    assert activated.json()["director"]["active_version_id"] == seed_id

    # Construct original script lines for evolve-prompt & benchmark
    u1_text = "主帖原文：连续三年实测净水器滤芯衰减曲线。"
    u1_sha = compute_unit_sha256("u_post_1", "op_1", u1_text)
    c1_text = "第一条评论原文：RO膜在硬水地区建议十八个月更换。"
    c1_sha = compute_unit_sha256("u_cmt_1", "reader_1", c1_text)
    c2_text = "第二条评论原文：前置PP棉每季度换一次足够。"
    c2_sha = compute_unit_sha256("u_cmt_2", "reader_2", c2_text)

    original_lines = [
        {
            "line_seq": 1,
            "utterance_id": "utt_01",
            "chapter_id": "ch_01",
            "chapter_title": "主帖背景",
            "utterance_kind": "HOST_TRANSITION",
            "unit_id": "",
            "author_id": "host_primary",
            "is_op": False,
            "voice_slot": "HOST_PRIMARY",
            "emotion": "NEUTRAL",
            "pause_before_ms": 350,
            "display_text": "接下来一起收听这篇帖子的核心内容。",
            "source_clean_text": "",
            "text_sha256": "",
            "editable_text": True,
        },
        {
            "line_seq": 2,
            "utterance_id": "utt_02",
            "chapter_id": "ch_01",
            "chapter_title": "主帖背景",
            "utterance_kind": "SAME_LANG_VERBATIM",
            "unit_id": "u_post_1",
            "author_id": "op_1",
            "is_op": True,
            "voice_slot": "OP_DEDICATED",
            "emotion": "NEUTRAL",
            "pause_before_ms": 550,
            "display_text": u1_text,
            "source_clean_text": u1_text,
            "text_sha256": u1_sha,
            "editable_text": False,
        },
        {
            "line_seq": 3,
            "utterance_id": "utt_03",
            "chapter_id": "ch_02",
            "chapter_title": "滤芯讨论",
            "utterance_kind": "SAME_LANG_VERBATIM",
            "unit_id": "u_cmt_1",
            "author_id": "reader_1",
            "is_op": False,
            "voice_slot": "NETIZEN_SLOT_0",
            "emotion": "NEUTRAL",
            "pause_before_ms": 200,
            "display_text": c1_text,
            "source_clean_text": c1_text,
            "text_sha256": c1_sha,
            "editable_text": False,
        },
        {
            "line_seq": 4,
            "utterance_id": "utt_04",
            "chapter_id": "ch_02",
            "chapter_title": "滤芯讨论",
            "utterance_kind": "SAME_LANG_VERBATIM",
            "unit_id": "u_cmt_2",
            "author_id": "reader_2",
            "is_op": False,
            "voice_slot": "NETIZEN_SLOT_1",
            "emotion": "NEUTRAL",
            "pause_before_ms": 200,
            "display_text": c2_text,
            "source_clean_text": c2_text,
            "text_sha256": c2_sha,
            "editable_text": False,
        },
    ]

    # Save benchmark case & verify persistence across restart
    bench_res = client.post(
        "/internal/v2/prompts/benchmarks",
        json={
            "case_id": "bench_water_01",
            "title": "净水器滤芯实测标杆",
            "post_id": "post_water_01",
            "units": [
                {
                    "unit_id": "u_post_1",
                    "unit_kind": "POST_BODY",
                    "author_id": "op_1",
                    "clean_text": u1_text,
                }
            ],
            "reference_script": original_lines,
            "human_score": 5,
            "notes": "节奏紧凑无冗余",
        },
    )
    assert bench_res.status_code == 200
    assert bench_res.json()["total_benchmarks"] == 1

    # Tampering SAME_LANG_VERBATIM text MUST return 422 VERBATIM_TEXT_IMMUTABLE!
    tampered_lines = [dict(x) for x in original_lines]
    tampered_lines[2] = {**tampered_lines[2], "display_text": "被人工偷偷改写的同语种评论正文！"}
    tamper_res = client.post(
        "/internal/v2/director/evolve-prompt",
        json={
            "region_code": "CN-Region",
            "current_system_prompt": "当前编导提示词",
            "original_lines": original_lines,
            "revised_lines": tampered_lines,
            "human_score": 2,
            "critique_notes": "测试篡改拦截",
        },
    )
    assert tamper_res.status_code == 422
    assert "VERBATIM_TEXT_IMMUTABLE" in tamper_res.text

    # Valid revision: edit host transition, drop u_cmt_2, change emotion & pause & chapter_title
    valid_revised = [
        {**original_lines[0], "display_text": "今天重点关注硬水地区净水器滤芯更换实测。"},
        original_lines[1],
        {
            **original_lines[2],
            "chapter_title": "硬水地区避坑建议",
            "emotion": "EMPHATIC",
            "pause_before_ms": 350,
        },
    ]

    # 1) Offline evolve-prompt (before cloud vendor added)
    evo_off = client.post(
        "/internal/v2/director/evolve-prompt",
        json={
            "region_code": "CN-Region",
            "current_system_prompt": "初始编导提示词正文",
            "original_lines": original_lines,
            "revised_lines": valid_revised,
            "human_score": 3,
            "critique_notes": "删去常规PP棉常识评论，突出硬水地区RO膜寿命避坑",
        },
    )
    assert evo_off.status_code == 200
    off_data = evo_off.json()
    assert off_data["vendor_used"] == "deterministic-offline"
    assert len(off_data["detected_deltas"]) >= 3
    assert "u_cmt_2" in " ".join(off_data["detected_deltas"])
    assert "【对比进化修订约束】" in off_data["candidate_system_prompt"]
    assert off_data["recommended_inference_params"]["temperature"] == 0.15

    # 2) Cloud evolve-prompt after adding CN vendor + verify restart preserves prompts & benchmarks
    client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "ds_evolve_cn",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek Evolve",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-evolve-cn-8888",
            "model_id": "deepseek-flash",
            "billing": _billing_cny(),
        },
    )
    evo_cloud = client.post(
        "/internal/v2/director/evolve-prompt",
        json={
            "region_code": "CN-Region",
            "vendor_id": "ds_evolve_cn",
            "current_system_prompt": "初始编导提示词正文",
            "original_lines": original_lines,
            "revised_lines": valid_revised,
            "human_score": 4,
            "critique_notes": "进一步收敛串场词长度",
        },
    )
    assert evo_cloud.status_code == 200
    c_data = evo_cloud.json()
    assert c_data["vendor_used"] == "ds_evolve_cn"
    assert "新版进化编导提示词" in c_data["candidate_system_prompt"]
    assert c_data["cost"]["amount"] > 0

    # Restart app and verify prompts_store.json persisted versions + benchmarks
    reboot_client = TestClient(create_app(data_dir=data_dir))
    reloaded = reboot_client.get("/internal/v2/prompts").json()
    assert len(reloaded["director"]["versions"]) == 3
    assert len(reloaded["benchmark_cases"]) == 1
    assert reloaded["benchmark_cases"][0]["case_id"] == "bench_water_01"


def test_cross_lang_script_cloud_failure_explicit_fallback_and_cn_main_block(
    tmp_path: Path,
) -> None:
    def failing_503_handler(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": {"message": "Overloaded"}})

    client = TestClient(
        create_app(
            data_dir=tmp_path / "fallback-data",
            llm_transport=httpx.MockTransport(failing_503_handler),
        )
    )
    client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "gl_fail_vendor",
            "preset_vendor_key": "openai",
            "display_name": "OpenAI Failing",
            "region": "Global-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.openai.com/v1",
            "api_key": "sk-gl-fail-9999",
            "model_id": "gpt-4o-mini",
            "billing": {
                "currency": "USD",
                "billing_mode": "PER_1M_TOKENS",
                "input_price_per_1m_tokens": 0.15,
                "output_price_per_1m_tokens": 0.60,
            },
        },
    )

    s_en = client.post(
        "/internal/v2/director/sessions",
        json={
            "post_id": "post_en_cross",
            "source_domain": "reddit.com",
            "initial_units": [
                {
                    "unit_id": "u_en_main",
                    "unit_kind": "POST_BODY",
                    "author_id": "op_en",
                    "raw_text": "Seven years of espresso gasket maintenance fixed leaks.",
                },
                {
                    "unit_id": "u_en_c1",
                    "unit_kind": "COMMENT",
                    "author_id": "reader_en_1",
                    "raw_text": "Replacing the silicone ring fixed the pressure leak.",
                },
            ],
        },
    ).json()["session"]["session_id"]

    listed = client.get("/internal/v2/director/sessions").json()["sessions"]
    assert any(item["session_id"] == s_en for item in listed)

    gen_fb = client.post(
        f"/internal/v2/director/sessions/{s_en}/generate-script",
        json={"region_code": "Global-Region", "target_lang": "zh-CN"},
    )
    assert gen_fb.status_code == 200
    fb_body = gen_fb.json()
    assert fb_body["need_translation"] is True
    assert fb_body["fallback_to_offline"] is True
    assert "HTTP_503_UPSTREAM_BUSY" in (fb_body["fallback_reason"] or "")
    trans_lines = [
        ln for ln in fb_body["lines"] if ln["utterance_kind"] == "CROSS_LANG_TRANSLATED"
    ]
    assert len(trans_lines) >= 2
    assert all(ln["editable_text"] is True for ln in trans_lines)

    # CN-Region main post violation -> 403 MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED
    s_cn_bad = client.post(
        "/internal/v2/director/sessions",
        json={
            "post_id": "post_cn_blocked",
            "source_domain": "forum.example.cn",
            "initial_units": [
                {
                    "unit_id": "u_bad_main",
                    "unit_kind": "POST_BODY",
                    "author_id": "op_bad",
                    "raw_text": "煽动颠覆国家政权的违法主帖内容。",
                }
            ],
        },
    ).json()["session"]["session_id"]

    blocked = client.post(
        f"/internal/v2/director/sessions/{s_cn_bad}/generate-script",
        json={"region_code": "CN-Region", "target_lang": "zh-CN", "passthrough_langs": ["zh-CN"]},
    )
    assert blocked.status_code == 403
    assert "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED" in blocked.text
