"""一份 rubric 对一个产物的完整评判：采样、多数票、证据回查、确定性聚合。

run 与 calibrate 都只通过 evaluate() 调用 judge，保证“calibrate 复用 run 的 judge”。
"""
from __future__ import annotations

import hashlib
import re
import statistics
from collections import Counter
from dataclasses import dataclass, field

from .core import Rubric
from .prompt import build_prompt, expected_keys

PASS_VERDICTS = {"APPROVE", "AUTO_PASS"}


def _norm(s: str) -> str:
    s = re.sub(r"(?m)^[+\- ]", "", s or "")       # diff 行首标记
    return re.sub(r"\s+", "", s)


def evidence_found(evidence: str, haystack: str) -> bool:
    """FAIL 证据中至少一个片段（按换行、省略号切分，≥4 个非空白字符；忽略空白与 diff 行首标记）在产物或上下文中逐字出现。

    只要求“至少一个”：evidence_rule 常要求在引用之外附说明（如“知识库对应内容是…”），
    全部片段都要求逐字会把正当的 FAIL 判成不可采信（真 judge 校准中实际发生过）。
    """
    hay = _norm(haystack)
    frags = [f for f in re.split(r"\n|…|\.\.\.", evidence or "") if len(_norm(f)) >= 4]
    if not frags and _norm(evidence):
        frags = [evidence]
    frags = [re.sub(r"^\s*[\"'“`]+|[\"'”`]+\s*$", "", f) for f in frags]
    return any(_norm(f) and _norm(f) in hay for f in frags)


def finding_id(rid: str, cid: str, side: str | None, location: str, evidence: str) -> str:
    raw = f"{rid}|{cid}|{side or ''}|{location}|{_norm(evidence)}"
    return "F-" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]


@dataclass
class CheckResult:
    checkId: str
    side: str | None
    result: object                  # "PASS" | "FAIL" | "NOT_APPLICABLE" | int
    votes: list = field(default_factory=list)
    unstable: bool = False
    location: str = ""
    evidence: str = ""
    suggestion: str = ""
    evidence_ok: bool = True

    @property
    def effective_fail(self) -> bool:
        return self.result == "FAIL" and not self.unstable and self.evidence_ok

    @property
    def agreement(self) -> str:
        return f"{sum(v == 'FAIL' for v in self.votes)}/{len(self.votes)}"


def majority(samples: list[list[dict]], rubric: Rubric) -> list[CheckResult]:
    out = []
    for cid, side in expected_keys(rubric):
        rows = [next(r for r in s if r["checkId"] == cid and (r.get("side") if side else None) == side) for s in samples]
        votes = [r["result"] for r in rows]
        chk = rubric.check(cid)
        if chk.get("kind") == "graded":
            val = statistics.median_low(votes)
            unstable = len(set(votes)) > 1 and max(votes) - min(votes) > 1
        else:
            cnt = Counter(votes).most_common()
            val = cnt[0][0]
            unstable = len(cnt) > 1 and cnt[0][1] == cnt[1][1]
            if unstable and "FAIL" in (cnt[0][0], cnt[1][0]):
                val = "FAIL"
        rep = next((r for r in rows if r["result"] == val), rows[0])
        out.append(CheckResult(cid, side, val, votes, unstable,
                               rep.get("location", ""), rep.get("evidence", ""), rep.get("suggestion", "")))
    return out


# ---------------------------------------------------------------- aggregation
def gate_verdict(rubric: Rubric, res: list[CheckResult]) -> str:
    sev = {c["id"]: c.get("severity") for c in rubric.live_checks}
    return "REQUEST_CHANGES" if any(r.effective_fail and sev[r.checkId] == "blocker" for r in res) else "APPROVE"


