import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { verifyHarness } from "./verify-harness-inventory.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts/verify-harness-inventory.mjs");
const TODAY = "2026-11-28";
const SECTIONS = ["目的", "应对的失败", "资产", "缺口", "归属与变更"];

function doc(body = "") {
  return `# t\n\n${SECTIONS.map((s) => `## ${s}\n\n${body}\n`).join("\n")}`;
}

function goodAsset(overrides = {}) {
  return {
    id: "verification.sample",
    layer: "verification",
    type: "script",
    paths: ["tool.mjs"],
    purpose: "sample",
    failures: ["F5"],
    owner: "agent",
    enforceable: true,
    self_test: null,
    evidence: "verified",
    status: "active",
    review_after: "2027-01-01",
    assessment: "unproven",
    assessment_evidence: "无效果数据",
    ...overrides,
  };
}

const FRONT = '---\npaths:\n  - ".agents/harness/**"\n---\n';

function makeRepo(assets, layerDoc = doc("`verification.sample`"), methodDoc = FRONT + doc()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "harness-inv-"));
  const harness = path.join(root, ".agents/harness");
  fs.mkdirSync(path.join(harness, "layers"), { recursive: true });
  fs.mkdirSync(path.join(root, ".claude/rules/harness"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude/rules/harness/META.md"), methodDoc);
  fs.writeFileSync(path.join(root, "tool.mjs"), "");
  fs.writeFileSync(path.join(harness, "inventory.json"), JSON.stringify({ assets }));
  fs.writeFileSync(path.join(harness, "README.md"), doc());
  fs.writeFileSync(path.join(harness, "layers/verification.md"), layerDoc);
  return root;
}

function codes(root) {
  return verifyHarness({ root, today: TODAY }).errors.map((line) => line.split(" ")[0]);
}

test("a well-formed inventory and docs pass", () => {
  assert.deepEqual(codes(makeRepo([goodAsset()])), []);
});

test("each malformed asset is rejected with its own code", () => {
  const cases = [
    [{ owner: "robot" }, "HARNESS_ENUM_INVALID"],
    [{ failures: [] }, "HARNESS_FAILURE_INVALID"],
    [{ failures: ["F15"] }, "HARNESS_FAILURE_INVALID"],
    [{ paths: ["nope.mjs"] }, "HARNESS_PATH_MISSING"],
    [{ self_test: "nope.test.mjs" }, "HARNESS_SELF_TEST_MISSING"],
    [{ review_after: "2026-01-01" }, "HARNESS_REVIEW_EXPIRED"],
    [{ review_after: "2026/01/01" }, "HARNESS_DATE_INVALID"],
    [{ layer: "governance" }, "HARNESS_ID_LAYER_MISMATCH"],
    [{ enforceable: "yes" }, "HARNESS_ENUM_INVALID"],
    [{ assessment: "great" }, "HARNESS_ENUM_INVALID"],
    [{ assessment_evidence: " " }, "HARNESS_ASSESSMENT_EVIDENCE_MISSING"],
  ];
  for (const [override, code] of cases) {
    assert.ok(
      codes(makeRepo([goodAsset(override)])).includes(code),
      `${JSON.stringify(override)} -> ${code}`,
    );
  }
});

test("missing required field, duplicate id and empty active paths are rejected", () => {
  const { purpose: _purpose, ...withoutPurpose } = goodAsset();
  assert.ok(codes(makeRepo([withoutPurpose])).includes("HARNESS_FIELD_MISSING"));
  assert.ok(codes(makeRepo([goodAsset(), goodAsset()])).includes("HARNESS_DUPLICATE_ID"));
  assert.ok(codes(makeRepo([goodAsset({ paths: [] })])).includes("HARNESS_PATH_MISSING"));
});

test("missing and retired assets do not need paths; retired assets may be past review", () => {
  assert.deepEqual(codes(makeRepo([goodAsset({ status: "missing", paths: [] })])), []);
  assert.deepEqual(
    codes(makeRepo([goodAsset({ status: "retired", paths: [], review_after: "2020-01-01" })])),
    [],
  );
});

test("docs must carry the five sections, stay short, and reference only known ids", () => {
  const noSection = makeRepo([goodAsset()], "# t\n\n## 目的\n\n`verification.sample`\n");
  assert.ok(codes(noSection).includes("HARNESS_DOC_SECTION_MISSING"));
  const tooLong = makeRepo([goodAsset()], doc(`\`verification.sample\`\n${"x\n".repeat(250)}`));
  assert.ok(codes(tooLong).includes("HARNESS_DOC_TOO_LONG"));
  const unknownRef = makeRepo([goodAsset()], doc("`verification.sample` `verification.ghost`"));
  assert.ok(codes(unknownRef).includes("HARNESS_DOC_UNKNOWN_ID"));
});

test("every non-retired asset must be listed in a layer doc", () => {
  assert.ok(codes(makeRepo([goodAsset()], doc())).includes("HARNESS_ASSET_UNDOCUMENTED"));
});

test("method docs need front matter, the five sections, and no project asset ids", () => {
  assert.ok(
    codes(makeRepo([goodAsset()], undefined, doc())).includes("HARNESS_METHOD_FRONTMATTER_MISSING"),
  );
  assert.ok(
    codes(makeRepo([goodAsset()], undefined, `${FRONT}# t\n`)).includes(
      "HARNESS_DOC_SECTION_MISSING",
    ),
  );
  const projectRef = makeRepo([goodAsset()], undefined, FRONT + doc("`verification.sample`"));
  assert.ok(codes(projectRef).includes("HARNESS_METHOD_PROJECT_REF"));
});

test("review dates are skipped only when asked (commit-time structural check)", () => {
  const root = makeRepo([goodAsset({ review_after: "2026-01-01" })]);
  assert.ok(codes(root).includes("HARNESS_REVIEW_EXPIRED"));
  assert.deepEqual(verifyHarness({ root, today: null }).errors, []);
});

test("the real repository inventory passes (CLI exit 0)", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "--today", TODAY], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /HARNESS_INVENTORY_OK/);
});
