"""Read the authenticated account's workspace posts from the shared snapshot."""

import json
import math
import re
from hashlib import sha256
from pathlib import Path
from time import time_ns
from typing import Literal

from fastapi import FastAPI, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.responses import JSONResponse

from .security import GatewayError, SecurityGate, extract_sanitized_trace_id
from .settings import RuntimeSettings

_MS_PER_HOUR = 3_600_000
_DEFAULT_RETENTION_HOURS = 168
_POST_LIMIT = 100


class _SnapshotModel(BaseModel):
    model_config = ConfigDict(strict=True, allow_inf_nan=False)


class _ParsedUnit(_SnapshotModel):
    unit_id: str = Field(min_length=1, max_length=128)
    unit_kind: Literal["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]
    author_label: str = Field(min_length=1, max_length=120)
    is_op: bool
    parent_id: str | None
    depth: int = Field(ge=0, le=8)
    published_offset_hours: float = Field(ge=0)
    raw_text: str
    clean_text: str
    has_image: bool


class _ParsedSummary(_SnapshotModel):
    raw_excerpt: str


class _ScriptLine(_SnapshotModel):
    line_seq: int = Field(ge=1)
    voice_slot: str = Field(min_length=1)
    display_text: str = Field(min_length=1)
    unit_id: str = ""
    author_label: str = ""
    is_op: bool = False


class _AudioSlice(_SnapshotModel):
    duration_ms: float = Field(ge=0)


class _Post(_SnapshotModel):
    post_id: str = Field(min_length=1, max_length=128)
    source_url: str = Field(max_length=2048)
    source_domain: str = Field(min_length=1, max_length=255)
    title: str = Field(min_length=1, max_length=240)
    cache_domain: Literal["PUBLIC", "PRIVATE"]
    status: Literal["LINK_ADDED", "PARSED", "SCRIPT_READY", "AUDIO_READY"]
    created_at_ms: int = Field(gt=0)
    updated_at_ms: int = Field(gt=0)
    expires_at_ms: int = Field(gt=0)
    parsed_units: list[_ParsedUnit] = Field(default_factory=list, max_length=500)
    parsed_summary: _ParsedSummary | None = None
    script_lines: list[_ScriptLine] = Field(max_length=500)
    audio_slices: list[_AudioSlice] = Field(max_length=500)


class _WorkspaceJSONResponse(JSONResponse):
    def render(self, content: object) -> bytes:
        # JavaScript slices excerpts in UTF-16 units and escapes any trailing surrogate.
        return json.dumps(content, ensure_ascii=False, separators=(",", ":")).encode(
            "utf-8", errors="backslashreplace"
        )


def _snapshot_posts(file_path: Path | None, account_id: str) -> list[_Post]:
    if file_path is None:
        return []
    try:
        snapshot = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return []
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("workspaces"), dict):
        return []
    entries = snapshot["workspaces"].get(account_id)
    if not isinstance(entries, list):
        return []
    retention_hours = snapshot.get("retention_hours")
    if type(retention_hours) is not int or not 1 <= retention_hours <= 8760:
        retention_hours = _DEFAULT_RETENTION_HOURS
    now_ms = time_ns() // 1_000_000
    return _active_posts(entries, now_ms, retention_hours)


def _active_posts(entries: list[object], now_ms: int, retention_hours: int) -> list[_Post]:
    posts: list[_Post] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        if type(entry.get("expires_at_ms")) not in (int, float):
            updated_at_ms = entry.get("updated_at_ms")
            if type(updated_at_ms) is int and updated_at_ms > 0:
                entry = entry | {"expires_at_ms": updated_at_ms + retention_hours * _MS_PER_HOUR}
        try:
            post = _Post.model_validate(entry)
        except ValidationError:
            continue
        if post.expires_at_ms > now_ms:
            posts.append(post)
    posts.sort(key=lambda post: post.updated_at_ms, reverse=True)
    return posts[:_POST_LIMIT]


def _utf16_bytes(text: str) -> bytes:
    return text.encode("utf-16-le", errors="surrogatepass")


def _excerpt(post: _Post) -> str:
    body = next((unit for unit in post.parsed_units if unit.unit_kind == "POST_BODY"), None)
    choices = (
        body.clean_text if body else "",
        post.parsed_summary.raw_excerpt if post.parsed_summary else "",
        post.script_lines[0].display_text if post.script_lines else "",
    )
    for text in choices:
        text = text.strip()
        if text:
            return _utf16_bytes(text)[:360].decode("utf-16-le", errors="surrogatepass")
    return post.title


