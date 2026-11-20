from __future__ import annotations

import asyncio
import hashlib
import json

import httpx

from orchestrator.cloud_adapters import (
    LlmVendorConfig,
    MultiVendorLlmRouter,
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
            display_name="Google Gemini Flash",
            vendor_family="gemini",
            region="Global-Region",
            protocol="gemini_native",
            base_url="https://generativelanguage.googleapis.com",
            api_key="AIza-gemini-gl-4444",
            model_id="gemini-2.5-flash",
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
            return httpx.Response(
                200,
                json={
                    "candidates": [
                        {"content": {"parts": [{"text": json.dumps({"equivalent": True})}]}}
                    ]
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
            model_id="gemini-2.5-flash",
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
