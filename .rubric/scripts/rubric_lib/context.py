"""产物与上下文的获取：git diff、路径、resolver、input。"""
from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from .core import UsageError, expand_globs, matches_triggers


class MissingContext(Exception):
    pass


def git(root: Path, *args: str) -> str:
    p = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    if p.returncode != 0:
        raise UsageError(f"git {' '.join(args)} 失败：{p.stderr.strip()}")
    return p.stdout


@dataclass
class Workspace:
    """一次 run 面对的仓库状态。"""
    root: Path
    diff_range: str | None = None          # "base..head"、"HEAD"（工作区对 HEAD）或 None
    changed: list[str] = field(default_factory=list)
    inputs: dict[str, Path] = field(default_factory=dict)   # --context name=file

    @classmethod
    def for_diff(cls, root: Path, rng: str, inputs=None) -> "Workspace":
        ws = cls(root=root, diff_range=rng, inputs=inputs or {})
        names = git(root, "diff", "--name-only", *ws._range_args()).splitlines()
        if ".." not in rng:  # 工作区：包含未跟踪文件
            names += git(root, "ls-files", "--others", "--exclude-standard").splitlines()
        ws.changed = sorted(set(n for n in names if n))
        return ws

    def _range_args(self) -> list[str]:
        return [self.diff_range] if self.diff_range else []

    def diff_for(self, triggers: list[str]) -> tuple[str, list[str]]:
        files = [f for f in self.changed if matches_triggers(f, triggers)]
        if not files:
            return "", []
        tracked = git(self.root, "diff", *self._range_args(), "--", *files)
        parts = [tracked] if tracked else []
        if ".." not in (self.diff_range or ".."):
            untracked = set(git(self.root, "ls-files", "--others", "--exclude-standard", "--", *files).splitlines())
            for f in sorted(untracked):
                body = (self.root / f).read_text(encoding="utf-8", errors="replace").splitlines()
                parts.append(f"--- /dev/null\n+++ b/{f}\n@@ -0,0 +1,{len(body)} @@\n" + "\n".join("+" + l for l in body) + "\n")
        return "".join(parts), files


def read_files(root: Path, paths: list[Path]) -> str:
    out = []
    for p in paths:
        rel = p.relative_to(root) if p.is_relative_to(root) else p
        out.append(f"=== {rel} ===\n{p.read_text(encoding='utf-8', errors='replace')}")
    return "\n".join(out)


# ---------------------------------------------------------------- resolvers
EXPORT_RX = [
    re.compile(r"^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)", re.M),
    re.compile(r"^(?:async\s+)?def\s+([A-Za-z_]\w*)", re.M),          # Python 顶层函数
    re.compile(r"^class\s+([A-Za-z_]\w*)", re.M),
    re.compile(r"^func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)", re.M),         # Go 导出函数
]


def _exports(text: str) -> set[str]:
    names = set()
    for rx in EXPORT_RX:
        names |= set(rx.findall(text))
    return {n for n in names if not n.startswith("_")}


def resolver_callers_of_changed_exports(ws: Workspace, files: list[str]) -> str:
    names = set()
    for f in files:
        p = ws.root / f
        if p.exists():
            names |= _exports(p.read_text(encoding="utf-8", errors="replace"))
    if not names:
        return ""
    reviewing_rubric = any(f == ".rubric" or f.startswith(".rubric/") for f in files)
    out = []
    for n in sorted(names):
        p = subprocess.run(["git", "-C", str(ws.root), "grep", "-n", "-w", n], capture_output=True, text=True)
        hits = [
            l for l in p.stdout.splitlines()
            if (fp := l.split(":", 1)[0]) not in files
            and (reviewing_rubric or (fp != ".rubric" and not fp.startswith(".rubric/")))
        ]
        if hits:
            out.append(f"## {n}\n" + "\n".join(hits[:50]))
    return "\n\n".join(out)


def resolver_changed_files_full(ws: Workspace, files: list[str]) -> str:
    return read_files(ws.root, [ws.root / f for f in files if (ws.root / f).exists()])


def resolver_tests_for_changed_files(ws: Workspace, files: list[str]) -> str:
    stems = {Path(f).stem.split(".")[0] for f in files}
    cands = []
    for pat in ("**/*test*.*", "**/*spec*.*", "**/test_*.py", "**/*_test.go"):
        cands += expand_globs(ws.root, pat)
    hits = sorted({c for c in cands if any(s and s in c.name for s in stems)
                   and not any(part in (".git", ".rubric", "node_modules") for part in c.relative_to(ws.root).parts)})
    return read_files(ws.root, hits[:20])


def resolver_agents_md(ws: Workspace, files: list[str]) -> str:
    found = []
    dirs = {(ws.root / f).parent for f in files} or {ws.root}
    for d in dirs:
        for cur in [d, *d.parents]:
            for name in ("AGENTS.md", "CONTRIBUTING.md", "CLAUDE.md"):
                if (cur / name).exists():
                    found.append(cur / name)
            if cur == ws.root:
                break
    return read_files(ws.root, sorted(set(found)))


RESOLVERS = {
    "callers-of-changed-exports": resolver_callers_of_changed_exports,
    "changed-files-full": resolver_changed_files_full,
    "tests-for-changed-files": resolver_tests_for_changed_files,
    "agents-md": resolver_agents_md,
}


def resolve_context(entries: list[str], ws: Workspace | None, root: Path, files: list[str],
                    inputs: dict[str, Path], overrides: dict[str, Path] | None = None,
                    notes: list[str] | None = None) -> list[tuple[str, str]]:
    """把 judge_context 条目解析成 (名称, 内容)。缺失抛 MissingContext。

    overrides: 校准样本自带的上下文（键为原始条目）。
    ws 为 None 时（校准），resolver 若无 override 则记为“无”并写 notes。
    """
    out = []
    for e in entries:
        if overrides and e in overrides:
            out.append((e, overrides[e].read_text(encoding="utf-8", errors="replace")))
            continue
        if e.startswith("resolver:"):
            name = e.split(":", 1)[1]
            if name not in RESOLVERS:
                raise UsageError(f"未知 resolver：{name}（可用：{', '.join(sorted(RESOLVERS))}）")
            if ws is None:
                if notes is not None:
                    notes.append(f"{e} 在校准样本中不可用，按“无”提供；需要时在 manifest 的 context 中给出")
                out.append((e, "（无）"))
            else:
                out.append((e, RESOLVERS[name](ws, files) or "（无）"))
        elif e.startswith("input:"):
            name = e.split(":", 1)[1]
            p = inputs.get(name) or inputs.get("*")
            if p is None:
                raise MissingContext(f"{e} 未提供：用 --context {name}=<文件>")
            out.append((e, Path(p).read_text(encoding="utf-8", errors="replace")))
        else:
            hits = expand_globs(root, e)
            if not hits:
                raise MissingContext(f"上下文路径不存在：{e}")
            out.append((e, read_files(root, hits)))
    return out
