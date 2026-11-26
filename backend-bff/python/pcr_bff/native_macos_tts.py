from __future__ import annotations

import asyncio
import hashlib
import io
import math
import re
import sys
import tempfile
import wave
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

from pcr_bff.native_tts import (
    AudioChunk,
    DeterministicWavTtsProvider,
    TtsUnavailableError,
    sanitize_tts_input_text,
)

_IS_DARWIN = sys.platform == "darwin"
_UNAVAILABLE = "SERVER_TTS_UNAVAILABLE_FALLBACK"
_SAY = "/usr/bin/say"
_VOICE_ROW = re.compile(r"^(.*?)\s+([a-zA-Z]{2,3}_[a-zA-Z0-9_]+)\s+#\s*(.*)$")
_NOVELTY_PREFIXES = frozenset(
    {
        "Albert",
        "Bad News",
        "Bahh",
        "Bells",
        "Boing",
        "Bubbles",
        "Cellos",
        "Good News",
        "Jester",
        "Organ",
        "Superstar",
        "Trinoids",
        "Whisper",
        "Wobble",
        "Zarvox",
    }
)
_VOICE_SLOT_INDEX = {
    "HOST_PRIMARY": 0,
    "OP_DEDICATED": 1,
    "NETIZEN_SLOT_0": 2,
    "NETIZEN_SLOT_1": 3,
    "NETIZEN_SLOT_2": 4,
    "NETIZEN_SLOT_3": 5,
}
_EMOTION_SPEECH_RATE_WPM = {
    "NEUTRAL": 184,
    "EMPHATIC": 192,
    "SARCASTIC": 176,
    "LAUGHING": 196,
    "DOUBTFUL": 174,
    "SOLEMN": 166,
    "EXCITED": 198,
    "WHISPER": 164,
}


@dataclass(frozen=True, slots=True)
class _Voice:
    name: str
    language: str


def _parse_voices(stdout: bytes) -> tuple[_Voice, ...]:
    voices: dict[str, _Voice] = {}
    for row in stdout.decode("utf-8", "replace").splitlines():
        if match := _VOICE_ROW.fullmatch(row):
            name = match[1].strip()
            if name:
                language = match[2].replace("_", "-", 1).lower()
                voices.setdefault(name, _Voice(name, language))
    return tuple(voices.values())


def _select_voice(voices: tuple[_Voice, ...], target_lang: str, voice_slot: str) -> str:
    eligible = tuple(v for v in voices if v.name.partition(" (")[0] not in _NOVELTY_PREFIXES)
    if not eligible:
        return "Tingting"
    language = target_lang.lower()
    family = language.partition("-")[0]
    pool = tuple(v for v in eligible if v.language == language)
    if not pool:
        pool = tuple(v for v in eligible if v.language.startswith(family)) or eligible
    return pool[_VOICE_SLOT_INDEX.get(voice_slot, 0) % len(pool)].name


async def _run_command(
    command: str, *args: str, input_bytes: bytes | None = None, timeout_ms: int
) -> bytes:
    process = await asyncio.create_subprocess_exec(
        command,
        *args,
        stdin=asyncio.subprocess.PIPE if input_bytes is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        async with asyncio.timeout(timeout_ms / 1000):
            stdout, _ = await process.communicate(input_bytes)
    finally:
        if process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()
            await process.wait()
    if process.returncode != 0:
        raise TtsUnavailableError(_UNAVAILABLE)
    return stdout


async def _probe() -> tuple[_Voice, ...]:
    try:
        stdout = await _run_command(_SAY, "-v", "?", timeout_ms=8000)
        await _run_command("ffmpeg", "-version", timeout_ms=5000)
        return _parse_voices(stdout)
    except (OSError, TimeoutError, TtsUnavailableError):
        return ()


def _audio_duration_ms(audio_bytes: bytes) -> int:
    with wave.open(io.BytesIO(audio_bytes)) as audio:
        sample_count = int(audio.getnframes())
        sample_rate_hz = int(audio.getframerate())
        if not sample_count:
            raise TtsUnavailableError(_UNAVAILABLE)
        return max(150, math.floor(sample_count / sample_rate_hz * 1000 + 0.5))


class MacOsSayTtsProvider:
    provider_name = "macos-native-say"

    def __init__(self, *, enabled: bool = False, voice_override: str | None = None) -> None:
        self._enabled = enabled
        self._voice_override = (voice_override or "").strip()
        self._voices: tuple[_Voice, ...] | None = None
        self._probe_lock = asyncio.Lock()

    async def is_available(self) -> bool:
        if not self._enabled or not _IS_DARWIN:
            return False
        async with self._probe_lock:
            if self._voices is None:
                self._voices = await _probe()
            return bool(self._voices)

    async def resolve_voice_name(self, target_lang: str, voice_slot: str) -> str:
        if not await self.is_available():
            raise TtsUnavailableError(_UNAVAILABLE)
        return self._voice_override or _select_voice(self._voices or (), target_lang, voice_slot)

    async def synthesize(
        self,
        *,
        ephemeral_task_id: str,
        text: str,
        target_lang: str,
        voice_slot: str,
        emotion: str,
    ) -> AudioChunk:
        voice = await self.resolve_voice_name(target_lang, voice_slot)
        clean_text = sanitize_tts_input_text(text)
        if not clean_text:
            return await DeterministicWavTtsProvider().synthesize(
                ephemeral_task_id=ephemeral_task_id,
                text="",
                target_lang=target_lang,
                voice_slot=voice_slot,
                emotion=emotion,
            )
        try:
            audio_bytes = await self._speak(voice, clean_text, emotion)
            duration_ms = _audio_duration_ms(audio_bytes)
        except (OSError, TimeoutError, wave.Error, EOFError):
            raise TtsUnavailableError(_UNAVAILABLE) from None
        return AudioChunk(
            audio_bytes,
            duration_ms,
            hashlib.sha256(audio_bytes).hexdigest(),
            provider_used=self.provider_name,
            voice_used=voice,
        )

    async def _speak(self, voice: str, clean_text: str, emotion: str) -> bytes:
        with tempfile.TemporaryDirectory(prefix="pcr-macos-tts-") as tmp:
            aiff = Path(tmp) / "speech.aiff"
            wav_file = Path(tmp) / "speech.wav"
            rate_wpm = _EMOTION_SPEECH_RATE_WPM.get(emotion, 184)
            await _run_command(
                _SAY,
                "-v",
                voice,
                "-r",
                str(rate_wpm),
                "-o",
                str(aiff),
                input_bytes=clean_text.encode("utf-8", "replace"),
                timeout_ms=25_000,
            )
            await _run_command(
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(aiff),
                "-af",
                "loudnorm=I=-16:TP=-1.0:LRA=11",
                "-ar",
                "24000",
                "-ac",
                "1",
                str(wav_file),
                timeout_ms=25_000,
            )
            return await asyncio.to_thread(wav_file.read_bytes)
