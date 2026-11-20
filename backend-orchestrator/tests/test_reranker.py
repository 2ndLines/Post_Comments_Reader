from __future__ import annotations

import math
import random

import pytest

from orchestrator.contracts import (
    CanonicalUnitModel,
    DensityTier,
    RerankerParams,
    SelectionParams,
)
from orchestrator.reranker import compute_char_ngram_cosine, rerank_comments


def _make_unit(
    unit_id: str,
    *,
    unit_kind: str = "COMMENT",
    author_id: str = "auth_1",
    is_anonymous: bool = False,
    media_only_type: str = "NONE",
    upvotes: int = 10,
    published_offset_hours: float = 1.0,
    clean_text: str = "这是一条内容详实的实测回复，包含具体细节与操作说明。",
) -> CanonicalUnitModel:
    return CanonicalUnitModel.model_validate(
        {
            "unit_id": unit_id,
            "unit_kind": unit_kind,
            "author_id": author_id,
            "is_anonymous": is_anonymous,
            "parent_id": None,
            "lineage_degraded": False,
            "media_only_type": media_only_type,
            "upvotes": upvotes,
            "published_offset_hours": published_offset_hours,
            "clean_text": clean_text,
            "text_sha256": "a" * 64,
        }
    )


def test_upvotes_all_zero_and_negative_never_divide_by_zero() -> None:
    comments = [
        _make_unit(
            "c1", upvotes=0, clean_text="实测机器运转稳定，硅胶垫片无渗漏迹象，推荐定期保养。"
        ),
        _make_unit(
            "c2", upvotes=-15, clean_text="注意检查电源开关触点氧化问题，避免接触不良故障。"
        ),
        _make_unit("c3", upvotes=-1, clean_text="更换黄铜分水网后流速均匀，温度波动明显下降。"),
    ]
    res = rerank_comments(
        comments=comments,
        post_author_id="op_1",
        density_tier="STANDARD",
        op_must_read=False,
        pitfall_boost=False,
        filter_low_info=False,
    )
    assert len(res.selected) == 3
    for item in res.selected:
        assert item.u_score == 0.0
        assert math.isfinite(item.score)


def test_density_bounds_spaceless_multilingual_and_short_junk() -> None:
    zh_rich = (
        "经过七年日常连续萃取实测，定期更换食品级硅胶密封圈与清理黄铜分水网背面油脂碳化残留，"
        "能够有效解决手柄锁紧渗水问题。"
    )
    ja_rich = (
        "七年間の実測では、食品グレードのシリコンガスケットを定期交換し、真鍮製シャワー"
        "スクリーンの油分残留を清掃することで水漏れを完全に防げます。"
    )
    th_rich = (
        "จากการทดสอบใช้งานจริงต่อเนื่องเจ็ดปี การเปลี่ยนซีลยางซิลิโคนเกรดอาหาร"
        "และทำความสะอาดคราบน้ำมันบนตะแกรงทองเหลืองช่วยแก้ปัญหาน้ำรั่วซึมได้ดีมาก"
    )
    comments = [
        _make_unit("c_empty", clean_text="", upvotes=500),
        _make_unit("c_one", clean_text="顶", upvotes=500),
        _make_unit("c_repeat", clean_text="ฮ่า" * 60, upvotes=500),
        _make_unit("c_zh", clean_text=zh_rich, upvotes=10),
        _make_unit("c_ja", clean_text=ja_rich, upvotes=10),
        _make_unit("c_th", clean_text=th_rich, upvotes=10),
    ]
    res = rerank_comments(
        comments=comments,
        post_author_id="op_1",
        density_tier="STANDARD",
        op_must_read=False,
        pitfall_boost=False,
        filter_low_info=False,
    )
    by_id = {item.unit.unit_id: item for item in res.selected}
    assert by_id["c_empty"].d_score == 0.0
    assert by_id["c_one"].d_score == 0.0
    assert by_id["c_zh"].d_score > 0.70
    assert by_id["c_ja"].d_score > 0.70
    assert by_id["c_th"].d_score > 0.65
    assert by_id["c_repeat"].d_score < 0.30


