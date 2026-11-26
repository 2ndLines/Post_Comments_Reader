from __future__ import annotations

import hmac
import json
import os
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path
from secrets import token_bytes
from tempfile import NamedTemporaryFile
from threading import RLock
from time import time_ns
from urllib.parse import urlencode

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from pcr_bff.native_tts import AudioChunk

_PUBLIC_KEY = re.compile(r"[a-zA-Z0-9_-]{8,140}")


def _cache_counter(value: object) -> int:
    return max(0, value) if isinstance(value, int) and not isinstance(value, bool) else 0


def _public_stats(
    entry_count: int, total_bytes: int, hit_count: int, miss_count: int
) -> dict[str, int | float]:
    lookups = hit_count + miss_count
    return {
        "entry_count": entry_count,
        "total_bytes": total_bytes,
        "hit_count": hit_count,
        "miss_count": miss_count,
        "hit_rate_pct": round(100 * hit_count / lookups, 2) if lookups else 0,
    }


def _cache_entries(index: dict[str, object]) -> dict[str, object]:
    raw_entries = index.get("entries")
    if not isinstance(raw_entries, dict):
        return {}
    return {
        key: value
        for key, value in raw_entries.items()
        if isinstance(key, str) and _PUBLIC_KEY.fullmatch(key)
    }


def _disk_public_stats(directory: Path, index: dict[str, object]) -> dict[str, int | float]:
    sizes = [
        _cache_counter(entry.get("size_bytes"))
        for key, entry in _cache_entries(index).items()
        if isinstance(entry, dict) and (directory / f"{key}.audio").is_file()
    ]
    return _public_stats(
        len(sizes), sum(sizes), _cache_counter(index.get("hit_count")),
        _cache_counter(index.get("miss_count")),
    )


class PrivateAudioGone(Exception):
    pass


class PrivateAudioForbidden(Exception):
    pass


def now_epoch_ms() -> int:
    return time_ns() // 1_000_000


