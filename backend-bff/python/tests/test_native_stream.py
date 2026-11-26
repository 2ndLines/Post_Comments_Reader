from __future__ import annotations

import base64
import hmac
import json
import time
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from pcr_bff.app import create_app
from pcr_bff.native_audio import NativeAudioCache
from pcr_bff.native_audio_archive import NormalizedAudio
from pcr_bff.quota import QuotaLedger
from pcr_bff.settings import RuntimeSettings

_REGION = "Global-Region"
_AUTH = b"fixture-auth"
_HMAC = b"fixture-body"


def _headers(
    account: str, method: str = "GET", path: str = "", body: bytes = b""
) -> dict[str, str]:
    now_sec = int(time.time())
    nonce = uuid4().hex
    claims = json.dumps(
        {"sub": account, "home_region": _REGION, "tier": "FREE", "exp_sec": now_sec + 60}
    ).encode()
    token = base64.urlsafe_b64encode(claims).rstrip(b"=")
    prefix = f"{method}\n{path}\n{_REGION}\n{now_sec}\n{nonce}\n".encode()
    return {
        "Authorization": f"Bearer {token.decode()}.{hmac.digest(_AUTH, token, 'sha256').hex()}",
        "X-Trace-ID": "trace_native_stream",
        "X-Region-Code": _REGION,
        "X-Device-Attest": "fixture-attestation",
        "X-Timestamp": str(now_sec),
        "X-Nonce": nonce,
        "X-Payload-HMAC": hmac.digest(_HMAC, prefix + body, "sha256").hex(),
    }


def _unit(unit_id: str, kind: str, text: str) -> dict[str, object]:
    return {
        "unit_id": unit_id,
        "unit_kind": kind,
        "author_id": unit_id,
        "is_anonymous": False,
        "parent_id": None,
        "lineage_degraded": False,
        "media_only_type": "NONE",
        "upvotes": 1,
        "published_offset_hours": 0,
        "clean_text": text,
        "text_sha256": sha256(text.encode()).hexdigest(),
    }


def _payload(domain: str = "PRIVATE") -> dict[str, object]:
    return {
        "post_id": "preview-coffee",
        "source_domain": "www.reddit.com",
        "client_cache_domain": domain,
        "language_prefs": {
            "target_lang": "en-US",
            "passthrough_langs": ["en-US"],
            "per_post_override": "AUTO",
        },
        "director_prefs": {
            "mode": "ROUNDTABLE",
            "density_tier": "STANDARD",
            "op_must_read": True,
            "pitfall_boost": True,
            "filter_low_info": False,
        },
        "video_chapter": {
            "has_video": False,
            "video_chapter_mode": "NONE",
            "detected_audio_lang": None,
        },
        "units": [
            _unit("main", "POST_BODY", "This is a post about a coffee grinder."),
            _unit("reply", "COMMENT", "I found a finer grind worked best."),
        ],
    }


def _upstream(request: httpx.Request) -> httpx.Response:
    sent = json.loads(request.content)
    assert "user_id" not in sent
    task_id = sent["ephemeral_task_id"]
    meta = {
        "event": "session_meta",
        "ephemeral_task_id": task_id,
        "region_code": _REGION,
        "detected_source_lang": "en-US",
        "effective_target_lang": "en-US",
        "need_translation": False,
        "override_rejected_reason": None,
        "suppress_emotions_to_neutral": False,
    }
    drafts = [
        {
            "event": "verified_draft",
            "ephemeral_task_id": task_id,
            "utterance_seq": i,
            "chapter_id": f"ch_0{i}",
            "chapter_title": f"Chapter {i}",
            "utterance_kind": "SAME_LANG_VERBATIM",
            "unit_id": unit["unit_id"],
            "author_id": unit["author_id"],
            "is_anonymous": False,
            "is_op": i == 1,
            "parent_author_entity_id": None,
            "emotion": "NEUTRAL",
            "pause_before_ms": 200,
            "text_sha256": unit["text_sha256"],
            "synthesized_text": unit["clean_text"],
        }
        for i, unit in enumerate(sent["units"], 1)
    ]
    lines = (meta, *drafts, {"event": "plan_completed", "ephemeral_task_id": task_id})
    return httpx.Response(
        200,
        headers={"Content-Type": "application/x-ndjson"},
        text="\n".join(json.dumps(line) for line in lines),
    )


