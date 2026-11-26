from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import math
import struct
import wave
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal
from urllib.parse import quote

import httpx
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from pcr_bff.native_dashscope_ws import synthesize_dashscope_websocket_audio
from pcr_bff.native_tts import (
    AudioChunk,
    HedgedTtsProvider,
    TtsProvider,
    TtsUnavailableError,
    sanitize_tts_input_text,
)

_Protocol = Literal[
    "openai_speech",
    "deepseek_tts",
    "elevenlabs",
    "volcengine_http",
    "minimax_t2a",
    "gemini_tts",
    "dashscope_http_tts",
    "dashscope_ws_tts",
]
_DEFAULT_VOICES: dict[_Protocol, str] = {
    "openai_speech": "alloy",
    "deepseek_tts": "stella",
    "elevenlabs": "21m00Tcm4TlvDq8ikWAM",
    "volcengine_http": "BV001_streaming",
    "minimax_t2a": "male-qn-qingse",
    "gemini_tts": "Kore",
    "dashscope_http_tts": "Cherry",
    "dashscope_ws_tts": "longanhuan_v3.1",
}
_GLOBAL_ONLY_VENDORS = {
    "openai",
    "openai_speech",
    "gemini",
    "gemini_tts",
    "anthropic",
    "elevenlabs",
}
_GLOBAL_ONLY_PROTOCOLS = {"gemini_tts", "elevenlabs"}
_GLOBAL_ONLY_HOST_MARKERS = (
    "api.openai.com",
    "api.anthropic.com",
    "generativelanguage.googleapis.com",
    "api.elevenlabs.io",
)
_DEEPSEEK_LANGUAGE_FAMILIES = frozenset("zh yue en ja ko ms ar id th vi".split())
_MULTILINGUAL_FAMILIES = frozenset("zh yue en ja ko es fr de pt it ru id ms th vi ar".split())
_MULTILINGUAL_PROTOCOLS = {"openai_speech", "elevenlabs", "gemini_tts"}
_UNAVAILABLE = "SERVER_TTS_UNAVAILABLE_FALLBACK"
_DASHSCOPE_SPEECH_SUFFIX = "/services/audio/tts/SpeechSynthesizer"
_DASHSCOPE_MULTIMODAL_SUFFIX = "/services/aigc/multimodal-generation/generation"
_DASHSCOPE_CHINA_RESULT_HOST = "dashscope-result-bj.oss-cn-beijing.aliyuncs.com"
_DASHSCOPE_LANGUAGE_TYPES = {
    "zh": "Chinese",
    "en": "English",
    "ja": "Japanese",
    "ko": "Korean",
    "es": "Spanish",
    "fr": "French",
    "de": "German",
    "pt": "Portuguese",
    "it": "Italian",
    "ru": "Russian",
}


class _Billing(BaseModel):
    model_config = ConfigDict(frozen=True, hide_input_in_errors=True, allow_inf_nan=False)

    currency: Literal["CNY", "USD"]
    billing_mode: Literal["PER_10K_CHARS", "PER_MINUTE_AUDIO", "PER_1M_TOKENS"]
    price_rate: float = Field(ge=0)


class CloudTtsConfig(BaseModel):
    model_config = ConfigDict(frozen=True, hide_input_in_errors=True)

    id: str = Field(min_length=1)
    protocol: _Protocol
    base_url: str = Field(repr=False)
    model_id: str = Field(min_length=1)
    region: Literal["CN-Region", "Global-Region", "ALL-Regions"]
    enabled: bool = False
    api_key: SecretStr = Field(default=SecretStr(""), repr=False)
    app_id: str = ""
    group_id: str = ""
    priority: int = Field(default=100, ge=1)
    timeout_ms: int = Field(default=12_000, ge=1)
    preset_vendor_key: str = ""
    linked_llm_vendor_id: str | None = None
    voice_map: dict[str, str] = Field(default_factory=dict)
    supported_languages: list[str] = Field(default_factory=list)
    audio_download_hosts: list[str] = Field(default_factory=list)
    billing: _Billing | None = None


@dataclass(frozen=True, slots=True)
class _HttpSpec:
    url: str
    headers: dict[str, str] = field(repr=False)
    body: dict[str, object] = field(repr=False)


