"""rubric init：初始化 .rubric 工作目录、拷贝公共脚本与 schema、盘点已有机检、迁移 v4 rubric。不覆盖已有用户配置与规则。"""
from __future__ import annotations

import json
import os
import re
import shutil
import stat
import sys
from pathlib import Path

import yaml

from .core import Config, UsageError

HERE = Path(__file__).resolve().parent
SRC_SCRIPTS = HERE.parent
SRC_SCHEMAS = HERE.parent.parent / "schemas"
IGNORE_COPY = shutil.ignore_patterns("__pycache__", "*.pyc", "*.pyo", ".DS_Store")

CONFIG_TEXT = """# rubric 配置（rubric-init 生成；以下路径均相对仓库根目录）
rubrics_dir: .rubric/rubrics
trace: .rubric/trace.yaml
ledger: .rubric/ledger.jsonl   # 默认不进 git（见 .gitignore）；CI 把它存到持久位置，maintain 时用 --ledger 合并
layers: []                     # 在默认词表之外追加的层级
judge:
  # judge 就是加载 rubric-review / rubric-calibrate 的那个 agent，不在这里指定模型。
  match: model                 # model：运行时 judge 的自报模型须与校准时相同才能阻断；any：只看 rubric 指纹
  isolated: [subagent, fresh-session]   # 只有这些隔离方式的结论能阻断、能盖校准戳
  samples: 1
  calibrate_samples: 3         # >1 时必须用子 agent 分别作答
thresholds:
  noisy_fp_rate: 0.30
  noisy_min_fired: 10
  silent_min_runs: 50
  silent_min_days: 90
  waived_often: 5
"""

PROBES = {
    "lint": ["eslint.config.*", ".eslintrc*", "biome.json*", ".ruff.toml", "ruff.toml", ".golangci.y*ml", ".rubocop.yml", ".flake8"],
    "typecheck": ["tsconfig*.json", "mypy.ini", ".mypy.ini", "pyrightconfig.json"],
    "format": [".prettierrc*", "prettier.config.*", ".editorconfig", "rustfmt.toml"],
    "test": ["vitest.config.*", "jest.config.*", "pytest.ini", "playwright.config.*", "karma.conf.*"],
    "schema": ["**/*.schema.json"],
}
PYPROJECT_TOOLS = {"ruff": "lint", "mypy": "typecheck", "pyright": "typecheck", "black": "format", "pytest": "test"}


def inventory(root: Path) -> dict:
    found: dict[str, list[str]] = {k: [] for k in PROBES}
    for kind, pats in PROBES.items():
        for pat in pats:
            for p in root.glob(pat):
                rel = p.relative_to(root)
                if any(part in ("node_modules", ".git", ".rubric") for part in rel.parts):
                    continue
                found[kind].append(str(rel))
    pp = root / "pyproject.toml"
    if pp.exists():
        text = pp.read_text(encoding="utf-8", errors="replace")
        for tool, kind in PYPROJECT_TOOLS.items():
            if re.search(rf"^\[tool\.{tool}", text, re.M):
                found[kind].append(f"pyproject.toml [tool.{tool}]")
    pkg = root / "package.json"
    scripts = {}
    if pkg.exists():
        try:
            scripts = json.loads(pkg.read_text(encoding="utf-8")).get("scripts", {})
        except json.JSONDecodeError:
            pass
    ci = []
    for wf in sorted((root / ".github" / "workflows").glob("*.y*ml")):
        try:
            jobs = (yaml.safe_load(wf.read_text(encoding="utf-8")) or {}).get("jobs", {}) or {}
        except yaml.YAMLError:
            jobs = {}
        ci.append({"file": str(wf.relative_to(root)), "jobs": sorted(jobs)})
    for f in (".gitlab-ci.yml", "Jenkinsfile", ".circleci/config.yml", "azure-pipelines.yml"):
        if (root / f).exists():
            ci.append({"file": f, "jobs": []})
    return {"machine_checks": {k: sorted(set(v)) for k, v in found.items()}, "package_scripts": scripts, "ci": ci,
            "note": "rubric-write 分流时读取：这里已有的机检不要再写进 rubric，在 non_goals 中注明。"}


