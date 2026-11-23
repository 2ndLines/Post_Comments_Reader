from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Callable

import httpx

from orchestrator.cloud_adapters import (
    LlmVendorConfig,
    MultiVendorLlmRouter,
    _parse_gemini_usage,
    mask_secret_preview,
    redact_llm_vendor,
)
from orchestrator.contracts import AnonymousOrchestrateRequest, CanonicalUnitModel
from orchestrator.pipeline import OrchestrationPipeline


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _unit(unit_id: str, kind: str, text: str) -> CanonicalUnitModel:
    return CanonicalUnitModel.model_validate(
        {
            "unit_id": unit_id,
            "unit_kind": kind,
            "author_id": "auth_op" if kind == "POST_BODY" else f"auth_{unit_id}",
            "is_anonymous": False,
            "parent_id": None,
            "lineage_degraded": False,
            "media_only_type": "NONE",
            "upvotes": 25,
            "published_offset_hours": 1.0,
            "clean_text": text,
            "text_sha256": _sha256(text),
        }
    )


def _sample_vendors() -> list[LlmVendorConfig]:
    return [
        LlmVendorConfig(
            id="deepseek-cn",
            display_name="DeepSeek V3 CN",
            vendor_family="deepseek",
            region="CN-Region",
            protocol="openai_compatible",
            base_url="https://api.deepseek.com/v1",
            api_key="sk-ds-cn-1111",
            model_id="deepseek-chat",
            enabled=True,
            priority=1,
        ),
        LlmVendorConfig(
            id="qwen-cn",
            display_name="Qwen Max CN",
            vendor_family="qwen",
            region="CN-Region",
            protocol="openai_compatible",
            base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
            api_key="sk-qwen-cn-2222",
            model_id="qwen-max",
            enabled=True,
            priority=2,
        ),
        LlmVendorConfig(
            id="openai-global",
            display_name="OpenAI GPT-4o Mini",
            vendor_family="openai",
            region="Global-Region",
            protocol="openai_compatible",
            base_url="https://api.openai.com/v1",
            api_key="sk-openai-gl-3333",
            model_id="gpt-4o-mini",
            enabled=True,
            priority=1,
        ),
        LlmVendorConfig(
            id="gemini-global",
            display_name="Google Gemini 4 Hydrogen",
            vendor_family="gemini",
            region="Global-Region",
            protocol="gemini_native",
            base_url="https://generativelanguage.googleapis.com",
            api_key="AIza-gemini-gl-4444",
            model_id="gemini-4-hydrogen",
            enabled=True,
            priority=2,
        ),
        LlmVendorConfig(
            id="claude-global",
            display_name="Anthropic Claude Haiku",
            vendor_family="anthropic",
            region="Global-Region",
            protocol="anthropic_native",
            base_url="https://api.anthropic.com",
            api_key="sk-ant-gl-5555",
            model_id="claude-3-5-haiku-latest",
            enabled=True,
            priority=3,
        ),
    ]


def test_strict_region_isolation_and_heterogeneous_verifier_routing() -> None:
    cn_keyless = [
        v.model_copy(update={"api_key": ""}) if v.region == "CN-Region" else v
        for v in _sample_vendors()
    ]
    router_isolated = MultiVendorLlmRouter(cn_keyless)
    cn_plan = router_isolated.resolve_role_plan("CN-Region")
    assert all(not r.is_cloud and r.vendor_id == "deterministic-offline" for r in cn_plan.roles)
    assert cn_plan.heterogeneous_verifier_active is False

    router_full = MultiVendorLlmRouter(_sample_vendors())
    cn_full_plan = router_full.resolve_role_plan("CN-Region")
    by_role = {r.role: r for r in cn_full_plan.roles}
    assert by_role["translator"].vendor_id == "deepseek-cn"
    assert by_role["verifier"].vendor_id == "qwen-cn"
    assert by_role["verifier"].route_reason == "heterogeneous_cross_check_same_region"
    assert cn_full_plan.heterogeneous_verifier_active is True

    redacted = redact_llm_vendor(_sample_vendors()[0])
    assert redacted.has_api_key is True
    assert redacted.masked_key_preview == "***1111"
    assert "sk-ds-cn-1111" not in redacted.model_dump_json()
    assert mask_secret_preview("   ") == ""