def _without_url_suffix(base_url: str, suffixes: tuple[str, ...]) -> str:
    for suffix in suffixes:
        if base_url.endswith(suffix):
            return base_url.removesuffix(suffix)
    return base_url


def _cloud_url(raw_url: str) -> str:
    url = httpx.URL(raw_url.strip().rstrip("/"))
    if not (
        url.scheme in {"http", "https"}
        and url.host
        and not url.userinfo
        and not url.query
        and not url.fragment
    ):
        raise TtsUnavailableError(_UNAVAILABLE)
    return str(url).rstrip("/")


def _dashscope_request(
    config: CloudTtsConfig, voice: str, text: str, target_lang: str
) -> _HttpSpec:
    base_url = _cloud_url(config.base_url)
    model = config.model_id.strip().lower()
    full_endpoint = base_url.endswith((_DASHSCOPE_MULTIMODAL_SUFFIX, _DASHSCOPE_SPEECH_SUFFIX))
    is_speech = (
        base_url.endswith(_DASHSCOPE_SPEECH_SUFFIX)
        if full_endpoint
        else model.startswith(("qwen-audio", "cosyvoice"))
    )
    suffix = _DASHSCOPE_SPEECH_SUFFIX if is_speech else _DASHSCOPE_MULTIMODAL_SUFFIX
    root = _without_url_suffix(base_url, ("/compatible-mode/v1", "/api/v1", "/v1"))
    endpoint = base_url if full_endpoint else f"{root}/api/v1{suffix}"
    language = target_lang.strip().lower()[:2]
    payload: dict[str, object] = {"text": text, "voice": voice}
    if is_speech:
        payload.update(format="mp3", sample_rate=24_000, enable_markdown_filter=True)
        if "qwen-audio-3.1-tts-flash" in model and language in _DASHSCOPE_LANGUAGE_TYPES:
            payload["language_hints"] = [language]
    else:
        payload["language_type"] = _DASHSCOPE_LANGUAGE_TYPES.get(language, "Auto")
    return _HttpSpec(
        endpoint,
        {"Authorization": f"Bearer {config.api_key.get_secret_value().strip()}"},
        {"model": config.model_id, "input": payload},
    )


def _request_spec(
    config: CloudTtsConfig, voice: str, text: str, task_id: str, target_lang: str
) -> _HttpSpec:
    base_url = _cloud_url(config.base_url)
    key = config.api_key.get_secret_value().strip()
    auth = {"Authorization": f"Bearer {key}"}
    match config.protocol:
        case "dashscope_ws_tts":
            raise TtsUnavailableError(_UNAVAILABLE)
        case "dashscope_http_tts":
            return _dashscope_request(config, voice, text, target_lang)
        case "openai_speech":
            return _HttpSpec(
                f"{base_url}/audio/speech",
                auth,
                {"model": config.model_id, "input": text, "voice": voice, "response_format": "mp3"},
            )
        case "deepseek_tts":
            root = _without_url_suffix(base_url, ("/v1/tools/tts", "/v1"))
            return _HttpSpec(
                f"{root}/v1/tools/tts",
                auth,
                {"text": text, "voice_id": voice, "format": "wav", "filter_markdown": True},
            )
        case "elevenlabs":
            return _HttpSpec(
                f"{base_url}/v1/text-to-speech/{quote(voice, safe='')}",
                {"xi-api-key": key, "Accept": "audio/mpeg"},
                {"text": text, "model_id": config.model_id},
            )
        case "volcengine_http":
            return _HttpSpec(
                f"{base_url}/api/v1/tts",
                {"Authorization": f"Bearer;{key}"},
                {
                    "app": {
                        "appid": config.app_id.strip() or "default_app",
                        "token": "access_token",
                        "cluster": "volcano_tts",
                    },
                    "user": {"uid": task_id},
                    "audio": {"voice_type": voice, "encoding": "mp3", "speed_ratio": 1},
                    "request": {"reqid": task_id, "text": text, "operation": "query"},
                },
            )
        case "minimax_t2a":
            group_id = config.group_id.strip()
            group = f"?GroupId={quote(group_id, safe='')}" if group_id else ""
            return _HttpSpec(
                f"{base_url}/v1/t2a_v2{group}",
                auth,
                {
                    "model": config.model_id,
                    "text": text,
                    "stream": False,
                    "voice_setting": {"voice_id": voice, "speed": 1, "vol": 1, "pitch": 0},
                    "audio_setting": {
                        "sample_rate": 24_000,
                        "bitrate": 128_000,
                        "format": "mp3",
                        "channel": 1,
                    },
                },
            )
        case "gemini_tts":
            root = _without_url_suffix(
                base_url, ("/v1beta/interactions", "/v1/interactions", "/v1beta", "/v1")
            )
            return _HttpSpec(
                f"{root}/v1beta/interactions",
                {"x-goog-api-key": key},
                {
                    "model": config.model_id.removeprefix("models/"),
                    "store": False,
                    "input": [{"type": "user_input", "content": [{"type": "text", "text": text}]}],
                    "response_format": {"type": "audio"},
                    "generation_config": {"speech_config": [{"voice": voice}]},
                },
            )


