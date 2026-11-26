import asyncio
import hashlib
import json
from collections import deque
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import pytest

from pcr_bff import native_dashscope_ws
from pcr_bff.native_tts import AudioChunk, TtsUnavailableError
from pcr_bff.native_tts_cloud import (
    CloudTtsConfig,
    ConfiguredCloudTts,
    HttpCloudTtsProvider,
    public_cache_voice_identity,
)

_INPUT = {
    "ephemeral_task_id": "fixture_anon_id",
    "text": "<speak>Speech fixture.</speak>",
    "target_lang": "zh-CN",
    "voice_slot": "HOST_PRIMARY",
    "emotion": "NEUTRAL",
}

_CONFIG = {
    "id": "fixture-dashscope",
    "protocol": "dashscope_ws_tts",
    "base_url": "https://speech.fixture/compatible-mode/v1/",
    "model_id": "qwen-audio-3.1-tts-plus",
    "region": "CN-Region",
    "enabled": True,
    "api_key": "fixture-ws-token",
    "voice_map": {"HOST_PRIMARY": "fixture-voice"},
}


class FixtureSocket:
    def __init__(self, audio_parts: tuple[bytes, ...] = (b"ID3", b"fixture audio")) -> None:
        self.inbound: deque[bytes | str] = deque()
        self.actions: list[str] = []
        self.audio_parts = audio_parts

    async def send(self, message: str) -> None:
        payload = json.loads(message)
        action = payload["header"]["action"]
        task_id = payload["header"]["task_id"]
        self.actions.append(action)
        assert len(task_id) == 32
        assert _INPUT["ephemeral_task_id"] not in message
        if action == "run-task":
            assert payload["payload"]["model"] == "qwen-audio-3.1-tts-plus"
            assert payload["payload"]["parameters"] == {
                "text_type": "PlainText",
                "voice": "fixture-voice",
                "format": "mp3",
                "sample_rate": 22_050,
                "volume": 50,
                "rate": 1,
                "pitch": 1,
            }
            self.inbound.append(
                json.dumps({"header": {"event": "task-started", "task_id": task_id}})
            )
        elif action == "continue-task":
            assert payload["payload"]["input"] == {"text": "Speech fixture."}
        elif action == "finish-task":
            self.inbound.extend(self.audio_parts)
            self.inbound.append(
                json.dumps({"header": {"event": "task-finished", "task_id": task_id}})
            )

    async def recv(self) -> str | bytes:
        return self.inbound.popleft()


def test_dashscope_websocket_synthesizes_through_the_cloud_adapter(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    socket = FixtureSocket()
    (tmp_path / "tts_vendors.json").write_text(json.dumps({"vendors": [_CONFIG]}), encoding="utf-8")

    @asynccontextmanager
    async def open_socket(url: str, api_key: str, timeout_ms: int) -> AsyncIterator[FixtureSocket]:
        assert url == "wss://speech.fixture/api-ws/v1/inference"
        assert api_key == "fixture-ws-token"
        assert timeout_ms == 12_000
        yield socket

    monkeypatch.setattr(native_dashscope_ws, "_open_socket", open_socket)

    async def exercise() -> AudioChunk:
        async with httpx.AsyncClient() as client:
            config = CloudTtsConfig.model_validate(_CONFIG)
            provider = await ConfiguredCloudTts(tmp_path, client).resolve(
                region_code="CN-Region", target_lang="zh-CN", subscription_tier="PLUS"
            )
            alternate = HttpCloudTtsProvider(
                config.model_copy(update={"voice_map": {"HOST_PRIMARY": "second-fixture-voice"}}),
                client,
            )
            identity = public_cache_voice_identity(provider, "HOST_PRIMARY", "zh-CN")
            assert identity is not None
            assert identity != public_cache_voice_identity(alternate, "HOST_PRIMARY", "zh-CN")
            return await provider.synthesize(**_INPUT)

    audio = b"ID3fixture audio"
    assert asyncio.run(exercise()) == AudioChunk(audio, 2025, hashlib.sha256(audio).hexdigest())
    assert socket.actions == ["run-task", "continue-task", "finish-task"]


def test_dashscope_websocket_enforces_audio_size_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    @asynccontextmanager
    async def open_socket(url: str, api_key: str, timeout_ms: int) -> AsyncIterator[FixtureSocket]:
        yield FixtureSocket((b"1234", b"5678"))

    monkeypatch.setattr(native_dashscope_ws, "_open_socket", open_socket)
    monkeypatch.setattr(native_dashscope_ws, "_MAX_AUDIO_BYTES", 6)

    async def exercise() -> None:
        async with httpx.AsyncClient() as client:
            with pytest.raises(TtsUnavailableError):
                await HttpCloudTtsProvider(
                    CloudTtsConfig.model_validate(_CONFIG), client
                ).synthesize(**_INPUT)

    asyncio.run(exercise())


def test_dashscope_websocket_times_out_and_closes_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed = False

    class SilentSocket(FixtureSocket):
        async def recv(self) -> str | bytes:
            await asyncio.Future[None]()
            raise AssertionError("fixture must be cancelled")

    @asynccontextmanager
    async def open_socket(url: str, api_key: str, timeout_ms: int) -> AsyncIterator[FixtureSocket]:
        nonlocal closed
        try:
            yield SilentSocket()
        finally:
            closed = True

    monkeypatch.setattr(native_dashscope_ws, "_open_socket", open_socket)

    async def exercise() -> None:
        async with httpx.AsyncClient() as client:
            config = CloudTtsConfig.model_validate(_CONFIG | {"timeout_ms": 10})
            with pytest.raises(TtsUnavailableError):
                await HttpCloudTtsProvider(config, client).synthesize(**_INPUT)

    asyncio.run(exercise())
    assert closed
