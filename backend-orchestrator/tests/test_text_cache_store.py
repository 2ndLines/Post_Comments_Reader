from __future__ import annotations

import json
import time
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from orchestrator.app import create_app
from orchestrator.text_cache_store import (
    MS_PER_HOUR,
    PersistentTextCacheState,
    TranslationCacheRecord,
    apply_policy_update,
    build_post_associations,
)
from orchestrator.workbench_models import (
    LlmCostEstimate,
    LlmUsageMetrics,
    TranslateItemResult,
    TranslateTestResponse,
    UpdateTextCachePolicyRequest,
)


def _billing_cny() -> dict[str, object]:
    return {
        "currency": "CNY",
        "billing_mode": "PER_1M_TOKENS",
        "input_price_per_1m_tokens": 2.0,
        "cached_input_price_per_1m_tokens": 0.5,
        "output_price_per_1m_tokens": 6.0,
        "price_per_call": 0.0,
    }


def test_text_cache_policy_defaults_and_expiration_pruning() -> None:
    now_ms = int(time.time() * 1000)
    resp = TranslateTestResponse(
        results=(
            TranslateItemResult(
                unit_id="u1",
                source_text="Hello",
                translated_text="你好",
                sanity_passed=True,
                guard_reason=None,
            ),
        ),
        vendor_used="ds_test",
        latency_ms=10,
        usage=LlmUsageMetrics(input_tokens=10, output_tokens=5),
        cost=LlmCostEstimate(currency="CNY", amount=0.001),
    )
    old_rec = TranslationCacheRecord(
        cache_key="k_old",
        post_id="p1",
        source_lang="en-US",
        target_lang="zh-CN",
        created_at_ms=now_ms - 10 * MS_PER_HOUR,
        expires_at_ms=now_ms + 158 * MS_PER_HOUR,
        response=resp,
    )
    fresh_rec = TranslationCacheRecord(
        cache_key="k_fresh",
        post_id="p1",
        source_lang="en-US",
        target_lang="ja-JP",
        created_at_ms=now_ms - 1 * MS_PER_HOUR,
        expires_at_ms=now_ms + 167 * MS_PER_HOUR,
        response=resp,
    )
    state = PersistentTextCacheState(
        updated_at_ms=now_ms,
        translations={"k_old": old_rec, "k_fresh": fresh_rec},
    )
    assert state.translation_ttl_hours == 168
    assert state.script_ttl_hours == 168

    # Shrinking TTL to 5h immediately prunes the 10h-old entry while retaining the 1h-old one
    next_state, update_resp = apply_policy_update(
        state,
        UpdateTextCachePolicyRequest(translation_ttl_hours=5),
        now_ms=now_ms,
    )
    assert update_resp.pruned_translations == 1
    assert update_resp.policy.translation_ttl_hours == 5
    assert update_resp.policy.translation_entry_count == 1
    assert build_post_associations(next_state, "p1", "zh-CN", now_ms=now_ms).translation is None
    assert (
        build_post_associations(next_state, "p1", "ja-JP", now_ms=now_ms).translation is not None
    )