def test_mmr_diversity_penalizes_near_duplicates() -> None:
    base_text = "建议把锅炉温度调到九十三度，同时更换硅胶密封圈防止萃取时侧漏。"
    near_dup = "建议把锅炉温度调到九十三度，并更换硅胶密封圈防止萃取时侧漏。"
    orthogonal = "需要注意的是老款机械开关长期高负载容易烧蚀，最好加装固态继电器。"
    comments = [
        _make_unit("c1", upvotes=100, clean_text=base_text),
        _make_unit("c2_dup", upvotes=99, clean_text=near_dup),
        _make_unit("c3_diff", upvotes=80, clean_text=orthogonal),
    ]
    assert compute_char_ngram_cosine(base_text, near_dup) > 0.75
    assert compute_char_ngram_cosine(base_text, orthogonal) < 0.25

    res = rerank_comments(
        comments=comments,
        post_author_id="op_1",
        density_tier="STANDARD",
        op_must_read=False,
        pitfall_boost=False,
        filter_low_info=False,
    )
    ordered_ids = [item.unit.unit_id for item in res.selected]
    assert ordered_ids[0] == "c1"
    assert ordered_ids[1] == "c3_diff"


def test_time_decay_bounded_on_ten_thousand_hour_posts() -> None:
    comments = [
        _make_unit("c_fresh", published_offset_hours=0.0, upvotes=10),
        _make_unit("c_half", published_offset_hours=72.0, upvotes=10),
        _make_unit("c_ancient", published_offset_hours=50_000.0, upvotes=10),
    ]
    res = rerank_comments(
        comments=comments,
        post_author_id="op_1",
        density_tier="STANDARD",
        op_must_read=False,
        pitfall_boost=False,
        filter_low_info=False,
    )
    by_id = {item.unit.unit_id: item for item in res.selected}
    assert by_id["c_fresh"].t_score == 0.0
    assert math.isclose(by_id["c_half"].t_score, 0.5, rel_tol=1e-9)
    assert 0.99 < by_id["c_ancient"].t_score < 1.0
    assert math.isfinite(by_id["c_ancient"].score)


def test_structured_switches_op_pitfall_filter_and_tiers() -> None:
    op_reply = _make_unit(
        "c_op",
        author_id="op_owner",
        upvotes=1,
        clean_text="作者本人补充说明：原厂配件规格是五十八毫米，购买时请仔细核对型号。",
    )
    op_anon = _make_unit(
        "c_op_anon",
        author_id="op_owner",
        is_anonymous=True,
        upvotes=1,
        clean_text="匿名用户的同标识测试文本，应当不被识别为实名原帖作者，确保隔离有效。",
    )
    pitfall = _make_unit(
        "c_pitfall",
        author_id="u_warn",
        upvotes=5,
        clean_text="避坑警告：千万别买第三方劣质铝制分水网，实测高温下会氧化发黑且漏水。",
    )
    junk = _make_unit("c_junk", author_id="u_j", upvotes=999, clean_text="哈哈哈哈哈哈哈哈")
    img_only = _make_unit(
        "c_img",
        author_id="u_img",
        media_only_type="IMAGE",
        upvotes=10,
        clean_text="",
    )
    comments = [junk, op_reply, op_anon, pitfall, img_only]

    res = rerank_comments(
        comments=comments,
        post_author_id="op_owner",
        density_tier="STANDARD",
        op_must_read=True,
        pitfall_boost=True,
        filter_low_info=True,
    )
    selected_ids = [item.unit.unit_id for item in res.selected]
    assert "c_junk" not in selected_ids
    assert "c_junk" in res.filtered_out_unit_ids
    assert "c_img" in selected_ids
    by_id = {item.unit.unit_id: item for item in res.selected}
    assert by_id["c_op"].b_i == pytest.approx(1.5)
    assert by_id["c_op_anon"].b_i == 0.0
    assert by_id["c_pitfall"].gamma_i == pytest.approx(1.35)


