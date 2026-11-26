import asyncio
import hashlib
import io
import wave
from collections.abc import Awaitable, Callable

import pytest

from pcr_bff.native_tts import (
    AudioChunk,
    DeterministicWavTtsProvider,
    HedgedTtsProvider,
    TtsUnavailableError,
    clamp_pause_ms,
    sanitize_tts_input_text,
)

_INPUT = {
    "ephemeral_task_id": "fixture_task",
    "text": "Coffee fixture",
    "target_lang": "en-US",
    "voice_slot": "HOST_PRIMARY",
    "emotion": "NEUTRAL",
}


def test_cleaning_removes_markup_and_emoji_without_stripping_plain_digits() -> None:
    raw = '<break time="99s"/> 〈你好〉 xxxxx 🇨🇳 3️⃣ &amp; &#39; 7  #\u200b'
    assert sanitize_tts_input_text(raw) == "〈你好〉 xxx & &#39; 7 #"
    assert sanitize_tts_input_text("A𠀀B", 3) == "A𠀀"
    assert sanitize_tts_input_text("A\x1cB\tC") == "A\x1cB C"
    assert clamp_pause_ms(9.5, 900) == 10
    assert clamp_pause_ms(float("inf"), 900) == 0
    assert clamp_pause_ms(1200, 900) == 900


@pytest.mark.parametrize(
    ("text", "duration_ms", "digest"),
    [
        (
            "Coffee fixture",
            1680,
            "96ab592ea4fa065cdd2c3d3c648e0451b2f55cf7412bc21ddec94396ea2835e6",
        ),
        (
            "你好🧑‍🔬世界，又见面了",
            1200,
            "09251ba0cb9ecae49031cb51ffb96b803ba0e1a59adc51ec3dd74fee36278a09",
        ),
        ("🔥⚡", 300, "6e00afcc0bfb3f0faf04f3e8ff8c1582fcdefd7a438c57db561f24d5fb205d89"),
    ],
)
def test_deterministic_wav_matches_typescript_provider(
    text: str, duration_ms: int, digest: str
) -> None:
    chunk = asyncio.run(DeterministicWavTtsProvider().synthesize(**(_INPUT | {"text": text})))
    assert chunk.audio_sha256 == hashlib.sha256(chunk.audio_bytes).hexdigest() == digest
    assert chunk.duration_ms == duration_ms
    with wave.open(io.BytesIO(chunk.audio_bytes)) as audio:
        assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (1, 2, 16_000)
        assert audio.getnframes() == duration_ms * 16
        if duration_ms == 300:
            assert not any(audio.readframes(audio.getnframes()))


class ProviderFixture:
    def __init__(self, run: Callable[[], Awaitable[AudioChunk]]) -> None:
        self.run = run
        self.calls = 0

    async def synthesize(self, **_params: str) -> AudioChunk:
        self.calls += 1
        return await self.run()


_PRIMARY = AudioChunk(b"primary", 1000, "primary")
_SECONDARY = AudioChunk(b"secondary", 1800, "secondary")


async def _failed_provider() -> AudioChunk:
    raise RuntimeError("fixture provider expired")


async def _successful_secondary() -> AudioChunk:
    return _SECONDARY


def test_primary_success_is_preferred_even_after_secondary_had_been_started() -> None:
    async def exercise() -> None:
        secondary_started = asyncio.Event()

        async def primary() -> AudioChunk:
            await secondary_started.wait()
            return _PRIMARY

        async def secondary() -> AudioChunk:
            secondary_started.set()
            return _SECONDARY

        gateway = HedgedTtsProvider(
            ProviderFixture(primary), ProviderFixture(secondary), hedge_ms=1
        )
        assert await gateway.synthesize(**_INPUT) == _PRIMARY

    asyncio.run(exercise())


def test_failure_triggers_secondary_and_opens_primary_circuit_until_cooldown() -> None:
    async def exercise() -> None:
        clock_ms = 100
        primary = ProviderFixture(_failed_provider)
        secondary = ProviderFixture(_successful_secondary)
        gateway = HedgedTtsProvider(
            primary, secondary, failure_threshold=1, cooldown_ms=50, now_epoch_ms=lambda: clock_ms
        )
        for _ in range(2):
            assert await gateway.synthesize(**_INPUT) == _SECONDARY
        assert primary.calls == 1
        clock_ms += 50
        assert await gateway.synthesize(**_INPUT) == _SECONDARY
        assert (primary.calls, secondary.calls) == (2, 3)

    asyncio.run(exercise())


def test_both_unresponsive_providers_are_cancelled_by_timeout() -> None:
    async def exercise() -> None:
        cancelled = 0

        async def stuck() -> AudioChunk:
            nonlocal cancelled
            try:
                await asyncio.Event().wait()
                raise AssertionError("a fixture provider must be cancelled")
            finally:
                cancelled += 1

        gateway = HedgedTtsProvider(
            ProviderFixture(stuck), ProviderFixture(stuck), hedge_ms=1, timeout_ms=10
        )
        with pytest.raises(TtsUnavailableError):
            await asyncio.wait_for(gateway.synthesize(**_INPUT), timeout=1)
        assert cancelled == 2

    asyncio.run(exercise())
