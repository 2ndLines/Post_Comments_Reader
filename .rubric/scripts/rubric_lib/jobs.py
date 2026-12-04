"""两段式评审作业：prepare 把每次 judge 调用写成题目文件，宿主 agent 作答，finalize 回放答卷。

脚本里没有任何模型调用。prepare 与 finalize 走的是同一个 evaluate()：
prepare 用 RecordingJudge 记下 evaluate 会发出的每个提示词；
finalize 用 ReplayJudge 按同样的顺序把答卷喂回去。
于是 review 与 calibrate 天然共用同一条判定路径。

作业目录：
  job.json            作业元数据（不含校准期望）
  INSTRUCTIONS.md     给作答 agent 的说明
  tasks/Txxx.md       题目（自包含：标准 + 上下文 + 产物 + 输出格式）
  answers/Txxx.json   答卷（由 agent 写入）
  units/Uxx.json      每个评判单元的输入快照（finalize 用来回放与证据回查）
"""
from __future__ import annotations

import hashlib
import json
import random
import shlex
import uuid
from pathlib import Path

from .core import Config, Rubric, UsageError, load_rubric_file, now_iso
from .evaluate import Evaluation, evaluate
from .prompt import JudgeError, check_output, expected_keys, extract_json

TASK_HEADER = "<!-- 答卷写到：answers/{tid}.json 。只输出一个 JSON 对象。以下是题目全文。 -->\n"

INSTRUCTIONS = """# 评审作业 {job_id}

共 {n} 道题，在 `tasks/` 下。每道题自包含：标准、上下文、被评产物和输出格式都在题目里。

## 怎么作答

1. 对每道题，把答案（一个 JSON 对象）写到 `answers/<题号>.json`。
2. **只根据题目内容判断。** 不要打开仓库里的其他文件，不要打开 `units/`、`job.json` 或任何 `*.calibration/` 目录。
3. 能开子 agent 就开：每道题交给一个全新的子 agent，只给它这道题的全文，让它返回 JSON，你负责写文件。
   这样作答时 `--isolation subagent`。
4. 不能开子 agent：
   - 本会话只为评审而启动、没参与写被评产物（例如 CI） → `--isolation fresh-session`；
   - 否则 → `--isolation inline`（结论照报，但不能阻断，也不能盖校准戳）。
{samples_note}
## 交卷

```
python3 {script} {finalize_cmd} {job_dir} --judge-model <你的模型标识> --judge-host <宿主> --isolation <subagent|fresh-session|inline>
```

`--judge-model` 写你确知的模型标识（含版本）；不确定就写 `unknown`，不要猜。
finalize 会逐份检查答卷，不合格的会列出题号和原因，改好后再交。
"""


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class RecordingJudge:
    def __init__(self):
        self.prompts: list[str] = []

    def ask(self, rubric: Rubric, prompt: str) -> list[dict]:
        self.prompts.append(prompt)
        out = []
        for cid, side in expected_keys(rubric):
            c = rubric.check(cid)
            r = {"checkId": cid, "result": max(lv["score"] for lv in c["levels"]) if c.get("kind") == "graded" else "PASS"}
            if c.get("kind") == "graded":
                r["evidence"] = "-"
            if side:
                r["side"] = side
            out.append(r)
        return out


class ReplayJudge:
    def __init__(self, job_dir: Path, task_ids: list[str], shas: list[str]):
        self.dir, self.ids, self.shas, self.i = job_dir, task_ids, shas, 0

    def ask(self, rubric: Rubric, prompt: str) -> list[dict]:
        tid = self.ids[self.i]
        if sha(prompt) != self.shas[self.i]:
            raise UsageError(f"{tid} 的题目与 prepare 时不一致（rubric 或输入被改过），请重新 prepare")
        self.i += 1
        return check_output(rubric, extract_json((self.dir / "answers" / f"{tid}.json").read_text(encoding="utf-8")))


