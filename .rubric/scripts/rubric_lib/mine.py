"""mine：从 git 历史里找第一批候选缺陷（回滚、修复类提交、热点文件）。只做检索与归类，不判断。"""
from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from pathlib import Path

from .context import git
from .core import UsageError

FIX_RX = re.compile(r"\b(fix(e[sd])?|bug|hotfix|incident|regression|security|vuln|revert|rollback|cve)\b|修复|回滚|事故|故障|漏洞|紧急", re.I)
REVERT_RX = re.compile(r'^Revert "(.+)"|^revert[:(]|回滚', re.I)
REF_RX = re.compile(r"(#\d+|[A-Z][A-Z0-9]+-\d+|INC-[\w-]+)")


def mine(root: Path, since: str, limit: int) -> dict:
    try:
        raw = git(root, "log", f"--since={since}", "--no-merges",
                  "--pretty=format:%H%x1f%ad%x1f%an%x1f%s%x1f%b%x1e", "--date=short")
    except UsageError as e:
        raise UsageError(f"读取 git 历史失败（需要在 git 仓库内运行）：{e}") from e
    commits = []
    for block in raw.split("\x1e"):
        parts = block.strip("\n").split("\x1f")
        if len(parts) < 5:
            continue
        h, date, author, subject, body = parts[:5]
        commits.append({"sha": h[:10], "date": date, "author": author, "subject": subject,
                        "body": body.strip()[:400], "files": []})
    for c in commits:
        if FIX_RX.search(c["subject"] + " " + c["body"]) or REVERT_RX.search(c["subject"]):
            raw_files = [f for f in git(root, "show", "--name-only", "--pretty=format:", c["sha"]).splitlines() if f]
            c["files"] = [f for f in raw_files if f != ".rubric" and not f.startswith(".rubric/")]
            c["_only_rubric"] = bool(raw_files) and not c["files"]
    fixes = [c for c in commits if FIX_RX.search(c["subject"] + " " + c["body"]) and not c.get("_only_rubric")]
    reverts = [c for c in commits if REVERT_RX.search(c["subject"]) and not c.get("_only_rubric")]
    for c in commits:
        c.pop("_only_rubric", None)
    hot = Counter(f for c in fixes for f in c["files"])
    by_dir = defaultdict(list)
    for c in fixes:
        dirs = {"/".join(f.split("/")[:2]) for f in c["files"]} or {"."}
        for d in dirs:
            by_dir[d].append(c["sha"])
    for c in fixes:
        c["refs"] = sorted(set(REF_RX.findall(c["subject"] + " " + c["body"])))
    return {
        "since": since, "commits_scanned": len(commits),
        "reverts": reverts[:limit],
        "fix_commits": fixes[:limit],
        "hot_files": hot.most_common(20),
        "fix_commits_by_area": sorted(({"area": d, "count": len(v), "shas": v[:10]} for d, v in by_dir.items()),
                                      key=lambda x: -x["count"])[:20],
        "note": "这些只是候选。是否构成某个风险域的真实缺陷、该在哪一层拦截，由 agent 读提交内容后判断，并请人确认。",
    }


def cmd_mine(args) -> int:
    root = Path(args.dir).resolve()
    res = mine(root, args.since, args.limit)
    text = json.dumps(res, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text, encoding="utf-8")
        print(f"已写入 {args.out}：扫描 {res['commits_scanned']} 个提交，修复类 {len(res['fix_commits'])}，回滚 {len(res['reverts'])}")
    else:
        print(text)
    return 0