def test_all_three_llm_protocols_and_orchestration_pipeline_integration() -> None:
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        calls.append((request.method, url))
        if "api.openai.com" in url:
            body_text = request.content.decode("utf-8")
            if "Translate verbatim" in body_text:
                text = (
                    "咖啡机更换密封圈后已完全修好。"
                    if "Espresso" in body_text
                    else "更换密封圈后日常使用表现稳定。"
                )
                return httpx.Response(200, json={"choices": [{"message": {"content": text}}]})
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
                                                "unit_id": "c_1",
                                                "emotion": "EMPHATIC",
                                                "chapter_title": "实测结论",
                                                "host_transition_before": None,
                                            }
                                        ]
                                    }
                                )
                            }
                        }
                    ]
                },
            )

        if "generativelanguage.googleapis.com" in url:
            assert url == "https://generativelanguage.googleapis.com/v1/interactions"
            assert request.headers.get("api-revision") == "2026-05-20"
            req_payload = json.loads(request.content.decode("utf-8"))
            assert req_payload["model"] == "gemini-4-hydrogen"
            assert req_payload["store"] is False
            assert "temperature" not in req_payload
            assert req_payload["response_format"] == {
                "type": "text",
                "mime_type": "application/json",
            }
            return httpx.Response(
                200,
                json={
                    "id": "v1_test_interaction",
                    "status": "completed",
                    "steps": [
                        {
                            "type": "model_output",
                            "content": [
                                {
                                    "type": "text",
                                    "text": json.dumps({"equivalent": True}),
                                }
                            ],
                        }
                    ],
                },
            )

        if "api.anthropic.com" in url:
            return httpx.Response(
                200,
                json={"content": [{"type": "text", "text": json.dumps({"compliant": True})}]},
            )

        return httpx.Response(404, json={"error": "unexpected_url"})

    vendors = [
        LlmVendorConfig(
            id="openai-global",
            display_name="OpenAI",
            vendor_family="openai",
            region="Global-Region",
            protocol="openai_compatible",
            base_url="https://api.openai.com/v1",
            api_key="sk-oa-gl-1111",
            model_id="gpt-4o-mini",
            priority=1,
            supported_roles=("selector", "translator"),
        ),
        LlmVendorConfig(
            id="gemini-global",
            display_name="Gemini",
            vendor_family="gemini",
            region="Global-Region",
            protocol="gemini_native",
            base_url="https://generativelanguage.googleapis.com",
            api_key="AIza-gem-gl-2222",
            model_id="gemini-4-hydrogen",
            priority=2,
            supported_roles=("verifier",),
        ),
        LlmVendorConfig(
            id="claude-global",
            display_name="Claude",
            vendor_family="anthropic",
            region="Global-Region",
            protocol="anthropic_native",
            base_url="https://api.anthropic.com",
            api_key="sk-ant-gl-3333",
            model_id="claude-3-5-haiku-latest",
            priority=3,
            supported_roles=("moderator",),
        ),
    ]

    transport = httpx.MockTransport(handler)
    router = MultiVendorLlmRouter(vendors, transport=transport)
    scoped = router.for_region("Global-Region")
    pipeline = OrchestrationPipeline(
        cluster_selector=scoped,
        translator=scoped,
        semantic_verifier=scoped,
        regional_moderator=scoped,
    )

    request = AnonymousOrchestrateRequest.model_validate(
        {
            "ephemeral_task_id": "tsk_cloud_llm_01",
            "region_code": "Global-Region",
            "post_id": "post_cloud_llm_01",
            "director_mode": "SOLO_RADIO",
            "density_tier": "STANDARD",
            "op_must_read": False,
            "pitfall_boost": True,
            "filter_low_info": True,
            "target_lang": "zh-CN",
            "per_post_override": "AUTO",
            "units": [
                _unit("post_op", "POST_BODY", "Espresso machine gasket fixed after leak."),
                _unit(
                    "c_1",
                    "COMMENT",
                    "Replacing the gasket stopped the leak completely in daily use.",
                ),
            ],
        }
    )

    plan = asyncio.run(pipeline.plan(request))
    assert plan.status == "COMPLETED"
    assert len(plan.events) >= 2
    assert any("api.openai.com" in u for _, u in calls)
    assert any("generativelanguage.googleapis.com" in u for _, u in calls)
    assert any("api.anthropic.com" in u for _, u in calls)


def test_network_error_falls_back_cleanly_to_deterministic_adapters() -> None:
    def failing_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": "service unavailable"})

    router = MultiVendorLlmRouter(_sample_vendors(), transport=httpx.MockTransport(failing_handler))
    scoped = router.for_region("CN-Region")
    translated = asyncio.run(
        scoped.translate_unit_text(
            "tsk_fallback_1",
            "Replacing the gasket fixed the leak.",
            "en-US",
            "zh-CN",
        )
    )
    assert "[译]" in translated
    assert "更换" in translated