def _child(record: object, key: str) -> object:
    value: object = record.get(key) if isinstance(record, dict) else None
    return value


def _status_is_error(value: object, success: int) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value != success


def _gemini_audio(payload: object) -> object:
    steps = _child(payload, "steps")
    if not isinstance(steps, list):
        return None
    for step in reversed(steps):
        blocks = _child(step, "content")
        if _child(step, "type") != "model_output" or not isinstance(blocks, list):
            continue
        for block in reversed(blocks):
            data = _child(block, "data")
            if _child(block, "type") == "audio" and isinstance(data, str) and data.strip():
                return data
    return None


def _decode_audio_response(response: httpx.Response, protocol: _Protocol) -> bytes:
    if protocol in {"openai_speech", "deepseek_tts", "elevenlabs"}:
        return response.content
    payload: object = response.json()
    if protocol == "volcengine_http":
        if _status_is_error(_child(payload, "code"), 3000):
            raise TtsUnavailableError(_UNAVAILABLE)
        audio = _child(payload, "data")
    elif protocol == "minimax_t2a":
        if _status_is_error(_child(_child(payload, "base_resp"), "status_code"), 0):
            raise TtsUnavailableError(_UNAVAILABLE)
        audio = _child(_child(payload, "data"), "audio")
        if isinstance(audio, str):
            try:
                return bytes.fromhex(audio)
            except ValueError:
                pass
    else:
        audio = _gemini_audio(payload)
    if not isinstance(audio, str) or not audio.strip():
        raise TtsUnavailableError(_UNAVAILABLE)
    return base64.b64decode(audio)


def _u32(audio_bytes: bytes | bytearray, offset_bytes: int) -> int:
    return int.from_bytes(audio_bytes[offset_bytes : offset_bytes + 4], "little")


def _wave_chunks(audio: bytes) -> Iterator[tuple[bytes, int, int, int]]:
    offset_bytes = 12
    while offset_bytes + 8 <= len(audio):
        size_bytes = _u32(audio, offset_bytes + 4)
        remaining_bytes = len(audio) - offset_bytes - 8
        yield audio[offset_bytes : offset_bytes + 4], offset_bytes, size_bytes, remaining_bytes
        if size_bytes > remaining_bytes:
            break
        offset_bytes += 8 + size_bytes + (size_bytes % 2)


def _bounded_chunk_size(size_bytes: int, remaining_bytes: int) -> int:
    return (
        size_bytes
        if 0 < size_bytes < 0xFFFFFFFF and size_bytes <= remaining_bytes
        else remaining_bytes
    )


def _normalize_wave(audio: bytes) -> tuple[bytes, int | None]:
    if len(audio) < 44 or not audio.startswith(b"RIFF") or not audio.startswith(b"WAVE", 8):
        return audio, None

    byte_rate_per_sec = 0
    patched = bytearray(audio)
    struct.pack_into("<I", patched, 4, _bounded_chunk_size(_u32(audio, 4), len(audio) - 8))
    for tag, offset_bytes, size_bytes, remaining_bytes in _wave_chunks(audio):
        if tag == b"fmt " and remaining_bytes >= 12:
            byte_rate_per_sec = _u32(audio, offset_bytes + 16)
        if tag == b"data":
            data_size_bytes = _bounded_chunk_size(size_bytes, remaining_bytes)
            struct.pack_into("<I", patched, offset_bytes + 4, data_size_bytes)
            duration_ms = (
                max(100, math.floor(data_size_bytes / byte_rate_per_sec * 1000 + 0.5))
                if data_size_bytes and byte_rate_per_sec
                else None
            )
            return bytes(patched), duration_ms
    return bytes(patched), None


