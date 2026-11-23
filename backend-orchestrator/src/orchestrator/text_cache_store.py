from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Sequence

from pydantic import BaseModel, ConfigDict, Field

from orchestrator.language_router import canonicalize_lang_code
from orchestrator.workbench_models import (
    DEFAULT_TEXT_CACHE_TTL_HOURS,
    GeneratedScriptResponse,
    PostCacheAssociationsResponse,
    TextCachePolicyState,
    TranslateTestResponse,
    UpdateTextCachePolicyRequest,
    UpdateTextCachePolicyResponse,
)

MS_PER_HOUR = 3_600_000


class TranslationCacheRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    cache_key: str
    post_id: str | None = None
    source_lang: str
    target_lang: str
    created_at_ms: int = Field(ge=0)
    expires_at_ms: int = Field(ge=0)
    response: TranslateTestResponse


class ScriptCacheRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    cache_key: str
    post_id: str
    target_lang: str
    prompt_version_id: str
    created_at_ms: int = Field(ge=0)
    expires_at_ms: int = Field(ge=0)
    response: GeneratedScriptResponse


class PersistentTextCacheState(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    translation_ttl_hours: int = Field(default=DEFAULT_TEXT_CACHE_TTL_HOURS, ge=1, le=8760)
    script_ttl_hours: int = Field(default=DEFAULT_TEXT_CACHE_TTL_HOURS, ge=1, le=8760)
    updated_at_ms: int = Field(default=0, ge=0)
    translations: dict[str, TranslationCacheRecord] = Field(default_factory=dict)
    scripts: dict[str, ScriptCacheRecord] = Field(default_factory=dict)


def _now_ms() -> int:
    return int(time.time() * 1000)


def compute_canonical_sha256(payload: object) -> str:
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def prune_expired_text_cache(
    state: PersistentTextCacheState, *, now_ms: int | None = None
) -> tuple[PersistentTextCacheState, int, int]:
    current_ms = _now_ms() if now_ms is None else now_ms
    kept_trans = {
        k: v for k, v in state.translations.items() if v.expires_at_ms > current_ms
    }
    kept_scripts = {k: v for k, v in state.scripts.items() if v.expires_at_ms > current_ms}
    pruned_trans = len(state.translations) - len(kept_trans)
    pruned_scripts = len(state.scripts) - len(kept_scripts)
    if pruned_trans == 0 and pruned_scripts == 0:
        return state, 0, 0
    return (
        state.model_copy(update={"translations": kept_trans, "scripts": kept_scripts}),
        pruned_trans,
        pruned_scripts,
    )


def build_policy_state(state: PersistentTextCacheState) -> TextCachePolicyState:
    return TextCachePolicyState(
        translation_ttl_hours=state.translation_ttl_hours,
        script_ttl_hours=state.script_ttl_hours,
        default_ttl_hours=DEFAULT_TEXT_CACHE_TTL_HOURS,
        updated_at_ms=state.updated_at_ms,
        translation_entry_count=len(state.translations),
        script_entry_count=len(state.scripts),
    )


def apply_policy_update(
    state: PersistentTextCacheState,
    req: UpdateTextCachePolicyRequest,
    *,
    now_ms: int | None = None,
) -> tuple[PersistentTextCacheState, UpdateTextCachePolicyResponse]:
    current_ms = _now_ms() if now_ms is None else now_ms
    next_trans_ttl_hours = (
        req.translation_ttl_hours
        if req.translation_ttl_hours is not None
        else state.translation_ttl_hours
    )
    next_script_ttl_hours = (
        req.script_ttl_hours if req.script_ttl_hours is not None else state.script_ttl_hours
    )

    recomputed_trans = {
        k: v.model_copy(
            update={"expires_at_ms": v.created_at_ms + next_trans_ttl_hours * MS_PER_HOUR}
        )
        for k, v in state.translations.items()
    }
    recomputed_scripts = {
        k: v.model_copy(
            update={"expires_at_ms": v.created_at_ms + next_script_ttl_hours * MS_PER_HOUR}
        )
        for k, v in state.scripts.items()
    }
    updated_state = state.model_copy(
        update={
            "translation_ttl_hours": next_trans_ttl_hours,
            "script_ttl_hours": next_script_ttl_hours,
            "updated_at_ms": current_ms,
            "translations": recomputed_trans,
            "scripts": recomputed_scripts,
        }
    )
    pruned_state, pruned_trans, pruned_scripts = prune_expired_text_cache(
        updated_state, now_ms=current_ms
    )
    return pruned_state, UpdateTextCachePolicyResponse(
        policy=build_policy_state(pruned_state),
        pruned_translations=pruned_trans,
        pruned_scripts=pruned_scripts,
    )


def build_post_associations(
    state: PersistentTextCacheState,
    post_id: str,
    target_lang: str,
    *,
    now_ms: int | None = None,
) -> PostCacheAssociationsResponse:
    current_ms = _now_ms() if now_ms is None else now_ms
    norm_target = canonicalize_lang_code(target_lang)

    matched_trans: Sequence[TranslationCacheRecord] = [
        rec
        for rec in state.translations.values()
        if rec.post_id == post_id
        and canonicalize_lang_code(rec.target_lang) == norm_target
        and rec.expires_at_ms > current_ms
    ]
    latest_trans = max(matched_trans, key=lambda r: r.created_at_ms, default=None)
    trans_resp = (
        latest_trans.response.model_copy(
            update={
                "cache_hit": True,
                "cached_at_ms": latest_trans.created_at_ms,
                "expires_at_ms": latest_trans.expires_at_ms,
                "latency_ms": 1,
            }
        )
        if latest_trans is not None
        else None
    )

    by_prompt: dict[str, ScriptCacheRecord] = {}
    for rec in state.scripts.values():
        if (
            rec.post_id == post_id
            and canonicalize_lang_code(rec.target_lang) == norm_target
            and rec.expires_at_ms > current_ms
        ):
            existing = by_prompt.get(rec.prompt_version_id)
            if existing is None or rec.created_at_ms > existing.created_at_ms:
                by_prompt[rec.prompt_version_id] = rec

    ordered_scripts = tuple(
        rec.response.model_copy(
            update={
                "cache_hit": True,
                "cached_at_ms": rec.created_at_ms,
                "expires_at_ms": rec.expires_at_ms,
                "latency_ms": 1,
            }
        )
        for rec in sorted(by_prompt.values(), key=lambda r: r.created_at_ms, reverse=True)
    )

    return PostCacheAssociationsResponse(
        post_id=post_id,
        target_lang=norm_target,
        translation=trans_resp,
        scripts=ordered_scripts,
        translation_ttl_hours=state.translation_ttl_hours,
        script_ttl_hours=state.script_ttl_hours,
    )
