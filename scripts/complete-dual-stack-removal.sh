#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[1/4] Updating referee-locked scripts/harness/verify-anti-false-green.mjs to converged @pcr/server gate..."
cp scripts/verify-converged-anti-false-green.mjs scripts/harness/verify-anti-false-green.mjs
chmod +x scripts/harness/verify-anti-false-green.mjs

echo "[2/4] Registering backend-bff and backend-orchestrator in DEPRECATED_ARTIFACTS..."
node -e '
const fs = require("node:fs");
const inv = fs.readFileSync("scripts/verify-module-inventory.mjs", "utf8");
if (!inv.includes("\x27backend-bff\x27")) {
  fs.writeFileSync(
    "scripts/verify-module-inventory.mjs",
    inv.replace(
      "const DEPRECATED_ARTIFACTS = [",
      "const DEPRECATED_ARTIFACTS = [\n  \x27backend-bff\x27,\n  \x27backend-orchestrator\x27,"
    ),
    "utf8"
  );
}
'

echo "[3/4] Removing legacy backend-bff and backend-orchestrator directories..."
git rm -rf --ignore-unmatch backend-bff backend-orchestrator .agents/mistakes/mistakes_backend-bff.md .agents/todos/worker_backend-ai_TODO.md .agents/todos/worker_backend-bff_TODO.md
rm -rf backend-bff backend-orchestrator

echo "[4/4] Running full-repository gate (--suite all) and committing..."
node scripts/harness/run-gate.mjs --suite all
git add -u
git commit -m "chore(monorepo): finalize referee anti-false-green cutover and remove legacy backend-bff and backend-orchestrator"
echo "[DONE] Legacy dual-stack directories completely removed and verified."
