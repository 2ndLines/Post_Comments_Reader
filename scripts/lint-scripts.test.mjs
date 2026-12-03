import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { collectManagedScriptFiles, LEGACY_SCRIPT_EXCLUSIONS } from "./lint-scripts.mjs";

test("LEGACY_SCRIPT_EXCLUSIONS never exempts scripts/lib and stays strictly non-stale", () => {
  const libExemptions = LEGACY_SCRIPT_EXCLUSIONS.filter((rel) => rel.startsWith("scripts/lib/"));
  assert.deepEqual(libExemptions, [], "scripts/lib/* must always be checked by Biome");

  const managed = collectManagedScriptFiles();
  for (const required of [
    "scripts/lib/agent-docs.mjs",
    "scripts/lib/toolchain-exec.mjs",
    "scripts/lib/unattended-progress.mjs",
    "scripts/lib/unattended-skills.mjs",
    "scripts/lint-scripts.mjs",
    "scripts/lint-scripts.test.mjs",
    "scripts/precheck-compile.mjs",
    "scripts/unattended.mjs",
    "scripts/verify-docs-ssot.mjs",
    "scripts/verify-module-inventory.mjs",
  ]) {
    assert.ok(managed.includes(required), `Expected managed script to be checked: ${required}`);
  }
});

test("collectManagedScriptFiles auto-includes new scripts and rejects stale or lib exclusions", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pcr-lint-scripts-"));
  try {
    fs.mkdirSync(path.join(tmpRoot, "scripts/lib"), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, "scripts/lib/new-helper.mjs"), "export const x = 1;\n");
    fs.writeFileSync(path.join(tmpRoot, "scripts/new-tool.mjs"), "export const y = 2;\n");
    fs.writeFileSync(path.join(tmpRoot, "scripts/legacy.mjs"), "export const z = 3;\n");

    const managed = collectManagedScriptFiles(tmpRoot, ["scripts/legacy.mjs"]);
    assert.deepEqual(managed, ["scripts/lib/new-helper.mjs", "scripts/new-tool.mjs"]);

    assert.throws(
      () => collectManagedScriptFiles(tmpRoot, ["scripts/lib/new-helper.mjs"]),
      /SCRIPTS_LIB_CANNOT_BE_EXCLUDED/,
    );
    assert.throws(
      () => collectManagedScriptFiles(tmpRoot, ["scripts/missing.mjs"]),
      /STALE_LEGACY_EXCLUSION/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