def test_probe_vendor_chinese_diagnostics_and_secret_scrubbing() -> None:
    empty_gem = _sample_vendors()[3].model_copy(update={"api_key": ""})
    missing_res = asyncio.run(MultiVendorLlmRouter([empty_gem]).probe_vendor("gemini-global"))
    assert missing_res["ok"] is False
    assert missing_res["error"] == "missing_api_key"
    assert "API Key" in missing_res["error_detail"]

    timeout_req = httpx.Request("POST", "https://generativelanguage.googleapis.com/v1/interactions")

    def make_router(
        handler_fn: Callable[[httpx.Request], httpx.Response],
    ) -> MultiVendorLlmRouter:
        return MultiVendorLlmRouter(
            [_sample_vendors()[3]],
            transport=httpx.MockTransport(handler_fn),
        )

    def raise_read_timeout(_: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=timeout_req)

    rt_res = asyncio.run(make_router(raise_read_timeout).probe_vendor("gemini-global"))
    assert rt_res["error"] == "ReadTimeout"
    assert "gemini-3.5-flash-lite" in rt_res["error_detail"]

    cases: list[tuple[int, dict[str, object], str, str]] = [
        (
            400,
            {
                "error": {
                    "code": 400,
                    "status": "INVALID_ARGUMENT",
                    "message": "API_KEY_INVALID for AIzaFakeSecret123456",
                }
            },
            "HTTP_400_API_KEY_INVALID",
            "无效",
        ),
        (
            400,
            {
                "error": {
                    "code": 400,
                    "status": "FAILED_PRECONDITION",
                    "message": "User location is not supported for the API use.",
                }
            },
            "HTTP_400_REGION_UNSUPPORTED",
            "代理",
        ),
        (
            402,
            {"error": {"message": "Insufficient Balance"}},
            "HTTP_402_INSUFFICIENT_BALANCE",
            "余额不足",
        ),
        (
            404,
            {"error": {"message": "Not found"}},
            "HTTP_404_MODEL_NOT_FOUND",
            "gemini-3.5-flash-lite",
        ),
        (429, {"error": {"message": "Quota exceeded"}}, "HTTP_429_RATE_LIMITED", "配额"),
        (503, {"error": {"message": "High demand"}}, "HTTP_503_UPSTREAM_BUSY", "拥塞"),
    ]
    for status_code, body, expected_err, expected_hint in cases:
        def _resp_handler(
            _: httpx.Request,
            sc: int = status_code,
            payload: dict[str, object] = body,
        ) -> httpx.Response:
            return httpx.Response(sc, json=payload)

        res = asyncio.run(make_router(_resp_handler).probe_vendor("gemini-global"))
        assert res["ok"] is False
        assert res["error"] == expected_err
        assert expected_hint in res["error_detail"]
        assert "AIzaFakeSecret123456" not in json.dumps(res, ensure_ascii=False)

    # Generic 400 scrubbing of leaked credentials in error detail
    def _bad_req_with_secret(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={"error": {"message": "Bad payload near sk-LeakedGlobalKey998877"}},
        )

    scrub_res = asyncio.run(make_router(_bad_req_with_secret).probe_vendor("gemini-global"))
    assert scrub_res["error"] == "HTTP_400_BAD_REQUEST"
    assert "sk-LeakedGlobalKey998877" not in scrub_res["error_detail"]
    assert "[REDACTED]" in scrub_res["error_detail"]


def test_global_deepseek_heterogeneous_routing_and_cn_isolation() -> None:
    vendors = [
        LlmVendorConfig(
            id="deepseek-cn",
            display_name="DeepSeek V3 CN",
            vendor_family="deepseek",
            region="CN-Region",
            protocol="openai_compatible",
            base_url="https://api.deepseek.com/v1",
            api_key="",
            model_id="deepseek-chat",
            enabled=True,
            priority=1,
        ),
        LlmVendorConfig(
            id="gemini-global",
            display_name="Google Gemini 3.5 Flash-Lite",
            vendor_family="gemini",
            region="Global-Region",
            protocol="gemini_native",
            base_url="https://generativelanguage.googleapis.com",
            api_key="AIza-gl-only-key",
            model_id="gemini-3.5-flash-lite",
            enabled=True,
            priority=2,
        ),
        LlmVendorConfig(
            id="deepseek-global",
            display_name="DeepSeek V3 Global",
            vendor_family="deepseek",
            region="Global-Region",
            protocol="openai_compatible",
            base_url="https://api.deepseek.com/v1",
            api_key="sk-ds-gl-only-key",
            model_id="deepseek-chat",
            enabled=True,
            priority=3,
        ),
    ]
    router = MultiVendorLlmRouter(vendors)

    gl_plan = router.resolve_role_plan("Global-Region")
    gl_by_role = {r.role: r for r in gl_plan.roles}
    assert gl_by_role["translator"].vendor_id == "gemini-global"
    assert gl_by_role["verifier"].vendor_id == "deepseek-global"
    assert gl_plan.heterogeneous_verifier_active is True

    cn_plan = router.resolve_role_plan("CN-Region")
    assert all(not r.is_cloud and r.vendor_id == "deterministic-offline" for r in cn_plan.roles)
    assert cn_plan.heterogeneous_verifier_active is False


