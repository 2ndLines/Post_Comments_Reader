from __future__ import annotations

import asyncio
import hashlib
import math
import struct
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Protocol, TypedDict

from pcr_bff.native_tts_cleanup import clamp_pause_ms as clamp_pause_ms
from pcr_bff.native_tts_cleanup import sanitize_tts_input_text as sanitize_tts_input_text

_SAMPLE_RATE_HZ = 16_000
_WAV_HEADER_BYTES = 44


@dataclass(frozen=True, slots=True)
class AudioChunk:
    audio_bytes: bytes
    duration_ms: int
    audio_sha256: str
    provider_used: str | None = field(default=None, compare=False)
    voice_used: str | None = field(default=None, compare=False)


class TtsProvider(Protocol):
    async def synthesize(
        self,
        *,
        ephemeral_task_id: str,
        text: str,
        target_lang: str,
        voice_slot: str,
        emotion: str,
    ) -> AudioChunk: ...


def _fnv1a_hash32(seed: str) -> int:
    value = 0x811C9DC5
    utf16 = seed.encode("utf-16-le", "surrogatepass")
    for (unit,) in struct.iter_unpack("<H", utf16):
        value = ((value ^ unit) * 0x01000193) & 0xFFFFFFFF
    return value


def _wav_header(pcm_size_bytes: int) -> bytes:
    return struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + pcm_size_bytes,
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        _SAMPLE_RATE_HZ,
        _SAMPLE_RATE_HZ * 2,
        2,
        16,
        b"data",
        pcm_size_bytes,
    )


def _deterministic_pcm(seed_text: str, duration_ms: int) -> bytes:
    sample_count = _SAMPLE_RATE_HZ * duration_ms // 1000
    size_bytes = sample_count * 2
    audio = bytearray(_WAV_HEADER_BYTES + size_bytes)
    audio[:_WAV_HEADER_BYTES] = _wav_header(size_bytes)
    seed = _fnv1a_hash32(seed_text)
    base_freq_hz = 165 + seed % 95
    cadence_hz = 3.5 + ((seed >> 8) % 25) * 0.1
    radians_per_sample = 2 * math.pi / _SAMPLE_RATE_HZ
    for index in range(sample_count):
        phase = index * radians_per_sample
        envelope = 0.55 + 0.45 * math.sin(phase * cadence_hz)
        fundamental = math.sin(phase * base_freq_hz)
        overtone = 0.35 * math.sin(phase * base_freq_hz * 2)
        sample_value = math.floor((fundamental + overtone) * envelope * 4800 + 0.5)
        struct.pack_into("<h", audio, _WAV_HEADER_BYTES + index * 2, sample_value)
    return bytes(audio)


class DeterministicWavTtsProvider:
    def __init__(self, provider_name: str = "deterministic-wav-fallback") -> None:
        self.provider_name = provider_name

    async def synthesize(
        self,
        *,
        ephemeral_task_id: str,
        text: str,
        target_lang: str,
        voice_slot: str,
        emotion: str,
    ) -> AudioChunk:
        clean_text = sanitize_tts_input_text(text)
        if not clean_text:
            duration_ms = 300
            pcm_size_bytes = _SAMPLE_RATE_HZ * duration_ms // 1000 * 2
            audio = _wav_header(pcm_size_bytes) + bytes(pcm_size_bytes)
            return AudioChunk(audio, duration_ms, hashlib.sha256(audio).hexdigest())

        utf16_len = len(clean_text.encode("utf-16-le", "surrogatepass")) // 2
        duration_ms = min(45_000, max(800, utf16_len * 120))
        seed = "|".join((self.provider_name, target_lang, voice_slot, emotion, clean_text))
        audio = await asyncio.to_thread(_deterministic_pcm, seed, duration_ms)
        return AudioChunk(
            audio,
            duration_ms,
            hashlib.sha256(audio).hexdigest(),
            provider_used=self.provider_name,
            voice_used=voice_slot,
        )


class TtsUnavailableError(RuntimeError):
    """No configured synthesis provider returned an audio chunk."""


class _SynthesisInput(TypedDict):
    ephemeral_task_id: str
    text: str
    target_lang: str
    voice_slot: str
    emotion: str


@dataclass(slots=True)
class _ProviderCircuit:
    provider: TtsProvider
    consecutive_failures: int = 0
    open_until_epoch_ms: int = 0


class HedgedTtsProvider:
    def __init__(
        self,
        primary: TtsProvider,
        secondary: TtsProvider,
        *,
        hedge_ms: int = 650,
        timeout_ms: int = 1000,
        failure_threshold: int = 3,
        cooldown_ms: int = 30_000,
        now_epoch_ms: Callable[[], int] | None = None,
    ) -> None:
        if not 0 < hedge_ms < timeout_ms or failure_threshold < 1 or cooldown_ms < 0:
            raise ValueError("Invalid TTS hedging configuration")
        self._primary = _ProviderCircuit(primary)
        self._secondary = _ProviderCircuit(secondary)
        self._hedge_sec = hedge_ms / 1000
        self._provider_timeout_sec = timeout_ms / 1000
        self._failure_threshold = failure_threshold
        self._cooldown_ms = cooldown_ms
        self._now_epoch_ms = now_epoch_ms or (lambda: time.time_ns() // 1_000_000)

    async def synthesize(
        self,
        *,
        ephemeral_task_id: str,
        text: str,
        target_lang: str,
        voice_slot: str,
        emotion: str,
    ) -> AudioChunk:
        request = _SynthesisInput(
            ephemeral_task_id=ephemeral_task_id,
            text=text,
            target_lang=target_lang,
            voice_slot=voice_slot,
            emotion=emotion,
        )
        now_ms = self._now_epoch_ms()
        primary_open = self._primary.open_until_epoch_ms > now_ms
        secondary_open = self._secondary.open_until_epoch_ms > now_ms
        if not primary_open and not secondary_open:
            chunk = await self._with_hedge(request)
        elif not primary_open:
            chunk = await self._attempt(self._primary, request)
        elif not secondary_open:
            chunk = await self._attempt(self._secondary, request)
        else:
            chunk = None
        if chunk is None:
            raise TtsUnavailableError("SERVER_TTS_UNAVAILABLE_FALLBACK")
        return chunk

    async def _attempt(
        self, circuit: _ProviderCircuit, request: _SynthesisInput
    ) -> AudioChunk | None:
        try:
            async with asyncio.timeout(self._provider_timeout_sec):
                chunk = await circuit.provider.synthesize(**request)
        except Exception:
            circuit.consecutive_failures += 1
            if circuit.consecutive_failures >= self._failure_threshold:
                circuit.open_until_epoch_ms = self._now_epoch_ms() + self._cooldown_ms
            return None
        circuit.consecutive_failures = 0
        circuit.open_until_epoch_ms = 0
        return chunk

    async def _with_hedge(self, request: _SynthesisInput) -> AudioChunk | None:
        primary = asyncio.create_task(self._attempt(self._primary, request))
        secondary: asyncio.Task[AudioChunk | None] | None = None
        try:
            await asyncio.wait((primary,), timeout=self._hedge_sec)
            if primary.done() and (chunk := primary.result()) is not None:
                return chunk
            secondary = asyncio.create_task(self._attempt(self._secondary, request))
            chunk = await primary
            return chunk if chunk is not None else await secondary
        finally:
            for attempt in (primary, secondary):
                if attempt is not None and not attempt.done():
                    attempt.cancel()
                    await asyncio.gather(attempt, return_exceptions=True)
