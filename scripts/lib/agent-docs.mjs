/**
 * Single source for "which module AGENTS.md files exist": discovered from the tree, never a
 * hand-kept list, so docs-lint and the Harness self-tests cannot drift apart again.
 */
import fs from "node:fs";
import path from "node:path";

// Build output, vendored code and frozen history never hold live agent rules.
const PRUNED_DIR_NAMES = new Set([
  "node_modules",
  "DerivedData",
  "build",
  "dist",
  "coverage",
  "archive",
  "prototype",
]);

function isWalkableDir(entry) {
  return entry.isDirectory() && !entry.name.startsWith(".") && !PRUNED_DIR_NAMES.has(entry.name);
}

function walkForAgentDocs(repoDir, absDir, found) {
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const absPath = path.join(absDir, entry.name);
    if (isWalkableDir(entry)) {
      walkForAgentDocs(repoDir, absPath, found);
    } else if (entry.isFile() && entry.name === "AGENTS.md" && absDir !== repoDir) {
      found.push(path.relative(repoDir, absPath).split(path.sep).join("/"));
    }
  }
}

/** Repo-relative paths of every AGENTS.md below the root (the root file itself excluded). */
export function listModuleAgentDocs(repoDir) {
  const found = [];
  walkForAgentDocs(repoDir, repoDir, found);
  return found.sort();
}
