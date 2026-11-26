from __future__ import annotations

import hmac
import json
import os
import re
from collections.abc import Callable
from dataclasses import dataclass, field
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
        self._private: dict[str, _PrivateSession] = {}
        self._url_key = token_bytes(32)
        self._lock = RLock()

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
        return AudioChunk(audio, duration, digest)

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
            entries[cache_key] = {
                "cache_key": cache_key,
                "duration_ms": chunk.duration_ms,
                "audio_sha256": chunk.audio_sha256,
                "size_bytes": len(chunk.audio_bytes),
                "created_at_ms": self._now_epoch_ms(),
                "voice_used": None,
                "provider_used": None,
                "archived_normalized": False,
                "archived_lufs": None,
                "archived_true_peak_dbtp": None,
            }
            _write_atomic(directory / f"{cache_key}.audio", chunk.audio_bytes)
            index.update({"version": 1, "entries": entries})
            _write_atomic(index_path, json.dumps(index, separators=(",", ":")).encode())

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
