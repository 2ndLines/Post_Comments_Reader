"""rubric stats：读 ledger 与 trace，产出维护报告。只指出问题，不改 rubric。"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

import jsonschema
import yaml

from .core import Config, UsageError, ledger_paths, load_rubrics, parse_time, read_ledger, runtime_def


def _when(s: str | None, default: datetime) -> datetime:
    if not s or s == "now":
        return default
    m = re.fullmatch(r"(\d+)d", s)
    if m:
        return datetime.now(timezone.utc) - timedelta(days=int(m.group(1)))
    return parse_time(s if "T" in s else s + "T00:00:00+00:00")


def build_report(cfg: Config, events: list[dict], since: datetime, until: datetime, only: list[str] | None) -> dict:
    th = cfg.thresholds
    rubrics = load_rubrics(cfg)
    if only:
        rubrics = {k: v for k, v in rubrics.items() if k in only}
    inwin = [e for e in events if since <= parse_time(e["at"]) <= until]

    st = defaultdict(lambda: {"evaluated": 0, "fired": 0, "false_positive": 0, "accepted_risk": 0, "misses": 0,
                              "refs": [], "fired_ids": set(), "fp_ids": set()})
    runs = defaultdict(set)
    first_seen: dict[str, datetime] = {}
    run_ids = set()
    for e in inwin:
        t = e["type"]
        if t == "evaluation":
            rid = e["rubric"]
            runs[rid].add(e["run_id"])
            run_ids.add(e["run_id"])
            at = parse_time(e["at"])
            first_seen[rid] = min(first_seen.get(rid, at), at)
            rb = rubrics.get(rid)
            for r in e["results"]:
                s = st[(rid, r["checkId"])]
                if r["result"] == "NOT_APPLICABLE":
                    continue
                s["evaluated"] += 1
                chk = rb.check(r["checkId"]) if rb else None
                if chk and chk.get("kind") == "graded":
                    fired = r["result"] < max(lv["score"] for lv in chk["levels"])
                else:
                    fired = r["result"] == "FAIL"
                if fired:
                    s["fired"] += 1
                    if r.get("finding_id"):
                        s["fired_ids"].add(r["finding_id"])
        elif t == "override":
            s = st[(e["rubric"], e["checkId"])]
            if e["kind"] == "false_positive":
                s["false_positive"] += 1
                s["fp_ids"].add(e["finding_id"])
            else:
                s["accepted_risk"] += 1
            s["refs"].append(f"{e['kind']}:{e['finding_id']}")
        elif t == "miss" and e.get("should_have_fired") and "#" in e["should_have_fired"]:
            rid, cid = e["should_have_fired"].split("#", 1)
            st[(rid, cid)]["misses"] += 1
            st[(rid, cid)]["refs"].append(f"miss:{e['ref']}")

    checks_out = []
    last_judge = {}
    for e in inwin:
        if e["type"] == "evaluation":
            last_judge[e["rubric"]] = e["judge"]
    for rid, rb in sorted(rubrics.items()):
        cal_state = rb.calibration_state(cfg, last_judge.get(rid))
        n_runs = len(runs[rid])
        span_days = (until - first_seen[rid]).days if rid in first_seen else 0
        for c in rb.data["checks"]:
            s = st[(rid, c["id"])]
            flags = []
            rate = round(s["false_positive"] / s["fired"], 3) if s["fired"] else None
            if s["fired"] >= th["noisy_min_fired"] and rate is not None and rate > th["noisy_fp_rate"]:
                flags.append("noisy")
            silent = (s["evaluated"] >= 1 and s["fired"] == 0 and n_runs >= th["silent_min_runs"]
                      and span_days >= th["silent_min_days"])
            if silent and c["status"] == "active":
                flags.append("silent")
            if silent and c["status"] == "provisional":
                flags.append("stale_provisional")
            if s["misses"]:
                flags.append("missing")
            if c["status"] == "provisional" and (s["fired_ids"] - s["fp_ids"]):
                flags.append("ready_to_promote")
                s["refs"] += [f"hit:{i}" for i in sorted(s["fired_ids"] - s["fp_ids"])]
            if c["status"] != "deprecated":
                if cal_state == "stale_rubric":
                    flags.append("stale_calibration")
                if cal_state == "stale_judge":
                    flags.append("judge_changed")
            if s["accepted_risk"] >= th["waived_often"]:
                flags.append("waived_often")
            row = {"rubric": rid, "checkId": c["id"], "status": c["status"], "evaluated": s["evaluated"],
                   "fired": s["fired"], "false_positive": s["false_positive"], "accepted_risk": s["accepted_risk"],
                   "misses": s["misses"], "false_positive_rate": rate, "flags": flags, "evidence_refs": s["refs"]}
            if c.get("severity"):
                row["severity"] = c["severity"]
            checks_out.append(row)

    trace = {}
    if cfg.trace_path.exists():
        t = yaml.safe_load(cfg.trace_path.read_text(encoding="utf-8")) or {}
        trace = {d["id"]: d for d in t.get("dimensions", [])}
    dims = {}
    for did, d in trace.items():
        dims[did] = {"id": did, "misses_by_found_at": {"review": 0, "test": 0, "production": 0},
                     "covered_layers": sorted(k for k, v in d.get("coverage", {}).items() if v)
                     + (["machine"] if d.get("machine") else [])}
    unrouted = []
    for e in inwin:
        if e["type"] != "miss":
            continue
        if e["dimension"] in dims:
            dims[e["dimension"]]["misses_by_found_at"][e["found_at"]] += 1
        else:
            unrouted.append(e["ref"])
    dim_rows = list(dims.values())
    if unrouted:
        dim_rows.append({"id": "unknown", "misses_by_found_at": {}, "covered_layers": [], "unrouted_misses": unrouted})

    rep = {"schema": "maintenance-report/v5",
           "window": {"since": since.isoformat(), "until": until.isoformat(), "runs": len(run_ids)},
           "thresholds": th, "checks": checks_out, "dimensions": dim_rows}
    jsonschema.validate(rep, runtime_def("maintenance_report"))
    return rep


def render_md(rep: dict) -> str:
    w = rep["window"]
    lines = [f"## Rubric 维护报告", f"窗口 {w['since'][:10]} → {w['until'][:10]} · {w['runs']} 次运行", ""]
    flagged = [c for c in rep["checks"] if c["flags"]]
    if not flagged:
        lines.append("没有需要处理的检查。")
    else:
        lines.append("| 检查 | 状态 | 评判 | 命中 | 误报 | 接受风险 | 漏网 | flags |")
        lines.append("| :-- | :-- | --: | --: | --: | --: | --: | :-- |")
        for c in flagged:
            lines.append(f"| {c['rubric']}#{c['checkId']} | {c['status']}/{c.get('severity', 'graded')} | {c['evaluated']} | "
                         f"{c['fired']} | {c['false_positive']} | {c['accepted_risk']} | {c['misses']} | {', '.join(c['flags'])} |")
    prod = [d for d in rep["dimensions"] if d["misses_by_found_at"].get("production")]
    if prod:
        lines += ["", "### 线上漏网（业务环）"]
        for d in prod:
            lines.append(f"- `{d['id']}`：{d['misses_by_found_at']['production']} 次；当前覆盖层 {', '.join(d['covered_layers']) or '无'}")
    unk = [d for d in rep["dimensions"] if d.get("unrouted_misses")]
    if unk:
        lines += ["", "### 未归类的漏网", *[f"- {r}" for r in unk[0]["unrouted_misses"]]]
    lines += ["", "把 JSON 版本交给 rubric-author skill（入口：maintenance report）起草修改 PR。"]
    return "\n".join(lines)


def cmd_stats(args) -> int:
    cfg = Config.load(explicit=args.config)
    until = _when(args.until, datetime.now(timezone.utc))
    since = _when(args.since, until - timedelta(days=90))
    if since > until:
        raise UsageError("--since 晚于 --until")
    events = read_ledger(ledger_paths(cfg, args.ledger))
    rep = build_report(cfg, events, since, until, args.rubric)
    text = json.dumps(rep, ensure_ascii=False, indent=2) if args.format == "json" else render_md(rep)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text, encoding="utf-8")
    else:
        print(text)
    return 1 if any(c["flags"] for c in rep["checks"]) or any(d.get("unrouted_misses") for d in rep["dimensions"]) else 0