def test_translation_and_script_cache_persistence_and_target_lang_isolation(
    tmp_path: Path,
) -> None:
    llm_call_count = 0

    def mock_llm(request: httpx.Request) -> httpx.Response:
        nonlocal llm_call_count
        llm_call_count += 1
        body = json.loads(request.content.decode("utf-8"))
        sys_prompt = body["messages"][0]["content"]
        if "equivalent" in sys_prompt:
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps({"equivalent": True})}}]},
            )
        if "compliant" in sys_prompt:
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps({"compliant": True})}}]},
            )
        if "selections" in sys_prompt or "unit_id" in sys_prompt or "JSON" in sys_prompt:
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
                                                "unit_id": "u_post_1",
                                                "emotion": "EMPHATIC",
                                                "chapter_title": "Core",
                                                "host_transition_before": None,
                                            }
                                        ]
                                    }
                                )
                            }
                        }
                    ],
                    "usage": {"prompt_tokens": 50, "completion_tokens": 20},
                },
            )
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "静岡市的误报信息已澄清，当前无实害。"}}],
                "usage": {"prompt_tokens": 25, "completion_tokens": 12},
            },
        )

    data_dir = tmp_path / "orch-cache"
    client = TestClient(create_app(data_dir=data_dir, llm_transport=httpx.MockTransport(mock_llm)))
    vendor_res = client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "ds_cache_test",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek Cache Test",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-cache-test-001",
            "model_id": "deepseek-chat",
            "billing": _billing_cny(),
        },
    )
    assert vendor_res.status_code == 200

    policy_res = client.get("/internal/v2/cache/policy")
    assert policy_res.status_code == 200
    assert policy_res.json()["translation_ttl_hours"] == 168
    assert policy_res.json()["script_ttl_hours"] == 168

    # 1. First translation miss -> executes LLM
    trans_payload = {
        "post_id": "post_jp_01",
        "region_code": "CN-Region",
        "vendor_id": "ds_cache_test",
        "source_lang": "ja-JP",
        "target_lang": "zh-CN",
        "items": [{"unit_id": "u_post_1", "clean_text": "静岡市で誤情報が拡散した背景"}],
    }
    tr1 = client.post("/internal/v2/testing/translate", json=trans_payload)
    assert tr1.status_code == 200
    assert tr1.json()["cache_hit"] is False
    calls_after_first_translate = llm_call_count
    assert calls_after_first_translate > 0

    # 2. Second identical translation -> hits server cache (0 new LLM calls)
    tr2 = client.post("/internal/v2/testing/translate", json=trans_payload)
    assert tr2.status_code == 200
    assert tr2.json()["cache_hit"] is True
    assert tr2.json()["expires_at_ms"] is not None
    assert llm_call_count == calls_after_first_translate

    # 3. Create session & generate script for zh-CN with use_cache=True
    sess = client.post(
        "/internal/v2/director/sessions",
        json={
            "post_id": "post_jp_01",
            "detected_source_lang": "ja-JP",
            "initial_units": [
                {
                    "unit_id": "u_post_1",
                    "unit_kind": "POST_BODY",
                    "author_id": "op_jp",
                    "raw_text": "静岡市で誤情報が拡散した背景",
                }
            ],
        },
    )
    sid = sess.json()["session"]["session_id"]

    sc1 = client.post(
        f"/internal/v2/director/sessions/{sid}/generate-script",
        json={"region_code": "CN-Region", "target_lang": "zh-CN", "use_cache": True},
    )
    assert sc1.status_code == 200
    assert sc1.json()["cache_hit"] is False
    calls_after_script = llm_call_count

    sc2 = client.post(
        f"/internal/v2/director/sessions/{sid}/generate-script",
        json={"region_code": "CN-Region", "target_lang": "zh-CN", "use_cache": True},
    )
    assert sc2.status_code == 200
    assert sc2.json()["cache_hit"] is True
    assert llm_call_count == calls_after_script

    # 4. Restart app and verify persisted auto-association strictly distinguishes target_lang
    reboot_client = TestClient(
        create_app(data_dir=data_dir, llm_transport=httpx.MockTransport(mock_llm))
    )
    assoc_zh = reboot_client.get("/internal/v2/posts/post_jp_01/associations?target_lang=zh-CN")
    assert assoc_zh.status_code == 200
    assert assoc_zh.json()["translation"] is not None
    assert assoc_zh.json()["translation"]["cache_hit"] is True
    assert len(assoc_zh.json()["scripts"]) == 1
    assert assoc_zh.json()["scripts"][0]["effective_target_lang"] == "zh-CN"

    assoc_en = reboot_client.get("/internal/v2/posts/post_jp_01/associations?target_lang=en-US")
    assert assoc_en.status_code == 200
    assert assoc_en.json()["translation"] is None
    assert assoc_en.json()["scripts"] == []

    # 5. Update TTL policy via PUT endpoint
    upd = reboot_client.put(
        "/internal/v2/cache/policy",
        json={"translation_ttl_hours": 48, "script_ttl_hours": 72},
    )
    assert upd.status_code == 200
    assert upd.json()["policy"]["translation_ttl_hours"] == 48
    assert upd.json()["policy"]["script_ttl_hours"] == 72


