"""judge 提示词与答卷校验。脚本不调用任何模型：提示词写成题目文件，由宿主 agent 作答。"""
from __future__ import annotations

import json
import re

import jsonschema
import yaml

from .core import Rubric, runtime_def

TEMPLATE = """你是评审员。只根据下面的标准、上下文和产物判断，每条检查独立判断。

<rubric>
{rubric_yaml}</rubric>

规则：
- 只判断产物中可观察的内容和给出的上下文；不推测作者意图。
- non_goals 中的问题一律不报。
- 某条检查的前提在产物中不出现时，结果为 NOT_APPLICABLE。
- FAIL 时 evidence 的第一行必须是从产物或上下文逐字复制的原文片段，说明另起一行；location 给出位置，suggestion 按该检查的 suggestion_rule 写。
- graded 检查（有 levels 的检查）的 result 写所选等级的 score 整数：选择条件完全满足的最高等级，并按 evidence_rule 给出 evidence。
- anchors 是边界示例：pass 是刚好合格的例子，fail 是刚好不合格的例子。
{pairwise_rule}
需要给出结果的条目（每项恰好一条）：{expected}

{contexts}
{artifacts}

只输出一个符合以下 JSON Schema 的 JSON 对象，不要输出任何其他文字：
{schema}
"""

PAIRWISE_RULE = "- 这是成对比较：对 A、B 分别判断每条检查，每条结果带 side 字段（\"A\" 或 \"B\"）。不要比较 A 与 B 谁更好，只判断各自是否满足条件。\n"


class JudgeError(Exception):
    pass


def expected_keys(rubric: Rubric) -> list[tuple[str, str | None]]:
    sides = ["A", "B"] if rubric.mode == "pairwise" else [None]
    return [(c["id"], s) for c in rubric.live_checks for s in sides]


def build_prompt(rubric: Rubric, contexts: list[tuple[str, str]], artifacts: list[tuple[str | None, str]]) -> str:
    keys = expected_keys(rubric)
    exp = ", ".join(f"{cid}" + (f"(side {s})" if s else "") for cid, s in keys)
    ctx = "\n".join(f'<context name="{n}">\n{t}\n</context>' for n, t in contexts) or "（无额外上下文）"
    arts = "\n".join(
        (f'<artifact side="{s}">\n{t}\n</artifact>' if s else f"<artifact>\n{t}\n</artifact>") for s, t in artifacts)
    return TEMPLATE.format(
        rubric_yaml=yaml.safe_dump(rubric.judge_view(), allow_unicode=True, sort_keys=False),
        pairwise_rule=PAIRWISE_RULE if rubric.mode == "pairwise" else "",
        expected=exp,
        contexts=ctx,
        artifacts=arts,
        schema=json.dumps(_inline_schema(), ensure_ascii=False),
    )


def _inline_schema() -> dict:
    s = runtime_def("judge_output")
    text = json.dumps(s["$defs"]["judge_output"], ensure_ascii=False)
    text = text.replace('{"$ref": "#/$defs/check_ref"}', json.dumps(s["$defs"]["check_ref"]))
    return json.loads(text)


def extract_json(text: str) -> dict:
    """接受裸 JSON、```json 围栏、以及 `claude -p --output-format json` 的外层包装。"""
    text = text.strip()
    try:
        outer = json.loads(text)
        if isinstance(outer, dict) and "results" in outer:
            return outer
        if isinstance(outer, dict) and isinstance(outer.get("result"), str):
            if outer.get("is_error"):
                raise JudgeError(f"judge 命令报错：{outer.get('result')[:300]}")
            text = outer["result"].strip()
    except json.JSONDecodeError:
        pass
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S)
    if m:
        text = m.group(1)
    i, j = text.find("{"), text.rfind("}")
    if i < 0 or j < i:
        raise JudgeError("judge 输出中没有 JSON 对象")
    try:
        return json.loads(text[i:j + 1])
    except json.JSONDecodeError as e:
        raise JudgeError(f"judge 输出不是合法 JSON：{e}") from e


def check_output(rubric: Rubric, out: dict) -> list[dict]:
    try:
        jsonschema.validate(out, runtime_def("judge_output"))
    except jsonschema.ValidationError as e:
        raise JudgeError(f"judge 输出不合 schema：{e.message}") from e
    want = expected_keys(rubric)
    got = [(r["checkId"], r.get("side") if rubric.mode == "pairwise" else None) for r in out["results"]]
    if sorted(got, key=str) != sorted(want, key=str):
        missing = set(want) - set(got)
        extra = [g for g in got if g not in want or got.count(g) > 1]
        raise JudgeError(f"judge 结果条目不符：缺 {sorted(missing, key=str)}，多余/重复 {extra}")
    for r in out["results"]:
        c = rubric.check(r["checkId"])
        if c.get("kind") == "graded":
            allowed = {lv["score"] for lv in c["levels"]}
            if not isinstance(r["result"], int) or isinstance(r["result"], bool) or r["result"] not in allowed:
                raise JudgeError(f"{r['checkId']} 是 graded，结果必须是 {sorted(allowed)} 之一，得到 {r['result']!r}")
            if not r.get("evidence"):
                raise JudgeError(f"{r['checkId']} 缺 evidence")
        else:
            if r["result"] not in ("PASS", "FAIL", "NOT_APPLICABLE"):
                raise JudgeError(f"{r['checkId']} 是 binary，结果必须是 PASS/FAIL/NOT_APPLICABLE，得到 {r['result']!r}")
            if r["result"] == "FAIL":
                for k in ("location", "evidence", "suggestion"):
                    if not r.get(k):
                        raise JudgeError(f"{r['checkId']} 判 FAIL 但缺 {k}")
    return out["results"]
