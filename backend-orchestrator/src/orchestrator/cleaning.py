from __future__ import annotations

import hashlib
import html
import re
from collections.abc import Sequence

from orchestrator.contracts import (
    ANONYMOUS_AUTHOR_SENTINELS,
    CanonicalUnitModel,
    MediaOnlyType,
)
from orchestrator.workbench_models import (
    CleanTestResponse,
    RawCleanItemInput,
    UnitCleaningReport,
)

_SCRIPT_STYLE_RE = re.compile(r"<(script|style)\b[^>]*>[\s\S]*?</\1>", re.IGNORECASE)
_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_BLOCK_TAG_RE = re.compile(r"</?(?:br|p|div|li|tr|blockquote|h[1-6])\b[^>]*>", re.IGNORECASE)
_ANY_HTML_TAG_RE = re.compile(r"<[^>]+>")
_ESCAPED_TAG_RE = re.compile(r"&lt;/?[a-zA-Z_:!][^&]*?&gt;")
_CTRL_ZW_BIDI_RE = re.compile(
    r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f"
    r"\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]"
)
_WHITESPACE_RE = re.compile(r"\s+")
_PURE_IMAGE_PLACEHOLDER_RE = re.compile(
    r"^(?:\[(?:图片|image|img|photo|贴图)\]|!\[[^\]]*\]\([^)]*\))$",
    re.IGNORECASE,
)


def compute_unit_sha256(unit_id: str, author_id: str, clean_text: str) -> str:
    """Compute canonical SHA-256 hex digest over unit_id||author_id||clean_text."""
    canonical = f"{unit_id}||{author_id}||{clean_text}"
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _strip_markup_and_controls(raw_text: str) -> tuple[str, bool, bool]:
    had_img_tag = bool(_IMG_TAG_RE.search(raw_text))
    had_ctrl_or_bidi = bool(_CTRL_ZW_BIDI_RE.search(raw_text))
    had_markup = bool(
        _SCRIPT_STYLE_RE.search(raw_text)
        or _ANY_HTML_TAG_RE.search(raw_text)
        or _ESCAPED_TAG_RE.search(raw_text)
    )

    stage = _SCRIPT_STYLE_RE.sub(" ", raw_text)
    stage = _IMG_TAG_RE.sub(" ", stage)
    stage = _ESCAPED_TAG_RE.sub(" ", stage)
    stage = _BLOCK_TAG_RE.sub(" ", stage)
    stage = _ANY_HTML_TAG_RE.sub("", stage)
    unescaped = html.unescape(stage)
    had_entity = unescaped != stage
    stage = _ANY_HTML_TAG_RE.sub(" ", unescaped)
    stage = _CTRL_ZW_BIDI_RE.sub("", stage)
    cleaned = _WHITESPACE_RE.sub(" ", stage).strip()
    cleaned = cleaned[:32768]

    stripped_any = (
        had_ctrl_or_bidi
        or had_markup
        or had_entity
        or (cleaned != raw_text.strip())
    )
    return cleaned, stripped_any, had_img_tag


def _resolve_media_and_text(
    cleaned_text: str,
    item: RawCleanItemInput,
    had_img_tag: bool,
) -> tuple[str, MediaOnlyType]:
    is_placeholder = bool(_PURE_IMAGE_PLACEHOLDER_RE.match(cleaned_text))
    if is_placeholder:
        return "", "IMAGE"
    explicit_img = item.has_image or item.media_only_type == "IMAGE" or had_img_tag
    if explicit_img and not cleaned_text:
        return "", "IMAGE"
    if item.media_only_type == "IMAGE":
        return cleaned_text, "IMAGE"
    return cleaned_text, "NONE"


def _resolve_lineage(
    item: RawCleanItemInput,
    tau_lineage: float,
) -> tuple[str | None, bool]:
    low_conf = item.dom_confidence < tau_lineage
    degraded = bool(item.lineage_degraded or low_conf)
    raw_parent = (item.parent_id or "").strip() or None
    if raw_parent is None:
        return None, degraded
    if degraded:
        return None, True
    return raw_parent, False


def _clean_single_item(
    item: RawCleanItemInput,
    index_num: int,
    tau_lineage: float,
) -> tuple[CanonicalUnitModel, UnitCleaningReport]:
    unit_id = (item.unit_id or "").strip() or f"u_item_{index_num:04d}"
    is_anon = bool(item.is_anonymous)
    raw_author = (item.author_id or "").strip()
    if not raw_author:
        raw_author = "anonymous" if is_anon else f"author_{index_num:04d}"
    if raw_author.lower() in ANONYMOUS_AUTHOR_SENTINELS:
        is_anon = True

    source_str = item.raw_text if item.raw_text is not None else (item.clean_text or "")
    char_before = len(source_str)
    cleaned_text, stripped_flag, had_img = _strip_markup_and_controls(source_str)
    final_text, media_type = _resolve_media_and_text(cleaned_text, item, had_img)
    resolved_parent, lineage_degraded = _resolve_lineage(item, tau_lineage)
    digest = compute_unit_sha256(unit_id, raw_author, final_text)

    unit = CanonicalUnitModel(
        unit_id=unit_id,
        unit_kind=item.unit_kind,
        author_id=raw_author,
        is_anonymous=is_anon,
        parent_id=resolved_parent,
        lineage_degraded=lineage_degraded,
        media_only_type=media_type,
        upvotes=item.upvotes,
        published_offset_hours=item.published_offset_hours,
        clean_text=final_text,
        text_sha256=digest,
    )
    report = UnitCleaningReport(
        unit_id=unit_id,
        stripped_html_or_ctrl=stripped_flag,
        lineage_degraded=lineage_degraded,
        media_only_type=media_type,
        char_count_before=char_before,
        char_count_after=len(final_text),
    )
    return unit, report


def clean_raw_items(
    raw_items: Sequence[RawCleanItemInput],
    *,
    tau_lineage: float = 0.85,
    start_index: int = 1,
) -> CleanTestResponse:
    """Deterministically clean raw items into CanonicalUnitModel records with reports."""
    units: list[CanonicalUnitModel] = []
    reports: list[UnitCleaningReport] = []
    for offset, raw_item in enumerate(raw_items):
        unit, report = _clean_single_item(raw_item, start_index + offset, tau_lineage)
        units.append(unit)
        reports.append(report)
    return CleanTestResponse(cleaned_units=tuple(units), cleaning_report=tuple(reports))


def merge_units_deduplicated(
    existing: Sequence[CanonicalUnitModel],
    incoming: Sequence[RawCleanItemInput],
    *,
    tau_lineage: float = 0.85,
    max_units: int = 5000,
) -> tuple[tuple[CanonicalUnitModel, ...], int, int]:
    """Clean incoming items and merge into existing units deduplicated by unit_id."""
    ordered_ids: list[str] = [u.unit_id for u in existing]
    by_id: dict[str, CanonicalUnitModel] = {u.unit_id: u for u in existing}
    cleaned = clean_raw_items(
        incoming, tau_lineage=tau_lineage, start_index=len(existing) + 1
    ).cleaned_units

    added_count = 0
    deduplicated_count = 0
    for unit in cleaned:
        if unit.unit_id in by_id:
            by_id[unit.unit_id] = unit
            deduplicated_count += 1
        elif len(ordered_ids) < max_units:
            ordered_ids.append(unit.unit_id)
            by_id[unit.unit_id] = unit
            added_count += 1

    merged = tuple(by_id[uid] for uid in ordered_ids)
    return merged, added_count, deduplicated_count
