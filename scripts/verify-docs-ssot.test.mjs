import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runDocsLint } from "./verify-docs-ssot.mjs";

function writeDoc(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function createMinimalValidRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr-docs-lint-"));
  writeDoc(dir, "AGENTS.md", "# Agents\nSee [Index](docs/README.md).\n");
  writeDoc(dir, "GLOSSARY.md", "# Glossary\nSee [PRD](docs/prd/prd.md).\n");
  writeDoc(
    dir,
    "docs/README.md",
    [
      "# Docs Index",
      "In-Scope: index. Out-of-Scope: details.",
      "- [hld.md](hld.md)",
      "- [lld/ios.md](lld/ios.md)",
      "- [lld/backend.md](lld/backend.md)",
      "- [lld/admin-console.md](lld/admin-console.md)",
      "- [lld/testbench.md](lld/testbench.md)",
      "- [lld/deployment.md](lld/deployment.md)",
      "- [governance/toolchain-and-resources.md](governance/toolchain-and-resources.md)",
      "- [governance/library-governance-registry.md](governance/library-governance-registry.md)",
      "- [prd/prd.md](prd/prd.md)",
      "- [adr/](adr/)",
    ].join("\n"),
  );
  const scoped = (title) => `# ${title}\n\nIn-Scope: this module.\nOut-of-Scope: other modules.\n`;
  writeDoc(dir, "docs/hld.md", scoped("HLD"));
  writeDoc(dir, "docs/lld/ios.md", scoped("iOS LLD"));
  writeDoc(dir, "docs/lld/backend.md", scoped("Backend LLD"));
  writeDoc(dir, "docs/lld/admin-console.md", scoped("Admin LLD"));
  writeDoc(dir, "docs/lld/testbench.md", scoped("Testbench LLD"));
  writeDoc(dir, "docs/lld/deployment.md", scoped("Deployment LLD"));
  writeDoc(dir, "docs/governance/toolchain-and-resources.md", "# Toolchain\n");
  writeDoc(dir, "docs/governance/library-governance-registry.md", "# Registry\n");
  writeDoc(dir, "docs/prd/prd.md", "# PRD\n");
  writeDoc(dir, "docs/adr/0003-example.md", "# ADR 0003\n* 状态：已采纳\n");
  writeDoc(dir, "docs/adr/0005-old.md", "# ADR 0005\n* 状态：已替代（被 0014 替代）\n");
  writeDoc(
    dir,
    ".agents/rules/architecture-decisions.md",
    "# ADR Index\n| D-A | example | [0003](../../docs/adr/0003-example.md) |\n",
  );
  return dir;
}

test("docs-lint passes on valid HLD+LLD SSOT repo", () => {
  const dir = createMinimalValidRepo();
  try {
    const res = runDocsLint({ repoDir: dir });
    assert.equal(res.ok, true, JSON.stringify(res.violations));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("docs-lint D1 rejects retired docs/arch or docs/sdd.md revival", () => {
  const dir = createMinimalValidRepo();
  try {
    writeDoc(dir, "docs/sdd.md", "# Old SDD\n");
    const res = runDocsLint({ repoDir: dir });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "D1" && v.file === "docs/sdd.md"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("docs-lint D2 rejects unregistered orphan document in docs/", () => {
  const dir = createMinimalValidRepo();
  try {
    writeDoc(dir, "docs/lld/orphan.md", "# Orphan\nIn-Scope: x. Out-of-Scope: y.\n");
    const res = runDocsLint({ repoDir: dir });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "D2" && v.file === "docs/lld/orphan.md"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("docs-lint D3 rejects dead links, archive backflow links, and local file:// URIs", () => {
  const dir = createMinimalValidRepo();
  try {
    writeDoc(dir, "docs/archive/old.md", "# Archived\n");
    writeDoc(
      dir,
      "docs/hld.md",
      [
        "# HLD",
        "In-Scope: core. Out-of-Scope: details.",
        "Dead: [missing](lld/nonexistent.md)",
        "Archive: [old](archive/old.md)",
        "Abs: [abs](file:///Users/dev/secret.md)",
      ].join("\n"),
    );
    const res = runDocsLint({ repoDir: dir });
    assert.equal(res.ok, false);
    const d3 = res.violations.filter((v) => v.rule === "D3");
    assert.equal(d3.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("docs-lint D4 rejects retired legacy path literals in active docs and module AGENTS.md", () => {
  const dir = createMinimalValidRepo();
  try {
    writeDoc(
      dir,
      "docs/lld/backend.md",
      "# Backend\nIn-Scope: be. Out-of-Scope: fe.\nLegacy ref: `docs/backend_system_design.md`\n",
    );
    writeDoc(dir, "apps/testbench/AGENTS.md", "# Testbench\nOld ref: `docs/admin_sdd.md`\n");
    writeDoc(
      dir,
      "packages/contracts/AGENTS.md",
      "# Contracts\nDead: [gone](../../docs/nope.md)\n",
    );
    writeDoc(dir, "ios/App/AudioEngine/AGENTS.md", "# Audio\nOld ref: `docs/sdd.md`\n");
    const res = runDocsLint({ repoDir: dir });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "D4" && v.file === "docs/lld/backend.md"));
    assert.ok(res.violations.some((v) => v.rule === "D4" && v.file === "apps/testbench/AGENTS.md"));
    assert.ok(
      res.violations.some(
        (v) => v.rule === "D3" && v.file.startsWith("packages/contracts/AGENTS.md:"),
      ),
    );
    assert.ok(
      res.violations.some((v) => v.rule === "D4" && v.file === "ios/App/AudioEngine/AGENTS.md"),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("docs-lint D5 enforces In-Scope/Out-of-Scope boundaries and HLD line cap", () => {
  const dir = createMinimalValidRepo();
  try {
    writeDoc(dir, "docs/lld/ios.md", "# iOS LLD\nNo boundary markers here.\n");
    writeDoc(dir, "docs/hld.md", `# HLD\nIn-Scope: a. Out-of-Scope: b.\n${"line\n".repeat(660)}`);
    const res = runDocsLint({ repoDir: dir });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "D5" && v.file === "docs/lld/ios.md"));
    assert.ok(res.violations.some((v) => v.rule === "D5" && v.file === "docs/hld.md"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("docs-lint D6 rejects active ADR missing from architecture-decisions index", () => {
  const dir = createMinimalValidRepo();
  try {
    writeDoc(dir, "docs/adr/0015-unindexed.md", "# ADR 0015\n* 状态：已采纳\n");
    const res = runDocsLint({ repoDir: dir });
    assert.equal(res.ok, false);
    assert.ok(
      res.violations.some((v) => v.rule === "D6" && v.file === "docs/adr/0015-unindexed.md"),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