def pairwise_verdict(rubric: Rubric, res: list[CheckResult]) -> str:
    sev = {c["id"]: c.get("severity") for c in rubric.live_checks}
    fail = {(r.checkId, r.side) for r in res if r.effective_fail}
    blockers = [c for c in sev if sev[c] == "blocker"]
    a_only = [c for c in blockers if (c, "A") in fail and (c, "B") not in fail]
    b_only = [c for c in blockers if (c, "B") in fail and (c, "A") not in fail]
    if a_only and not b_only:
        return "B_WIN"
    if b_only and not a_only:
        return "A_WIN"
    if a_only and b_only:
        return "TIE"
    wa = sum(1 for c in sev if sev[c] == "warn" and (c, "A") in fail)
    wb = sum(1 for c in sev if sev[c] == "warn" and (c, "B") in fail)
    return "A_WIN" if wa < wb else "B_WIN" if wb < wa else "TIE"


def scored_verdict(rubric: Rubric, res: list[CheckResult]) -> tuple[str, float | None]:
    rt = rubric.data["routing_thresholds"]
    checks = {c["id"]: c for c in rubric.live_checks}
    total_w = got = 0.0
    blocker_fail = False
    for r in res:
        c = checks[r.checkId]
        if c.get("kind") == "graded":
            top = max(lv["score"] for lv in c["levels"])
            rate = r.result / top if top else 0.0
        else:
            if r.result == "NOT_APPLICABLE":
                continue
            rate = 0.0 if r.effective_fail else 1.0
            blocker_fail |= r.effective_fail and c.get("severity") == "blocker"
        total_w += c["weight"]
        got += c["weight"] * rate
    score = round(100 * got / total_w, 2) if total_w else None
    if blocker_fail and rt.get("blocker_overrides_score", True):
        return "REJECT", score
    if score is None:
        return "ESCALATE", None
    if score >= rt["auto_pass"]:
        return "AUTO_PASS", score
    if score >= rt["escalate_min"]:
        return "ESCALATE", score
    return "REJECT", score


def compute_verdict(rubric: Rubric, res: list[CheckResult]) -> tuple[str, float | None]:
    if rubric.mode == "gate":
        return gate_verdict(rubric, res), None
    if rubric.mode == "pairwise":
        return pairwise_verdict(rubric, res), None
    return scored_verdict(rubric, res)


# ---------------------------------------------------------------- evaluate
@dataclass
class Evaluation:
    rubric: Rubric
    results: list[CheckResult]
    verdict: str
    score: float | None
    unstable: bool = False          # pairwise 交换位置后不一致


def evaluate(rubric: Rubric, judge, contexts: list[tuple[str, str]],
             artifact: str | None = None, pair: tuple[str, str] | None = None, k: int = 1) -> Evaluation:
    if rubric.mode == "pairwise":
        if pair is None:
            raise ValueError("pairwise rubric 需要一对产物")
        arts = [("A", pair[0]), ("B", pair[1])]
        haystack = "\n".join([pair[0], pair[1]] + [t for _, t in contexts])
    else:
        if artifact is None:
            raise ValueError("需要产物")
        arts = [(None, artifact)]
        haystack = "\n".join([artifact] + [t for _, t in contexts])

    samples = [judge.ask(rubric, build_prompt(rubric, contexts, arts)) for _ in range(k)]
    res = majority(samples, rubric)
    for r in res:
        if r.result == "FAIL":
            r.evidence_ok = evidence_found(r.evidence, haystack)
    verdict, score = compute_verdict(rubric, res)

    swapped_unstable = False
    proto = rubric.data.get("judge_protocol") or {}
    if rubric.mode == "pairwise" and proto.get("swap_positions"):
        flip = {"A": "B", "B": "A"}
        sw = [judge.ask(rubric, build_prompt(rubric, contexts, [("A", pair[1]), ("B", pair[0])])) for _ in range(k)]
        sw = [[dict(r, side=flip[r["side"]]) for r in s] for s in sw]
        res2 = majority(sw, rubric)
        for r in res2:
            if r.result == "FAIL":
                r.evidence_ok = evidence_found(r.evidence, haystack)
        v2, _ = compute_verdict(rubric, res2)
        if v2 != verdict:
            verdict, swapped_unstable = "TIE", True
    return Evaluation(rubric, res, verdict, score, swapped_unstable)
