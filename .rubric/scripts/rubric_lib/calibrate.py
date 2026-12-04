"""calibrate：校准环。prepare 把校准样本出成题（不含期望），宿主 agent 作答，finalize 回放答卷并与人工标注对比。

review 与 calibrate 共用 jobs.create_job / jobs.replay，即同一条判定路径。
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import jsonschema
import yaml

from .context import MissingContext, resolve_context
from .core import Config, Rubric, UsageError, load_rubric_file, now_iso, resolve_rubric_refs, runtime_def, schema
from .evaluate import PASS_VERDICTS
from .jobs import check_answers, create_job, judge_identity, load_job, replay


def _compare(rb: Rubric, exp: dict, ev) -> tuple[dict, bool]:
    checks = {c["id"]: c for c in rb.live_checks}
    actual = {"verdict": ev.verdict}
    match = ev.verdict == exp["verdict"]
    if rb.mode != "pairwise":
        fails = sorted(r.checkId for r in ev.results if checks[r.checkId].get("kind") != "graded" and r.effective_fail)
        actual["fail_checks"] = fails
        match &= fails == sorted(exp.get("fail_checks", []))
        levels = {r.checkId: r.result for r in ev.results if checks[r.checkId].get("kind") == "graded"}
        if levels:
            actual["levels"] = levels
        for cid, lv in (exp.get("levels") or {}).items():
            match &= levels.get(cid) == lv
    if ev.score is not None:
        actual["score"] = ev.score
    if exp.get("score_range"):
        lo, hi = exp["score_range"]
        match &= ev.score is not None and lo <= ev.score <= hi
    return actual, match


def _manifest(rb: Rubric) -> tuple[Path, dict]:
    manifest_path, _ = rb.calibration_paths()
    if not manifest_path.exists():
        raise UsageError(f"{rb.id} 没有校准集：{manifest_path}")
    m = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    try:
        jsonschema.validate(m, schema("calibration-manifest.schema.json"))
    except jsonschema.ValidationError as e:
        raise UsageError(f"{manifest_path}: {e.message}") from e
    return manifest_path, m


def sample_units(cfg: Config, rb: Rubric, split: str) -> tuple[list[dict], list[dict], list[str]]:
    manifest_path, m = _manifest(rb)
    base = manifest_path.parent
    entries = list(rb.data.get("judge_context", []))
    for c in rb.live_checks:
        entries += [e for e in c.get("context", []) if e not in entries]
    units, errors, notes = [], [], []
    for s in m["samples"]:
        if split != "all" and s["split"] != split:
            continue
        inputs = {"*": base / s["input"]} if s.get("input") else {}
        overrides = {key: base / v for key, v in (s.get("context") or {}).items()}
        for key, p in overrides.items():
            if key.startswith("input:"):
                inputs[key.split(":", 1)[1]] = p
        try:
            ctx = resolve_context(entries, None, cfg.root, [], inputs, overrides, notes)
            u = {"rubric": rb, "contexts": ctx, "label": f"{rb.id}/{s['id']}"}
            if "file" in s:
                u["artifact"] = (base / s["file"]).read_text(encoding="utf-8")
            else:
                u["pair"] = ((base / s["file_a"]).read_text(encoding="utf-8"), (base / s["file_b"]).read_text(encoding="utf-8"))
        except (MissingContext, OSError) as e:
            errors.append({"rubric": rb.id, "sample": s["id"], "error": str(e)})
            continue
        units.append(u)
    return units, errors, notes


def build_report(cfg: Config, rb_id: str, job_dir: Path, units: list[dict], errors: list[dict], notes: list[str],
                 judge: dict, k: int) -> dict:
    my_units = [u for u in units if u["rubric_id"] == rb_id]
    rb = None
    evs = {}
    for snap in my_units:
        ev = replay(job_dir, snap, k)
        rb = ev.rubric
        evs[snap["label"].split("/", 1)[1]] = ev
    if rb is None:
        raise UsageError(f"{rb_id} 没有可评判的样本")
    _, m = _manifest(rb)
    checks = {c["id"]: c for c in rb.live_checks}
    per = {cid: {"checkId": cid, "tp": 0, "fp": 0, "fn": 0, "tn": 0, "unstable": 0, "_lv": []} for cid in checks}
    samples = []
    err_by_sample = {e["sample"]: e["error"] for e in errors if e["rubric"] == rb_id}
    for s in m["samples"]:
        if s["id"] not in evs and s["id"] not in err_by_sample:
            continue
        row = {"id": s["id"], "split": s["split"], "source": s["source"], "expected": s["expect"]}
        if s["id"] in err_by_sample:
            row.update(actual={}, match=False, error=err_by_sample[s["id"]])
            samples.append(row)
            continue
        ev = evs[s["id"]]
        actual, match = _compare(rb, s["expect"], ev)
        row.update(actual=actual, match=match)
        row["agreement"] = ", ".join(f"{r.checkId}{':' + r.side if r.side else ''}={r.agreement}"
                                     for r in ev.results if checks[r.checkId].get("kind") != "graded")
        row["trace"] = [{"checkId": r.checkId + (f":{r.side}" if r.side else ""), "result": r.result,
                         "evidence": r.evidence} for r in ev.results]
        samples.append(row)
        exp_fail = set(s["expect"].get("fail_checks", []))
        for r in ev.results:
            p = per[r.checkId]
            p["unstable"] += r.unstable
            if checks[r.checkId].get("kind") == "graded":
                want = (s["expect"].get("levels") or {}).get(r.checkId)
                if want is not None:
                    p["_lv"].append(abs(r.result - want))
                continue
            if rb.mode == "pairwise":
                continue
            e, a = r.checkId in exp_fail, r.effective_fail
            p["tp" if e and a else "fp" if a else "fn" if e else "tn"] += 1

    per_check = []
    for p in per.values():
        lv = p.pop("_lv")
        if lv:
            p["level_mae"] = round(sum(lv) / len(lv), 3)
        per_check.append(p)
    unstable_blocker = any(p["unstable"] for p in per_check if checks[p["checkId"]].get("severity") == "blocker")
    by_split = {}
    for row in samples:
        b = by_split.setdefault(row["split"], {"n": 0, "matches": 0})
        b["n"] += 1
        b["matches"] += row["match"]
    passed = bool(samples) and all(r["match"] for r in samples) and not unstable_blocker
    report = {
        "schema": "calibration-report/v5", "rubric": rb.id, "version": rb.data["version"],
        "fingerprint": rb.fingerprint, "judge": judge, "at": now_iso(), "passed": passed,
        "stampable": passed and judge["isolation"] in cfg.judge["isolated"],
        "summary": {"n": len(samples), "real": sum(r["source"] == "real" for r in samples),
                    "synthetic": sum(r["source"] == "synthetic" for r in samples),
                    "verdict_matches": sum(r["match"] for r in samples), "by_split": by_split},
        "per_check": per_check, "samples": samples,
    }
    mine = sorted({x.split(": ", 1)[1] for x in notes if x.startswith(f"{rb.id}: ")})
    if mine:
        report["notes"] = mine
    jsonschema.validate(report, runtime_def("calibration_report"))
    return report


def summary_line(rep: dict) -> str:
    def is_fail(exp):
        return bool(exp.get("fail_checks")) or exp["verdict"] not in PASS_VERDICTS | {"TIE"}
    parts = []
    for split in ("holdout", "regression"):
        rows = [r for r in rep["samples"] if r["split"] == split]
        if not rows:
            continue
        ef = [r for r in rows if is_fail(r["expected"])]
        ep = [r for r in rows if not is_fail(r["expected"])]
        caught = sum(r["match"] for r in ef)
        false_block = sum(1 for r in ep if r["actual"] and is_fail(r["actual"]))
        bits = []
        if ef:
            bits.append(f"应拦 {len(ef)} 拦对 {caught}")
        if ep:
            bits.append(f"应过 {len(ep)} 误拦 {false_block}")
        parts.append(f"{split} " + "、".join(bits))
    s = rep["summary"]
    j = rep["judge"]
    unstable = sum(p["unstable"] for p in rep["per_check"])
    return (" · ".join(parts) + f" · n={s['n']}（{s['real']} real，{s['synthetic']} synthetic）"
            f" · judge {j['model']}（{j['isolation']}{'，' + j['host'] if j.get('host') else ''}）/ {j['prompt_version']} · k={j['samples']}，unstable {unstable}"
            f" · {'通过' if rep['passed'] else '未通过'}")


def stamp(rb: Rubric, report_path: Path, fp: str) -> None:
    """只写 calibration.report 与 calibration.fingerprint 两个字段，保留文件其余格式。"""
    text = rb.path.read_text(encoding="utf-8")
    rel = report_path.relative_to(rb.path.parent).as_posix()
    manifest_rel = rb.calibration_paths()[0].relative_to(rb.path.parent).as_posix()
    if re.search(r"(?m)^calibration:\s*$", text):
        block = re.search(r"(?m)^calibration:[ \t]*\n((?:[ \t]+.*\n?)*)", text)
        body = block.group(1)
        body = re.sub(r"(?m)^[ \t]+(report|fingerprint):.*\n?", "", body)
        if not body.endswith("\n"):
            body += "\n"
        body += f'  report: {rel}\n  fingerprint: "{fp}"\n'
        text = text[:block.start(1)] + body + text[block.end(1):]
    else:
        insert = f'calibration:\n  manifest: {manifest_rel}\n  report: {rel}\n  fingerprint: "{fp}"\n'
        mm = re.search(r"(?m)^checks:", text)
        text = text[:mm.start()] + insert + text[mm.start():] if mm else text + "\n" + insert
    rb.path.write_text(text, encoding="utf-8")


def cmd_prepare(args, script: str) -> int:
    cfg = Config.load(explicit=args.config)
    k = args.samples or int(cfg.judge.get("calibrate_samples", 3))
    units, errors, notes = [], [], []
    for rb in resolve_rubric_refs(cfg, args.rubric):
        u, e, n = sample_units(cfg, rb, args.split)
        units += u
        errors += e
        notes += [f"{rb.id}: {x}" for x in n]
    if not units:
        raise UsageError("没有可出题的校准样本：" + "; ".join(f"{e['sample']}: {e['error']}" for e in errors))
    meta = {"rubrics": args.rubric, "split": args.split, "errors": errors, "notes": sorted(set(notes))}
    job_dir = create_job(cfg, "calibrate", units, k, meta, Path(args.job) if args.job else None, script, "calibrate finalize")
    n = len(list((job_dir / "tasks").iterdir()))
    print(f"作业目录：{job_dir}\n题目数：{n}（{len(units)} 个样本 × {k} 次采样；题号已打乱，不对应样本）")
    if k > 1:
        print("多次采样必须用子 agent 分别作答。宿主不能开子 agent 时，用 --samples 1 重新 prepare。")
    for e in errors:
        print(f"未出题 {e['rubric']}/{e['sample']}: {e['error']}")
    print(f"下一步：按 {job_dir / 'INSTRUCTIONS.md'} 作答（作答者不得看校准集目录），然后运行 calibrate finalize。")
    return 0


def cmd_finalize(args) -> int:
    cfg = Config.load(explicit=args.config)
    job_dir = Path(args.job).resolve()
    job, units = load_job(job_dir)
    if job["kind"] != "calibrate":
        raise UsageError("这是评审作业，请用 review finalize")
    problems = check_answers(job_dir, units)
    if problems:
        print("以下答卷不合格，改好后再运行 finalize：")
        for p in problems:
            print(f"  {p}")
        return 4
    judge = judge_identity(args, job["samples"])
    code = 0
    for rb_id in dict.fromkeys(u["rubric_id"] for u in units):
        rep = build_report(cfg, rb_id, job_dir, units, job.get("errors", []), job.get("notes", []), judge, job["samples"])
        rb = load_rubric_file(Path(next(u["rubric_path"] for u in units if u["rubric_id"] == rb_id)))
        _, out = rb.calibration_paths()
        if args.out and len({u["rubric_id"] for u in units}) == 1:
            out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"{rb.id} v{rb.data['version']}: {summary_line(rep)}\n  报告：{out}")
        for n in rep.get("notes", []):
            print(f"  注意：{n}")
        for r in rep["samples"]:
            if not r["match"]:
                print(f"  ✗ {r['id']}（{r['split']}/{r['source']}）期望 {r['expected']} 实际 {r['actual']}"
                      + (f" 错误：{r['error']}" if r.get("error") else ""))
        if not rep["passed"]:
            code = 1
        elif args.stamp:
            if rep["stampable"]:
                stamp(rb, out.resolve(), rep["fingerprint"])
                print("  已写入校准戳")
            else:
                print(f"  未写入校准戳：judge 隔离方式是 {judge['isolation']}，只有 {', '.join(cfg.judge['isolated'])} 能盖戳")
    return code
