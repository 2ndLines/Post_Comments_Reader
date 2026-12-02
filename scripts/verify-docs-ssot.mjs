#!/usr/bin/env node
/**
 * Documentation SSOT & Link Integrity Guardrail (D1-D6).
 * Enforces single-source-of-truth layout (1 HLD + modular LLDs + read-only archive),
 * docs/README.md complete registration, dead-link & archive-backflow prevention,
 * retired path blocking, In-Scope/Out-of-Scope declarations, HLD line cap, and ADR index sync.
 *
 * Usage:
 *   node scripts/verify-docs-ssot.mjs [--repo <dir>] [--json]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HLD_MAX_LINES = 650;

const REQUIRED_ACTIVE_FILES = [
  "AGENTS.md",
  "GLOSSARY.md",
  "docs/README.md",
  "docs/hld.md",
  "docs/lld/ios.md",
  "docs/lld/backend.md",
  "docs/lld/admin-console.md",
  "docs/lld/testbench.md",
  "docs/lld/deployment.md",
  "docs/governance/toolchain-and-resources.md",
  "docs/governance/library-governance-registry.md",
  "docs/prd/prd.md",
];

const FORBIDDEN_RETIRED_PATHS = [
  "docs/arch",
  "docs/sdd.md",
  "docs/backend_system_design.md",
  "docs/admin_sdd.md",
  "docs/deployment_and_docker_spec.md",
  "docs/system_module_inventory.md",
  "docs/master_development_plan.md",
  "docs/prd.md",
  "docs/prd/01-ios-client.md",
];

const FORBIDDEN_LEGACY_REFS = [
  "docs/prd.md",
  "docs/sdd.md",
  "docs/backend_system_design.md",
  "docs/admin_sdd.md",
  "docs/deployment_and_docker_spec.md",
  "docs/system_module_inventory.md",
  "docs/master_development_plan.md",
  "docs/arch/",
  "admin-console/docs/",
  "docs/superpowers/plans/2026-11-25-python-bff-migration.md",
  "docs/superpowers/plans/2026-11-26-fullstack-architecture-convergence-plan.md",
  "backend-bff/python",
];

const BOUNDARY_CHECK_DOCS = [
  "docs/README.md",
  "docs/hld.md",
  "docs/lld/ios.md",
  "docs/lld/backend.md",
  "docs/lld/admin-console.md",
  "docs/lld/testbench.md",
  "docs/lld/deployment.md",
];

function toPosix(relPath) {
  return relPath.replace(/\\/g, "/");
}

function isExcludedPath(rel, excludePrefixes) {
  return excludePrefixes.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));
}

function collectMarkdownDir(dirPath, repoDir, excludePrefixes, results) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    const rel = toPosix(path.relative(repoDir, full));
    if (isExcludedPath(rel, excludePrefixes)) continue;
    if (entry.isDirectory()) {
      collectMarkdownDir(full, repoDir, excludePrefixes, results);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      results.push(rel);
    }
  }
}

function listMarkdownFiles(baseDir, repoDir, excludePrefixes = []) {
  const results = [];
  if (!fs.existsSync(baseDir)) return results;
  collectMarkdownDir(baseDir, repoDir, excludePrefixes, results);
  return results.sort();
}

function stripFencedCodeBlocks(markdown) {
  const lines = markdown.split(/\r?\n/);
  const kept = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      kept.push("");
      continue;
    }
    kept.push(inFence ? "" : line);
  }
  return kept.join("\n");
}

function extractMarkdownLinks(markdown) {
  const cleaned = stripFencedCodeBlocks(markdown);
  const links = [];
  const regex = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const lines = cleaned.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const lineWithoutInlineCode = lines[i].replace(/`[^`]*`/g, "");
    let match = regex.exec(lineWithoutInlineCode);
    while (match !== null) {
      links.push({ target: match[1], line: i + 1 });
      match = regex.exec(lineWithoutInlineCode);
    }
    regex.lastIndex = 0;
  }
  return links;
}

function checkSkeleton(repoDir, violations) {
  for (const rel of REQUIRED_ACTIVE_FILES) {
    const full = path.join(repoDir, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
      violations.push({
        rule: "D1",
        file: rel,
        message: `Missing or empty required SSOT document: ${rel}`,
      });
    }
  }
  for (const rel of FORBIDDEN_RETIRED_PATHS) {
    if (fs.existsSync(path.join(repoDir, rel))) {
      violations.push({
        rule: "D1",
        file: rel,
        message: `Retired path must not exist in active tree (move to docs/archive/ or remove): ${rel}`,
      });
    }
  }
}

function checkReadmeRegistration(repoDir, violations) {
  const readmePath = path.join(repoDir, "docs/README.md");
  if (!fs.existsSync(readmePath)) return;

  const readmeContent = fs.readFileSync(readmePath, "utf8");
  const activeDocs = listMarkdownFiles(path.join(repoDir, "docs"), repoDir, [
    "docs/archive",
    "docs/adr",
    "docs/specs",
  ]);

  for (const rel of activeDocs) {
    if (rel === "docs/README.md") continue;
    const relFromDocs = rel.slice("docs/".length);
    if (!readmeContent.includes(relFromDocs)) {
      violations.push({
        rule: "D2",
        file: rel,
        message: `Active document is not registered in docs/README.md: ${relFromDocs}`,
      });
    }
  }

  if (!readmeContent.includes("adr/")) {
    violations.push({
      rule: "D2",
      file: "docs/README.md",
      message: "docs/README.md must register the docs/adr/ directory",
    });
  }
}

const MODULE_AGENTS_FILES = [
  "apps/server/AGENTS.md",
  "apps/admin-web/AGENTS.md",
  "apps/testbench/AGENTS.md",
  "packages/contracts/AGENTS.md",
  "packages/ui/AGENTS.md",
  "ios/AGENTS.md",
  "ios/ShareExtension/AGENTS.md",
  "ios/App/AudioEngine/AGENTS.md",
  "ios/App/Features/AGENTS.md",
  "eval/AGENTS.md",
];

function collectLinkAuditFiles(repoDir) {
  const fixed = ["AGENTS.md", "GLOSSARY.md", "PRODUCT.md", ...MODULE_AGENTS_FILES].filter((rel) =>
    fs.existsSync(path.join(repoDir, rel)),
  );
  const dirs = [
    ...listMarkdownFiles(path.join(repoDir, "docs"), repoDir, ["docs/archive"]),
    ...listMarkdownFiles(path.join(repoDir, ".agents/rules"), repoDir),
    ...listMarkdownFiles(path.join(repoDir, ".agents/specs"), repoDir),
    ...listMarkdownFiles(path.join(repoDir, ".agents/harness"), repoDir),
  ];
  return [...new Set([...fixed, ...dirs])].sort();
}

function validateSingleLink(repoDir, sourceRel, link, violations) {
  const raw = link.target;
  if (
    raw.startsWith("http://") ||
    raw.startsWith("https://") ||
    raw.startsWith("mailto:") ||
    raw.startsWith("#")
  ) {
    return;
  }
  if (raw.startsWith("file://")) {
    violations.push({
      rule: "D3",
      file: `${sourceRel}:${link.line}`,
      message: `Local absolute file:// URI is forbidden in repo docs: ${raw}`,
    });
    return;
  }

  const targetWithoutAnchor = raw.split("#")[0].split("?")[0];
  if (!targetWithoutAnchor) return;

  const resolved = path.resolve(path.dirname(path.join(repoDir, sourceRel)), targetWithoutAnchor);
  const relResolved = toPosix(path.relative(repoDir, resolved));

  if (relResolved.startsWith("..")) {
    violations.push({
      rule: "D3",
      file: `${sourceRel}:${link.line}`,
      message: `Relative link escapes repository root: ${raw}`,
    });
    return;
  }
  if (relResolved === "docs/archive" || relResolved.startsWith("docs/archive/")) {
    violations.push({
      rule: "D3",
      file: `${sourceRel}:${link.line}`,
      message: `Active document must not link into read-only docs/archive/: ${raw}`,
    });
    return;
  }
  if (!fs.existsSync(resolved)) {
    violations.push({
      rule: "D3",
      file: `${sourceRel}:${link.line}`,
      message: `Dead relative link "${raw}" -> missing "${relResolved}"`,
    });
  }
}

function checkLinks(repoDir, violations) {
  for (const rel of collectLinkAuditFiles(repoDir)) {
    const content = fs.readFileSync(path.join(repoDir, rel), "utf8");
    const links = extractMarkdownLinks(content);
    for (const link of links) {
      validateSingleLink(repoDir, rel, link, violations);
    }
  }
}

function collectLegacyRefAuditFiles(repoDir) {
  const fixed = [
    "AGENTS.md",
    "GLOSSARY.md",
    "PRODUCT.md",
    "docs/README.md",
    "docs/hld.md",
    "docs/ios_ui_freeze.md",
    ...MODULE_AGENTS_FILES,
  ].filter((rel) => fs.existsSync(path.join(repoDir, rel)));
  const dirs = [
    ...listMarkdownFiles(path.join(repoDir, "docs/lld"), repoDir),
    ...listMarkdownFiles(path.join(repoDir, "docs/governance"), repoDir),
    ...listMarkdownFiles(path.join(repoDir, "docs/specs"), repoDir),
    ...listMarkdownFiles(path.join(repoDir, ".agents/rules"), repoDir),
    ...listMarkdownFiles(path.join(repoDir, ".agents/specs"), repoDir),
  ];
  return [...new Set([...fixed, ...dirs])].sort();
}

function checkLegacyPathReferences(repoDir, violations) {
  for (const rel of collectLegacyRefAuditFiles(repoDir)) {
    const content = stripFencedCodeBlocks(fs.readFileSync(path.join(repoDir, rel), "utf8"));
    for (const forbidden of FORBIDDEN_LEGACY_REFS) {
      if (content.includes(forbidden)) {
        violations.push({
          rule: "D4",
          file: rel,
          message: `Contains retired path reference "${forbidden}"; update to SSOT HLD/LLD/PRD path`,
        });
      }
    }
  }
}

function checkBoundariesAndHldCap(repoDir, violations) {
  for (const rel of BOUNDARY_CHECK_DOCS) {
    const full = path.join(repoDir, rel);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, "utf8");
    const hasInScope = /In-Scope|主管收录范围/.test(content);
    const hasOutOfScope = /Out-of-Scope|排他范围|不在范围/.test(content);
    if (!hasInScope || !hasOutOfScope) {
      violations.push({
        rule: "D5",
        file: rel,
        message: `Document must declare explicit In-Scope and Out-of-Scope boundaries: ${rel}`,
      });
    }
  }

  const hldPath = path.join(repoDir, "docs/hld.md");
  if (fs.existsSync(hldPath)) {
    const lineCount = fs.readFileSync(hldPath, "utf8").split(/\r?\n/).length;
    if (lineCount > HLD_MAX_LINES) {
      violations.push({
        rule: "D5",
        file: "docs/hld.md",
        message: `HLD exceeds bloat cap: ${lineCount} lines > ${HLD_MAX_LINES} lines (move details into docs/lld/*.md)`,
      });
    }
  }
}

function checkAdrIndexSync(repoDir, violations) {
  const indexRel = ".agents/rules/architecture-decisions.md";
  const indexPath = path.join(repoDir, indexRel);
  const adrDir = path.join(repoDir, "docs/adr");
  if (!fs.existsSync(indexPath) || !fs.existsSync(adrDir)) return;

  const indexContent = fs.readFileSync(indexPath, "utf8");
  const adrFiles = fs
    .readdirSync(adrDir)
    .filter((name) => /^00(0[3-9]|[1-9]\d)-.*\.md$/.test(name))
    .sort();

  for (const name of adrFiles) {
    const adrContent = fs.readFileSync(path.join(adrDir, name), "utf8");
    const isSuperseded = /状态：已替代|Superseded/i.test(adrContent);
    if (isSuperseded) continue;
    if (!indexContent.includes(name)) {
      violations.push({
        rule: "D6",
        file: `docs/adr/${name}`,
        message: `Active ADR is not indexed in ${indexRel}: ${name}`,
      });
    }
  }
}

export function runDocsLint({ repoDir = DEFAULT_ROOT } = {}) {
  const violations = [];
  checkSkeleton(repoDir, violations);
  checkReadmeRegistration(repoDir, violations);
  checkLinks(repoDir, violations);
  checkLegacyPathReferences(repoDir, violations);
  checkBoundariesAndHldCap(repoDir, violations);
  checkAdrIndexSync(repoDir, violations);

  return {
    ok: violations.length === 0,
    checkedAt: new Date().toISOString(),
    hldMaxLines: HLD_MAX_LINES,
    violationCount: violations.length,
    violations,
  };
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith("--")) return null;
  return val;
}

function main() {
  const argv = process.argv.slice(2);
  const repoDir = path.resolve(readFlag(argv, "--repo") ?? DEFAULT_ROOT);
  const asJson = argv.includes("--json");
  const result = runDocsLint({ repoDir });

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(
      "[PASS] docs-lint (D1-D6): SSOT layout, index registration, links, boundaries, HLD cap & ADR sync verified.",
    );
  } else {
    console.error(`[FAIL] docs-lint found ${result.violationCount} violation(s):`);
    for (const v of result.violations) {
      console.error(`  [${v.rule}] ${v.file}: ${v.message}`);
    }
  }
  if (!result.ok) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
