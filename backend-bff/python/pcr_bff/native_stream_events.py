from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from hashlib import sha256

from pcr_bff.native_plan import Draft, OrchestrateRequest, SessionMeta
from pcr_bff.native_tts import AudioChunk

type StreamEvent = Mapping[str, object]
_SAFE_UNIT_ID = re.compile(r"[a-zA-Z0-9_.~-]{0,128}")


def _sha_hex(text: str) -> str:
    return sha256(text.encode()).hexdigest()


def billing_receipt_key(user_id: str, request: OrchestrateRequest, target_lang: str) -> str:
    hashes = [_sha_hex(f"{unit.unit_id}:{unit.text_sha256}") for unit in request.units]
    while len(hashes) > 1:
        hashes = [
            _sha_hex(f"{left}|{right}")
            for left, right in zip(
                hashes[::2],
                (hashes + hashes[-1:])[1::2],
                strict=True,
            )
        ]
    director = request.director_prefs
    video = request.video_chapter
    prefs = json.dumps(
        {
            "director_prefs": {
                "mode": director.mode,
                "density_tier": director.density_tier,
                "op_must_read": director.op_must_read,
                "pitfall_boost": director.pitfall_boost,
                "filter_low_info": director.filter_low_info,
            },
            "per_post_override": request.language_prefs.per_post_override,
            "passthrough_langs": sorted(request.language_prefs.passthrough_langs),
            "video_chapter": {
                "has_video": video.has_video,
                "video_chapter_mode": video.video_chapter_mode,
                "detected_audio_lang": video.detected_audio_lang,
            },
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return _sha_hex("||".join((user_id, request.post_id, hashes[0], target_lang, _sha_hex(prefs))))


def opening_events(
    task_id: str, region: str, cache_domain: str, request: OrchestrateRequest, meta: SessionMeta
) -> list[StreamEvent]:
    events: list[StreamEvent] = [
        {
            "event": "session_meta",
            "ephemeral_task_id": task_id,
            "detected_source_lang": meta.detected_source_lang,
            "effective_target_lang": meta.effective_target_lang,
            "need_translation": meta.need_translation,
            "effective_cache_domain": cache_domain,
            "compliance_flags": {
                "ai_generated_disclosure": True,
                "deep_synthesis_watermark": region == "CN-Region",
            },
            "override_rejected_reason": meta.override_rejected_reason,
        }
    ]
    if request.video_chapter.has_video:
        mode = request.video_chapter.video_chapter_mode
        events.append(
            {
                "event": "video_chapter_directive",
                "chapter_id": "ch_00",
                "directive": "PLAY_NATIVE_TRACK" if mode == "NATIVE_TRACK" else mode,
                "fallback_notice": None,
            }
        )
    return events


@dataclass(frozen=True, slots=True)
class PlannedUtterance:
    seq: int
    draft: Draft
    voice_slot: str
    bridge: bool = False

    @property
    def utterance_id(self) -> str:
        unit_id = self.draft.unit_id
        suffix = unit_id if _SAFE_UNIT_ID.fullmatch(unit_id) else _sha_hex(unit_id)
        return f"utt_{self.seq}_{'bridge' if self.bridge else suffix}"


def utterance_ready_event(
    item: PlannedUtterance, url: str, chunk: AudioChunk, max_pause_ms: int
) -> StreamEvent:
    draft = item.draft
    event: dict[str, object] = {
        "event": "utterance_ready",
        "utterance_seq": item.seq,
        "utterance_id": item.utterance_id,
        "chapter_id": draft.chapter_id,
        "utterance_kind": draft.utterance_kind,
        "voice_slot": item.voice_slot,
        "emotion": draft.emotion,
        "pause_before_ms": min(max_pause_ms, draft.pause_before_ms),
        "audio_descriptor": {
            "stream_url": url,
            "duration_ms": chunk.duration_ms,
            "audio_sha256": chunk.audio_sha256,
        },
    }
    match draft.utterance_kind:
        case "SAME_LANG_VERBATIM":
            event.update(unit_id=draft.unit_id, text_sha256=draft.text_sha256)
        case "CROSS_LANG_TRANSLATED":
            event.update(
                unit_id=draft.unit_id,
                source_text_sha256=draft.text_sha256,
                translated_tts_text=draft.synthesized_text,
            )
        case "HOST_TRANSITION":
            event["host_text"] = (draft.synthesized_text.strip() or "...")[:300]
        case "MEDIA_NOTICE":
            event.update(unit_id=draft.unit_id, notice_text=draft.synthesized_text)
    return event


def handover_event(seq: int, drafts: Sequence[Draft]) -> StreamEvent:
    return {
        "event": "quota_exhausted_handover",
        "completed_utterance_seq": seq,
        "remaining_quota_ms": 0,
        "handover_units": [
            {
                "unit_id": draft.unit_id,
                "utterance_kind": draft.utterance_kind,
                "text_sha256": draft.text_sha256,
                "translated_tts_text": (
                    draft.synthesized_text
                    if draft.utterance_kind == "CROSS_LANG_TRANSLATED"
                    else None
                ),
            }
            for draft in drafts
            if draft.utterance_kind
            in {
                "SAME_LANG_VERBATIM",
                "CROSS_LANG_TRANSLATED",
            }
        ],
    }


def sse_frame(event: StreamEvent) -> bytes:
    data = json.dumps(dict(event), ensure_ascii=False, separators=(",", ":"))
    return f"event: {event['event']}\ndata: {data}\n\n".encode()
