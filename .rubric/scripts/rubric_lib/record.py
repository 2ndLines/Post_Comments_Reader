"""rubric record：把人的推翻与漏网写进 ledger。格式校验集中在这里，集成方只调用命令。"""
from __future__ import annotations

import jsonschema

from .core import Config, UsageError, append_ledger, ledger_paths, now_iso, read_ledger, runtime_def


def _find(cfg: Config, fid: str, extra) -> dict:
    for e in reversed(read_ledger(ledger_paths(cfg, extra))):
        if e.get("type") != "evaluation":
            continue
        for r in e["results"]:
            if r.get("finding_id") == fid:
                return {"rubric": e["rubric"], "checkId": r["checkId"], "run_id": e["run_id"], "target_ref": e["target_ref"]}
    raise UsageError(f"ledger 中找不到 finding {fid}")


def cmd_record(args) -> int:
    cfg = Config.load(explicit=args.config)
    if args.kind in ("fp", "accept"):
        hit = _find(cfg, args.finding_id, args.ledger)
        ev = {"type": "override", "at": now_iso(), "finding_id": args.finding_id, "run_id": hit["run_id"],
              "rubric": hit["rubric"], "checkId": hit["checkId"],
              "kind": "false_positive" if args.kind == "fp" else "accepted_risk",
              "reason": args.reason, "by": args.by, "artifact_ref": args.artifact_ref or hit["target_ref"]}
    else:
        ev = {"type": "miss", "at": now_iso(), "found_at": args.found_at, "dimension": args.dimension,
              "ref": args.ref, "by": args.by}
        if args.should_have_fired:
            ev["should_have_fired"] = args.should_have_fired
        if args.artifact_ref:
            ev["artifact_ref"] = args.artifact_ref
    try:
        jsonschema.validate(ev, runtime_def("ledger_event"))
    except jsonschema.ValidationError as e:
        raise UsageError(f"事件不合格式：{e.message}") from e
    append_ledger(cfg.ledger_path, [ev])
    print(f"已记录 {ev['type']}" + (f"（{ev['kind']}）{ev['rubric']}#{ev['checkId']}" if ev["type"] == "override"
                                   else f"（{ev['found_at']}）{ev['dimension']}"))
    return 0
