from collections.abc import Sequence
from hashlib import sha256

from pcr_bff.native_plan import Draft, OrchestrateRequest
from pcr_bff.native_stream_events import PlannedUtterance

_ANONYMOUS = {"", "anon", "anonymous", "[deleted]", "deleted", "匿名", "匿名用户"}
_HOST_KINDS = {"HOST_TRANSITION", "MEDIA_NOTICE"}


def _entity(draft: Draft) -> str:
    if draft.is_anonymous or draft.author_id.strip().lower() in _ANONYMOUS:
        return f"anon_{draft.unit_id}"
    prefix = "op" if draft.is_op else "auth"
    return f"{prefix}_{draft.author_id}"


def _hash32(text: str) -> int:
    return int.from_bytes(sha256(text.encode()).digest()[:4], "big")


def _connect(graph: dict[str, set[str]], left: str, right: str | None) -> None:
    if right is not None and left != right and not right.startswith("op_"):
        graph[left].add(right)
        graph.setdefault(right, set()).add(left)


def _conflicts(drafts: Sequence[Draft], request: OrchestrateRequest) -> dict[str, set[str]]:
    degraded = {unit.unit_id for unit in request.units if unit.lineage_degraded}
    graph: dict[str, set[str]] = {}
    previous: str | None = None
    for draft in drafts:
        entity = _entity(draft)
        if draft.utterance_kind in _HOST_KINDS or entity.startswith("op_"):
            previous = None
            continue
        graph.setdefault(entity, set())
        if draft.unit_id not in degraded:
            _connect(graph, entity, draft.parent_author_entity_id)
        _connect(graph, entity, previous)
        previous = entity
    return graph


def _colors(graph: dict[str, set[str]], post_id: str, pool: int) -> dict[str, int]:
    colors: dict[str, int] = {}
    for entity in sorted(graph, key=lambda key: (-len(graph[key]), _hash32(key), key)):
        used = {colors[neighbor] for neighbor in graph[entity] if neighbor in colors}
        seed = _hash32(f"{post_id}|{entity}") % pool
        candidates = ((seed + offset) % pool for offset in range(pool))
        colors[entity] = next((color for color in candidates if color not in used), seed)
    return colors


def _slot(draft: Draft, colors: dict[str, int], post_id: str, pool: int) -> str:
    if draft.utterance_kind in _HOST_KINDS:
        return "HOST_PRIMARY"
    entity = _entity(draft)
    if entity.startswith("op_"):
        return "OP_DEDICATED"
    color = colors.get(entity, _hash32(f"{post_id}|{entity}") % pool)
    return f"NETIZEN_SLOT_{color}"


def assign_fast_voice(draft: Draft, post_id: str, pool: int, seq: int) -> PlannedUtterance:
    return PlannedUtterance(seq, draft, _slot(draft, {}, post_id, pool))


def assign_comment_voices(
    drafts: Sequence[Draft],
    request: OrchestrateRequest,
    pool: int,
    first_seq: int,
    previous_slot: str | None,
    target_lang: str,
    pause_turn_ms: int,
) -> list[PlannedUtterance]:
    items: list[PlannedUtterance] = []
    colors = _colors(_conflicts(drafts, request), request.post_id, pool)
    text = (
        "接下来继续听另一位参与者的补充视角。"
        if target_lang.startswith("zh-")
        else "Let us hear another participant perspective from the thread."
    )
    for draft in drafts:
        slot = _slot(draft, colors, request.post_id, pool)
        if slot.startswith("NETIZEN_SLOT_") and slot == previous_slot:
            bridge = draft.model_copy(
                update={
                    "utterance_kind": "HOST_TRANSITION",
                    "synthesized_text": text,
                    "pause_before_ms": pause_turn_ms,
                    "emotion": "NEUTRAL",
                }
            )
            items.append(PlannedUtterance(first_seq + len(items), bridge, "HOST_PRIMARY", True))
        items.append(PlannedUtterance(first_seq + len(items), draft, slot))
        previous_slot = slot
    return items