def _dashscope_download_url(value: object, config: CloudTtsConfig) -> httpx.URL | None:
    if not isinstance(value, str) or not value.strip():
        return None
    url = httpx.URL(value.strip())
    if (
        url.scheme not in {"http", "https"}
        or not url.host
        or url.userinfo
        or url.fragment
        or url.port
    ):
        return None
    approved_hosts = {httpx.URL(_cloud_url(config.base_url)).host}
    approved_hosts.update(host.strip().lower() for host in config.audio_download_hosts)
    if config.region == "CN-Region":
        # The vendor can return this OSS link with an HTTP scheme. Download it through TLS.
        approved_hosts.add(_DASHSCOPE_CHINA_RESULT_HOST)
    if url.host in approved_hosts:
        return url.copy_with(scheme="https")
    return None


def _decode_dashscope_inline(data: str) -> bytes:
    audio = base64.b64decode(data)
    if audio.startswith((b"RIFF", b"ID3", b"OggS")):
        return audio
    if len(audio) >= 2 and audio[0] == 0xFF and audio[1] & 0xE0 == 0xE0:
        return audio
    if not audio:
        return b""
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setparams((1, 2, 24_000, 0, "NONE", "not compressed"))
        handle.writeframes(audio)
    return buffer.getvalue()


async def _decode_dashscope_response(
    response: httpx.Response, config: CloudTtsConfig, client: httpx.AsyncClient
) -> bytes:
    payload: object = response.json()
    error = _child(payload, "code")
    if isinstance(error, str) and error.strip():
        raise TtsUnavailableError(_UNAVAILABLE)
    audio = _child(_child(payload, "output"), "audio")
    url = _dashscope_download_url(_child(audio, "url"), config)
    if url is not None:
        download = await client.send(httpx.Request("GET", url), auth=None, follow_redirects=False)
        download.raise_for_status()
        return download.content
    data = _child(audio, "data")
    if isinstance(data, str) and data.strip():
        return _decode_dashscope_inline(data)
    raise TtsUnavailableError(_UNAVAILABLE)


def _silence() -> AudioChunk:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
        handle.writeframes(bytes(9600))
    audio = buffer.getvalue()
    return AudioChunk(audio, 300, hashlib.sha256(audio).hexdigest())


class HttpCloudTtsProvider:
    def __init__(self, config: CloudTtsConfig, client: httpx.AsyncClient) -> None:
        self.provider_name = config.id
        self._config = config
        self._client = client

    def voice_id_for(self, voice_slot: str, target_lang: str) -> str:
        for key in (f"{target_lang}:{voice_slot}", voice_slot, "default"):
            voice = self._config.voice_map.get(key, "").strip()
            if voice:
                return voice
        return _DEFAULT_VOICES[self._config.protocol]

    def _cache_identity_parts(self, voice_slot: str, target_lang: str) -> tuple[str, ...]:
        return (
            self._config.id,
            self._config.protocol,
            self._config.model_id,
            self._config.base_url.strip().rstrip("/"),
            self.voice_id_for(voice_slot, target_lang),
        )

    async def _synthesize_audio(
        self, voice: str, text: str, task_id: str, target_lang: str
    ) -> bytes:
        config = self._config
        if config.protocol == "dashscope_ws_tts":
            return await synthesize_dashscope_websocket_audio(
                base_url=config.base_url,
                api_key=config.api_key.get_secret_value().strip(),
                model_id=config.model_id,
                voice_id=voice,
                text=text,
                timeout_ms=config.timeout_ms,
            )
        spec = _request_spec(config, voice, text, task_id, target_lang)
        async with asyncio.timeout(config.timeout_ms / 1000):
            response = await self._client.post(
                spec.url,
                headers={"Content-Type": "application/json", **spec.headers},
                content=json.dumps(spec.body, separators=(",", ":")).encode(),
                follow_redirects=False,
            )
            response.raise_for_status()
            if config.protocol == "dashscope_http_tts":
                return await _decode_dashscope_response(response, config, self._client)
            return _decode_audio_response(response, config.protocol)

    async def synthesize(
        self,
        *,
        ephemeral_task_id: str,
        text: str,
        target_lang: str,
        voice_slot: str,
        emotion: str,
    ) -> AudioChunk:
        if not self._config.api_key.get_secret_value().strip():
            raise TtsUnavailableError(_UNAVAILABLE)
        clean_text = sanitize_tts_input_text(text)
        if not clean_text:
            return _silence()
        voice = self.voice_id_for(voice_slot, target_lang)
        try:
            raw_audio = await self._synthesize_audio(
                voice, clean_text, ephemeral_task_id, target_lang
            )
            audio, duration_ms = _normalize_wave(raw_audio)
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, TimeoutError):
            raise TtsUnavailableError(_UNAVAILABLE) from None
        if not audio:
            raise TtsUnavailableError(_UNAVAILABLE)
        if duration_ms is None:
            units = len(clean_text.encode("utf-16-le", "surrogatepass")) // 2
            duration_ms = min(45_000, max(800, units * 135))
        return AudioChunk(
            audio,
            duration_ms,
            hashlib.sha256(audio).hexdigest(),
            provider_used=self.provider_name,
            voice_used=voice,
        )