def _client(
    data_dir: Path, *, require_cloud_tts: bool = False, archive_public_audio: bool = False
) -> TestClient:
    app = create_app(
        RuntimeSettings(
            data_dir=data_dir,
            require_cloud_tts=require_cloud_tts,
            archive_public_audio=archive_public_audio,
            auth_secrets={_REGION: _AUTH.decode()},
            hmac_secrets={_REGION: _HMAC.decode()},
        ),
        orchestrator_transport=httpx.MockTransport(_upstream),
    )
    return TestClient(app)


def _post(
    client: TestClient, path: str, payload: dict[str, object], account: str = "listener"
) -> httpx.Response:
    body = json.dumps(payload).encode()
    response: httpx.Response = client.post(
        path, content=body, headers=_headers(account, "POST", path, body)
    )
    return response


def _events(response: httpx.Response) -> list[dict[str, object]]:
    assert response.status_code == 200, response.text
    assert response.headers["x-accel-buffering"] == "no"
    return [
        json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")
    ]


_PATH = "/v2/streams/orchestrate"


def test_private_stream_resumes_and_completion_removes_only_owned_audio(tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        events = _events(_post(client, _PATH, _payload()))
        task_id = events[0]["ephemeral_task_id"]
        utterances = [event for event in events if event["event"] == "utterance_ready"]
        assert [event["utterance_seq"] for event in utterances] == [1, 2]
        assert all("synthesized_text" not in event for event in utterances)
        descriptor = utterances[0]["audio_descriptor"]
        assert isinstance(descriptor, dict)
        url = urlsplit(descriptor["stream_url"])
        audio_path = url.path + "?" + url.query
        fetched = client.get(audio_path, headers=_headers("listener"))
        assert fetched.status_code == 200
        assert sha256(fetched.content).hexdigest() == descriptor["audio_sha256"]
        assert client.get(audio_path, headers=_headers("other")).status_code == 403

        resume = _payload() | {
            "resume_cursor": {"ephemeral_task_id": task_id, "last_ack_utterance_seq": 1}
        }
        assert _post(client, _PATH, resume, "other").status_code == 403
        replayed = _events(_post(client, _PATH, resume))
        assert [event for event in replayed if event["event"] == "utterance_ready"] == utterances[
            1:
        ]
        complete = f"/v2/streams/{task_id}/complete"
        assert _post(client, complete, {}, "other").status_code == 403
        assert _post(client, complete, {}).json() == {"completed": True, "shredded_slices": 2}
        assert client.get(audio_path, headers=_headers("listener")).status_code == 404
        assert _post(client, _PATH, resume).status_code == 410


def test_public_receipt_replays_after_restart_without_new_billing(tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        first = _events(_post(client, _PATH, _payload("PUBLIC")))
        assert first[0]["effective_cache_domain"] == "PUBLIC"
        assert first[-1]["billed_standard_duration_ms"] != 0
    with _client(tmp_path) as restarted:
        second = _events(_post(restarted, _PATH, _payload("PUBLIC") | {"start_unit_id": "reply"}))
        assert second[0]["ephemeral_task_id"] == first[0]["ephemeral_task_id"]
        assert [event["unit_id"] for event in second if event["event"] == "utterance_ready"] == [
            "reply"
        ]
        assert second[-1]["billed_standard_duration_ms"] == 0


def test_public_archive_is_served_under_a_distinct_url_without_breaking_existing_receipts(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def normalize(
        _executable: str,
        audio_bytes: bytes,
        target_lufs: float,
        target_peak_dbtp: float,
    ) -> NormalizedAudio:
        return NormalizedAudio(audio_bytes + b"archive variant", target_lufs, target_peak_dbtp)

    monkeypatch.setattr("pcr_bff.native_audio_archive.shutil.which", lambda _: "fixture-ffmpeg")
    monkeypatch.setattr("pcr_bff.native_audio_archive.normalize_public_audio", normalize)
    cache = NativeAudioCache(tmp_path)
    with _client(tmp_path, archive_public_audio=True) as client:
        first = _events(_post(client, _PATH, _payload("PUBLIC")))
        raw_path, digest = _first_audio(first)
        deadline = time.monotonic() + 3
        while cache.get_archived_public(raw_path.rsplit("/", 1)[-1]) is None:
            assert time.monotonic() < deadline, "Archive did not finish"
            time.sleep(0.02)
        second = _events(_post(client, _PATH, _payload("PUBLIC"), "second-listener"))
        archived_path, archived_digest = _first_audio(second)
        replay = _events(_post(client, _PATH, _payload("PUBLIC")))
        assert _first_audio(replay) == (raw_path, digest)
        assert archived_path != raw_path
        assert sha256(client.get(raw_path).content).hexdigest() == digest
        assert sha256(client.get(archived_path).content).hexdigest() == archived_digest


def _first_audio(events: list[dict[str, object]]) -> tuple[str, str]:
    event = next(event for event in events if event["event"] == "utterance_ready")
    descriptor = event["audio_descriptor"]
    assert isinstance(descriptor, dict)
    digest = descriptor["audio_sha256"]
    assert isinstance(digest, str)
    return urlsplit(descriptor["stream_url"]).path, digest


def test_configured_domain_exclusion_forces_private_storage(tmp_path: Path) -> None:
    (tmp_path / "routing_policy.json").write_text('{"public_domain_whitelist":[]}')
    with _client(tmp_path) as client:
        events = _events(_post(client, _PATH, _payload("PUBLIC")))
    assert events[0]["effective_cache_domain"] == "PRIVATE"
    assert not (tmp_path / "public-audio-cache").exists()


def test_exhaustion_resume_replays_handover_without_synthesizing_more(tmp_path: Path) -> None:
    QuotaLedger(tmp_path).set_remaining_quota_ms("listener", 1)
    with _client(tmp_path) as client:
        first = _events(_post(client, _PATH, _payload()))
        cursor = {"ephemeral_task_id": first[0]["ephemeral_task_id"], "last_ack_utterance_seq": 1}
        resumed = _events(_post(client, _PATH, _payload() | {"resume_cursor": cursor}))
        assert _post(client, _PATH, _payload()).status_code == 402
    assert first[-1]["event"] == "quota_exhausted_handover"
    assert resumed == [first[-1]]
    assert len([event for event in first if event["event"] == "utterance_ready"]) == 1


def test_cloud_mode_does_not_replay_preview_speech(tmp_path: Path) -> None:
    with _client(tmp_path) as preview:
        generated = _events(_post(preview, _PATH, _payload("PUBLIC")))
        assert any(event["event"] == "utterance_ready" for event in generated)
    with _client(tmp_path, require_cloud_tts=True) as cloud:
        events = _events(_post(cloud, _PATH, _payload("PUBLIC")))
    assert [event["event"] for event in events] == ["session_meta", "chapter_open"]
    assert events[-1]["earcon_cue"] == "OFFLINE_FALLBACK"


def test_concurrent_streams_do_not_both_spend_the_last_balance(tmp_path: Path) -> None:
    QuotaLedger(tmp_path).set_remaining_quota_ms("listener", 1)
    with _client(tmp_path) as client, ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(_post, client, _PATH, _payload())
        second = executor.submit(_post, client, _PATH, _payload() | {"post_id": "another-post"})
        responses = [first.result(timeout=5), second.result(timeout=5)]
    successful = [_events(response) for response in responses if response.status_code == 200]
    assert all(response.status_code in {200, 402} for response in responses)
    assert (
        sum(event["event"] == "utterance_ready" for stream in successful for event in stream) == 1
    )
