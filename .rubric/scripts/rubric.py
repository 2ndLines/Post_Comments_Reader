#!/usr/bin/env python3
"""rubric 脚本入口。所有命令都是确定性的：不调用任何模型。

需要判断的地方（review / calibrate）分两段：prepare 出题，宿主 agent 作答，finalize 校验并计算。

退出码：0 正常；1 有阻断 / 校准未通过 / 有维护 flag / validate 有 error；2 用法或配置错误；
        3 无法评判（缺上下文等）；4 答卷不合格（按提示改好再 finalize）；5 报告与答卷重算不一致。
依赖：Python ≥ 3.10、PyYAML、jsonschema；--diff 与 mine 需要 git。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

try:
    import yaml  # noqa: F401
    import jsonschema  # noqa: F401
except ImportError as e:  # pragma: no cover
    print(f"缺少依赖 {e.name}：pip install pyyaml jsonschema", file=sys.stderr)
    sys.exit(2)

from rubric_lib.core import UsageError  # noqa: E402

SCRIPT = Path(__file__).resolve()


def _judge_args(p):
    p.add_argument("job", help="prepare 输出的作业目录")
    p.add_argument("--judge-model", required=True, help="作答模型的自报标识（含版本），不确定写 unknown")
    p.add_argument("--judge-host", help="宿主，如 claude-code、cursor、codex、ci-agent")
    p.add_argument("--isolation", required=True, choices=["subagent", "fresh-session", "inline"])


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="rubric.py", description="rubric 确定性脚本（不调用模型）")
    ap.add_argument("--config", type=Path, help=".rubric/config.yaml（默认向上查找）")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("init", help="初始化 .rubric 工作目录、拷贝公共脚本、盘点机检、迁移旧版 rubric")
    p.add_argument("--dir", default=".")
    p.add_argument("--migrate")

    p = sub.add_parser("mine", help="从 git 历史挑候选缺陷")
    p.add_argument("--dir", default=".")
    p.add_argument("--since", default="180 days ago")
    p.add_argument("--limit", type=int, default=60)
    p.add_argument("--out")

    p = sub.add_parser("validate", help="静态校验 rubric / trace / 校准集")
    p.add_argument("paths", nargs="*", help="待校验文件或目录（默认读取 .rubric/config.yaml 配置路径）")
    p.add_argument("--config", dest="validate_config", type=Path, help=".rubric/config.yaml（默认向上查找）")
    p.add_argument("--trace", type=Path, help="指定 trace.yaml 路径")
    p.add_argument("--fingerprint", type=Path, metavar="RUBRIC", help="打印 rubric 的 judge 指纹")
    p.add_argument("--format", choices=["text", "json"], default="text", help="输出格式")

    p = sub.add_parser("review", help="工作环：评审产物")
    rs = p.add_subparsers(dest="phase", required=True)
    q = rs.add_parser("prepare", help="出题")
    q.add_argument("--rubric", action="append")
    q.add_argument("--layer", action="append")
    t = q.add_mutually_exclusive_group(required=True)
    t.add_argument("--diff", help="base..head；HEAD 表示工作区对 HEAD")
    t.add_argument("--path", nargs="+")
    t.add_argument("--artifact")
    t.add_argument("--pair", nargs=2, metavar=("A", "B"))
    q.add_argument("--context", action="append", help="name=file，提供 input:<name>")
    q.add_argument("--samples", type=int)
    q.add_argument("--trigger", choices=["ci", "hook", "cron", "manual"], default="manual")
    q.add_argument("--job", help="作业目录（默认 .rubric/work/<id>）")
    q = rs.add_parser("finalize", help="校验答卷并计算结论")
    _judge_args(q)
    q.add_argument("--format", choices=["md", "json", "agent"], default="md")
    q.add_argument("--no-ledger", action="store_true")
    q = rs.add_parser("gate", help="CI 用：从答卷重算，按结果给退出码")
    q.add_argument("job")

    p = sub.add_parser("calibrate", help="校准环：用校准集检验 judge 与人工标注是否一致")
    rs = p.add_subparsers(dest="phase", required=True)
    q = rs.add_parser("prepare", help="出题（不含期望）")
    q.add_argument("--rubric", action="append", required=True)
    q.add_argument("--split", choices=["holdout", "regression", "all"], default="all")
    q.add_argument("--samples", type=int)
    q.add_argument("--job")
    q = rs.add_parser("finalize", help="对比人工标注，出校准报告")
    _judge_args(q)
    q.add_argument("--stamp", action="store_true", help="通过且 judge 隔离时，把报告路径与指纹写回 rubric")
    q.add_argument("--out")

    p = sub.add_parser("record", help="记录推翻或漏网")
    rs = p.add_subparsers(dest="kind", required=True)
    for kind, h in (("fp", "判错了：不是缺陷"), ("accept", "判对了，但这次接受风险")):
        q = rs.add_parser(kind, help=h)
        q.add_argument("finding_id")
        q.add_argument("--reason", required=True)
        q.add_argument("--by", required=True)
        q.add_argument("--artifact-ref")
        q.add_argument("--ledger", action="append")
    q = rs.add_parser("miss", help="judge 没报出的缺陷")
    q.add_argument("--dimension", required=True)
    q.add_argument("--found-at", required=True, choices=["review", "test", "production"])
    q.add_argument("--ref", required=True)
    q.add_argument("--by", required=True)
    q.add_argument("--should-have-fired")
    q.add_argument("--artifact-ref")

    p = sub.add_parser("stats", help="读 ledger 出维护报告")
    p.add_argument("--since", default="90d")
    p.add_argument("--until", default="now")
    p.add_argument("--rubric", action="append")
    p.add_argument("--ledger", action="append", help="额外的 ledger 文件或 glob")
    p.add_argument("--format", choices=["json", "md"], default="md")
    p.add_argument("--out")
    return ap


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.cmd == "init":
            from rubric_lib.init import cmd_init
            return cmd_init(args)
        if args.cmd == "mine":
            from rubric_lib.mine import cmd_mine
            return cmd_mine(args)
        if args.cmd == "validate":
            from rubric_lib import validate
            rest = list(args.paths)
            cfg = args.validate_config or args.config
            if cfg:
                rest += ["--config", str(cfg)]
            if args.trace:
                rest += ["--trace", str(args.trace)]
            if args.fingerprint:
                rest += ["--fingerprint", str(args.fingerprint)]
            if args.format != "text":
                rest += ["--format", args.format]
            return validate.main(rest)
        if args.cmd == "review":
            from rubric_lib import review
            return {"prepare": lambda: review.cmd_prepare(args, f"{SCRIPT}"),
                    "finalize": lambda: review.cmd_finalize(args),
                    "gate": lambda: review.cmd_gate(args)}[args.phase]()
        if args.cmd == "calibrate":
            from rubric_lib import calibrate
            return calibrate.cmd_prepare(args, f"{SCRIPT}") if args.phase == "prepare" else calibrate.cmd_finalize(args)
        if args.cmd == "record":
            from rubric_lib.record import cmd_record
            return cmd_record(args)
        if args.cmd == "stats":
            from rubric_lib.stats import cmd_stats
            return cmd_stats(args)
    except UsageError as e:
        print(f"rubric: {e}", file=sys.stderr)
        return 2
    return 2


if __name__ == "__main__":
    sys.exit(main())
