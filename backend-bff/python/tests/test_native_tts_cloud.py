import asyncio
import base64
import hashlib
import io
import json
import struct
import wave
from pathlib import Path

import httpx
import pytest
from pydantic import SecretStr

from pcr_bff.native_tts import AudioChunk, TtsUnavailableError
from pcr_bff.native_tts_cloud import (
    CloudTtsConfig,
    ConfiguredCloudTts,
    HttpCloudTtsProvider,
    public_cache_voice_identity,
)

_INPUT = {
    "ephemeral_task_id": "tsk_fixture",
    "text": "Hello from this fixture.",
    "target_lang": "en-US",
    "voice_slot": "HOST_PRIMARY",
    "emotion": "NEUTRAL",
}


def _record(vendor_id: str, protocol: str, base_url: str, **extra: object) -> dict[str, object]:
    return {
        "id": vendor_id,
        "protocol": protocol,
        "base_url": base_url,
        "model_id": "fixture-model",
        "region": "ALL-Regions",
        "enabled": True,
        "api_key": "fixture-cloud-token",
        "priority": 4,
        "voice_map": {"default": "backup", "HOST_PRIMARY": "regular", "en-US:HOST_PRIMARY": "us"},
        **extra,
    }


def _wav() -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
        handle.writeframes(bytes(48_000))
    return buffer.getvalue()


