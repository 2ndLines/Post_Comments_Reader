import asyncio
import hashlib
import wave
from pathlib import Path

import pytest

from pcr_bff import native_macos_tts
from pcr_bff.native_macos_tts import MacOsSayTtsProvider
from pcr_bff.native_tts import TtsUnavailableError

_INPUT = {
    "ephemeral_task_id": "tsk_macos_fixture",
    "text": "Safety test 你好",
    "target_lang": "en-US",
    "voice_slot": "OP_DEDICATED",
    "emotion": "SOLEMN",
}


def test_macos_adapter_requires_explicit_enablement() -> None:
    assert asyncio.run(MacOsSayTtsProvider().is_available()) is False
    with pytest.raises(TtsUnavailableError):
        asyncio.run(MacOsSayTtsProvider().synthesize(**_INPUT))


def test_macos_speech_passes_text_over_stdin_and_normalizes_wav(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held_path: Path | None = None
    commands: list[str] = []

    async def run_command(
        command: str,
        *args: str,
        input_bytes: bytes | None = None,
        timeout_ms: int,
    ) -> bytes:
        nonlocal held_path
        commands.append(command)
        if command.endswith("say"):
            if args == ("-v", "?"):
                return b"Albert en_US # Novelty\nSamantha    en_US # First\nAlex en_US # Second\n"
            assert args[:4] == ("-v", "Alex", "-r", "166")
            assert _INPUT["text"] not in " ".join(args)
            assert input_bytes == _INPUT["text"].encode()
            held_path = Path(args[5])
            held_path.write_bytes(b"aiff fixture")
        elif args != ("-version",):
            assert "loudnorm=I=-16:TP=-1.0:LRA=11" in args
            assert args[-5:-1] == ("-ar", "24000", "-ac", "1")
            with wave.open(args[-1], "wb") as audio:
                audio.setparams((1, 2, 24_000, 0, "NONE", "not compressed"))
                audio.writeframes(bytes(48_000))
        return b""

    monkeypatch.setattr(native_macos_tts, "_IS_DARWIN", True)
    monkeypatch.setattr(native_macos_tts, "_run_command", run_command)

    async def exercise() -> None:
        adapter = MacOsSayTtsProvider(enabled=True)
        assert await adapter.is_available() is True
        assert await adapter.resolve_voice_name("en-US", "OP_DEDICATED") == "Alex"
        chunk = await adapter.synthesize(**_INPUT)
        assert chunk.duration_ms == 1000
        assert chunk.audio_sha256 == hashlib.sha256(chunk.audio_bytes).hexdigest()

    asyncio.run(exercise())
    assert len(commands) == 4
    assert held_path is not None and not held_path.parent.exists()


def test_macos_tools_unavailable_propagates_fallback_signal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fail(
        command: str,
        *args: str,
        input_bytes: bytes | None = None,
        timeout_ms: int,
    ) -> bytes:
        raise FileNotFoundError("fixture tool missing")

    monkeypatch.setattr(native_macos_tts, "_IS_DARWIN", True)
    monkeypatch.setattr(native_macos_tts, "_run_command", fail)

    async def exercise() -> None:
        adapter = MacOsSayTtsProvider(enabled=True)
        assert await adapter.is_available() is False
        with pytest.raises(TtsUnavailableError):
            await adapter.synthesize(**_INPUT)

    asyncio.run(exercise())
