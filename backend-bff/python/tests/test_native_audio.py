from hashlib import sha256
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from pcr_bff.native_audio import NativeAudioCache, PrivateAudioForbidden, PrivateAudioGone
from pcr_bff.native_tts import AudioChunk


def test_private_audio_is_scope_bound_and_destroyed_at_session_expiry() -> None:
    clock_ms = 1_800_000_000_000
    cache = NativeAudioCache(None, now_epoch_ms=lambda: clock_ms)
    content = b"synthetic audio bytes"
    chunk = AudioChunk(content, 800, sha256(content).hexdigest())
    cache.open_private_session("tsk_fixture", "scope-a", "Global-Region", clock_ms + 5_000)
    path = cache.put_private("tsk_fixture", "utterance-1", chunk)
    signed_query = parse_qs(urlsplit(path).query)
    assert (
        cache.get_private(
            "tsk_fixture", "utterance-1", "scope-a", signed_query["exp"][0], signed_query["sig"][0]
        )
        == chunk
    )
    with pytest.raises(PrivateAudioForbidden):
        cache.get_private(
            "tsk_fixture", "utterance-1", "scope-b", signed_query["exp"][0], signed_query["sig"][0]
        )

    clock_ms += 5_000
    cache.purge_expired()
    with pytest.raises(PrivateAudioGone):
        cache.get_private(
            "tsk_fixture", "utterance-1", "scope-a", signed_query["exp"][0], signed_query["sig"][0]
        )
    assert cache.shred_private("tsk_fixture") == 0


def test_public_audio_is_available_after_restarting_with_same_directory(tmp_path: Path) -> None:
    audio = b"fixture bytes"
    chunk = AudioChunk(audio, 123, sha256(audio).hexdigest())
    key = "pub_aud_v24_" + "f" * 64
    NativeAudioCache(tmp_path).put_public(key, chunk)
    assert NativeAudioCache(tmp_path).get_public(key) == chunk


def test_archived_public_audio_keeps_original_url_and_digest_stable(tmp_path: Path) -> None:
    raw = AudioChunk(b"raw fixture", 500, sha256(b"raw fixture").hexdigest(), "fixture", "voice")
    normalized = AudioChunk(b"normalized fixture", 500, sha256(b"normalized fixture").hexdigest())
    key = "pub_aud_v24_" + "a" * 64
    cache = NativeAudioCache(tmp_path)
    cache.put_public(key, raw)
    cache.put_archived_public(key, raw.audio_sha256, normalized, -16.1, -1.4)

    restarted = NativeAudioCache(tmp_path)
    match = restarted.get_archived_public(key)
    assert match is not None
    archive_key, chunk = match
    assert archive_key != key
    assert chunk == normalized
    assert chunk.provider_used == "fixture"
    assert chunk.voice_used == "voice"
    assert restarted.get_public(archive_key) == normalized
    assert restarted.get_public(key) == raw

    cache.put_archived_public(key, "a" * 64, raw, -16.0, -1.0)
    assert restarted.get_archived_public(key) == match


def test_private_signed_url_has_its_advertised_whole_second_deadline() -> None:
    clock_ms = 1_800_000_000_000
    cache = NativeAudioCache(None, now_epoch_ms=lambda: clock_ms)
    content = b"fixture"
    chunk = AudioChunk(content, 800, sha256(content).hexdigest())
    cache.open_private_session("tsk_fixture", "scope-a", "Global-Region", clock_ms + 5_500)
    query = parse_qs(urlsplit(cache.put_private("tsk_fixture", "utt_1", chunk)).query)
    clock_ms += 5_100
    with pytest.raises(PrivateAudioForbidden):
        cache.get_private("tsk_fixture", "utt_1", "scope-a", query["exp"][0], query["sig"][0])
    assert not cache.has_private("tsk_fixture", ("utt_1",))
