#!/usr/bin/env python3
"""rubric validate (v5)

校验 rubric、trace、校准集 manifest 是否符合 v5 契约。只做能形式化的检查；
措辞类问题只给 warning，交给人判断。

用法（通过 .rubric/scripts/rubric.py validate 调用）:
  validate.py [PATH ...]            # 文件或目录；默认读 .rubric/config.yaml 的 rubrics_dir 与 trace
  validate.py --fingerprint FILE    # 打印 rubric 的 judge 指纹
  validate.py --format json PATH    # 机器可读输出

退出码: 0 无 error；1 有 error；2 用法或文件读取错误。
依赖: PyYAML、jsonschema。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

try:
    import yaml
    import jsonschema
except ImportError as e:  # pragma: no cover
    print(f"missing dependency: {e.name} (pip install pyyaml jsonschema)", file=sys.stderr)
    sys.exit(2)

HERE = Path(__file__).resolve().parent
SCHEMA_DIR = next((d for d in (HERE.parent / "schemas", HERE.parent.parent / "schemas", HERE / "schemas") if d.is_dir()),
                  HERE.parent / "schemas")
DEFAULT_LAYERS = {"requirement", "design", "code", "test", "config", "doc", "model-output"}
MAX_ACTIVE_CHECKS = 6
MIN_HOLDOUT_EACH = 2
DEFAULT_ISOLATED = {"subagent", "fresh-session"}
ISOLATED = set(DEFAULT_ISOLATED)   # 由 .rubric/config.yaml 的 judge.isolated 覆盖

VAGUE = [
    r"\bclean\b", r"\breasonable\b", r"\bgood\b", r"\bappropriate(ly)?\b", r"\brobust\b",
    r"\bproper(ly)?\b", r"\belegant\b", r"\bsufficient(ly)?\b", r"\badequate(ly)?\b",
    r"\bwell[- ]structured\b", r"\bas needed\b", r"\bbest practices?\b",
    "尽量", "合理", "优雅", "适当", "恰当", "良好", "足够", "必要时", "规范的", "简洁",
]
CONJ = [r"\band also\b", r"\bas well as\b", "并且", "同时还", "以及", "而且"]
WEAK_SUGGESTION = [r"\bconsider\b", r"\bimprove\b", r"\bbe careful\b", r"\btry to\b",
                   "考虑", "注意", "尽量", "优化一下", "完善"]
LEAKY_NAME = re.compile(r"(pass|fail|good|bad|ok|ng|correct|wrong|positive|negative|合规|违规)", re.I)


# ---------------------------------------------------------------- helpers
class Report:
    def __init__(self):
        self.items: list[dict] = []

    def add(self, level, file, where, msg):
        self.items.append({"level": level, "file": str(file), "where": where, "message": msg})

    def error(self, file, where, msg):
        self.add("error", file, where, msg)

    def warn(self, file, where, msg):
        self.add("warning", file, where, msg)

    @property
    def errors(self):
        return [i for i in self.items if i["level"] == "error"]


def load_yaml(path: Path):
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def load_schema(name):
    with open(SCHEMA_DIR / name, encoding="utf-8") as f:
        return json.load(f)


def as_list(v):
    if v is None:
        return []
    return v if isinstance(v, list) else [v]


def norm(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def live_checks(rubric):
    return [c for c in rubric.get("checks", []) if c.get("status") != "deprecated"]


def config_root(cfg_path: Path) -> Path:
    p = cfg_path.resolve()
    return p.parent.parent if p.parent.name == ".rubric" else p.parent


def infer_root(start: Path) -> Path:
    cur = start.resolve()
    if cur.is_file():
        cur = cur.parent
    for d in [cur, *cur.parents]:
        if d.name == ".rubric":
            return d.parent
    return cur


def find_config(start: Path) -> Path | None:
    cur = start.resolve()
    if cur.is_file():
        cur = cur.parent
    for d in [cur, *cur.parents]:
        if d.name == ".rubric" and (d / "config.yaml").is_file():
            return d / "config.yaml"
        p = d / ".rubric" / "config.yaml"
        if p.is_file():
            return p
    return None


# ---------------------------------------------------------------- fingerprint
JUDGE_CHECK_FIELDS = ["id", "kind", "criterion", "levels", "context", "evidence_rule", "suggestion_rule", "anchors"]
JUDGE_RUBRIC_FIELDS = ["schema", "mode", "triggers", "scope", "judge_context", "non_goals", "judge_protocol"]


def fingerprint(rubric: dict) -> str:
    """judge 指纹：只覆盖 judge 实际看到的内容。

    包含：mode、triggers/scope、judge_context、non_goals、judge_protocol，
    以及每条未废弃检查的 id/kind/criterion/levels/context/evidence_rule/suggestion_rule/anchors。
    不包含：id、version、status、layer、domain、intent、owner、calibration、
    routing_thresholds，以及检查的 status/origin/intent/dimension/severity/weight。
    规则：canonical JSON（键排序、UTF-8、无空白），检查按 id 排序，kind 缺省视为 binary。
    运行时 CLI 必须用同一算法。
    """
    body = {k: rubric[k] for k in JUDGE_RUBRIC_FIELDS if k in rubric}
    checks = []
    for c in sorted(live_checks(rubric), key=lambda c: c.get("id", "")):
        cc = {k: c[k] for k in JUDGE_CHECK_FIELDS if k in c}
        cc.setdefault("kind", "binary")
        checks.append(cc)
    body["checks"] = checks
    blob = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(blob.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- rubric
def lint_text(rep, f, where, text, patterns, msg):
    for p in patterns:
        if re.search(p, text or "", re.I):
            rep.warn(f, where, f"{msg}: '{re.search(p, text, re.I).group(0)}'")


def check_rubric(path: Path, r: dict, rep: Report, layers: set[str]):
    rid = r.get("id", path.stem)
    mode = r.get("mode")
    checks = r.get("checks", [])
    live = live_checks(r)

    # ids
    ids = [c.get("id") for c in checks]
    for d in {i for i in ids if ids.count(i) > 1}:
        rep.error(path, d, "检查 id 重复")

    if r.get("layer") not in layers:
        rep.error(path, "layer", f"未知 layer '{r.get('layer')}'，可选：{sorted(layers)}（在 .rubric/config.yaml 的 layers 中扩展）")

    if len(live) > MAX_ACTIVE_CHECKS:
        rep.error(path, "checks", f"未废弃检查 {len(live)} 条，上限 {MAX_ACTIVE_CHECKS}：按 domain 或 dimension 拆分")

    # mode completeness
    if mode == "scored":
        missing = [c["id"] for c in live if "weight" not in c]
        if missing:
            rep.error(path, "checks", f"scored 模式下这些检查缺 weight：{missing}")
        total = sum(c.get("weight", 0) for c in live)
        if abs(total - 100) > 0.01:
            rep.error(path, "checks", f"未废弃检查权重和为 {total}，应为 100")
        rt = r.get("routing_thresholds", {})
        if rt and rt.get("escalate_min", 0) > rt.get("auto_pass", 100):
            rep.error(path, "routing_thresholds", "escalate_min 不能大于 auto_pass")
    else:
        for c in checks:
            if "weight" in c:
                rep.error(path, c.get("id"), f"weight 只用于 scored 模式（当前 {mode}）")
            if c.get("kind") == "graded":
                rep.error(path, c.get("id"), f"graded 检查只用于 scored 模式（当前 {mode}）")
    if mode != "pairwise" and "judge_protocol" in r:
        rep.warn(path, "judge_protocol", "judge_protocol 只在 pairwise 模式生效")
    if mode != "scored" and "routing_thresholds" in r:
        rep.warn(path, "routing_thresholds", "routing_thresholds 只在 scored 模式生效")

    has_active_blocker = False
    for c in checks:
        cid = c.get("id", "?")
        st = c.get("status")
        kind = c.get("kind", "binary")
        origin = c.get("origin", "")

        if kind == "binary":
            anchors = c.get("anchors") or {}
            if c.get("severity") == "blocker" and st != "deprecated":
                if not as_list(anchors.get("pass")) or not as_list(anchors.get("fail")):
                    rep.error(path, cid, "blocker 必须同时有 anchors.pass 与 anchors.fail")
                if st == "active" and not (origin.startswith("real:") or origin.startswith("user-redline")):
                    rep.error(path, cid, "active blocker 的 origin 必须是 real:<ref> 或 user-redline；借来的缺陷只能 warn 或 provisional")
                if st == "active" and r.get("status") == "active":
                    has_active_blocker = True
            lint_text(rep, path, f"{cid}.criterion", c.get("criterion"), VAGUE, "条件含模糊词")
            lint_text(rep, path, f"{cid}.criterion", c.get("criterion"), CONJ, "条件可能不是原子的（含连接词）")
        else:
            scores = [lv.get("score") for lv in c.get("levels", [])]
            if scores != sorted(set(scores)):
                rep.error(path, cid, f"levels.score 必须严格递增且不重复：{scores}")
            for lv in c.get("levels", []):
                lint_text(rep, path, f"{cid}.levels[{lv.get('score')}]", lv.get("condition"), VAGUE, "等级条件含模糊词")

        lint_text(rep, path, f"{cid}.suggestion_rule", c.get("suggestion_rule"), WEAK_SUGGESTION, "修改建议不是祈使的具体编辑")

    return has_active_blocker


def check_calibration(path: Path, r: dict, rep: Report, has_active_blocker: bool):
    cal = r.get("calibration") or {}
    fp = fingerprint(r)
    default_manifest = path.parent / f"{r.get('id')}.calibration" / "manifest.yaml"
    manifest_path = (path.parent / cal["manifest"]) if cal.get("manifest") else default_manifest

    if has_active_blocker:
        if not cal.get("fingerprint"):
            rep.error(path, "calibration", "active rubric 含 active blocker，但没有校准记录：先运行 rubric calibrate")
        elif cal["fingerprint"] != fp:
            rep.error(path, "calibration", f"rubric 在校准后被改动（记录 {cal['fingerprint'][:19]}…，当前 {fp[:19]}…）：重新运行 rubric calibrate")
        if cal.get("report"):
            rp = path.parent / cal["report"]
            if not rp.exists():
                rep.error(path, "calibration.report", f"校准报告不存在：{rp}")
            else:
                rpt = load_yaml(rp) if rp.suffix in (".yaml", ".yml") else json.load(open(rp, encoding="utf-8"))
                if rpt.get("fingerprint") != fp:
                    rep.error(path, "calibration.report", "校准报告的指纹与当前 rubric 不一致")
                if rpt.get("passed") is not True:
                    rep.error(path, "calibration.report", "最近一次校准未通过，blocker 不能生效")
                iso = (rpt.get("judge") or {}).get("isolation")
                if iso not in ISOLATED:
                    rep.error(path, "calibration.report", f"校准 judge 的隔离方式是 {iso!r}，只有 {sorted(ISOLATED)} 的校准才能让 blocker 生效")
        elif cal.get("fingerprint"):
            rep.error(path, "calibration.report", "有指纹但缺少报告路径")

    if not manifest_path.exists():
        if r.get("status") == "active":
            rep.error(path, "calibration.manifest", f"active rubric 缺少校准集：{manifest_path}")
        else:
            rep.warn(path, "calibration.manifest", f"尚无校准集：{manifest_path}")
        return
    check_manifest(manifest_path, load_yaml(manifest_path), rep, rubric=r)


def check_manifest(path: Path, m: dict, rep: Report, rubric: dict | None):
    try:
        jsonschema.validate(m, load_schema("calibration-manifest.schema.json"))
    except jsonschema.ValidationError as e:
        rep.error(path, "/".join(map(str, e.absolute_path)) or "<root>", e.message)
        return
    if rubric is None:
        return
    if m["rubric"] != rubric.get("id"):
        rep.error(path, "rubric", f"manifest 指向 {m['rubric']}，rubric 是 {rubric.get('id')}")
    all_ids = {c["id"]: c for c in rubric.get("checks", [])}
    pass_verdicts = {"APPROVE", "AUTO_PASS"}
    anchors = []
    for c in rubric.get("checks", []):
        for k in ("pass", "fail"):
            anchors += as_list((c.get("anchors") or {}).get(k))
        for lv in c.get("levels", []):
            anchors += as_list(lv.get("anchor"))
    anchors_n = [norm(a) for a in anchors if len(norm(a)) >= 20]

    n_fail = n_pass = n_real = 0
    sids = [s["id"] for s in m["samples"]]
    for d in {i for i in sids if sids.count(i) > 1}:
        rep.error(path, d, "样本 id 重复")
    for s in m["samples"]:
        sid = s["id"]
        for cid in s["expect"].get("fail_checks", []) + list(s["expect"].get("levels", {}).keys()):
            if cid not in all_ids:
                rep.error(path, sid, f"期望引用了不存在的检查 {cid}")
            elif all_ids[cid].get("status") == "deprecated":
                rep.warn(path, sid, f"期望引用了已废弃的检查 {cid}")
        files = [s[k] for k in ("file", "file_a", "file_b") if k in s]
        for fn in files:
            fp = path.parent / fn
            if LEAKY_NAME.search(Path(fn).name):
                rep.warn(path, sid, f"文件名可能泄露期望结论：{fn}")
            if not fp.exists():
                rep.error(path, sid, f"样本文件不存在：{fn}")
                continue
            if s["split"] == "holdout":
                content = norm(fp.read_text(encoding="utf-8", errors="replace"))
                for a in anchors_n:
                    if a in content or (len(content) >= 20 and content in a):
                        rep.error(path, sid, "holdout 样本与某个锚点内容重叠：教学样本不能用来考试")
                        break
        if s["split"] == "holdout":
            failing = bool(s["expect"].get("fail_checks")) or s["expect"]["verdict"] not in pass_verdicts | {"TIE"}
            n_fail += failing
            n_pass += not failing
            n_real += s["source"] == "real"
    level = rep.error if rubric.get("status") == "active" else rep.warn
    if n_fail < MIN_HOLDOUT_EACH or n_pass < MIN_HOLDOUT_EACH:
        level(path, "samples", f"holdout 需至少 {MIN_HOLDOUT_EACH} 个应判失败 + {MIN_HOLDOUT_EACH} 个应判通过（现为 {n_fail} / {n_pass}）")
    if n_fail + n_pass and n_real == 0:
        rep.warn(path, "samples", "holdout 全部是合成样本：校准只说明与变异样本一致")


# ---------------------------------------------------------------- trace
REF = re.compile(r"^(RUBRIC-[A-Z0-9]+(?:-[A-Z0-9]+)*)#(CHK-[0-9]{2,})$")


def check_trace(path: Path, t: dict, rubrics: dict, rep: Report, layers: set[str]):
    try:
        jsonschema.validate(t, load_schema("trace.schema.json"))
    except jsonschema.ValidationError as e:
        rep.error(path, "/".join(map(str, e.absolute_path)) or "<root>", e.message)
        return
    dims = {}
    for d in t["dimensions"]:
        if d["id"] in dims:
            rep.error(path, d["id"], "dimension 重复")
        dims[d["id"]] = d
        for layer, refs in d["coverage"].items():
            if layer not in layers:
                rep.error(path, d["id"], f"coverage 使用了未知 layer '{layer}'")
            for ref in refs:
                m = REF.match(ref)
                if not m:
                    continue  # PRD/设计条款等外部引用，不解析
                rid, cid = m.groups()
                rb = rubrics.get(rid)
                if rb is None:
                    rep.error(path, d["id"], f"引用的 rubric 不存在：{ref}")
                    continue
                r, rpath = rb
                chk = next((c for c in r["checks"] if c["id"] == cid), None)
                if chk is None:
                    rep.error(path, d["id"], f"引用的检查不存在：{ref}")
                    continue
                if chk.get("status") == "deprecated":
                    rep.warn(path, d["id"], f"引用的检查已废弃：{ref}")
                if r.get("layer") != layer:
                    rep.error(path, d["id"], f"{ref} 的 layer 是 {r.get('layer')}，却登记在 {layer} 下")
                if chk.get("dimension") != d["id"]:
                    rep.error(path, d["id"], f"{ref} 的 dimension 是 {chk.get('dimension')}，与此条目不一致")
        if not any(d["coverage"].values()) and not d.get("machine"):
            rep.warn(path, d["id"], "该性质在任何层都没人守")
        for inc in d.get("incidents", []):
            for layer in inc["escaped_at"]:
                if layer not in layers:
                    rep.error(path, d["id"], f"incident {inc['ref']} 的 escaped_at 使用了未知 layer '{layer}'")
            if "follow_up" not in inc:
                rep.warn(path, d["id"], f"incident {inc['ref']} 没有 follow_up：补检查，或写 [] 表示人决定接受")

    # 反向：每条检查的 dimension 必须登记，且登记里要引用回它
    for rid, (r, rpath) in rubrics.items():
        for c in live_checks(r):
            dim = c.get("dimension")
            if dim not in dims:
                rep.error(rpath, c["id"], f"dimension '{dim}' 未在 trace 中登记")
                continue
            refs = dims[dim]["coverage"].get(r.get("layer"), [])
            if f"{rid}#{c['id']}" not in refs:
                rep.error(rpath, c["id"], f"trace 中 {dim}.coverage.{r.get('layer')} 未引用 {rid}#{c['id']}")
            if dims[dim]["domain"] != r.get("domain"):
                rep.warn(rpath, c["id"], f"dimension {dim} 属于 domain {dims[dim]['domain']}，rubric 的 domain 是 {r.get('domain')}")


# ---------------------------------------------------------------- main
def _in_rubric_internal(path: Path) -> bool:
    parts = path.resolve().parts
    for i, part in enumerate(parts[:-1]):
        if part == ".rubric" and parts[i + 1] in ("work", "scripts", "schemas"):
            return True
    return False


def collect(paths: list[Path]):
    files = []
    seen: set[Path] = set()
    for p in paths:
        if p.is_dir():
            for x in sorted(p.rglob("*.y*ml")):
                if x.suffix not in (".yaml", ".yml"):
                    continue
                rel_parts = x.relative_to(p).parts
                if any(part in (".git", "node_modules") for part in rel_parts):
                    continue
                if _in_rubric_internal(x):
                    continue
                rx = x.resolve()
                if rx not in seen:
                    seen.add(rx)
                    files.append(x)
        else:
            rx = p.resolve()
            if rx not in seen:
                seen.add(rx)
                files.append(p)
    return files


def main(argv=None):
    ap = argparse.ArgumentParser(description="Validate rubric v5 files")
    ap.add_argument("paths", nargs="*", type=Path)
    ap.add_argument("--config", type=Path)
    ap.add_argument("--trace", type=Path)
    ap.add_argument("--fingerprint", type=Path, metavar="RUBRIC")
    ap.add_argument("--format", choices=["text", "json"], default="text")
    a = ap.parse_args(argv)

    if a.fingerprint:
        print(fingerprint(load_yaml(a.fingerprint)))
        return 0

    start = (a.paths[0] if a.paths else Path.cwd()).resolve()
    if a.config and not a.config.is_file():
        print(f"配置文件不存在：{a.config}", file=sys.stderr)
        return 2
    cfg_path = a.config.resolve() if a.config else find_config(start)
    try:
        cfg = (load_yaml(cfg_path) or {}) if cfg_path else {}
    except (OSError, yaml.YAMLError) as e:
        print(f"无法读取配置文件 {cfg_path}：{e}", file=sys.stderr)
        return 2
    if not isinstance(cfg, dict):
        print(f"配置文件格式错误（应为 YAML 映射）：{cfg_path}", file=sys.stderr)
        return 2
    base = config_root(cfg_path) if cfg_path else infer_root(start)
    layers = DEFAULT_LAYERS | set(cfg.get("layers", []))
    global ISOLATED
    ISOLATED = set((cfg.get("judge") or {}).get("isolated") or DEFAULT_ISOLATED)
    paths = a.paths or [base / cfg.get("rubrics_dir", ".rubric/rubrics")]
    trace_rel = cfg.get("trace", ".rubric/trace.yaml")
    trace_path = a.trace or (base / trace_rel if trace_rel else None)

    rep = Report()
    rubric_schema = load_schema("rubric.schema.json")
    rubrics: dict[str, tuple[dict, Path]] = {}
    traces = []
    try:
        files = collect(paths)
    except OSError as e:
        print(e, file=sys.stderr)
        return 2
    if trace_path and trace_path.is_file() and trace_path.resolve() not in {x.resolve() for x in files}:
        files.append(trace_path)

    for f in files:
        try:
            doc = load_yaml(f)
        except yaml.YAMLError as e:
            rep.error(f, "<parse>", f"YAML 无法解析：{e}")
            continue
        except OSError as e:
            print(e, file=sys.stderr)
            return 2
        kind = (doc or {}).get("schema") if isinstance(doc, dict) else None
        if kind == "rubric/v5":
            try:
                jsonschema.validate(doc, rubric_schema)
            except jsonschema.ValidationError as e:
                rep.error(f, "/".join(map(str, e.absolute_path)) or "<root>", e.message)
                continue
            if doc["id"] in rubrics:
                rep.error(f, "id", f"rubric id 与 {rubrics[doc['id']][1]} 重复")
            rubrics[doc["id"]] = (doc, f)
            hab = check_rubric(f, doc, rep, layers)
            check_calibration(f, doc, rep, hab)
        elif kind == "trace/v5":
            traces.append((f, doc))
        elif kind == "calibration/v5":
            pass  # 由所属 rubric 校验
        elif (cfg_path and f.resolve() == cfg_path.resolve()) or (f.name == "config.yaml" and f.parent.name == ".rubric") or f.name == "rubric.config.yaml":
            pass
        else:
            rep.warn(f, "schema", "不是 v5 文件（缺 schema: rubric/v5 | trace/v5 | calibration/v5），已跳过")

    if traces:
        for f, t in traces:
            check_trace(f, t, rubrics, rep, layers)
    elif rubrics:
        rep.warn("-", "trace", "未找到 .rubric/trace.yaml：跳过 dimension 与纵向追溯校验")

    if a.format == "json":
        print(json.dumps({"ok": not rep.errors, "rubrics": {k: fingerprint(v[0]) for k, v in rubrics.items()},
                          "issues": rep.items}, ensure_ascii=False, indent=2))
    else:
        for i in rep.items:
            print(f"{i['level'].upper():7} {i['file']} [{i['where']}] {i['message']}")
        print(f"\n{len(rubrics)} rubric(s), {len(rep.errors)} error(s), "
              f"{len(rep.items) - len(rep.errors)} warning(s)")
    return 1 if rep.errors else 0


if __name__ == "__main__":
    sys.exit(main())