def test_openai_dispatch_uses_language_scoped_voice_and_keeps_errors_redacted() -> None:
    async def exercise() -> None:
        content = b"ID3 fixture data"

        def handle(request: httpx.Request) -> httpx.Response:
            assert request.url == "https://speech.example/v1/audio/speech"
            assert request.headers["Authorization"] == "Bearer fixture-cloud-token"
            assert json.loads(request.content) == {
                "model": "fixture-model",
                "input": "Hello from this fixture.",
                "voice": "us",
                "response_format": "mp3",
            }
            return httpx.Response(200, content=content)

        config = CloudTtsConfig.model_validate(
            _record("speaker-one", "openai_speech", "https://speech.example/v1/")
        )
        assert "fixture-cloud-token" not in repr(config)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            chunk = await HttpCloudTtsProvider(config, client).synthesize(**_INPUT)
            assert chunk == AudioChunk(content, 3240, hashlib.sha256(content).hexdigest())

        def rejected(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(401, text="upstream echoed fixture-cloud-token")

        async with httpx.AsyncClient(transport=httpx.MockTransport(rejected)) as client:
            with pytest.raises(TtsUnavailableError) as exc:
                await HttpCloudTtsProvider(config, client).synthesize(**_INPUT)
        assert "fixture-cloud-token" not in str(exc.value)

    asyncio.run(exercise())


def test_deepseek_repairs_streaming_wave_header_before_hashing_and_billing() -> None:
    async def exercise() -> None:
        fixed_wav = _wav()
        streamed = bytearray(fixed_wav)
        struct.pack_into("<I", streamed, 4, 0xFFFFFFFF)
        struct.pack_into("<I", streamed, 40, 0)

        def handle(request: httpx.Request) -> httpx.Response:
            assert request.url == "https://ds.example/v1/tools/tts"
            assert json.loads(request.content) == {
                "text": "Hello from this fixture.",
                "voice_id": "us",
                "format": "wav",
                "filter_markdown": True,
            }
            return httpx.Response(200, content=bytes(streamed))

        config = CloudTtsConfig.model_validate(
            _record("speaker-two", "deepseek_tts", "https://ds.example/v1/tools/tts")
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            chunk = await HttpCloudTtsProvider(config, client).synthesize(**_INPUT)
        assert chunk == AudioChunk(fixed_wav, 1500, hashlib.sha256(fixed_wav).hexdigest())

    asyncio.run(exercise())


def test_cloud_cache_identity_binds_effective_voice_and_model_but_not_credentials() -> None:
    config = CloudTtsConfig.model_validate(
        _record("speaker-cache", "openai_speech", "https://speech.example/v1")
    )

    async def exercise() -> None:
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(lambda _: httpx.Response(200))
        ) as client:
            original = HttpCloudTtsProvider(config, client)
            rotated = HttpCloudTtsProvider(
                config.model_copy(update={"api_key": SecretStr("rotated")}), client
            )
            upgraded = HttpCloudTtsProvider(
                config.model_copy(update={"model_id": "next-model"}), client
            )
            current = public_cache_voice_identity(original, "HOST_PRIMARY", "en-US")
            assert current == public_cache_voice_identity(rotated, "HOST_PRIMARY", "en-US")
            assert current != public_cache_voice_identity(upgraded, "HOST_PRIMARY", "en-US")
            assert current != public_cache_voice_identity(original, "HOST_PRIMARY", "en-GB")
            assert current is not None and len(current) == 64

    asyncio.run(exercise())


def test_persisted_vendors_select_language_and_cost_without_cross_region(tmp_path: Path) -> None:
    async def exercise() -> None:
        calls: list[str] = []
        vault = tmp_path / "tts_vendors.json"
        vault.write_text(
            json.dumps(
                {
                    "version": 1,
                    "vendors": [
                        _record("other", "openai_speech", "https://api.openai.com/v1"),
                        _record(
                            "wrong-lang",
                            "deepseek_tts",
                            "https://en.example/v1",
                            supported_languages=["en-US"],
                        ),
                        _record(
                            "higher-cost",
                            "deepseek_tts",
                            "https://expensive.example/v1",
                            supported_languages=["ja-JP"],
                            priority=1,
                            billing={
                                "currency": "CNY",
                                "billing_mode": "PER_MINUTE_AUDIO",
                                "price_rate": 2,
                            },
                        ),
                        _record(
                            "lower-cost",
                            "deepseek_tts",
                            "https://better.example/v1",
                            supported_languages=["ja-JP"],
                            priority=12,
                            billing={
                                "currency": "CNY",
                                "billing_mode": "PER_MINUTE_AUDIO",
                                "price_rate": 0.5,
                            },
                        ),
                    ],
                }
            ),
            encoding="utf-8",
        )

        def handle(request: httpx.Request) -> httpx.Response:
            calls.append(request.url.host)
            return httpx.Response(200, content=_wav())

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            factory = ConfiguredCloudTts(tmp_path, client)
            provider = await factory.resolve(
                region_code="CN-Region", target_lang="ja-JP", subscription_tier="PLUS"
            )
            result = await provider.synthesize(**(_INPUT | {"target_lang": "ja-JP"}))
            assert result.duration_ms == 1500
            assert calls == ["better.example"]

            vault.write_text(json.dumps({"version": 1, "vendors": []}), encoding="utf-8")
            with pytest.raises(TtsUnavailableError):
                await factory.resolve(
                    region_code="CN-Region", target_lang="ja-JP", subscription_tier="PLUS"
                )

    asyncio.run(exercise())


@pytest.mark.parametrize(
    ("protocol", "path", "auth_header", "auth_value"),
    [
        ("elevenlabs", b"/v1/text-to-speech/voice%2Ffixture", "xi-api-key", "fixture-cloud-token"),
        ("volcengine_http", b"/api/v1/tts", "authorization", "Bearer;fixture-cloud-token"),
        ("minimax_t2a", b"/v1/t2a_v2?GroupId=group", "authorization", "Bearer fixture-cloud-token"),
        ("gemini_tts", b"/v1beta/interactions", "x-goog-api-key", "fixture-cloud-token"),
    ],
)
def test_vendor_specific_wire_shapes_and_binary_decoders(
    protocol: str, path: bytes, auth_header: str, auth_value: str
) -> None:
    audio = _wav()
    encoded_audio = base64.b64encode(audio).decode()
    config = CloudTtsConfig.model_validate(
        _record(
            "speaker-three",
            protocol,
            "https://speech.example",
            voice_map={"default": "voice/fixture"},
            model_id="models/fixture-model",
            app_id="fixture-app",
            group_id="group",
        )
    )

    def handle(request: httpx.Request) -> httpx.Response:
        assert request.url.raw_path == path
        assert request.headers[auth_header] == auth_value
        body = json.loads(request.content)
        if protocol == "elevenlabs":
            assert body == {"text": "Hello from this fixture.", "model_id": "models/fixture-model"}
            return httpx.Response(200, content=audio)
        if protocol == "volcengine_http":
            assert body["user"] == {"uid": "tsk_fixture"}
            assert body["request"]["reqid"] == "tsk_fixture"
            assert body["app"]["appid"] == "fixture-app"
            return httpx.Response(200, json={"code": 3000, "data": encoded_audio})
        if protocol == "minimax_t2a":
            assert body["voice_setting"]["voice_id"] == "voice/fixture"
            return httpx.Response(
                200, json={"base_resp": {"status_code": 0}, "data": {"audio": audio.hex()}}
            )
        assert body["model"] == "fixture-model"
        assert body["store"] is False
        assert body["generation_config"] == {"speech_config": [{"voice": "voice/fixture"}]}
        return httpx.Response(
            200,
            json={
                "steps": [
                    {"type": "model_output", "content": [{"type": "audio", "data": encoded_audio}]}
                ],
            },
        )

    async def synthesize() -> AudioChunk:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            return await HttpCloudTtsProvider(config, client).synthesize(**_INPUT)

    assert asyncio.run(synthesize()) == AudioChunk(audio, 1500, hashlib.sha256(audio).hexdigest())


def test_linked_key_resolution_is_internal_and_region_scoped(tmp_path: Path) -> None:
    record = _record(
        "linked",
        "deepseek_tts",
        "",
        api_key="",
        linked_llm_vendor_id="fixture-linked-id",
        region="CN-Region",
    )
    (tmp_path / "tts_vendors.json").write_text(json.dumps({"vendors": [record]}), encoding="utf-8")
    requests: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request.url.path)
        if request.url.host == "orchestrator.fixture":
            assert json.loads(request.content) == {
                "llm_vendor_id": "fixture-linked-id",
                "expected_region": "CN-Region",
            }
            assert "Authorization" not in request.headers
            return httpx.Response(
                200,
                json={
                    "api_key": "fixture-linked-key",
                    "base_url": "https://regional.fixture/v1",
                },
            )
        assert request.url.host == "regional.fixture"
        assert request.headers["Authorization"] == "Bearer fixture-linked-key"
        return httpx.Response(200, content=_wav())

    async def exercise() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            factory = ConfiguredCloudTts(
                tmp_path, client, orchestrator_url="http://orchestrator.fixture"
            )
            with pytest.raises(TtsUnavailableError):
                await factory.resolve(
                    region_code="Global-Region", target_lang="en-US", subscription_tier="FREE"
                )
            assert requests == []
            provider = await factory.resolve(
                region_code="CN-Region", target_lang="en-US", subscription_tier="FREE"
            )
            assert (await provider.synthesize(**_INPUT)).duration_ms == 1500
            assert requests == ["/internal/v2/vendors/resolve-linked-key", "/v1/tools/tts"]

    asyncio.run(exercise())


