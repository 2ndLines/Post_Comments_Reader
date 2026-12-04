"""共享基础：配置、rubric 加载与选择、glob、ledger 读写、judge 身份。"""
from __future__ import annotations

import copy
import fnmatch
import glob as _glob
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

import yaml

from . import validate as V

PROMPT_VERSION = "judge/v6.0"

DEFAULT_CONFIG = {
    "rubrics_dir": ".rubric/rubrics",
    "trace": ".rubric/trace.yaml",
    "ledger": ".rubric/ledger.jsonl",
    "layers": [],
    "judge": {
        # 谁当 judge 由宿主决定（加载 skill 的 agent）。这里只定规则，不定模型。
        "match": "model",            # model：校准时与运行时的自报模型必须相同才能阻断；any：只看指纹
        "isolated": ["subagent", "fresh-session"],   # 只有这些隔离方式的结论能阻断、能盖校准戳
        "samples": 1,
        "calibrate_samples": 3,      # >1 时必须用 subagent，每个子 agent 独立作答
    },
    "thresholds": {
        "noisy_fp_rate": 0.30,
        "noisy_min_fired": 10,
        "silent_min_runs": 50,
        "silent_min_days": 90,
        "waived_often": 5,
    },
}


class UsageError(Exception):
    """用法或配置错误：退出码 2。"""


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def parse_time(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


@dataclass
class Config:
    root: Path
    data: dict
    path: Path | None = None

    @classmethod
    def load(cls, start: Path | None = None, explicit: Path | None = None) -> "Config":
        start = (start or Path.cwd()).resolve()
        if explicit is not None:
            p = explicit.resolve()
            if not p.is_file():
                raise UsageError(f"配置文件不存在：{explicit}")
        else:
            p = V.find_config(start)
        if p is None:
            return cls(root=V.infer_root(start), data=copy.deepcopy(DEFAULT_CONFIG), path=None)
        data = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
        if not isinstance(data, dict):
            raise UsageError(f"配置文件格式错误（应为 YAML 映射）：{p}")
        return cls(root=V.config_root(p), data=_merge(DEFAULT_CONFIG, data), path=p)

    @property
    def rubrics_dir(self) -> Path:
        return self.root / self.data["rubrics_dir"]

    @property
    def trace_path(self) -> Path:
        return self.root / self.data["trace"]

    @property
    def ledger_path(self) -> Path:
        return self.root / self.data["ledger"]

    @property
    def judge(self) -> dict:
        return self.data["judge"]

    @property
    def thresholds(self) -> dict:
        return self.data["thresholds"]


# ---------------------------------------------------------------- rubrics
@dataclass
class Rubric:
    path: Path
    data: dict
    fingerprint: str = field(init=False)

    def __post_init__(self):
        self.fingerprint = V.fingerprint(self.data)

    @property
    def id(self) -> str:
        return self.data["id"]

    @property
    def mode(self) -> str:
        return self.data["mode"]

    @property
    def live_checks(self) -> list[dict]:
        return V.live_checks(self.data)

    def check(self, cid: str) -> dict | None:
        return next((c for c in self.data["checks"] if c["id"] == cid), None)

    def judge_view(self) -> dict:
        """judge 可见字段，与指纹覆盖范围一致。"""
        body = {k: self.data[k] for k in V.JUDGE_RUBRIC_FIELDS if k in self.data and k != "schema"}
        body["checks"] = [{k: c[k] for k in V.JUDGE_CHECK_FIELDS if k in c} for c in self.live_checks]
        return body

    def calibration_paths(self) -> tuple[Path, Path]:
        cal = self.data.get("calibration") or {}
        base = self.path.parent
        manifest = base / cal["manifest"] if cal.get("manifest") else base / f"{self.id}.calibration" / "manifest.yaml"
        report = base / cal["report"] if cal.get("report") else manifest.parent / "report.json"
        return manifest, report

    def calibration_state(self, cfg: Config, judge: dict | None = None) -> str:
        """current：指纹与最近一次通过的、隔离的校准一致，且（match=model 时）judge 自报模型相同。"""
        cal = self.data.get("calibration") or {}
        if not cal.get("fingerprint") or not cal.get("report"):
            return "none"
        if cal["fingerprint"] != self.fingerprint:
            return "stale_rubric"
        rp = self.path.parent / cal["report"]
        try:
            rep = json.loads(rp.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return "none"
        if rep.get("fingerprint") != self.fingerprint:
            return "stale_rubric"
        j = rep.get("judge", {})
        if rep.get("passed") is not True or j.get("isolation") not in cfg.judge["isolated"]:
            return "none"
        if judge is not None and cfg.judge.get("match", "model") == "model":
            if (j.get("model"), j.get("prompt_version")) != (judge.get("model"), judge.get("prompt_version")):
                return "stale_judge"
        return "current"


def load_rubrics(cfg: Config) -> dict[str, Rubric]:
    out: dict[str, Rubric] = {}
    if not cfg.rubrics_dir.exists():
        return out
    for f in sorted(cfg.rubrics_dir.rglob("*.y*ml")):
        if f.suffix not in (".yaml", ".yml"):
            continue
        try:
            doc = yaml.safe_load(f.read_text(encoding="utf-8"))
        except yaml.YAMLError:
            continue
        if isinstance(doc, dict) and doc.get("schema") == "rubric/v5":
            out[doc["id"]] = Rubric(f, doc)
    return out


def load_rubric_file(path: Path) -> Rubric:
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(doc, dict) or doc.get("schema") != "rubric/v5":
        raise UsageError(f"{path} 不是 rubric/v5 文件")
    return Rubric(path.resolve(), doc)


def resolve_rubric_refs(cfg: Config, refs: list[str]) -> list[Rubric]:
    allr = load_rubrics(cfg)
    out = []
    for ref in refs:
        if ref in allr:
            out.append(allr[ref])
        elif Path(ref).exists():
            out.append(load_rubric_file(Path(ref)))
        else:
            raise UsageError(f"找不到 rubric：{ref}")
    return out


def glob_match(path: str, pattern: str) -> bool:
    p = PurePosixPath(path)
    if hasattr(p, "full_match"):  # Python 3.13+
        return p.full_match(pattern)
    rx = re.escape(pattern).replace(r"\*\*/", "(?:.*/)?").replace(r"\*\*", ".*").replace(r"\*", "[^/]*").replace(r"\?", "[^/]")
    return re.fullmatch(rx, path) is not None


def matches_triggers(path: str, triggers: list[str]) -> bool:
    in_rubric = path == ".rubric" or path.startswith(".rubric/")
    return any((not in_rubric or t.startswith(".rubric")) and glob_match(path, t) for t in triggers)


def expand_globs(root: Path, pattern: str) -> list[Path]:
    hits = [Path(p) for p in _glob.glob(str(root / pattern), recursive=True)]
    return sorted(h for h in hits if h.is_file())


# ---------------------------------------------------------------- ledger
def append_ledger(path: Path, events: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        for e in events:
            f.write(json.dumps(e, ensure_ascii=False, separators=(",", ":")) + "\n")


def read_ledger(paths: list[Path]) -> list[dict]:
    events = []
    for p in paths:
        if not p.exists():
            continue
        for n, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
            line = line.strip()
            if not line:
                continue
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError as e:
                raise UsageError(f"{p}:{n} 不是合法 JSON：{e}") from e
    return events


def ledger_paths(cfg: Config, extra: list[str] | None) -> list[Path]:
    paths = [cfg.ledger_path]
    for pat in extra or []:
        hits = [Path(p) for p in _glob.glob(pat, recursive=True)]
        paths += hits or [Path(pat)]
    return paths


def schema(name: str) -> dict:
    return V.load_schema(name)


def runtime_def(name: str) -> dict:
    s = schema("runtime.schema.json")
    return {"$defs": s["$defs"], "$ref": f"#/$defs/{name}"}