def migrate(src: Path) -> dict:
    """v4.x → v5 草稿。只有人能填的字段写成 TODO，结果故意通不过 validate。"""
    old = yaml.safe_load(src.read_text(encoding="utf-8")) or {}
    new = {"schema": "rubric/v5", "id": old.get("id", "RUBRIC-TODO-001"), "version": old.get("version", "0.1.0"),
           "status": old.get("status", "provisional"), "layer": "TODO", "domain": "TODO",
           "intent": "TODO：这份 rubric 保护什么、防止谁受到什么损害", "owner": old.get("owner", "TODO"),
           "mode": old.get("mode", "gate")}
    for k in ("triggers", "scope", "judge_context", "non_goals", "judge_protocol", "routing_thresholds"):
        if k in old:
            new[k] = old[k]
    checks = []
    for c in old.get("checks", []):
        nc = {"id": c.get("id"), "status": c.get("status", "active"), "origin": c.get("origin", "TODO"),
              "intent": "TODO：这条检查失败造成的具体损害", "dimension": "TODO"}
        for k in ("severity", "weight", "criterion", "context", "evidence_rule", "suggestion_rule", "anchors"):
            if k in c:
                nc[k] = c[k]
        checks.append(nc)
    new["checks"] = checks
    return new


def _ensure_writable(target: Path) -> None:
    if target.is_symlink():
        return
    if target.is_dir():
        target.chmod((stat.S_IMODE(target.stat().st_mode)) | stat.S_IRWXU)
        for root_dir, dirs, files in os.walk(target, followlinks=False):
            rp = Path(root_dir)
            for d in dirs:
                dp = rp / d
                if not dp.is_symlink():
                    dp.chmod(stat.S_IMODE(dp.stat().st_mode) | stat.S_IRWXU)
            for fn in files:
                fp = rp / fn
                if not fp.is_symlink():
                    mode = stat.S_IMODE(fp.stat().st_mode) | stat.S_IRUSR | stat.S_IWUSR
                    if fp.name in ("rubric.py", "validate.py"):
                        mode |= stat.S_IXUSR
                    fp.chmod(mode)
    elif target.exists():
        target.chmod(stat.S_IMODE(target.stat().st_mode) | stat.S_IRUSR | stat.S_IWUSR)


def _cleanup_path(p: Path) -> None:
    if p.is_symlink() or p.is_file():
        if p.parent.exists() and not p.parent.is_symlink():
            p.parent.chmod(stat.S_IMODE(p.parent.stat().st_mode) | stat.S_IRWXU)
        p.unlink()
    elif p.exists():
        _ensure_writable(p)
        shutil.rmtree(p)


def _write_once(p: Path, text: str, created: list, skipped: list):
    if p.is_symlink():
        raise UsageError(f"拒绝使用软链接：{p}，请改为真实文件")
    if p.exists():
        if not p.is_file():
            raise UsageError(f"路径已存在但不是普通文件：{p}")
        skipped.append(str(p))
        return
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")
    created.append(str(p))


def _sync_dir(src: Path, dst: Path, root: Path, created: list, skipped: list) -> None:
    if not src.is_dir():
        raise UsageError(f"缺少公共资源目录：{src}")
    src_real = src.resolve()
    dst_parent_real = dst.parent.resolve() if dst.parent.exists() else root.resolve()
    if not dst.is_symlink() and dst.exists():
        dst_real = dst.resolve()
        if src_real == dst_real:
            skipped.append(f"{dst}（源与目标相同，跳过拷贝）")
            return
        if src_real.is_relative_to(dst_real) or dst_real.is_relative_to(src_real):
            raise UsageError(f"源目录与目标目录存在嵌套关系，无法拷贝：{src} -> {dst}")
    elif dst_parent_real == src_real or dst_parent_real.is_relative_to(src_real):
        raise UsageError(f"目标目录位于公共资源目录内部，无法拷贝：{dst}")

    dst.parent.mkdir(parents=True, exist_ok=True)
    pid = os.getpid()
    tmp = dst.parent / f".{dst.name}.tmp-{pid}"
    bak = dst.parent / f".{dst.name}.bak-{pid}"
    _cleanup_path(tmp)
    _cleanup_path(bak)
    try:
        shutil.copytree(src_real, tmp, symlinks=False, ignore=IGNORE_COPY)
        _ensure_writable(tmp)
        existed = dst.exists() or dst.is_symlink()
        if existed:
            dst.rename(bak)
        try:
            tmp.rename(dst)
        except Exception:
            if (bak.exists() or bak.is_symlink()) and not (dst.exists() or dst.is_symlink()):
                bak.rename(dst)
            raise
        _cleanup_path(bak)
    finally:
        _cleanup_path(tmp)
    created.append(f"{dst}（{'已刷新拷贝' if existed else '已拷贝'}）")


