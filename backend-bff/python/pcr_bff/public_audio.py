"""Read public audio chunks from the shared BFF disk cache."""

import json
import re
from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI, Request
from starlette.responses import JSONResponse, Response

from pcr_bff.native_tts import AudioChunk
from pcr_bff.security import extract_sanitized_trace_id
from pcr_bff.settings import RuntimeSettings

_CACHE_KEY = re.compile(r"[a-zA-Z0-9_-]{8,140}")
_SHA256_HEX = re.compile(r"[0-9a-fA-F]{64}")


def sniff_mime_type(audio_bytes: bytes) -> str:
    if audio_bytes.startswith(b"RIFF") and audio_bytes.startswith(b"WAVE", 8):
        return "audio/wav"
    if audio_bytes.startswith(b"ID3") or (
        len(audio_bytes) >= 2 and audio_bytes[0] == 0xFF and audio_bytes[1] & 0xE0 == 0xE0
    ):
        return "audio/mpeg"
    if audio_bytes.startswith(b"OggS"):
        return "audio/ogg"
    return "application/octet-stream"


def _entry_sha256(index: object, cache_key: str) -> str | None:
    if not isinstance(index, dict) or not isinstance(index.get("entries"), dict):
        return None
    entry = index["entries"].get(cache_key)
    if not isinstance(entry, dict) or not isinstance(entry.get("cache_key"), str):
        return None
    if any(
        type(entry.get(key)) not in (int, float)
        for key in ("duration_ms", "size_bytes", "created_at_ms")
    ):
        return None
    sha256_hex = entry.get("audio_sha256")
    if isinstance(sha256_hex, str) and _SHA256_HEX.fullmatch(sha256_hex):
        return sha256_hex
    return None


def _read_public_chunk(cache_dir: Path | None, cache_key: str) -> tuple[bytes, str] | None:
    if cache_dir is None or not _CACHE_KEY.fullmatch(cache_key):
        return None
    try:
        index = json.loads((cache_dir / "index.json").read_text(encoding="utf-8"))
        sha256_hex = _entry_sha256(index, cache_key)
        if sha256_hex is None:
            return None
        audio_bytes = (cache_dir / f"{cache_key}.audio").read_bytes()
    except (OSError, ValueError, RecursionError):
        return None
    return audio_bytes, sha256_hex


def register_public_audio_route(
    app: FastAPI,
    settings: RuntimeSettings,
    get_cached: Callable[[str], AudioChunk | None] | None = None,
) -> None:
    cache_dir = settings.data_dir / "public-audio-cache" if settings.data_dir else None

    @app.api_route("/v2/streams/audio/public/{cache_key}", methods=["GET", "HEAD"])
    def public_audio(cache_key: str, request: Request) -> Response:
        if get_cached is None:
            chunk = _read_public_chunk(cache_dir, cache_key)
        else:
            cached = get_cached(cache_key)
            chunk = (cached.audio_bytes, cached.audio_sha256) if cached else None
        if chunk is None:
            return JSONResponse(
                {
                    "error_code": "PUBLIC_SLICE_NOT_FOUND",
                    "message": "Public audio slice not found.",
                    "trace_id": extract_sanitized_trace_id(request.headers.get("X-Trace-ID")),
                },
                status_code=404,
            )
        audio_bytes, sha256_hex = chunk
        return Response(
            audio_bytes,
            media_type=sniff_mime_type(audio_bytes),
            headers={"X-Cache-Domain": "PUBLIC", "X-Audio-SHA256": sha256_hex},
        )
