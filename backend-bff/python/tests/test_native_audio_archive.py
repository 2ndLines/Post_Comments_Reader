import asyncio
import io
import math
import shutil
import struct
import wave

import pytest

from pcr_bff.native_audio_archive import normalize_public_audio


def _tone(amplitude: int) -> bytes:
    rate_hz = 48_000
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, rate_hz, 0, "NONE", "not compressed"))
        wav.writeframes(
            b"".join(
                struct.pack("<h", int(amplitude * math.sin(2 * math.pi * 440 * i / rate_hz)))
                for i in range(rate_hz)
            )
        )
    return buffer.getvalue()


@pytest.mark.parametrize("amplitude", [800, 0])
def test_ffmpeg_archive_measures_normalized_audio_and_skips_silence(amplitude: int) -> None:
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        pytest.skip("ffmpeg is unavailable")
    source = _tone(amplitude)
    result = asyncio.run(normalize_public_audio(ffmpeg, source, -16.0, -1.0))
    if not amplitude:
        assert result is None
        return
    assert result is not None
    assert result.audio_bytes != source
    assert result.loudness_lufs == pytest.approx(-16.0, abs=1.0)
    assert result.true_peak_dbtp <= -0.95
    with wave.open(io.BytesIO(result.audio_bytes)) as wav:
        assert wav.getnframes() == wav.getframerate()
