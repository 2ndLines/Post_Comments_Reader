from __future__ import annotations

import asyncio
import json
import math
import shutil
import tempfile
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

from pcr_bff.native_audio import NativeAudioCache
from pcr_bff.native_tts import AudioChunk
from pcr_bff.public_audio import sniff_mime_type

_MAX_INPUT_BYTES = 16 * 1024 * 1024
_FORMATS = {"audio/wav": "wav", "audio/mpeg": "mp3", "audio/ogg": "ogg"}
_MEASURED_OPTIONS = {
    "input_i": "measured_I",
    "input_tp": "measured_TP",
    "input_lra": "measured_LRA",
    "input_thresh": "measured_thresh",
    "target_offset": "offset",
}


def _measurements(stderr: bytes, keys: tuple[str, ...]) -> dict[str, float] | None:
    end = stderr.rfind(b"}")
    start = stderr.rfind(b"{", 0, end)
    if start < 0:
        return None
    try:
        raw = json.loads(stderr[start : end + 1])
        result = {name: float(raw[name]) for name in keys}
    except (TypeError, KeyError, ValueError):
        return None
    return result if all(math.isfinite(number) for number in result.values()) else None


async def _ffmpeg_pass(
    executable: str,
    input_format: str,
    audio_bytes: bytes,
    filter_params: str,
    output: tuple[str, ...],
) -> bytes | None:
    process = await asyncio.create_subprocess_exec(
        executable,
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "info",
        "-protocol_whitelist",
        "pipe,file",
        "-f",
        input_format,
        "-i",
        "pipe:0",
        "-vn",
        "-sn",
        "-dn",
        "-t",
        "45",
        "-af",
        f"loudnorm={filter_params}:print_format=json",
        *output,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        async with asyncio.timeout(12):
            _, stderr = await process.communicate(audio_bytes)
    finally:
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
            await process.wait()
    return stderr if process.returncode == 0 else None


@dataclass(frozen=True, slots=True)
class NormalizedAudio:
    audio_bytes: bytes
    loudness_lufs: float
    true_peak_dbtp: float


async def normalize_public_audio(
    executable: str,
    audio_bytes: bytes,
    target_lufs: float,
    target_peak_dbtp: float,
) -> NormalizedAudio | None:
    input_format = _FORMATS.get(sniff_mime_type(audio_bytes))
    if input_format is None or len(audio_bytes) > _MAX_INPUT_BYTES:
        return None
    target = f"I={target_lufs}:TP={target_peak_dbtp}:LRA=11"
    try:
        first = await _ffmpeg_pass(
            executable, input_format, audio_bytes, target, ("-f", "null", "-")
        )
        measured = _measurements(first, tuple(_MEASURED_OPTIONS)) if first is not None else None
        if measured is None:
            return None
        values = ":".join(f"{_MEASURED_OPTIONS[key]}={value}" for key, value in measured.items())
        with tempfile.TemporaryDirectory(prefix="pcr-public-archive-") as temp_dir:
            destination = Path(temp_dir) / "normalized.wav"
            second = await _ffmpeg_pass(
                executable,
                input_format,
                audio_bytes,
                f"{target}:{values}:linear=true",
                ("-ar", "48000", "-c:a", "pcm_s16le", str(destination)),
            )
            return _verified_archive(destination, second, target_lufs, target_peak_dbtp)
    except (OSError, TimeoutError):
        return None


def _verified_archive(
    destination: Path,
    measurements: bytes | None,
    target_lufs: float,
    target_peak_dbtp: float,
) -> NormalizedAudio | None:
    result = _measurements(measurements, ("output_i", "output_tp")) if measurements else None
    if result is None or abs(result["output_i"] - target_lufs) > 1.0:
        return None
    if result["output_tp"] > target_peak_dbtp + 0.05:
        return None
    if not 44 < destination.stat().st_size <= _MAX_INPUT_BYTES:
        return None
    return NormalizedAudio(destination.read_bytes(), result["output_i"], result["output_tp"])


class PublicAudioArchiver:
    def __init__(
        self, cache: NativeAudioCache, target_lufs: float, target_peak_dbtp: float
    ) -> None:
        self._cache = cache
        self._target_lufs = target_lufs
        self._target_peak_dbtp = target_peak_dbtp
        self._executable = shutil.which("ffmpeg")
        self._queued: asyncio.Queue[tuple[str, AudioChunk]] = asyncio.Queue(maxsize=16)
        self._worker: asyncio.Task[None] | None = None
        self._pending: set[str] = set()

    def enqueue(self, cache_key: str, chunk: AudioChunk) -> None:
        if (
            self._executable is None
            or not 400 <= chunk.duration_ms <= 45_000
            or len(chunk.audio_bytes) > _MAX_INPUT_BYTES
            or cache_key in self._pending
        ):
            return
        try:
            self._queued.put_nowait((cache_key, chunk))
        except asyncio.QueueFull:
            return
        self._pending.add(cache_key)
        if self._worker is None:
            self._worker = asyncio.create_task(self._run(self._executable))

    async def _run(self, executable: str) -> None:
        while True:
            cache_key, source = await self._queued.get()
            try:
                await self._archive(executable, cache_key, source)
            finally:
                self._pending.discard(cache_key)
                self._queued.task_done()

    async def _archive(self, executable: str, cache_key: str, source: AudioChunk) -> None:
        normalized = await normalize_public_audio(
            executable,
            source.audio_bytes,
            self._target_lufs,
            self._target_peak_dbtp,
        )
        if normalized is None:
            return
        chunk = AudioChunk(
            normalized.audio_bytes, source.duration_ms, sha256(normalized.audio_bytes).hexdigest()
        )
        try:
            await asyncio.to_thread(
                self._cache.put_archived_public,
                cache_key,
                source.audio_sha256,
                chunk,
                normalized.loudness_lufs,
                normalized.true_peak_dbtp,
            )
        except OSError:
            # Archive failures do not invalidate the raw slice already returned to callers.
            return

    async def close(self) -> None:
        if self._worker is not None:
            self._worker.cancel()
            await asyncio.gather(self._worker, return_exceptions=True)
            self._worker = None
        while not self._queued.empty():
            self._queued.get_nowait()
            self._queued.task_done()
        self._pending.clear()
