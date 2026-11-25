import hashlib
import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from pcr_bff.public_audio import register_public_audio_route
from pcr_bff.settings import RuntimeSettings

KEY = "cache_fixture_public"
URL = f"/v2/streams/audio/public/{KEY}"


def _client(data_dir: Path | None) -> TestClient:
    app = FastAPI()
    register_public_audio_route(app, RuntimeSettings(data_dir=data_dir))
    return TestClient(app)


def _write_chunk(data_dir: Path, audio_bytes: bytes) -> tuple[Path, str]:
    public_dir = data_dir / "public-audio-cache"
    public_dir.mkdir(exist_ok=True)
    audio_path = public_dir / f"{KEY}.audio"
    audio_path.write_bytes(audio_bytes)
    sha256_hex = hashlib.sha256(audio_bytes).hexdigest()
    index = {
        "version": 1,
        "hit_count": 2,
        "miss_count": 1,
        "entries": {
            KEY: {
                "cache_key": KEY,
                "duration_ms": 100,
                "audio_sha256": sha256_hex,
                "size_bytes": len(audio_bytes),
                "created_at_ms": 1_800_000_000_000,
                "voice_used": None,
                "provider_used": None,
                "archived_normalized": False,
                "archived_lufs": None,
                "archived_true_peak_dbtp": None,
            }
        },
    }
    (public_dir / "index.json").write_text(json.dumps(index), encoding="utf-8")
    return audio_path, sha256_hex


@pytest.mark.parametrize(
    ("audio_bytes", "mime_type"),
    [
        (b"RIFF1234WAVEpayload", "audio/wav"),
        (b"ID3payload", "audio/mpeg"),
        (b"\xff\xfbpayload", "audio/mpeg"),
        (b"OggSpayload", "audio/ogg"),
        (b"RIFF1234data", "application/octet-stream"),
        (b"\xff", "application/octet-stream"),
    ],
)
def test_serves_legacy_public_audio_with_wire_metadata(
    tmp_path: Path, audio_bytes: bytes, mime_type: str
) -> None:
    _, sha256_hex = _write_chunk(tmp_path, audio_bytes)
    with _client(tmp_path) as client:
        response = client.get(URL)
        assert response.status_code == 200
        assert response.content == audio_bytes
        assert response.headers["content-type"] == mime_type
        assert response.headers["x-cache-domain"] == "PUBLIC"
        assert response.headers["x-audio-sha256"] == sha256_hex
        head = client.head(URL)
        assert head.status_code == 200
        assert head.content == b""
        assert head.headers["x-audio-sha256"] == sha256_hex


def test_reads_only_indexed_chunks_and_observes_updates(tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        assert client.get(URL).status_code == 404
        audio_path, _ = _write_chunk(tmp_path, b"ID3payload")
        assert client.get(URL).status_code == 200
        index_path = audio_path.with_name("index.json")
        index_path.write_text('{"version":1,"entries":{}}', encoding="utf-8")
        assert client.get(URL).status_code == 404
        _write_chunk(tmp_path, b"ID3payload")
        audio_path.unlink()
        assert client.get(URL).status_code == 404


def test_cache_miss_preserves_error_and_sanitizes_trace(tmp_path: Path) -> None:
    missing = {
        "error_code": "PUBLIC_SLICE_NOT_FOUND",
        "message": "Public audio slice not found.",
        "trace_id": "invalid_trace_id",
    }
    with _client(None) as client:
        response = client.get(URL)
        assert response.status_code == 404
        assert response.json() == missing
    audio_path, _ = _write_chunk(tmp_path, b"ID3payload")
    audio_path.with_name("index.json").write_text("{expired", encoding="utf-8")
    with _client(tmp_path) as client:
        assert client.get(URL).json() == missing
        invalid_key_url = "/v2/streams/audio/public/short"
        response = client.get(invalid_key_url, headers={"X-Trace-ID": "trace_fixture_public"})
        assert response.status_code == 404
        assert response.json() == missing | {"trace_id": "trace_fixture_public"}