def test_dashscope_multimodal_downloads_documented_signed_audio_without_provider_key() -> None:
    config = CloudTtsConfig.model_validate(
        _record(
            "dashscope-fixture",
            "dashscope_http_tts",
            "https://dashscope.fixture/api/v1",
            region="CN-Region",
            model_id="qwen3-tts-flash",
        )
    )
    audio = _wav()
    result_host = "dashscope-result-bj.oss-cn-beijing.aliyuncs.com"

    def handle(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            assert request.url.path.endswith("/services/aigc/multimodal-generation/generation")
            assert json.loads(request.content)["input"]["language_type"] == "Japanese"
            assert request.headers["Authorization"] == "Bearer fixture-cloud-token"
            return httpx.Response(
                200,
                json={
                    "output": {
                        "audio": {
                            "url": f"http://{result_host}/fixture.wav?Signature=fixture-signature",
                            "data": "YQ==",
                        }
                    }
                },
            )
        assert request.url == f"https://{result_host}/fixture.wav?Signature=fixture-signature"
        assert "Authorization" not in request.headers
        assert "Cookie" not in request.headers
        return httpx.Response(200, content=audio)

    async def synthesize() -> AudioChunk:
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handle),
            headers={"Cookie": "fixture-only"},
        ) as client:
            return await HttpCloudTtsProvider(config, client).synthesize(
                **(_INPUT | {"target_lang": "ja-JP"})
            )

    assert asyncio.run(synthesize()) == AudioChunk(audio, 1500, hashlib.sha256(audio).hexdigest())


def test_dashscope_speech_synthesizer_wraps_inline_pcm_and_ignores_unconfigured_audio_host() -> (
    None
):
    config = CloudTtsConfig.model_validate(
        _record(
            "dashscope-fixture",
            "dashscope_http_tts",
            "https://dashscope.fixture/api/v1",
            model_id="qwen-audio-3.1-tts-flash",
        )
    )
    audio = bytes(48_000)

    def handle(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path.endswith("/services/audio/tts/SpeechSynthesizer")
        assert json.loads(request.content)["input"] == {
            "text": _INPUT["text"],
            "voice": "regular",
            "format": "mp3",
            "sample_rate": 24000,
            "enable_markdown_filter": True,
            "language_hints": ["ja"],
        }
        return httpx.Response(
            200,
            json={
                "output": {
                    "audio": {
                        "url": "https://unconfigured.fixture/fixture.wav",
                        "data": base64.b64encode(audio).decode(),
                    }
                }
            },
        )

    async def synthesize() -> AudioChunk:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            return await HttpCloudTtsProvider(config, client).synthesize(
                **(_INPUT | {"target_lang": "ja-JP"})
            )

    result = asyncio.run(synthesize())
    assert result.duration_ms == 1000
    with wave.open(io.BytesIO(result.audio_bytes)) as wav:
        assert wav.getframerate() == 24_000
        assert wav.readframes(wav.getnframes()) == audio