def _duration_sec(post: _Post) -> int:
    audio_ms = sum(chunk.duration_ms for chunk in post.audio_slices)
    if audio_ms:
        return max(1, math.floor(audio_ms / 1000 + 0.5))
    char_count = max(
        sum(len(_utf16_bytes(unit.clean_text)) // 2 for unit in post.parsed_units),
        sum(len(_utf16_bytes(line.display_text)) // 2 for line in post.script_lines),
        len(_utf16_bytes(post.title)) // 2,
    )
    return max(15, math.floor(char_count / 6 + 0.5))


def _language(text: str) -> str:
    return "zh-CN" if re.search(r"[\u4e00-\u9fff]", text) else "en-US"


def _card(post: _Post) -> dict[str, object]:
    excerpt = _excerpt(post)
    return {
        "post_id": post.post_id,
        "title": post.title,
        "source_domain": post.source_domain,
        "source_url": post.source_url,
        "excerpt": excerpt,
        "media_kind": "IMAGE" if any(unit.has_image for unit in post.parsed_units) else "NONE",
        "is_sample": False,
        "is_favorite": False,
        "detected_source_lang": _language(f"{post.title} {excerpt}"),
        "estimated_duration_sec": _duration_sec(post),
    }


def _unit(
    unit_id: str,
    unit_kind: str,
    author_id: str,
    clean_text: str,
    *,
    parent_id: str | None = None,
    published_offset_hours: float = 0,
) -> dict[str, object]:
    key = _utf16_bytes(f"{unit_id}||{author_id}||{clean_text}").decode(
        "utf-16-le", errors="replace"
    )
    return {
        "unit_id": unit_id,
        "unit_kind": unit_kind,
        "author_id": author_id,
        "is_anonymous": False,
        "parent_id": parent_id,
        "lineage_degraded": False,
        "media_only_type": "NONE",
        "upvotes": 0,
        "published_offset_hours": published_offset_hours,
        "clean_text": clean_text,
        "text_sha256": sha256(key.encode("utf-8")).hexdigest(),
    }


def _canonical_units(post: _Post) -> list[dict[str, object]]:
    if post.parsed_units:
        return [
            _unit(
                unit.unit_id,
                unit.unit_kind,
                unit.author_label.strip() or ("author_op" if unit.is_op else "commenter"),
                unit.clean_text.strip() or unit.raw_text.strip() or " ",
                parent_id=unit.parent_id,
                published_offset_hours=unit.published_offset_hours,
            )
            for unit in post.parsed_units
        ]
    if post.script_lines:
        return [
            _unit(
                line.unit_id.strip() or f"u_line_{line.line_seq}",
                "POST_BODY" if index == 0 or line.is_op else "COMMENT",
                line.author_label.strip() or ("author_op" if line.is_op else line.voice_slot),
                line.display_text.strip() or " ",
            )
            for index, line in enumerate(post.script_lines)
        ]
    excerpt = _excerpt(post)
    clean_text = post.title if excerpt == post.title else f"{post.title}\n{excerpt}"
    return [_unit("u_body", "POST_BODY", "author_op", clean_text)]


def _canonical(post: _Post) -> dict[str, object]:
    units = _canonical_units(post)
    return {
        "post_id": post.post_id,
        "source_url": post.source_url,
        "source_domain": post.source_domain,
        "client_cache_domain": post.cache_domain,
        "detected_source_lang": _language(f"{post.title} {units[0]['clean_text']}"),
        "video_chapter": {
            "has_video": False,
            "video_chapter_mode": "NONE",
            "detected_audio_lang": None,
        },
        "units": units,
    }


def register_account_post_routes(
    app: FastAPI, settings: RuntimeSettings, security: SecurityGate
) -> None:
    file_path = settings.data_dir / "user_workspaces.json" if settings.data_dir else None

    @app.api_route("/v2/account/posts", methods=["GET", "HEAD"])
    def list_account_posts(request: Request) -> JSONResponse:
        principal = security.authorize_bearer(request.headers)
        posts = _snapshot_posts(file_path, principal.user_id)
        return _WorkspaceJSONResponse({"items": [_card(post) for post in posts]})

    @app.api_route("/v2/account/posts/{post_id}/canonical", methods=["GET", "HEAD"])
    def account_post_canonical(post_id: str, request: Request) -> JSONResponse:
        principal = security.authorize_bearer(request.headers)
        posts = _snapshot_posts(file_path, principal.user_id)
        for post in posts:
            if post.post_id == post_id:
                return _WorkspaceJSONResponse(_canonical(post))
        raise GatewayError(
            404,
            "ACCOUNT_POST_NOT_FOUND",
            "Requested account post was not found.",
            extract_sanitized_trace_id(request.headers.get("X-Trace-ID")),
        )
