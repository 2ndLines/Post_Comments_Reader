"""review：工作环。prepare 出题 → 宿主 agent 作答 → finalize 校验、回查、计算 verdict → gate 从答卷重算。"""
from __future__ import annotations

import json
from pathlib import Path

from .context import MissingContext, Workspace, read_files, resolve_context
from .core import Config, Rubric, UsageError, append_ledger, expand_globs, load_rubrics, matches_triggers, now_iso, resolve_rubric_refs
from .evaluate import finding_id
from .jobs import check_answers, create_job, judge_identity, load_job, replay


def _findings(rubric: Rubric, ev, blocking_ok: bool) -> list[dict]:
    out = []
    checks = {c["id"]: c for c in rubric.live_checks}
    for r in ev.results:
        c = checks[r.checkId]
        graded = c.get("kind") == "graded"
        if graded:
            if r.result >= max(lv["score"] for lv in c["levels"]):
                continue
        elif r.result != "FAIL":
            continue
        f = {
            "finding_id": finding_id(rubric.id, r.checkId, r.side, r.location, r.evidence),
            "checkId": r.checkId,
            "check_status": c["status"],
            "blocking": (not graded and blocking_ok and rubric.data["status"] == "active" and c["status"] == "active"
                         and c.get("severity") == "blocker" and r.effective_fail),
            "location": r.location or "",
            "evidence": r.evidence or "",
            "suggestion": r.suggestion or "",
        }
        if graded:
            f["level"] = r.result
        else:
            f["severity"] = c["severity"]
        if r.side:
            f["side"] = r.side
        if len(r.votes) > 1:
            f["agreement"] = r.agreement
        notes = []
        if r.unstable:
            notes.append("多次采样结论不一致，不阻断")
        if r.result == "FAIL" and not r.evidence_ok:
            notes.append("证据在产物与上下文中找不到原文，不可采信，不阻断")
        if notes:
            f["suggestion"] += ("\n" if f["suggestion"] else "") + "[" + "；".join(notes) + "]"
        out.append(f)
    return out


def _inputs(kvs) -> dict[str, Path]:
    inputs = {}
    for kv in kvs or []:
        if "=" not in kv:
            raise UsageError(f"--context 需要 name=file：{kv}")
        k, v = kv.split("=", 1)
        if not Path(v).exists():
            raise UsageError(f"--context 文件不存在：{v}")
        inputs[k] = Path(v).resolve()
    return inputs


def cmd_prepare(args, script: str) -> int:
    cfg = Config.load(explicit=args.config)
    inputs = _inputs(args.context)
    k = args.samples or int(cfg.judge.get("samples", 1))
    ws = None
    if args.diff:
        ws = Workspace.for_diff(cfg.root, args.diff, inputs)
        target = {"kind": "diff", "ref": args.diff}
    elif args.path:
        target = {"kind": "path", "ref": " ".join(args.path)}
    elif args.artifact:
        target = {"kind": "artifact", "ref": args.artifact}
    else:
        target = {"kind": "pair", "ref": f"{args.pair[0]} | {args.pair[1]}"}
    if args.rubric:
        rubrics = resolve_rubric_refs(cfg, args.rubric)
    elif args.artifact or args.pair:
        raise UsageError("--artifact / --pair 必须用 --rubric 指定 rubric")
    else:
        rubrics = [r for r in load_rubrics(cfg).values() if r.data.get("triggers")]
    if args.layer:
        rubrics = [r for r in rubrics if r.data["layer"] in args.layer]

    units, errors = [], []
    for rb in rubrics:
        files, artifact, pair = [], None, None
        if args.diff:
            if not rb.data.get("triggers"):
                continue
            artifact, files = ws.diff_for(rb.data["triggers"])
            if not files:
                continue
        elif args.path:
            paths = sorted({p for g in args.path for p in expand_globs(cfg.root, g)})
            if rb.data.get("triggers"):
                paths = [p for p in paths if matches_triggers(str(p.relative_to(cfg.root)), rb.data["triggers"])]
            if not paths:
                continue
            files = [str(p.relative_to(cfg.root)) for p in paths]
            artifact = read_files(cfg.root, paths)
        elif args.artifact:
            artifact = Path(args.artifact).read_text(encoding="utf-8", errors="replace")
        else:
            pair = tuple(Path(p).read_text(encoding="utf-8", errors="replace") for p in args.pair)
        if bool(pair) != (rb.mode == "pairwise"):
            raise UsageError(f"{rb.id} 是 {rb.mode} 模式：pairwise 必须用 --pair，其他模式不能用 --pair")
        entries = list(rb.data.get("judge_context", []))
        for c in rb.live_checks:
            entries += [e for e in c.get("context", []) if e not in entries]
        try:
            ctx = resolve_context(entries, ws or Workspace(root=cfg.root, changed=files, inputs=inputs), cfg.root, files, inputs)
        except MissingContext as e:
            errors.append({"id": rb.id, "error": f"MISSING_CONTEXT: {e}"})
            continue
        units.append({"rubric": rb, "contexts": ctx, "artifact": artifact, "pair": pair, "label": rb.id})

    if not units and not errors:
        print("没有 rubric 适用于这次改动：无需评审。")
        return 0
    meta = {"trigger": args.trigger, "target": target, "errors": errors}
    if not units:
        for e in errors:
            print(f"{e['id']}: {e['error']}")
        return 3
    job_dir = create_job(cfg, "review", units, k, meta, Path(args.job) if args.job else None, script, "review finalize")
    n = len(list((job_dir / 'tasks').iterdir()))
    print(f"作业目录：{job_dir}\n题目数：{n}（{len(units)} 份 rubric × {k} 次采样"
          f"{'，含 pairwise 交换位置' if any(u['rubric'].mode == 'pairwise' for u in units) else ''}）")
    for e in errors:
        print(f"未出题 {e['id']}: {e['error']}")
    print(f"下一步：按 {job_dir / 'INSTRUCTIONS.md'} 作答，然后运行 review finalize。")
    return 0


