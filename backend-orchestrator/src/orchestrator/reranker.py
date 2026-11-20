from __future__ import annotations

import math
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass

from pydantic import BaseModel, ConfigDict

from orchestrator.contracts import (
    ANONYMOUS_AUTHOR_SENTINELS,
    CanonicalUnitModel,
    DensityTier,
    RerankerParams,
    SelectionParams,
    compute_normalized_char_entropy_density,
)

_PITFALL_KEYWORDS: tuple[str, ...] = (
    # Chinese
    "避坑",
    "踩坑",
    "实测",
    "警告",
    "慎买",
    "慎用",
    "慎入",
    "翻车",
    "千万别",
    "切忌",
    "勘误",
    "更正",
    "纠正",
    "反驳",
    "误区",
    "误导",
    "隐患",
    "缺陷",
    "故障",
    "漏水",
    "渗水",
    "漏电",
    "掉电",
    "烧蚀",
    "恰恰相反",
    "事实上",
    "不属实",
    "别信",
    "不建议",
    "骗局",
    # English
    "warning",
    "caution",
    "pitfall",
    "caveat",
    "watch out",
    "be careful",
    "correction",
    "rebuttal",
    "debunk",
    "misleading",
    "inaccurate",
    "contrary",
    "defect",
    "recall",
    "scam",
    "beware",
    "do not buy",
    "don't buy",
    "don't recommend",
    "leaks",
    "failed",
    # Japanese
    "注意",
    "実測",
    "検証",
    "落とし穴",
    "地雷",
    "不具合",
    "欠陥",
    "訂正",
    "誤り",
    "おすすめしない",
    # Korean
    "주의",
    "경고",
    "실측",
    "함정",
    "결함",
    "오류",
    "정정",
    "비추천",
    # Thai
    "ระวัง",
    "คำเตือน",
    "ข้อควรระวัง",
    "ทดสอบจริง",
    "ปัญหา",
    "ผิดพลาด",
    # Spanish / French / German
    "advertencia",
    "corrección",
    "defecto",
    "avertissement",
    "piège",
    "défaut",
    "achtung",
    "warnung",
    "fehler",
    "korrektur",
)