def test_density_tiers_brief_standard_and_deep_behavior() -> None:
    rich_pool = [
        _make_unit(
            f"c_rich_{idx}",
            author_id=f"u_{idx}",
            upvotes=5 if idx < 15 else 200,
            clean_text=(
                f"第{idx}号实测反馈：拆解检查电路板电容、温控探针、黄铜锅炉以及泄压阀状态，"
                f"记录压降曲线参数指标与水垢清洗周期，确保长周期稳定运行。"
            ),
        )
        for idx in range(25)
    ]
    low_density_popular = _make_unit(
        "c_low_pop",
        author_id="u_pop",
        upvotes=5000,
        clean_text="太牛了真的太厉害了哈哈哈哈哈",
    )
    all_comments = [low_density_popular, *rich_pool]

    brief_res = rerank_comments(
        comments=all_comments,
        post_author_id="op_1",
        density_tier="BRIEF",
        op_must_read=False,
        pitfall_boost=False,
        filter_low_info=True,
    )
    assert len(brief_res.selected) <= 3
    assert all(item.d_score >= 0.45 for item in brief_res.selected)
    assert "c_low_pop" not in [item.unit.unit_id for item in brief_res.selected]

    std_res = rerank_comments(
        comments=all_comments,
        post_author_id="op_1",
        density_tier="STANDARD",
        op_must_read=False,
        pitfall_boost=False,
        filter_low_info=True,
    )
    assert 8 <= len(std_res.selected) <= 12

    deep_res = rerank_comments(
        comments=all_comments,
        post_author_id="op_1",
        density_tier="DEEP",
        op_must_read=False,
        pitfall_boost=False,
        filter_low_info=True,
    )
    assert len(deep_res.selected) == 20
    assert deep_res.selected[0].unit.unit_id != "c_low_pop"


@pytest.mark.parametrize("seed", range(240))
def test_randomized_240_boundary_samples_numeric_stability(seed: int) -> None:
    rng = random.Random(seed)
    alphabets = [
        "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥测温压水电密封圈铜",
        "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ実測確認",
        "กขคฆงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮทดสอบจริง",
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ",
    ]
    n_comments = rng.randint(1, 35)
    comments: list[CanonicalUnitModel] = []
    all_zero_mode = seed % 4 == 0
    for idx in range(n_comments):
        alpha = rng.choice(alphabets)
        length = rng.choice([0, 1, 2, rng.randint(3, 120)])
        if rng.random() < 0.25 and length > 0:
            text = alpha[0] * length
        else:
            text = "".join(rng.choice(alpha) for _ in range(length))
        upvotes = 0 if all_zero_mode else rng.randint(-50, 10_000)
        offset_hours = rng.choice([0.0, 0.5, 72.0, 10_000.0, rng.uniform(0.0, 50_000.0)])
        media = "IMAGE" if (length == 0 and rng.random() < 0.3) else "NONE"
        comments.append(
            _make_unit(
                f"rnd_{seed}_{idx}",
                author_id=f"a_{idx % 5}",
                is_anonymous=rng.random() < 0.2,
                media_only_type=media,
                upvotes=upvotes,
                published_offset_hours=offset_hours,
                clean_text=text,
            )
        )

    tier_choices: tuple[DensityTier, ...] = ("BRIEF", "STANDARD", "DEEP")
    tier = rng.choice(tier_choices)
    res = rerank_comments(
        comments=comments,
        post_author_id="a_0",
        density_tier=tier,
        op_must_read=rng.random() < 0.5,
        pitfall_boost=rng.random() < 0.5,
        filter_low_info=rng.random() < 0.5,
        reranker_params=RerankerParams(),
        selection_params=SelectionParams(),
    )
    for item in res.selected:
        assert 0.0 <= item.u_score <= 1.0
        assert 0.0 <= item.d_score <= 1.0
        assert 0.0 <= item.v_score <= 1.0
        assert 0.0 <= item.t_score < 1.0
        assert math.isfinite(item.score)
