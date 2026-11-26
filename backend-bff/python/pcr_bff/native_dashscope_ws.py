from __future__ import annotations

import asyncio
import json
import logging
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Protocol

import httpx
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosedOK, WebSocketException

from pcr_bff.native_tts import TtsUnavailableError

_INFERENCE_PATH = "/api-ws/v1/inference"
_UNAVAILABLE = "SERVER_TTS_UNAVAILABLE_FALLBACK"
_MAX_FRAME_BYTES = 2 * 1024 * 1024
_MAX_AUDIO_BYTES = 8 * 1024 * 1024
_MAX_FRAMES = 4096
_TRANSPORT_LOGGER = logging.Logger("pcr-bff.dashscope-ws", level=logging.CRITICAL + 1)


class _Socket(Protocol):
    async def send(self, message: str, /) -> None: ...

    async def recv(self) -> str | bytes: ...


class _FixedOriginConnect(connect):
    def process_redirect(self, exc: Exception) -> Exception:
        # A provider credential belongs only to the locally configured origin.
        return exc


def _socket_url(base_url: str) -> str:
    url = httpx.URL(base_url.strip().rstrip("/"))
    if not url.host or url.userinfo or url.query or url.fragment:
        raise TtsUnavailableError(_UNAVAILABLE)
    if url.scheme in {"https", "wss"}:
        scheme = "wss"
    elif url.scheme in {"http", "ws"} and url.host in {"127.0.0.1", "::1", "localhost"}:
        scheme = "ws"
    else:
        raise TtsUnavailableError(_UNAVAILABLE)
    path = url.path.rstrip("/")
    if not path.endswith(_INFERENCE_PATH):
        for known_suffix in ("/compatible-mode/v1", "/api/v1", "/v1"):
            if path.endswith(known_suffix):
                path = path.removesuffix(known_suffix)
                break
        path += _INFERENCE_PATH
    return str(url.copy_with(scheme=scheme, path=path))


@asynccontextmanager
async def _open_socket(url: str, api_key: str, timeout_ms: int) -> AsyncIterator[_Socket]:
    timeout_sec = timeout_ms / 1000
    async with _FixedOriginConnect(
        url,
        additional_headers={"Authorization": f"bearer {api_key}"},
        open_timeout=timeout_sec,
        close_timeout=min(1, timeout_sec),
        ping_interval=None,
        max_size=_MAX_FRAME_BYTES,
        max_queue=4,
        proxy=None,
        logger=_TRANSPORT_LOGGER,
    ) as socket:
        yield socket


def _action(action: str, task_id: str, payload: dict[str, object]) -> str:
    return json.dumps(
        {
            "header": {"action": action, "task_id": task_id, "streaming": "duplex"},
            "payload": payload,
        },
        separators=(",", ":"),
    )


def _run_payload(model_id: str, voice_id: str) -> dict[str, object]:
    return {
        "task_group": "audio",
        "task": "tts",
        "function": "SpeechSynthesizer",
        "model": model_id,
        "parameters": {
            "text_type": "PlainText",
            "voice": voice_id,
            "format": "mp3",
            "sample_rate": 22_050,
            "volume": 50,
            "rate": 1,
            "pitch": 1,
        },
        "input": {},
    }


def _task_event(message: str, task_id: str) -> str | None:
    try:
        value: object = json.loads(message)
    except (ValueError, RecursionError):
        return None
    header: object = value.get("header") if isinstance(value, dict) else None
    if not isinstance(header, dict) or header.get("task_id") not in (None, task_id):
        return None
    event: object = header.get("event")
    return event if isinstance(event, str) else None


def _append_audio(audio: bytearray, chunk: bytes, started: bool) -> None:
    if not started or len(audio) + len(chunk) > _MAX_AUDIO_BYTES:
        raise TtsUnavailableError(_UNAVAILABLE)
    audio.extend(chunk)


async def _receive_audio(socket: _Socket, task_id: str, text: str) -> bytes:
    audio = bytearray()
    started = False
    try:
        for _ in range(_MAX_FRAMES):
            message = await socket.recv()
            if isinstance(message, bytes):
                _append_audio(audio, message, started)
                continue
            match _task_event(message, task_id):
                case "task-started" if not started:
                    started = True
                    await socket.send(_action("continue-task", task_id, {"input": {"text": text}}))
                    await socket.send(_action("finish-task", task_id, {"input": {}}))
                case "task-finished" if audio:
                    return bytes(audio)
                case "task-failed" | "task-finished":
                    break
    except ConnectionClosedOK as exc:
        if audio and exc.rcvd is not None and exc.rcvd.code == 1000:
            return bytes(audio)
    raise TtsUnavailableError(_UNAVAILABLE)


async def synthesize_dashscope_websocket_audio(
    *, base_url: str, api_key: str, model_id: str, voice_id: str, text: str, timeout_ms: int
) -> bytes:
    try:
        url = _socket_url(base_url)
        task_id = secrets.token_hex(16)
        async with asyncio.timeout(timeout_ms / 1000):
            async with _open_socket(url, api_key, timeout_ms) as socket:
                await socket.send(_action("run-task", task_id, _run_payload(model_id, voice_id)))
                return await _receive_audio(socket, task_id, text)
    except (httpx.InvalidURL, OSError, ValueError, TimeoutError, WebSocketException):
        raise TtsUnavailableError(_UNAVAILABLE) from None