class ScoredComment(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    unit: CanonicalUnitModel
    score: float
    u_score: float
    d_score: float
    v_score: float
    t_score: float
    gamma_i: float
    b_i: float
    is_op: bool


class RerankOutcome(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    selected: tuple[ScoredComment, ...]
    filtered_out_unit_ids: tuple[str, ...]


@dataclass(frozen=True)
class _UnitVector:
    weights: dict[str, float]
    is_empty: bool


@dataclass(frozen=True)
class _PreparedCandidate:
    original_index: int
    unit: CanonicalUnitModel
    u_score: float
    d_score: float
    t_score: float
    gamma_i: float
    b_i: float
    is_op: bool
    vector: _UnitVector


def _is_anonymous_unit(unit: CanonicalUnitModel) -> bool:
    if unit.is_anonymous:
        return True
    return unit.author_id.strip().lower() in ANONYMOUS_AUTHOR_SENTINELS


def detect_pitfall_or_rebuttal(text: str) -> bool:
    """Detect multilingual pitfall warnings, field-test caveats, or factual rebuttals."""
    lowered = text.lower()
    return any(kw in lowered for kw in _PITFALL_KEYWORDS)


def _extract_char_ngram_counts(text: str) -> Counter[str]:
    compact = "".join(ch.lower() for ch in text if not ch.isspace())
    n_len = len(compact)
    if n_len == 0:
        return Counter()
    if n_len == 1:
        return Counter({compact: 1})
    grams: list[str] = [compact[i : i + 2] for i in range(n_len - 1)]
    if n_len >= 3:
        grams.extend(compact[i : i + 3] for i in range(n_len - 2))
    return Counter(grams)


def _build_normalized_vector(text: str) -> _UnitVector:
    counts = _extract_char_ngram_counts(text)
    if not counts:
        return _UnitVector(weights={}, is_empty=True)
    norm = math.sqrt(sum(float(v * v) for v in counts.values()))
    if norm <= 0.0:
        return _UnitVector(weights={}, is_empty=True)
    return _UnitVector(
        weights={k: v / norm for k, v in counts.items()},
        is_empty=False,
    )


def _cosine_vecs(vec_a: _UnitVector, vec_b: _UnitVector) -> float:
    if vec_a.is_empty and vec_b.is_empty:
        return 1.0
    if vec_a.is_empty or vec_b.is_empty:
        return 0.0
    if len(vec_a.weights) > len(vec_b.weights):
        vec_a, vec_b = vec_b, vec_a
    dot = sum(w * vec_b.weights.get(k, 0.0) for k, w in vec_a.weights.items())
    return max(0.0, min(1.0, dot))


def compute_char_ngram_cosine(text_a: str, text_b: str) -> float:
    """Language-agnostic character n-gram cosine similarity in [0, 1]."""
    return _cosine_vecs(_build_normalized_vector(text_a), _build_normalized_vector(text_b))


def _compute_u_score(upvotes: int, upvotes_max: int) -> float:
    if upvotes_max <= 0:
        return 0.0
    non_neg = max(0, upvotes)
    val = math.log1p(non_neg) / math.log1p(upvotes_max)
    return max(0.0, min(1.0, val))


def _compute_t_score(offset_hours: float, t_half_hours: float) -> float:
    dt_hours = max(0.0, offset_hours)
    val = dt_hours / (dt_hours + t_half_hours)
    return max(0.0, min(val, 1.0 - 1e-12))


def _resolve_weights_and_limit(
    density_tier: DensityTier,
    reranker_params: RerankerParams,
    selection_params: SelectionParams,
) -> tuple[float, float, float, float, int]:
    if density_tier == "BRIEF":
        return (
            reranker_params.w_u,
            reranker_params.w_d,
            reranker_params.w_s,
            reranker_params.w_t,
            selection_params.n_brief,
        )
    if density_tier == "DEEP":
        return (
            reranker_params.deep_w_u,
            reranker_params.deep_w_d,
            reranker_params.deep_w_s,
            reranker_params.deep_w_t,
            selection_params.n_deep,
        )
    return (
        reranker_params.w_u,
        reranker_params.w_d,
        reranker_params.w_s,
        reranker_params.w_t,
        selection_params.n_max,
    )


def _prepare_candidates(
    comments: Sequence[CanonicalUnitModel],
    post_author_id: str | None,
    density_tier: DensityTier,
    op_must_read: bool,
    pitfall_boost: bool,
    filter_low_info: bool,
    reranker_params: RerankerParams,
) -> tuple[list[_PreparedCandidate], list[str]]:
    only_comments = [u for u in comments if u.unit_kind == "COMMENT"]
    d_scores = [
        compute_normalized_char_entropy_density(u.clean_text, reranker_params.l_sat)
        for u in only_comments
    ]

    kept: list[tuple[int, CanonicalUnitModel, float]] = []
    filtered_out: list[str] = []
    for idx, (unit, d_val) in enumerate(zip(only_comments, d_scores, strict=True)):
        low_info_drop = (
            filter_low_info
            and d_val < reranker_params.theta_junk
            and unit.media_only_type == "NONE"
        )
        brief_drop = density_tier == "BRIEF" and d_val < reranker_params.theta_brief
        if low_info_drop or brief_drop:
            filtered_out.append(unit.unit_id)
        else:
            kept.append((idx, unit, d_val))

    upvotes_max = max((max(0, item[1].upvotes) for item in kept), default=0)
    prepared: list[_PreparedCandidate] = []
    for idx, unit, d_val in kept:
        is_op = (
            not _is_anonymous_unit(unit)
            and post_author_id is not None
            and unit.author_id == post_author_id
        )
        b_i = reranker_params.beta_op if (op_must_read and is_op) else 0.0
        gamma_i = (
            reranker_params.beta_warn
            if (pitfall_boost and detect_pitfall_or_rebuttal(unit.clean_text))
            else 1.0
        )
        prepared.append(
            _PreparedCandidate(
                original_index=idx,
                unit=unit,
                u_score=_compute_u_score(unit.upvotes, upvotes_max),
                d_score=d_val,
                t_score=_compute_t_score(unit.published_offset_hours, reranker_params.t_half_hours),
                gamma_i=gamma_i,
                b_i=b_i,
                is_op=is_op,
                vector=_build_normalized_vector(unit.clean_text),
            )
        )
    return prepared, filtered_out


def rerank_comments(
    *,
    comments: Sequence[CanonicalUnitModel],
    post_author_id: str | None,
    density_tier: DensityTier,
    op_must_read: bool,
    pitfall_boost: bool,
    filter_low_info: bool,
    reranker_params: RerankerParams | None = None,
    selection_params: SelectionParams | None = None,
) -> RerankOutcome:
    """Run SDD Section 5.2 bounded multilingual PriorityScore + MMR reranking."""
    r_params = reranker_params or RerankerParams()
    s_params = selection_params or SelectionParams()
    w_u, w_d, w_s, w_t, limit = _resolve_weights_and_limit(density_tier, r_params, s_params)

    candidates, filtered_out = _prepare_candidates(
        comments=comments,
        post_author_id=post_author_id,
        density_tier=density_tier,
        op_must_read=op_must_read,
        pitfall_boost=pitfall_boost,
        filter_low_info=filter_low_info,
        reranker_params=r_params,
    )

    remaining = list(candidates)
    max_sims: dict[str, float] = {c.unit.unit_id: 0.0 for c in remaining}
    selected: list[ScoredComment] = []

    while remaining and len(selected) < limit:
        best_idx = 0
        best_scored: ScoredComment | None = None
        best_key: tuple[float, int, str] | None = None

        for i, cand in enumerate(remaining):
            v_score = 1.0 if not selected else max(0.0, min(1.0, 1.0 - max_sims[cand.unit.unit_id]))
            s_val = (
                w_u * cand.u_score
                + w_d * cand.gamma_i * cand.d_score
                + w_s * v_score
                - w_t * cand.t_score
                + cand.b_i
            )
            sort_key = (-s_val, cand.original_index, cand.unit.unit_id)
            if best_key is None or sort_key < best_key:
                best_key = sort_key
                best_idx = i
                best_scored = ScoredComment(
                    unit=cand.unit,
                    score=s_val,
                    u_score=cand.u_score,
                    d_score=cand.d_score,
                    v_score=v_score,
                    t_score=cand.t_score,
                    gamma_i=cand.gamma_i,
                    b_i=cand.b_i,
                    is_op=cand.is_op,
                )

        assert best_scored is not None
        chosen = remaining.pop(best_idx)
        selected.append(best_scored)
        for cand in remaining:
            sim = _cosine_vecs(cand.vector, chosen.vector)
            uid = cand.unit.unit_id
            if sim > max_sims[uid]:
                max_sims[uid] = sim

    return RerankOutcome(
        selected=tuple(selected),
        filtered_out_unit_ids=tuple(filtered_out),
    )
