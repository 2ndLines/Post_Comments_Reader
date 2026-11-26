from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import aclosing
from copy import deepcopy

import httpx
import pytest
from pydantic import ValidationError

from pcr_bff.native_plan import (
    Draft,
    HttpOrchestrator,
    OrchestrateRequest,
    OrchestratorError,
    PlanCompleted,
    PlanEvent,
    PostAborted,
    SessionMeta,
)

TASK_ID = "tsk_test_native"
REGION = "Global-Region"


def _payload() -> dict[str, object]:
    return {
        "post_id": "post-1",
        "source_domain": "example.test",
        "client_cache_domain": "PRIVATE",
        "language_prefs": {
            "target_lang": "en-US",
            "passthrough_langs": ["en-US"],
            "per_post_override": "AUTO",
        },
        "director_prefs": {
            "mode": "ROUNDTABLE",
            "density_tier": "STANDARD",
            "op_must_read": True,
            "pitfall_boost": False,
            "filter_low_info": True,
        },
        "video_chapter": {
            "has_video": False,
            "video_chapter_mode": "NONE",
            "detected_audio_lang": None,
        },
        "resume_cursor": {"ephemeral_task_id": None, "last_ack_utterance_seq": 0},
        "start_unit_id": "body-1",
        "units": [
            {
                "unit_id": "body-1",
                "unit_kind": "POST_BODY",
                "author_id": "author-1",
                "is_anonymous": False,
                "parent_id": None,
                "dom_confidence": 0.5,
                "lineage_degraded": False,
                "media_only_type": "NONE",
                "upvotes": 2,
                "published_offset_hours": 0,
                "clean_text": "A canonical test post.",
                "text_sha256": "a" * 64,
            }
        ],
    }


def _meta() -> dict[str, object]:
    return {
        "event": "session_meta",
        "ephemeral_task_id": TASK_ID,
        "region_code": REGION,
        "detected_source_lang": "en-US",
        "effective_target_lang": "en-US",
        "need_translation": False,
        "override_rejected_reason": None,
        "suppress_emotions_to_neutral": True,
    }


def _draft() -> dict[str, object]:
    return {
        "event": "verified_draft",
        "ephemeral_task_id": TASK_ID,
        "utterance_seq": 1,
        "chapter_id": "main",
        "chapter_title": "Main",
        "utterance_kind": "SAME_LANG_VERBATIM",
        "unit_id": "body-1",
        "author_id": "author-1",
        "is_anonymous": False,
        "is_op": True,
        "parent_author_entity_id": "",
        "emotion": "EXCITED",
        "pause_before_ms": 100,
        "text_sha256": "a" * 64,
        "synthesized_text": "A canonical test post.",
    }


def _validate() -> OrchestrateRequest:
    return OrchestrateRequest.model_validate_json(json.dumps(_payload()))


@pytest.mark.parametrize(
    ("field", "value"),
    [("freeform_prompt", "outside contract"), ("resume_cursor", None), ("start_unit_id", None)],
)
def test_request_rejects_extra_and_explicit_null_optional_fields(field: str, value: object) -> None:
    raw = _payload() | {field: value}
    with pytest.raises(ValidationError):
        OrchestrateRequest.model_validate_json(json.dumps(raw))


def test_request_rejects_coerced_numbers_and_nested_identity_fields() -> None:
    valid = _validate()
    assert valid.units[0].upvotes == 2
    payload = _payload()
    units = payload["units"]
    assert isinstance(units, list)
    units[0]["upvotes"] = "2"
    with pytest.raises(ValidationError):
        OrchestrateRequest.model_validate_json(json.dumps(payload))
    units[0]["upvotes"] = 2
    units[0]["device_id"] = "private"
    with pytest.raises(ValidationError):
        OrchestrateRequest.model_validate_json(json.dumps(payload))


def test_orchestrator_sends_only_the_anonymous_payload_and_streams_incrementally() -> None:
    async def exercise() -> None:
        chunks = _Chunks(_meta(), _draft(), {"event": "plan_completed"})

        async def upstream(request: httpx.Request) -> httpx.Response:
            assert request.url.path == "/internal/v2/streams/plan"
            assert request.headers["accept"] == "application/x-ndjson"
            body = json.loads(request.content)
            assert set(body) == {
                "ephemeral_task_id",
                "region_code",
                "post_id",
                "target_lang",
                "passthrough_langs",
                "per_post_override",
                "director_mode",
                "density_tier",
                "op_must_read",
                "pitfall_boost",
                "filter_low_info",
                "units",
            }
            assert body["ephemeral_task_id"] == TASK_ID
            assert body["units"][0]["parent_id"] is None
            assert "dom_confidence" not in body["units"][0]
            return httpx.Response(
                200, headers={"content-type": "application/x-ndjson"}, stream=chunks
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
            bridge = HttpOrchestrator(client, "https://orchestrator.example/")
            async with aclosing(bridge.stream(TASK_ID, REGION, _validate())) as events:
                assert isinstance(await anext(events), SessionMeta)
                assert chunks.chunks_read == 1
                draft = await anext(events)
                assert isinstance(draft, Draft)
                assert draft.emotion == "NEUTRAL"
                assert draft.parent_author_entity_id is None
                assert isinstance(await anext(events), PlanCompleted)
                with pytest.raises(StopAsyncIteration):
                    await anext(events)
        assert chunks.closed

    asyncio.run(exercise())


def test_json_fallback_maps_aborted_and_completed_plans() -> None:
    base = {
        "ephemeral_task_id": TASK_ID,
        "session_meta": _meta(),
        "events": [_draft()],
        "guard_metrics": {},
    }
    results = asyncio.run(
        _events(httpx.Response(200, json=base | {"status": "COMPLETED", "abort_reason": None}))
    )
    assert [type(event) for event in results] == [SessionMeta, Draft, PlanCompleted]

    results = asyncio.run(
        _events(httpx.Response(200, json=base | {"status": "ABORTED", "abort_reason": None}))
    )
    assert len(results) == 2
    assert isinstance(results[1], PostAborted)
    assert results[1].reason == "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED"


def test_transport_errors_are_sanitized_and_include_status_only_when_available() -> None:
    hidden_body = "private fixture unavailable for logging"
    with pytest.raises(OrchestratorError, match="HTTP 503") as unavailable:
        asyncio.run(_events(httpx.Response(503, text=hidden_body)))
    assert unavailable.value.status_code == 503
    assert hidden_body not in str(unavailable.value)

    draft = deepcopy(_draft())
    draft["ephemeral_task_id"] = "tsk_other_session"
    chunks = _Chunks(_meta(), draft, {"event": "plan_completed"})
    headers = {"content-type": "application/x-ndjson"}
    with pytest.raises(OrchestratorError):
        asyncio.run(_events(httpx.Response(200, headers=headers, stream=chunks)))
    assert chunks.closed


class _Chunks(httpx.AsyncByteStream):
    def __init__(self, *rows: dict[str, object]) -> None:
        self.rows = rows
        self.chunks_read = 0
        self.closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for row in self.rows:
            self.chunks_read += 1
            yield (json.dumps(row) + "\n").encode("utf-8")

    async def aclose(self) -> None:
        self.closed = True


async def _events(response: httpx.Response) -> list[PlanEvent]:
    async def upstream(request: httpx.Request) -> httpx.Response:
        return response

    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        bridge = HttpOrchestrator(client, "https://orchestrator.example")
        return [event async for event in bridge.stream(TASK_ID, REGION, _validate())]
