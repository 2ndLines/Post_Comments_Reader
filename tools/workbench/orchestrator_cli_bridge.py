#!/usr/bin/env python3
"""Workbench subprocess bridge into backend-orchestrator (Python FastAPI / Pipeline)."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
ORCH_SRC = REPO_ROOT / "backend-orchestrator" / "src"
if str(ORCH_SRC) not in sys.path:
    sys.path.insert(0, str(ORCH_SRC))

from fastapi.testclient import TestClient  # noqa: E402

from orchestrator.app import create_app  # noqa: E402
from orchestrator.cloud_adapters import (  # noqa: E402
    AuditionScriptMode,
    LlmVendorConfig,
    MultiVendorLlmRouter,
)
from orchestrator.contracts import (  # noqa: E402
    AnonymousOrchestrateRequest,
    RegionCode,
    load_runtime_params,
)
from orchestrator.language_router import LanguageRouter  # noqa: E402
from orchestrator.pipeline import OrchestrationPipeline  # noqa: E402
from orchestrator.ports import VerbatimTranslatorPort  # noqa: E402
from orchestrator.reranker import rerank_comments  # noqa: E402


class _HostNativeTranslatorDecorator:
    """Prefers pre-computed host Apple Translation text on FREE tier when available."""

    def __init__(
        self,
        native_map: dict[str, str],
        delegate: VerbatimTranslatorPort,
    ) -> None:
        self._native_map = native_map
        self._delegate = delegate

    async def translate_unit_text(
        self,
        ephemeral_task_id: str,
        source_text: str,
        source_lang: str,
        target_lang: str,
    ) -> str:
        override = self._native_map.get(source_text.strip())
        if override:
            return override
        return await self._delegate.translate_unit_text(
            ephemeral_task_id, source_text, source_lang, target_lang
        )


def _parse_vendors(raw_list: Any) -> list[LlmVendorConfig]:
    if not isinstance(raw_list, list):
        return []
    out: list[LlmVendorConfig] = []
    for item in raw_list:
        if isinstance(item, dict):
            out.append(LlmVendorConfig.model_validate(item))
    return out


async def _handle_plan_and_score(payload: dict[str, Any]) -> dict[str, Any]:
    vendors = _parse_vendors(payload.get("llm_vendors", []))
    request = AnonymousOrchestrateRequest.model_validate(payload["request"])
    router = MultiVendorLlmRouter(vendors, default_region=request.region_code)
    route_summary = router.resolve_role_plan(request.region_code)

    runtime_params = load_runtime_params()
    lang_router = LanguageRouter()
    routing = lang_router.route(request)

    post_author_id = next(
        (u.author_id for u in request.units if u.unit_kind == "POST_BODY" and not u.is_anonymous),
        None,
    )
    comments = [u for u in request.units if u.unit_kind == "COMMENT"]
    reranked = rerank_comments(
        comments=comments,
        post_author_id=post_author_id,
        density_tier=request.density_tier,
        op_must_read=request.op_must_read,
        pitfall_boost=request.pitfall_boost,
        filter_low_info=request.filter_low_info,
        reranker_params=runtime_params.reranker,
        selection_params=runtime_params.selection,
    )

    scoped = router.for_region(request.region_code)
    native_translations = payload.get("native_translations") or {}
    translator: VerbatimTranslatorPort = (
        _HostNativeTranslatorDecorator(native_translations, scoped)
        if isinstance(native_translations, dict) and native_translations
        else scoped
    )

    pipeline = OrchestrationPipeline(
        cluster_selector=scoped,
        translator=translator,
        semantic_verifier=scoped,
        regional_moderator=scoped,
        language_router=lang_router,
        runtime_params=runtime_params,
    )
    plan_response = await pipeline.plan(request)

    scored_rows = [
        {
            "unit_id": item.unit.unit_id,
            "score": round(item.score, 4),
            "u_score": round(item.u_score, 4),
            "d_score": round(item.d_score, 4),
            "v_score": round(item.v_score, 4),
            "t_score": round(item.t_score, 4),
            "gamma_i": round(item.gamma_i, 4),
            "b_i": round(item.b_i, 4),
            "is_op": item.is_op,
            "preview": item.unit.clean_text[:80],
        }
        for item in reranked.selected
    ]

    return {
        "ok": True,
        "llm_route_plan": route_summary.model_dump(mode="json"),
        "language_routing": routing.model_dump(mode="json"),
        "rerank": {
            "selected": scored_rows,
            "filtered_out_unit_ids": list(reranked.filtered_out_unit_ids),
        },
        "plan_response": plan_response.model_dump(mode="json"),
    }


async def _handle_resolve_routes(payload: dict[str, Any]) -> dict[str, Any]:
    vendors = _parse_vendors(payload.get("llm_vendors", []))
    region_code: RegionCode = (
        "CN-Region" if payload.get("region_code") == "CN-Region" else "Global-Region"
    )
    router = MultiVendorLlmRouter(vendors, default_region=region_code)
    return {
        "ok": True,
        "plan": router.resolve_role_plan(region_code).model_dump(mode="json"),
        "vendors": [v.model_dump(mode="json") for v in router.list_public_status(region_code)],
    }


async def _handle_probe_llm(payload: dict[str, Any]) -> dict[str, Any]:
    vendors = _parse_vendors(payload.get("llm_vendors", []))
    vendor_id = str(payload.get("vendor_id", ""))
    router = MultiVendorLlmRouter(vendors)
    result = await router.probe_vendor(vendor_id)
    return {"ok": bool(result.get("ok")), "probe": result}


_AUDITION_MODE_MAP: dict[str, AuditionScriptMode] = {
    "TRANSLATE_ZH": "TRANSLATE_ZH",
    "TRANSLATE_EN": "TRANSLATE_EN",
    "PODCAST_HOST": "PODCAST_HOST",
    "VERBATIM": "VERBATIM",
}


async def _handle_audition_llm(payload: dict[str, Any]) -> dict[str, Any]:
    vendors = _parse_vendors(payload.get("llm_vendors", []))
    vendor_id = str(payload.get("vendor_id", ""))
    mode = _AUDITION_MODE_MAP.get(str(payload.get("mode", "TRANSLATE_ZH")), "TRANSLATE_ZH")
    input_text = str(payload.get("input_text", ""))
    router = MultiVendorLlmRouter(vendors)
    result = await router.generate_audition_script(vendor_id, mode, input_text)
    return {"ok": bool(result.get("ok")), "audition": result}


def _handle_internal_api(payload: dict[str, Any]) -> dict[str, Any]:
    method = str(payload.get("method", "GET")).upper()
    path = str(payload.get("path", "/healthz"))
    body = payload.get("body")
    client = TestClient(create_app())
    if method == "POST":
        resp = client.post(path, json=body)
    else:
        resp = client.get(path)
    try:
        parsed_body: Any = resp.json()
    except Exception:
        parsed_body = resp.text
    return {
        "ok": resp.status_code < 400,
        "status_code": resp.status_code,
        "headers": dict(resp.headers),
        "body": parsed_body,
    }


async def _main() -> int:
    raw = sys.stdin.read()
    if not raw.strip():
        print(json.dumps({"ok": False, "error": "empty_stdin"}))
        return 1
    try:
        payload = json.loads(raw)
        cmd = payload.get("command")
        if cmd == "plan_and_score":
            out = await _handle_plan_and_score(payload)
        elif cmd == "resolve_llm_routes":
            out = await _handle_resolve_routes(payload)
        elif cmd == "probe_llm":
            out = await _handle_probe_llm(payload)
        elif cmd == "audition_llm":
            out = await _handle_audition_llm(payload)
        elif cmd == "internal_api":
            out = _handle_internal_api(payload)
        else:
            out = {"ok": False, "error": f"unknown_command:{cmd}"}
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except Exception as exc:
        err_payload = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
        print(json.dumps(err_payload, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main()))