def cmd_init(args) -> int:
    root = Path(args.dir).resolve()
    if not root.is_dir():
        raise UsageError(f"目录不存在：{root}")
    rubric_home = root / ".rubric"
    if rubric_home.is_symlink():
        raise UsageError(f"拒绝使用软链接：{rubric_home}，请先改为真实目录")
    if rubric_home.exists() and not rubric_home.is_dir():
        raise UsageError(f"路径已存在但不是目录：{rubric_home}")
    created, skipped, warnings = [], [], []
    legacy = [name for name in ("rubric.config.yaml", "rubrics", "trace.yaml")
              if (root / name).exists() or (root / name).is_symlink()]
    if legacy:
        warnings.append(f"检测到仓库根目录存在旧版路径（{', '.join(legacy)}），当前已统一收纳至 .rubric/，请人工核对并迁移旧文件")
    try:
        _sync_dir(SRC_SCRIPTS, rubric_home / "scripts", root, created, skipped)
        _sync_dir(SRC_SCHEMAS, rubric_home / "schemas", root, created, skipped)
        rubric_home.mkdir(exist_ok=True)
        _write_once(rubric_home / "config.yaml", CONFIG_TEXT, created, skipped)
        rubrics_dir = rubric_home / "rubrics"
        if rubrics_dir.is_symlink():
            raise UsageError(f"拒绝使用软链接：{rubrics_dir}，请先改为真实目录")
        if rubrics_dir.exists() and not rubrics_dir.is_dir():
            raise UsageError(f"路径已存在但不是目录：{rubrics_dir}")
        rubrics_dir.mkdir(exist_ok=True)
        _write_once(rubric_home / "trace.yaml", "schema: trace/v5\ndimensions: []\n", created, skipped)
        _write_once(rubric_home / "ledger.jsonl", "", created, skipped)
        gi = root / ".gitignore"
        if gi.is_symlink():
            raise UsageError(f"拒绝使用软链接：{gi}，请改为真实文件")
        if gi.exists() and not gi.is_file():
            raise UsageError(f"路径已存在但不是普通文件：{gi}")
        gi_text = gi.read_text(encoding="utf-8") if gi.exists() else ""
        gi_lines = [l.strip() for l in gi_text.splitlines()]
        if any(l in {".rubric", ".rubric/", "/.rubric", "/.rubric/"} for l in gi_lines):
            warnings.append(f"{gi} 中存在整目录忽略规则（.rubric/），会忽略配置、规则与公共脚本，请改为仅忽略运行态文件")
        for line in (".rubric/ledger.jsonl", ".rubric/work/", ".rubric/**/__pycache__/"):
            if line not in gi_lines:
                prefix = "\n" if gi_text and not gi_text.endswith("\n") else ""
                with open(gi, "a", encoding="utf-8") as f:
                    f.write(prefix + line + "\n")
                gi_text += prefix + line + "\n"
                gi_lines.append(line)
                created.append(f"{gi}（追加 {line}）")
        inv = rubric_home / "inventory.json"
        if inv.is_symlink():
            raise UsageError(f"拒绝使用软链接：{inv}，请改为真实文件")
        if inv.exists() and not inv.is_file():
            raise UsageError(f"路径已存在但不是普通文件：{inv}")
        inv.write_text(json.dumps(inventory(root), ensure_ascii=False, indent=2), encoding="utf-8")
        created.append(f"{inv}（每次刷新）")
        if args.migrate:
            cfg = Config.load(explicit=rubric_home / "config.yaml")
            cfg.rubrics_dir.mkdir(parents=True, exist_ok=True)
            src = Path(args.migrate)
            if not src.exists() and (root / src).exists():
                src = root / src
            if not src.exists():
                raise UsageError(f"迁移源不存在：{args.migrate}")
            files = [src] if src.is_file() else sorted(x for x in src.rglob("*.y*ml") if x.suffix in (".yaml", ".yml"))
            for f in files:
                doc = yaml.safe_load(f.read_text(encoding="utf-8"))
                if not isinstance(doc, dict) or "checks" not in doc or doc.get("schema") == "rubric/v5":
                    continue
                new = migrate(f)
                _write_once(cfg.rubrics_dir / f"{new['id']}.yaml",
                            "# 由 rubric init --migrate 生成：补齐所有 TODO 并重新校准后才能通过 validate\n"
                            + yaml.safe_dump(new, allow_unicode=True, sort_keys=False), created, skipped)
    except PermissionError as e:
        raise UsageError(f"不可写：{e}") from e
    for c in created:
        print(f"创建 {c}")
    for s in skipped:
        print(f"已存在，未覆盖 {s}")
    for w in warnings:
        print(f"注意：{w}", file=sys.stderr)
    return 0