class _HedgedCloudTtsProvider(HedgedTtsProvider):
    def __init__(
        self,
        primary: HttpCloudTtsProvider,
        secondary: HttpCloudTtsProvider,
        *,
        hedge_ms: int,
        timeout_ms: int,
    ) -> None:
        super().__init__(primary, secondary, hedge_ms=hedge_ms, timeout_ms=timeout_ms)
        self.cloud_providers = (primary, secondary)


def public_cache_voice_identity(
    provider: TtsProvider, voice_slot: str, target_lang: str
) -> str | None:
    routes: tuple[HttpCloudTtsProvider, ...]
    if isinstance(provider, HttpCloudTtsProvider):
        routes = (provider,)
    elif isinstance(provider, _HedgedCloudTtsProvider):
        routes = provider.cloud_providers
    else:
        return None
    parts = [route._cache_identity_parts(voice_slot, target_lang) for route in routes]
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


class _RoutingPolicy(BaseModel):
    model_config = ConfigDict(frozen=True, hide_input_in_errors=True, allow_inf_nan=False)

    t_hedge_ms: int = Field(default=650, ge=1)
    t_tts_timeout_ms: int = Field(default=12_000, ge=2)
    usd_to_cny_rate: float = Field(default=7.2, gt=0)


def _load_json(path: Path) -> object:
    try:
        data: object = json.loads(path.read_text(encoding="utf-8"))
        return data
    except (OSError, ValueError, RecursionError):
        return None


def _vendor_configs(path: Path) -> tuple[CloudTtsConfig, ...]:
    vendors = _child(_load_json(path), "vendors")
    if not isinstance(vendors, list):
        return ()
    configs: dict[str, CloudTtsConfig] = {}
    for record in vendors:
        try:
            config = CloudTtsConfig.model_validate(record, strict=True)
        except ValidationError:
            continue
        configs[config.id] = config
    return tuple(configs.values())


def _routing_policy(path: Path) -> _RoutingPolicy:
    try:
        policy = _RoutingPolicy.model_validate(_load_json(path), strict=True)
        if policy.t_hedge_ms < policy.t_tts_timeout_ms:
            return policy
    except ValidationError:
        pass
    return _RoutingPolicy()


def _global_only(config: CloudTtsConfig) -> bool:
    return (
        config.preset_vendor_key.strip().lower() in _GLOBAL_ONLY_VENDORS
        or config.protocol in _GLOBAL_ONLY_PROTOCOLS
        or any(marker in config.base_url.lower() for marker in _GLOBAL_ONLY_HOST_MARKERS)
    )


def _eligible_region(config: CloudTtsConfig, region_code: str) -> bool:
    return (
        config.enabled
        and config.region in {region_code, "ALL-Regions"}
        and (region_code != "CN-Region" or not _global_only(config))
    )


def _language_family(language: str) -> str:
    normalized = language.strip().lower().replace("_", "-")
    return "yue" if normalized == "zh-hk" else normalized.split("-", 1)[0]