def test_deepseek_v4_disables_thinking_and_audition_script_modes() -> None:
    captured_payloads: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode("utf-8"))
        captured_payloads.append(payload)
        reply_text = "欢迎收听本期节目，今天聊聊咖啡机维修实战。"
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": reply_text}}]},
        )

    ds_vendor = LlmVendorConfig(
        id="deepseek-cn",
        display_name="DeepSeek V4.1 Flash",
        vendor_family="deepseek",
        region="CN-Region",
        protocol="openai_compatible",
        base_url="https://api.deepseek.com",
        api_key="sk-ds-v4-test-1111",
        model_id="deepseek-flash",
        enabled=True,
        priority=1,
    )
    router = MultiVendorLlmRouter([ds_vendor], transport=httpx.MockTransport(handler))

    verbatim = asyncio.run(router.generate_audition_script("deepseek-cn", "VERBATIM", " 原文内容 "))
    assert verbatim["ok"] is True
    assert verbatim["output_text"] == "原文内容"

    host_res = asyncio.run(
        router.generate_audition_script(
            "deepseek-cn", "PODCAST_HOST", "Espresso machine gasket leak repair"
        )
    )
    assert host_res["ok"] is True
    assert "咖啡机" in host_res["output_text"]
    assert captured_payloads[0]["model"] == "deepseek-flash"
    assert captured_payloads[0]["thinking"] == {"type": "disabled"}

    empty_res = asyncio.run(router.generate_audition_script("deepseek-cn", "TRANSLATE_ZH", "   "))
    assert empty_res["ok"] is False
    assert empty_res["error"] == "empty_input_text"

    no_key_router = MultiVendorLlmRouter([ds_vendor.model_copy(update={"api_key": ""})])
    no_key_res = asyncio.run(
        no_key_router.generate_audition_script("deepseek-cn", "TRANSLATE_EN", "Hello")
    )
    assert no_key_res["ok"] is False
    assert no_key_res["error"] == "missing_api_key"

    def _timeout_handler(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timeout", request=req)

    err_router = MultiVendorLlmRouter([ds_vendor], transport=httpx.MockTransport(_timeout_handler))
    err_res = asyncio.run(err_router.generate_audition_script("deepseek-cn", "TRANSLATE_ZH", "Hi"))
    assert err_res["ok"] is False
    assert err_res["error"] == "ReadTimeout"


def test_gemini_zero_token_usage_and_cn_compliance_fail_closed() -> None:
    metrics = _parse_gemini_usage(
        {"usageMetadata": {"promptTokenCount": 120, "candidatesTokenCount": 0}},
        "sys",
        "usr",
        "ok",
    )
    assert metrics.is_estimated is False
    assert metrics.input_tokens == 120
    assert metrics.output_tokens == 0

    def _malformed_mod(req: httpx.Request) -> httpx.Response:
        _ = req
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"note": "missing flag"})}}]},
        )

    cn_mod = LlmVendorConfig(
        id="ds-mod-cn",
        display_name="DeepSeek Mod CN",
        vendor_family="deepseek",
        region="CN-Region",
        protocol="openai_compatible",
        base_url="https://api.deepseek.com",
        api_key="sk-ds-mod-0001",
        model_id="deepseek-chat",
        supported_roles=("moderator",),
    )
    router = MultiVendorLlmRouter([cn_mod], transport=httpx.MockTransport(_malformed_mod))
    scoped_cn = router.for_region("CN-Region")
    assert asyncio.run(router.check_pre_tts_compliance("CN-Region", "正常讨论内容")) is False
    assert asyncio.run(scoped_cn.check_pre_tts_compliance("Global-Region", "正常讨论内容")) is False