def create_job(cfg: Config, kind: str, units: list[dict], k: int, meta: dict, job_dir: Path | None,
               script: str, finalize_cmd: str) -> Path:
    """units: [{rubric: Rubric, contexts: [(name,text)], artifact: str|None, pair: (a,b)|None, label: str}]"""
    job_id = ("J-" if kind == "review" else "C-") + uuid.uuid4().hex[:10]
    job_dir = (job_dir or cfg.root / ".rubric" / "work" / job_id).resolve()
    if job_dir.exists() and any(job_dir.iterdir()):
        raise UsageError(f"作业目录已存在且非空：{job_dir}")
    (job_dir / "tasks").mkdir(parents=True)
    (job_dir / "answers").mkdir()
    (job_dir / "units").mkdir()

    recorded = []
    for u in units:
        rec = RecordingJudge()
        evaluate(u["rubric"], rec, u["contexts"], artifact=u.get("artifact"), pair=u.get("pair"), k=k)
        recorded.append(rec.prompts)
    total = sum(len(p) for p in recorded)
    ids = [f"T{i:03d}" for i in range(1, total + 1)]
    if kind == "calibrate":           # 题号与样本顺序无关，避免从题号推测样本
        random.Random(job_id).shuffle(ids)
    it = iter(ids)

    unit_rows = []
    for n, (u, prompts) in enumerate(zip(units, recorded), 1):
        uid = f"U{n:02d}"
        tids = [next(it) for _ in prompts]
        for tid, p in zip(tids, prompts):
            (job_dir / "tasks" / f"{tid}.md").write_text(TASK_HEADER.format(tid=tid) + p, encoding="utf-8")
        snap = {"unit_id": uid, "rubric_id": u["rubric"].id, "rubric_path": str(u["rubric"].path),
                "fingerprint": u["rubric"].fingerprint, "contexts": u["contexts"],
                "artifact": u.get("artifact"), "pair": list(u["pair"]) if u.get("pair") else None,
                "tasks": tids, "prompt_sha": [sha(p) for p in prompts], "label": u.get("label")}
        (job_dir / "units" / f"{uid}.json").write_text(json.dumps(snap, ensure_ascii=False, indent=1), encoding="utf-8")
        unit_rows.append({"unit_id": uid, "rubric": u["rubric"].id, "label": u.get("label"), "tasks": len(tids)})

    job = {"schema": "job/v6", "kind": kind, "job_id": job_id, "created_at": now_iso(), "samples": k,
           "units": unit_rows, **meta}
    (job_dir / "job.json").write_text(json.dumps(job, ensure_ascii=False, indent=2), encoding="utf-8")
    note = (f"\n本作业每个评判单元出了 {k} 份相同的题（多次采样），**必须**用子 agent 分别作答，否则 finalize 会拒绝。\n"
            if k > 1 else "")
    (job_dir / "INSTRUCTIONS.md").write_text(INSTRUCTIONS.format(
        job_id=job_id, n=total, samples_note=note, script=shlex.quote(str(script)), finalize_cmd=finalize_cmd,
        job_dir=shlex.quote(str(job_dir))), encoding="utf-8")
    return job_dir


def load_job(job_dir: Path) -> tuple[dict, list[dict]]:
    p = job_dir / "job.json"
    if not p.exists():
        raise UsageError(f"不是作业目录：{job_dir}")
    job = json.loads(p.read_text(encoding="utf-8"))
    units = [json.loads((job_dir / "units" / f"{u['unit_id']}.json").read_text(encoding="utf-8")) for u in job["units"]]
    return job, units


def unit_rubric(snap: dict) -> Rubric:
    rb = load_rubric_file(Path(snap["rubric_path"]))
    if rb.fingerprint != snap["fingerprint"]:
        raise UsageError(f"{rb.id} 在 prepare 之后被修改，请重新 prepare")
    return rb


def check_answers(job_dir: Path, units: list[dict]) -> list[str]:
    """逐份检查答卷，返回问题列表（空表示全部合格）。"""
    problems = []
    for snap in units:
        rb = unit_rubric(snap)
        for tid in snap["tasks"]:
            p = job_dir / "answers" / f"{tid}.json"
            if not p.exists():
                problems.append(f"{tid}：缺答卷 answers/{tid}.json")
                continue
            try:
                check_output(rb, extract_json(p.read_text(encoding="utf-8")))
            except JudgeError as e:
                problems.append(f"{tid}：{e}")
    return problems


def replay(job_dir: Path, snap: dict, k: int) -> Evaluation:
    rb = unit_rubric(snap)
    judge = ReplayJudge(job_dir, snap["tasks"], snap["prompt_sha"])
    pair = tuple(snap["pair"]) if snap.get("pair") else None
    return evaluate(rb, judge, [tuple(c) for c in snap["contexts"]], artifact=snap.get("artifact"), pair=pair, k=k)


def judge_identity(args, k: int) -> dict:
    from .core import PROMPT_VERSION
    if k > 1 and args.isolation != "subagent":
        raise UsageError(f"本作业多次采样（k={k}），必须 --isolation subagent：同一个上下文重复作答不是独立样本")
    j = {"model": args.judge_model, "isolation": args.isolation, "prompt_version": PROMPT_VERSION, "samples": k}
    if args.judge_host:
        j["host"] = args.judge_host
    return j
