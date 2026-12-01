#!/bin/zsh
# Nightly local regression run (no remote CI required).
# Invoked by launchd (see scripts/install-nightly-launchd.sh) or manually:
#   zsh -l scripts/nightly-local.sh
#
# Runs against an isolated detached worktree of HEAD so uncommitted edits in the primary
# workspace never pollute nightly results. Every step runs with a hard timeout cap.
# Runs, in order:
#   0. Test guardrails and Harness inventory / review-date check
#   1. Full deterministic gate (--suite all)
#   2. Server DB contract suite against real Postgres (Docker required)
#   3. iOS XCUITest UI suite on a dedicated simulator (not the one you work on)
# Each step is recorded; a macOS notification summarises the result.
set -u

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG_DIR="${PCR_NIGHTLY_LOG_DIR:-$REPO_ROOT/.agents/harness/logs/nightly}"
LOCK_DIR="${TMPDIR:-/tmp}/pcr-nightly.lock"
UI_SIM_NAME="${PCR_NIGHTLY_SIM_NAME:-iPhone 18 Pro Max}"
STEP_TIMEOUT_SEC="${PCR_NIGHTLY_STEP_TIMEOUT_SEC:-1800}"
DOCKER_WAIT_SEC=180
KEEP_LOGS=14

mkdir -p "$LOG_DIR"
STAMP="$(date +%Y-%m-%d_%H%M%S)"
LOG="$LOG_DIR/nightly-$STAMP.log"

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[nightly] another run holds $LOCK_DIR; skipping" >>"$LOG"
  exit 0
fi

NIGHTLY_TMP_BASE="$(mktemp -d "${TMPDIR:-/tmp}/pcr-nightly-wt.XXXXXX")"
NIGHTLY_WT="$NIGHTLY_TMP_BASE/wt"
SYMLINKED_NODE_MODULES=()

cleanup() {
  for link in "${SYMLINKED_NODE_MODULES[@]}"; do
    rm -f "$link" 2>/dev/null || true
  done
  if [[ -d "$NIGHTLY_WT" ]]; then
    git -C "$REPO_ROOT" worktree remove --force "$NIGHTLY_WT" >/dev/null 2>&1 || true
  fi
  rm -rf "$NIGHTLY_TMP_BASE" 2>/dev/null || true
  rmdir "$LOCK_DIR" 2>/dev/null || true
}
trap cleanup EXIT

link_workspace_node_modules() {
  local rel src dst
  for rel in "." "apps/server" "apps/admin-web" "apps/testbench/runner" "apps/testbench/web" \
             "packages/canonical-spec" "packages/config-schema" "packages/contracts" "packages/tooling" "packages/ui"; do
    src="$REPO_ROOT/$rel/node_modules"
    dst="$NIGHTLY_WT/$rel/node_modules"
    if [[ -d "$src" && -d "$NIGHTLY_WT/$rel" && ! -e "$dst" ]]; then
      ln -s "$src" "$dst"
      SYMLINKED_NODE_MODULES+=("$dst")
    fi
  done
}

FAILED_STEPS=()

run_with_timeout() {
  local timeout_sec="$1"
  shift
  node --input-type=module -e '
    import { spawnSync } from "node:child_process";
    const [timeoutSec, cmd, ...args] = process.argv.slice(1);
    const res = spawnSync(cmd, args, { stdio: "inherit", timeout: Number(timeoutSec) * 1000 });
    if (res.error?.code === "ETIMEDOUT") {
      console.error(`[nightly-timeout] step exceeded ${timeoutSec}s and was terminated`);
      process.exit(124);
    }
    if (res.error) {
      console.error(`[nightly-error] ${res.error.message}`);
      process.exit(1);
    }
    process.exit(res.status ?? 1);
  ' "$timeout_sec" "$@"
}

run_step() {
  local name="$1"
  shift
  local started_sec=$SECONDS
  echo "\n===== [$name] $(date '+%H:%M:%S') (timeout=${STEP_TIMEOUT_SEC}s) =====" >>"$LOG"
  if run_with_timeout "$STEP_TIMEOUT_SEC" "$@" >>"$LOG" 2>&1; then
    echo "===== [$name] PASS ($((SECONDS - started_sec))s) =====" >>"$LOG"
  else
    local rc=$?
    echo "===== [$name] FAIL (exit=$rc, $((SECONDS - started_sec))s) =====" >>"$LOG"
    FAILED_STEPS+=("$name")
  fi
}

ensure_docker() {
  docker info >/dev/null 2>&1 && return 0
  open -a Docker >/dev/null 2>&1 || return 1
  local waited_sec=0
  until docker info >/dev/null 2>&1; do
    ((waited_sec >= DOCKER_WAIT_SEC)) && return 1
    sleep 5
    waited_sec=$((waited_sec + 5))
  done
}

notify() {
  local title="$1" message="$2"
  osascript -e "display notification \"$message\" with title \"$title\"" >/dev/null 2>&1 || true
}

HEAD_SHA="$(git -C "$REPO_ROOT" rev-parse --short HEAD)"
PRIMARY_DIRTY="$(git -C "$REPO_ROOT" status --porcelain | wc -l | tr -d ' ')"
echo "[nightly] repo=$REPO_ROOT head=$HEAD_SHA primary_dirty=$PRIMARY_DIRTY isolated_wt=$NIGHTLY_WT" >>"$LOG"

if ! git -C "$REPO_ROOT" worktree add --detach "$NIGHTLY_WT" HEAD >>"$LOG" 2>&1; then
  echo "[nightly] FAILED to create isolated worktree" >>"$LOG"
  notify "PCR Nightly ❌" "无法创建隔离工作副本 — 日志 $LOG"
  exit 1
fi
link_workspace_node_modules

cd "$NIGHTLY_WT" || exit 1

run_step "guardrails" node scripts/verify-test-guardrails.mjs
# Fails once any Harness asset passes its review_after date, so overdue reviews surface every night.
run_step "harness-inventory" node scripts/verify-harness-inventory.mjs
run_step "full-gate" node scripts/harness/run-gate.mjs --suite all

if ensure_docker; then
  run_step "server-real-postgres" env PCR_REQUIRE_REAL_DB=1 \
    pnpm --filter @pcr/server exec vitest run tests/int/database-port-contract.int.ts
else
  echo "[nightly] Docker did not become ready within ${DOCKER_WAIT_SEC}s" >>"$LOG"
  FAILED_STEPS+=("server-real-postgres(docker-unavailable)")
fi

run_step "ios-ui-tests" make test-ios-ui IOS_SIM_NAME="$UI_SIM_NAME"

# Retain only the newest KEEP_LOGS logs.
ls -1t "$LOG_DIR"/nightly-*.log 2>/dev/null | tail -n +$((KEEP_LOGS + 1)) | xargs -I{} rm -f {}

if ((${#FAILED_STEPS[@]} == 0)); then
  echo "\n[nightly] ALL PASS" >>"$LOG"
  notify "PCR Nightly ✅" "全部通过"
  exit 0
fi
echo "\n[nightly] FAILED: ${FAILED_STEPS[*]}" >>"$LOG"
notify "PCR Nightly ❌" "失败: ${FAILED_STEPS[*]} — 日志 $LOG"
exit 1