def test_partial_translation_fallback_not_cached_and_voice_slot_consistency(
    tmp_path: Path,
) -> None:
    from orchestrator.director_engine import _VoiceSlotAssigner
    from orchestrator.runtime_store import OrchestratorRuntimeStore

    assigner = _VoiceSlotAssigner()
    first_slot_a = assigner.assign(
        utterance_kind="COMMENT_TRANSLATED",
        author_id="alice",
        is_op=False,
        is_anon=False,
        uid="u1",
    )
    bob_slot = assigner.assign(
        utterance_kind="COMMENT_TRANSLATED",
        author_id="bob",
        is_op=False,
        is_anon=False,
        uid="u2",
    )
    second_slot_a = assigner.assign(
        utterance_kind="COMMENT_TRANSLATED",
        author_id="alice",
        is_op=False,
        is_anon=False,
        uid="u3",
    )
    assert first_slot_a == second_slot_a
    assert bob_slot != first_slot_a

    # 1. Partial offline fallback during batch translation must NOT populate 7-day cache
    def partial_fail_llm(request: httpx.Request) -> httpx.Response:
        body_text = request.content.decode("utf-8", errors="replace")
        if "Evaluate pre-TTS regional compliance" in body_text:
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": '{"compliant": true}'}}],
                    "usage": {"prompt_tokens": 5, "completion_tokens": 3},
                },
            )
        if "Second sentence." in body_text:
            return httpx.Response(500, json={"error": "transient"})
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "测试译文"}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5},
            },
        )

    data_dir = tmp_path / "partial-cache"
    client = TestClient(
        create_app(data_dir=data_dir, llm_transport=httpx.MockTransport(partial_fail_llm))
    )
    client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "ds_partial",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek Partial",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-partial-001",
            "model_id": "deepseek-chat",
            "billing": _billing_cny(),
        },
    )
    vendors_mode = (data_dir / "llm_vendors.json").stat().st_mode & 0o777
    assert vendors_mode == 0o600
    assert isinstance(OrchestratorRuntimeStore(data_dir=data_dir).list_vendor_records(), list)

    partial_res = client.post(
        "/internal/v2/testing/translate",
        json={
            "post_id": "post_partial_01",
            "region_code": "CN-Region",
            "vendor_id": "ds_partial",
            "source_lang": "en-US",
            "target_lang": "zh-CN",
            "items": [
                {"unit_id": "u1", "clean_text": "First sentence."},
                {"unit_id": "u2", "clean_text": "Second sentence."},
            ],
        },
    )
    assert partial_res.status_code == 200
    assert partial_res.json()["vendor_used"] == "deterministic-offline"
    assert client.get("/internal/v2/cache/policy").json()["translation_entry_count"] == 0

    # 2. Inference params difference must bust cache key instead of colliding
    def ok_llm(request: httpx.Request) -> httpx.Response:
        _ = request
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "稳定译文"}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5},
            },
        )

    clean_client = TestClient(
        create_app(data_dir=tmp_path / "param-cache", llm_transport=httpx.MockTransport(ok_llm))
    )
    clean_client.post(
        "/internal/v2/vendors/llm",
        json={
            "id": "ds_param",
            "preset_vendor_key": "deepseek",
            "display_name": "DeepSeek Param",
            "region": "CN-Region",
            "protocol": "openai_compatible",
            "base_url": "https://api.deepseek.com",
            "api_key": "sk-param-001",
            "model_id": "deepseek-chat",
            "billing": _billing_cny(),
        },
    )
    r_low = clean_client.post(
        "/internal/v2/testing/translate",
        json={
            "post_id": "post_param_01",
            "region_code": "CN-Region",
            "vendor_id": "ds_param",
            "source_lang": "en-US",
            "target_lang": "zh-CN",
            "inference_params": {"temperature": 0.1},
            "items": [{"unit_id": "u1", "clean_text": "Param test sentence"}],
        },
    )
    r_high = clean_client.post(
        "/internal/v2/testing/translate",
        json={
            "post_id": "post_param_01",
            "region_code": "CN-Region",
            "vendor_id": "ds_param",
            "source_lang": "en-US",
            "target_lang": "zh-CN",
            "inference_params": {"temperature": 0.9},
            "items": [{"unit_id": "u1", "clean_text": "Param test sentence"}],
        },
    )
    assert r_low.status_code == 200 and r_low.json()["cache_hit"] is False
    assert r_high.status_code == 200 and r_high.json()["cache_hit"] is False
    assert clean_client.get("/internal/v2/cache/policy").json()["translation_entry_count"] == 2

