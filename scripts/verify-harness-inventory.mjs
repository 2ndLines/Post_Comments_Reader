#!/usr/bin/env node
/**
 * Harness checker (.claude/rules/harness/META.md rules R1, R4, R6): the project instance in
 * .agents/harness/ (inventory + docs) and the project-independent method in .claude/rules/harness/.
 * Deterministic, zero dependencies, < 1 s.
 *
 *   node scripts/verify-harness-inventory.mjs
 *   node scripts/verify-harness-inventory.mjs --root <dir> --today 2026-11-28
 *   node scripts/verify-harness-inventory.mjs --skip-review-dates   # pre-commit: structure only
 *
 * Exit 0 when every check passes, 1 otherwise. Each error line starts with a stable code.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LAYERS = [
  "intent",
  "knowledge",
  "orchestration",
  "boundaries",
  "environment",
  "verification",
  "release",
  "learning",
  "governance",
];
const TYPES = [
  "doc",
  "rule",
  "contract",
  "fixture",
  "test",
  "script",
  "gate",
  "hook",
  "config",
  "agent",
  "ledger",
];
const STATUSES = ["active", "missing", "stale", "unreconciled", "retired"];
const OWNERS = ["human", "agent"];
const EVIDENCE = ["verified", "inferred"];
const ASSESSMENTS = ["effective", "costly", "unproven", "harmful"];
const REQUIRED_FIELDS = [
  "id",
  "layer",
  "type",
  "paths",
  "purpose",
  "failures",
  "owner",
  "enforceable",
  "self_test",
  "evidence",
  "status",
  "review_after",
  "assessment",
  "assessment_evidence",
];
const REQUIRED_SECTIONS = ["目的", "应对的失败", "资产", "缺口", "归属与变更"];
const MAX_DOC_LINES = 200;
const FAILURE_ID = /^F(?:[1-9]|1[0-4])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID_REF = new RegExp(`\`((?:${LAYERS.join("|")})\\.[a-z0-9-]+)\``, "g");

function readArg(argv, flag) {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function checkEnum(asset, field, allowed, errors) {
  if (!allowed.includes(asset[field])) {
    errors.push(
      `HARNESS_ENUM_INVALID ${asset.id}: ${field}="${asset[field]}" not in [${allowed.join(", ")}]`,
    );
  }
}

function checkFields(asset, errors) {
  const missing = REQUIRED_FIELDS.filter((field) => !(field in asset));
  for (const field of missing) {
    errors.push(`HARNESS_FIELD_MISSING ${asset.id ?? "<no id>"}: ${field}`);
  }
  if (missing.length > 0) return false;
  checkEnum(asset, "layer", LAYERS, errors);
  checkEnum(asset, "type", TYPES, errors);
  checkEnum(asset, "status", STATUSES, errors);
  checkEnum(asset, "owner", OWNERS, errors);
  checkEnum(asset, "evidence", EVIDENCE, errors);
  checkEnum(asset, "assessment", ASSESSMENTS, errors);
  if (typeof asset.enforceable !== "boolean") {
    errors.push(`HARNESS_ENUM_INVALID ${asset.id}: enforceable must be boolean`);
  }
  if (typeof asset.assessment_evidence !== "string" || asset.assessment_evidence.trim() === "") {
    errors.push(`HARNESS_ASSESSMENT_EVIDENCE_MISSING ${asset.id}`);
  }
  return true;
}

function checkIdentity(asset, seen, errors) {
  if (seen.has(asset.id)) errors.push(`HARNESS_DUPLICATE_ID ${asset.id}`);
  seen.add(asset.id);
  if (!asset.id.startsWith(`${asset.layer}.`)) {
    errors.push(`HARNESS_ID_LAYER_MISMATCH ${asset.id}: layer is "${asset.layer}"`);
  }
}

function checkFailures(asset, errors) {
  const failures = Array.isArray(asset.failures) ? asset.failures : [];
  if (failures.length === 0) errors.push(`HARNESS_FAILURE_INVALID ${asset.id}: failures is empty`);
  for (const failure of failures) {
    if (!FAILURE_ID.test(failure)) errors.push(`HARNESS_FAILURE_INVALID ${asset.id}: "${failure}"`);
  }
}

function checkPaths(asset, root, errors) {
  const paths = Array.isArray(asset.paths) ? asset.paths : [];
  const needsPaths = asset.status !== "missing" && asset.status !== "retired";
  if (needsPaths && paths.length === 0)
    errors.push(`HARNESS_PATH_MISSING ${asset.id}: no paths for status ${asset.status}`);
  if (!needsPaths) return;
  for (const rel of paths) {
    if (!fs.existsSync(path.join(root, rel)))
      errors.push(`HARNESS_PATH_MISSING ${asset.id}: ${rel}`);
  }
}

function checkSelfTest(asset, root, errors) {
  if (asset.self_test === null) return;
  if (typeof asset.self_test !== "string" || !fs.existsSync(path.join(root, asset.self_test))) {
    errors.push(`HARNESS_SELF_TEST_MISSING ${asset.id}: ${String(asset.self_test)}`);
  }
}

function checkReview(asset, today, errors) {
  if (!DATE.test(String(asset.review_after)) || Number.isNaN(Date.parse(asset.review_after))) {
    errors.push(`HARNESS_DATE_INVALID ${asset.id}: review_after="${asset.review_after}"`);
    return;
  }
  if (today !== null && asset.status !== "retired" && asset.review_after < today) {
    errors.push(
      `HARNESS_REVIEW_EXPIRED ${asset.id}: review_after ${asset.review_after} < ${today}`,
    );
  }
}

export function checkAssets(assets, root, today) {
  const errors = [];
  const seen = new Set();
  for (const asset of assets) {
    if (!checkFields(asset, errors)) continue;
    checkIdentity(asset, seen, errors);
    checkFailures(asset, errors);
    checkPaths(asset, root, errors);
    checkSelfTest(asset, root, errors);
    checkReview(asset, today, errors);
  }
  return errors;
}

function listDocs(docsDir) {
  const top = fs.readdirSync(docsDir).filter((name) => name.endsWith(".md"));
  const docs = top.map((name) => path.join(docsDir, name));
  const layersDir = path.join(docsDir, "layers");
  if (!fs.existsSync(layersDir)) return docs;
  const layerDocs = fs.readdirSync(layersDir).filter((name) => name.endsWith(".md"));
  return docs.concat(layerDocs.map((name) => path.join(layersDir, name)));
}

function checkDoc(file, root, ids, errors) {
  const text = fs.readFileSync(file, "utf8");
  const rel = path.relative(root, file);
  const headings = new Set(
    text
      .split("\n")
      .filter((line) => line.startsWith("## "))
      .map((line) => line.slice(3).trim()),
  );
  for (const section of REQUIRED_SECTIONS) {
    if (!headings.has(section)) errors.push(`HARNESS_DOC_SECTION_MISSING ${rel}: ## ${section}`);
  }
  const lines = text.split("\n").length;
  if (lines > MAX_DOC_LINES)
    errors.push(`HARNESS_DOC_TOO_LONG ${rel}: ${lines} > ${MAX_DOC_LINES} lines`);
  const referenced = new Set();
  for (const match of text.matchAll(ID_REF)) {
    referenced.add(match[1]);
    if (!ids.has(match[1])) errors.push(`HARNESS_DOC_UNKNOWN_ID ${rel}: ${match[1]}`);
  }
  return referenced;
}

export function checkDocs(docsDir, root, assets) {
  const errors = [];
  const ids = new Set(assets.map((asset) => asset.id));
  const documented = new Set();
  for (const file of listDocs(docsDir)) {
    const referenced = checkDoc(file, root, ids, errors);
    const isLayerDoc = path.basename(path.dirname(file)) === "layers";
    if (isLayerDoc) for (const id of referenced) documented.add(id);
  }
  for (const asset of assets) {
    if (asset.status !== "retired" && !documented.has(asset.id)) {
      errors.push(`HARNESS_ASSET_UNDOCUMENTED ${asset.id}: not listed in any layers/*.md`);
    }
  }
  return errors;
}

function checkMethodDoc(file, root, errors) {
  const text = fs.readFileSync(file, "utf8");
  const rel = path.relative(root, file);
  if (!/^---\n(?:[\s\S]*?\n)?paths:\n[\s\S]*?\n---\n/.test(text)) {
    errors.push(`HARNESS_METHOD_FRONTMATTER_MISSING ${rel}: needs "paths" front matter`);
  }
  const sink = [];
  for (const id of checkDoc(file, root, new Set(), sink)) {
    errors.push(`HARNESS_METHOD_PROJECT_REF ${rel}: method docs must not cite project asset ${id}`);
  }
  for (const error of sink) {
    if (!error.startsWith("HARNESS_DOC_UNKNOWN_ID")) errors.push(error);
  }
}

export function checkMethodDocs(methodDir, root) {
  const errors = [];
  if (!fs.existsSync(methodDir))
    return [`HARNESS_METHOD_MISSING ${path.relative(root, methodDir)}`];
  for (const name of fs.readdirSync(methodDir).filter((n) => n.endsWith(".md"))) {
    checkMethodDoc(path.join(methodDir, name), root, errors);
  }
  return errors;
}

export function verifyHarness({ root, today }) {
  const docsDir = path.join(root, ".agents/harness");
  const methodDir = path.join(root, ".claude/rules/harness");
  const inventoryPath = path.join(docsDir, "inventory.json");
  if (!fs.existsSync(inventoryPath))
    return { errors: [`HARNESS_INVENTORY_MISSING ${inventoryPath}`], assets: [] };
  const parsed = JSON.parse(fs.readFileSync(inventoryPath, "utf8"));
  const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
  const errors = checkAssets(assets, root, today)
    .concat(checkDocs(docsDir, root, assets))
    .concat(checkMethodDocs(methodDir, root));
  return { errors, assets };
}

function summarize(assets) {
  const count = (predicate) => assets.filter(predicate).length;
  return [
    `assets=${assets.length}`,
    `missing=${count((a) => a.status === "missing")}`,
    `inferred=${count((a) => a.evidence === "inferred")}`,
    `enforceable_without_self_test=${count((a) => a.enforceable && a.self_test === null && a.status === "active")}`,
  ].join(" ");
}

function main() {
  const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const root = path.resolve(readArg(process.argv, "--root") ?? defaultRoot);
  // --skip-review-dates: commit-time structural check only; overdue reviews are reported nightly.
  const today = process.argv.includes("--skip-review-dates")
    ? null
    : (readArg(process.argv, "--today") ?? todayIso());
  const { errors, assets } = verifyHarness({ root, today });
  for (const error of errors) console.error(error);
  if (errors.length > 0) {
    console.error(`[HARNESS_INVENTORY_FAIL] ${errors.length} error(s)`);
    process.exit(1);
  }
  console.log(`[HARNESS_INVENTORY_OK] ${summarize(assets)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