def _load_index(path: Path) -> dict[str, object]:
    try:
        data: object = json.loads(path.read_bytes())
    except (OSError, ValueError, RecursionError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_atomic(path: Path, data: bytes) -> None:
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        tmp_path = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.replace(tmp_path, path)
        finally:
            tmp_path.unlink(missing_ok=True)


def _public_record(cache_key: str, chunk: AudioChunk, created_at_ms: int) -> dict[str, object]:
    return {
        "cache_key": cache_key,
        "duration_ms": chunk.duration_ms,
        "audio_sha256": chunk.audio_sha256,
        "size_bytes": len(chunk.audio_bytes),
        "created_at_ms": created_at_ms,
        "voice_used": chunk.voice_used,
        "provider_used": chunk.provider_used,
        "archived_normalized": False,
        "archived_lufs": None,
        "archived_true_peak_dbtp": None,
    }


@dataclass(frozen=True, slots=True)
class _EncryptedSlice:
    nonce: bytes
    ciphertext: bytes
    duration_ms: int
    audio_sha256: str


@dataclass(slots=True)
class _PrivateSession:
    owner_scope_hash: str
    expires_at_epoch_ms: int
    cipher: AESGCM
    slices: dict[str, _EncryptedSlice] = field(default_factory=dict)


class NativeAudioCache:
    def __init__(
        self, data_dir: Path | None, *, now_epoch_ms: Callable[[], int] = now_epoch_ms
    ) -> None:
        self._directory = data_dir / "public-audio-cache" if data_dir else None
        self._now_epoch_ms = now_epoch_ms
        self._public: dict[str, AudioChunk] = {}
        self._public_hits = 0
        self._public_misses = 0
        self._private: dict[str, _PrivateSession] = {}
        self._url_key = token_bytes(32)
        self._lock = RLock()

    def record_public_lookup(self, *, hit: bool) -> None:
        """Count a successful synthesis-cache lookup, excluding playback reads."""
        with self._lock:
            directory = self._directory
            if directory is None:
                self._public_hits += int(hit)
                self._public_misses += int(not hit)
                return
            index_path = directory / "index.json"
            if not index_path.is_file():
                return
            index = _load_index(index_path)
            if not index:
                return
            field = "hit_count" if hit else "miss_count"
            index[field] = _cache_counter(index.get(field)) + 1
            try:
                _write_atomic(index_path, json.dumps(index, separators=(",", ":")).encode())
            except OSError:
                # Cache statistics must not prevent playback of a readable slice.
                return

    def public_cache_stats(self) -> dict[str, int | float]:
        with self._lock:
            directory = self._directory
            if directory is not None:
                return _disk_public_stats(directory, _load_index(directory / "index.json"))
            return _public_stats(
                len(self._public), sum(len(chunk.audio_bytes) for chunk in self._public.values()),
                self._public_hits, self._public_misses,
            )

    def clear_public(self) -> dict[str, object]:
        with self._lock:
            previous = self.public_cache_stats()
            self._public.clear()
            self._public_hits = self._public_misses = 0
            if self._directory is not None:
                self._clear_public_files(self._directory)
            return {
                "cleared": True,
                "removed_entries": previous["entry_count"],
                "freed_bytes": previous["total_bytes"],
                "public_cache_stats": _public_stats(0, 0, 0, 0),
            }

    @staticmethod
    def _clear_public_files(directory: Path) -> None:
        index_path = directory / "index.json"
        if not index_path.is_file():
            return
        index = _load_index(index_path)
        if not index or not isinstance(index.get("entries"), dict):
            raise OSError("Invalid public audio cache index")
        for key in _cache_entries(index):
            (directory / f"{key}.audio").unlink(missing_ok=True)
        index.update(version=1, hit_count=0, miss_count=0, entries={})
        _write_atomic(index_path, json.dumps(index, separators=(",", ":")).encode())

    def get_public(self, cache_key: str) -> AudioChunk | None:
        if not _PUBLIC_KEY.fullmatch(cache_key):
            return None
        with self._lock:
            directory = self._directory
            if directory is None:
                return self._public.get(cache_key)
            index = _load_index(directory / "index.json")
            entries = index.get("entries")
            entry = entries.get(cache_key) if isinstance(entries, dict) else None
            return self._read_public_chunk(directory, cache_key, entry)

    @staticmethod
    def _read_public_chunk(directory: Path, cache_key: str, entry: object) -> AudioChunk | None:
        if not isinstance(entry, dict):
            return None
        duration = entry.get("duration_ms")
        digest = entry.get("audio_sha256")
        if type(duration) is not int or not isinstance(digest, str):
            return None
        try:
            audio = (directory / f"{cache_key}.audio").read_bytes()
        except OSError:
            return None
        provider = entry.get("provider_used")
        voice = entry.get("voice_used")
        return AudioChunk(audio, duration, digest, provider if isinstance(provider, str) else None,
                          voice if isinstance(voice, str) else None)

    def put_public(self, cache_key: str, chunk: AudioChunk) -> None:
        if not _PUBLIC_KEY.fullmatch(cache_key):
            raise ValueError("Invalid public audio cache key")
        with self._lock:
            directory = self._directory
            if directory is None:
                self._public[cache_key] = chunk
                return
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            index_path = directory / "index.json"
            index = _load_index(index_path)
            raw_entries = index.get("entries")
            entries: dict[str, object] = raw_entries if isinstance(raw_entries, dict) else {}
            entries[cache_key] = _public_record(cache_key, chunk, self._now_epoch_ms())
            _write_atomic(directory / f"{cache_key}.audio", chunk.audio_bytes)
            index.update({"version": 1, "entries": entries})
            _write_atomic(index_path, json.dumps(index, separators=(",", ":")).encode())

    def put_archived_public(
        self, cache_key: str, source_sha256: str, normalized: AudioChunk,
        loudness_lufs: float, true_peak_dbtp: float,
    ) -> None:
        """Attach a separately addressed variant, preserving previously issued hashes and URLs."""
        directory = self._directory
        if directory is None or not _PUBLIC_KEY.fullmatch(cache_key):
            return
        with self._lock:
            index_path = directory / "index.json"
            index = _load_index(index_path)
            entries = index.get("entries")
            existing = entries.get(cache_key) if isinstance(entries, dict) else None
            if not isinstance(entries, dict) or not isinstance(existing, dict):
                return
            if existing.get("audio_sha256") != source_sha256:
                return
            hashed = sha256(f"{cache_key}|{source_sha256}|{normalized.audio_sha256}".encode())
            archive_key = f"pub_arc_v1_{hashed.hexdigest()}"
            measurements = {
                "archived_normalized": True,
                "archived_lufs": loudness_lufs,
                "archived_true_peak_dbtp": true_peak_dbtp,
            }
            archive = _public_record(archive_key, normalized, self._now_epoch_ms())
            archive.update(measurements)
            archive["voice_used"] = existing.get("voice_used")
            archive["provider_used"] = existing.get("provider_used")
            _write_atomic(directory / f"{archive_key}.audio", normalized.audio_bytes)
            entries[archive_key] = archive
            existing.update(measurements, archive_key=archive_key)
            _write_atomic(index_path, json.dumps(index, separators=(",", ":")).encode())

    def get_archived_public(self, cache_key: str) -> tuple[str, AudioChunk] | None:
        directory = self._directory
        if directory is None or not _PUBLIC_KEY.fullmatch(cache_key):
            return None
        with self._lock:
            index = _load_index(directory / "index.json")
            entries = index.get("entries")
            if not isinstance(entries, dict):
                return None
            existing = entries.get(cache_key)
            archive_key = existing.get("archive_key") if isinstance(existing, dict) else None
            if not isinstance(archive_key, str) or not _PUBLIC_KEY.fullmatch(archive_key):
                return None
            archive = self._read_public_chunk(directory, archive_key, entries.get(archive_key))
            return (archive_key, archive) if archive is not None else None

    def open_private_session(
        self, task_id: str, owner_scope_hash: str, region: str, expires_at_epoch_ms: int
    ) -> None:
        cipher = AESGCM(
            HKDF(
                algorithm=hashes.SHA256(),
                length=32,
                salt=token_bytes(16),
                info=f"pcr-priv-key-v26|{region}|{task_id}".encode(),
            ).derive(token_bytes(32))
        )
        with self._lock:
            self._private[task_id] = _PrivateSession(owner_scope_hash, expires_at_epoch_ms, cipher)

    def _get_live_private_session(self, task_id: str) -> _PrivateSession:
        session = self._private.get(task_id)
        if session is None:
            raise PrivateAudioGone
        if self._now_epoch_ms() >= session.expires_at_epoch_ms:
            del self._private[task_id]
            raise PrivateAudioGone
        return session

    def _sign(self, task_id: str, utterance_id: str, expiry_sec: str) -> str:
        canonical = f"{task_id}|{utterance_id}|{expiry_sec}".encode()
        return hmac.digest(self._url_key, canonical, "sha256").hex()

    def put_private(self, task_id: str, utterance_id: str, chunk: AudioChunk) -> str:
        with self._lock:
            session = self._get_live_private_session(task_id)
            nonce = token_bytes(12)
            aad = f"{task_id}|{utterance_id}|{session.owner_scope_hash}".encode()
            ciphertext = session.cipher.encrypt(nonce, chunk.audio_bytes, aad)
            session.slices[utterance_id] = _EncryptedSlice(
                nonce, ciphertext, chunk.duration_ms, chunk.audio_sha256
            )
            expiry_sec = str(session.expires_at_epoch_ms // 1_000)
            signature = self._sign(task_id, utterance_id, expiry_sec)
        query = urlencode({"exp": expiry_sec, "sig": signature})
        return f"/v2/streams/audio/private/{task_id}/{utterance_id}?{query}"

    def get_private(
        self, task_id: str, utterance_id: str, owner: str, expiry_sec: str, signature: str
    ) -> AudioChunk:
        with self._lock:
            session = self._get_live_private_session(task_id)
            stored = session.slices.get(utterance_id)
            if stored is None:
                raise PrivateAudioGone
            if owner != session.owner_scope_hash or expiry_sec != str(
                session.expires_at_epoch_ms // 1_000
            ):
                raise PrivateAudioForbidden
            if self._now_epoch_ms() > session.expires_at_epoch_ms // 1_000 * 1_000:
                raise PrivateAudioForbidden
            if not hmac.compare_digest(
                self._sign(task_id, utterance_id, expiry_sec).encode(), signature.encode()
            ):
                raise PrivateAudioForbidden
            try:
                audio = session.cipher.decrypt(
                    stored.nonce, stored.ciphertext, f"{task_id}|{utterance_id}|{owner}".encode()
                )
            except InvalidTag as exc:
                raise PrivateAudioForbidden from exc
            return AudioChunk(audio, stored.duration_ms, stored.audio_sha256)

    def has_private(self, task_id: str, utterance_ids: tuple[str, ...]) -> bool:
        with self._lock:
            try:
                session = self._get_live_private_session(task_id)
            except PrivateAudioGone:
                return False
            signed_expiry_ms = session.expires_at_epoch_ms // 1_000 * 1_000
            return (
                self._now_epoch_ms() <= signed_expiry_ms
                and bool(utterance_ids)
                and all(utterance_id in session.slices for utterance_id in utterance_ids)
            )

    def shred_private(self, task_id: str) -> int:
        with self._lock:
            removed = self._private.pop(task_id, None)
            return len(removed.slices) if removed else 0

    def purge_expired(self) -> None:
        with self._lock:
            current_ms = self._now_epoch_ms()
            expired = [
                key for key, row in self._private.items() if row.expires_at_epoch_ms <= current_ms
            ]
            for key in expired:
                del self._private[key]