def build_report(cfg: Config, job_dir: Path, judge: dict) -> dict:
    job, units = load_job(job_dir)
    k = job["samples"]
    isolated = judge["isolation"] in cfg.judge["isolated"]
    report = {"schema": "run-report/v5", "run_id": job["job_id"], "started_at": job["created_at"],
              "trigger": job["trigger"], "target": job["target"], "judge": judge, "rubrics": [],
              "outcome": "pass", "job_dir": str(job_dir)}
    for snap in units:
        ev = replay(job_dir, snap, k)
        rb = ev.rubric
        state = rb.calibration_state(cfg, judge)
        entry = {"id": rb.id, "version": rb.data["version"], "fingerprint": rb.fingerprint, "status": rb.data["status"],
                 "calibration_state": state, "verdict": ev.verdict,
                 "results": [dict({"checkId": r.checkId, "result": r.result}, **({"side": r.side} if r.side else {}))
                             for r in ev.results],
                 "findings": _findings(rb, ev, blocking_ok=isolated and state == "current")}
        if ev.score is not None:
            entry["score"] = ev.score
        if ev.unstable:
            entry["unstable"] = True
        report["rubrics"].append(entry)
    for e in job.get("errors", []):
        report["rubrics"].append({"id": e["id"], "version": "-", "fingerprint": "sha256:" + "0" * 64, "status": "provisional",
                                  "calibration_state": "none", "verdict": "ERROR", "results": [], "findings": [],
                                  "error": e["error"]})
    blocking = any(f["blocking"] for r in report["rubrics"] for f in r["findings"])
    errored = any(r["verdict"] == "ERROR" for r in report["rubrics"])
    report["outcome"] = "block" if blocking else "error" if errored else "pass"
    return report


def _exit(report) -> int:
    return 1 if report["outcome"] == "block" else 3 if report["outcome"] == "error" else 0


def cmd_finalize(args) -> int:
    cfg = Config.load(explicit=args.config)
    job_dir = Path(args.job).resolve()
    job, units = load_job(job_dir)
    if job["kind"] != "review":
        raise UsageError("这是校准作业，请用 calibrate finalize")
    problems = check_answers(job_dir, units)
    if problems:
        print("以下答卷不合格，改好后再运行 finalize：")
        for p in problems:
            print(f"  {p}")
        return 4
    judge = judge_identity(args, job["samples"])
    report = build_report(cfg, job_dir, judge)
    (job_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    (job_dir / "judge.json").write_text(json.dumps(judge, ensure_ascii=False), encoding="utf-8")
    if not args.no_ledger and not (job_dir / ".ledger-written").exists():
        events = []
        for r in report["rubrics"]:
            if r["verdict"] == "ERROR":
                continue
            fids = {(f["checkId"], f.get("side")): f["finding_id"] for f in r["findings"]}
            events.append({"type": "evaluation", "at": now_iso(), "run_id": report["run_id"], "trigger": report["trigger"],
                           "target_ref": report["target"]["ref"], "rubric": r["id"], "version": r["version"],
                           "fingerprint": r["fingerprint"], "judge": judge,
                           "results": [dict(x, **({"finding_id": fids[(x["checkId"], x.get("side"))]}
                                                  if (x["checkId"], x.get("side")) in fids else {})) for x in r["results"]]})
        append_ledger(cfg.ledger_path, events)
        (job_dir / ".ledger-written").write_text(now_iso())
    from .render import render_run
    text = render_run(report, args.format)
    (job_dir / "report.md").write_text(render_run(report, "md"), encoding="utf-8")
    print(text)
    return _exit(report)


def cmd_gate(args) -> int:
    """CI 用：不信任 report.json，从答卷与 judge.json 重新计算，二者不一致视为被篡改。"""
    cfg = Config.load(explicit=args.config)
    job_dir = Path(args.job).resolve()
    if not (job_dir / "judge.json").exists() or not (job_dir / "report.json").exists():
        print("作业尚未 finalize")
        return 3
    _, units = load_job(job_dir)
    problems = check_answers(job_dir, units)
    if problems:
        print("答卷不完整：\n  " + "\n  ".join(problems))
        return 3
    judge = json.loads((job_dir / "judge.json").read_text(encoding="utf-8"))
    fresh = build_report(cfg, job_dir, judge)
    stored = json.loads((job_dir / "report.json").read_text(encoding="utf-8"))
    def core(r):
        return [(x["id"], x["verdict"], x["calibration_state"], sorted((f["finding_id"], f["blocking"]) for f in x["findings"]))
                for x in r["rubrics"]]
    if core(fresh) != core(stored) or fresh["outcome"] != stored["outcome"]:
        print("report.json 与答卷重算结果不一致：报告可能被改过。以重算结果为准。")
        print(f"重算 outcome = {fresh['outcome']}")
        return 5
    print(f"outcome = {fresh['outcome']}")
    return _exit(fresh)
