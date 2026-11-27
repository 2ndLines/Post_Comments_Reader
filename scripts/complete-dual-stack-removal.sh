#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[1/5] Installing converged verify-anti-false-green.mjs and hot-token guard-pre-tool.mjs..."
cp scripts/verify-converged-anti-false-green.mjs scripts/harness/verify-anti-false-green.mjs
cp scripts/harness-upgrade/guard-pre-tool.v3.mjs scripts/harness/guard-pre-tool.mjs
chmod +x scripts/harness/verify-anti-false-green.mjs scripts/harness/guard-pre-tool.mjs

echo "[2/5] Registering backend-bff and backend-orchestrator in DEPRECATED_ARTIFACTS..."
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

echo "[3/5] Removing legacy backend-bff and backend-orchestrator directories..."
git rm -rf --ignore-unmatch backend-bff backend-orchestrator .agents/mistakes/mistakes_backend-bff.md .agents/todos/worker_backend-ai_TODO.md .agents/todos/worker_backend-bff_TODO.md
rm -rf backend-bff backend-orchestrator

echo "[4/5] Revoking any active referee unlock token and running full-repository gate (--suite all)..."
node scripts/referee-unlock-token.mjs revoke
node scripts/harness/run-gate.mjs --suite all

echo "[5/5] Committing final dual-stack physical removal & harness v3 upgrade..."
git add -u
git commit -m "chore(monorepo): install hot-token referee guard, finalize anti-false-green cutover, and remove legacy backend directories"
echo "[DONE] Legacy dual-stack directories completely removed and hot-token referee guard installed."
