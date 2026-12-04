"""报告渲染：json / md（PR 评论）/ agent（回灌给编码 agent）。"""
from __future__ import annotations

import json

STATE_NOTE = {
    "current": "已校准",
    "stale_rubric": "rubric 改动后未重新校准，阻断项降为评论",
    "stale_judge": "本次 judge 与校准时的 judge 不同，阻断项降为评论",
    "none": "未校准，阻断项降为评论",
}


def render_run(report: dict, fmt: str) -> str:
    if fmt == "json":
        return json.dumps(report, ensure_ascii=False, indent=2)
    if fmt == "agent":
        return _agent(report)
    return _md(report)


def _loc(f):
    return (f"{f['side']}:" if f.get("side") else "") + (f.get("location") or "?")


def _md(rep: dict) -> str:
    lines = []
    head = {"pass": "通过", "block": "有阻断项", "error": "部分 rubric 未能评判"}[rep["outcome"]]
    lines.append(f"## Rubric 评审：{head}")
    if not rep["rubrics"]:
        lines.append("\n没有 rubric 适用于这次改动。")
    blocking = [(r, f) for r in rep["rubrics"] for f in r["findings"] if f["blocking"]]
    other = [(r, f) for r in rep["rubrics"] for f in r["findings"] if not f["blocking"]]
    if blocking:
        lines.append("\n### 阻断项")
        for r, f in blocking:
            lines += _md_finding(r, f)
    if other:
        lines.append("\n### 评论项（不阻断）")
        for r, f in other:
            lines += _md_finding(r, f)
    errs = [r for r in rep["rubrics"] if r["verdict"] == "ERROR"]
    if errs:
        lines.append("\n### 未能评判")
        for r in errs:
            lines.append(f"- `{r['id']}`：{r.get('error')}")
    lines.append("\n---")
    for r in rep["rubrics"]:
        score = f"，分数 {r['score']}" if "score" in r else ""
        lines.append(f"`{r['id']}` v{r['version']}：{r['verdict']}{score} · {STATE_NOTE[r['calibration_state']]}"
                     + (" · A/B 交换位置后结论不一致" if r.get("unstable") else ""))
    j = rep["judge"]
    lines.append(f"judge `{j['model']}`（{j['isolation']}{'，' + j['host'] if j.get('host') else ''}）/ `{j['prompt_version']}` · k={j.get('samples', 1)} · 作业 `{rep['run_id']}`")
    if j["isolation"] == "inline":
        lines.append("judge 未隔离（与被评产物同一会话），所有结论只作评论。")
    lines.append("对某条 finding 有异议：用 rubric-calibrate 记录：`record fp <finding_id>`（判错了）或 `record accept <finding_id>`（是问题，但这次接受）。")
    return "\n".join(lines)


def _md_finding(r, f):
    tag = f.get("severity") or f"等级 {f.get('level')}"
    ev = (f.get("evidence") or "").strip()
    out = [f"- **{r['id']} {f['checkId']}**（{tag}）`{_loc(f)}` · `{f['finding_id']}`"
           + (f" · 一致度 {f['agreement']}" if f.get("agreement") else "")]
    if ev:
        out.append("  ```\n  " + ev.replace("\n", "\n  ") + "\n  ```")
    if f.get("suggestion"):
        out.append("  修改：" + f["suggestion"].replace("\n", " "))
    return out


def _agent(rep: dict) -> str:
    lines = []
    for r in rep["rubrics"]:
        for f in r["findings"]:
            kind = "BLOCKER" if f["blocking"] else "WARN"
            lines.append(f"[{kind}] {_loc(f)} — {f['suggestion'].strip()} ({r['id']} {f['checkId']})")
        if r["verdict"] == "ERROR":
            lines.append(f"[ERROR] {r['id']}: {r.get('error')}")
    if not lines:
        return "rubric: no findings"
    if rep["outcome"] == "block":
        lines.insert(0, "rubric: fix every BLOCKER below before finishing; WARN items are optional.")
    return "\n".join(lines)