def _supports_language(config: CloudTtsConfig, target_lang: str) -> bool:
    family = _language_family(target_lang)
    if family in {"", "und"}:
        return True
    if config.supported_languages:
        return any(_language_family(code) == family for code in config.supported_languages)
    if config.protocol == "deepseek_tts" or config.preset_vendor_key == "deepseek_tts":
        return family in _DEEPSEEK_LANGUAGE_FAMILIES
    if config.protocol in _MULTILINGUAL_PROTOCOLS:
        return family in _MULTILINGUAL_FAMILIES
    if config.protocol in {"dashscope_http_tts", "dashscope_ws_tts"}:
        if config.model_id in {"qwen-audio-3.0-tts-flash", "qwen-audio-3.0-tts-plus"}:
            return family in {"zh", "en", "ja", "ko"}
        return family in {"zh", "en", "ja", "ko", "fr", "de", "es"}
    return family in {"zh", "en"}


def _benchmark_cost(billing: _Billing | None, usd_to_cny_rate: float) -> float:
    if billing is None:
        return math.inf
    factors = {"PER_10K_CHARS": 1.0, "PER_MINUTE_AUDIO": 10.0, "PER_1M_TOKENS": 0.03}
    cny = usd_to_cny_rate if billing.currency == "USD" else 1.0
    return round(billing.price_rate * factors[billing.billing_mode] * cny, 6)


class ConfiguredCloudTts:
    """Resolve same-region cloud vendors from the local legacy-compatible TTS vault."""

    def __init__(
        self, data_dir: Path, client: httpx.AsyncClient, *, orchestrator_url: str | None = None
    ) -> None:
        self._data_dir = data_dir
        self._client = client
        self._orchestrator_url = orchestrator_url

    async def _resolve_linked_key(self, config: CloudTtsConfig) -> CloudTtsConfig:
        if config.api_key.get_secret_value().strip():
            return config
        if self._orchestrator_url is None or not config.linked_llm_vendor_id:
            return config
        try:
            response = await self._client.post(
                f"{_cloud_url(self._orchestrator_url)}/internal/v2/vendors/resolve-linked-key",
                json={
                    "llm_vendor_id": config.linked_llm_vendor_id,
                    "expected_region": config.region,
                },
                follow_redirects=False,
            )
            response.raise_for_status()
            payload: object = response.json()
        except (TtsUnavailableError, httpx.HTTPError, httpx.InvalidURL, ValueError):
            return config
        key = _child(payload, "api_key")
        base_url = _child(payload, "base_url")
        return config.model_copy(
            update={
                "api_key": SecretStr(key.strip() if isinstance(key, str) else ""),
                "base_url": config.base_url.strip()
                or (base_url if isinstance(base_url, str) else ""),
            }
        )

    async def resolve(
        self, *, region_code: str, target_lang: str, subscription_tier: str
    ) -> TtsProvider:
        if region_code not in {"CN-Region", "Global-Region"}:
            raise TtsUnavailableError(_UNAVAILABLE)
        configs, policy = await asyncio.gather(
            asyncio.to_thread(_vendor_configs, self._data_dir / "tts_vendors.json"),
            asyncio.to_thread(_routing_policy, self._data_dir / "routing_policy.json"),
        )
        resolved = await asyncio.gather(
            *(
                self._resolve_linked_key(config)
                for config in configs
                if _eligible_region(config, region_code)
            )
        )
        eligible = [
            candidate
            for candidate in resolved
            if candidate.api_key.get_secret_value().strip()
            and _eligible_region(candidate, region_code)
        ]
        available = [config for config in eligible if _supports_language(config, target_lang)]
        chosen = sorted(
            available or eligible,
            key=lambda config: (
                _benchmark_cost(config.billing, policy.usd_to_cny_rate),
                config.priority,
                config.id,
            ),
        )[:2]
        if not chosen:
            raise TtsUnavailableError(_UNAVAILABLE)
        providers = [
            HttpCloudTtsProvider(
                config.model_copy(
                    update={
                        "timeout_ms": min(config.timeout_ms, policy.t_tts_timeout_ms),
                        "region": region_code,
                    }
                ),
                self._client,
            )
            for config in chosen
        ]
        primary, *backup = providers
        if backup:
            return _HedgedCloudTtsProvider(
                primary, backup[0], hedge_ms=policy.t_hedge_ms, timeout_ms=policy.t_tts_timeout_ms
            )
        return primary
