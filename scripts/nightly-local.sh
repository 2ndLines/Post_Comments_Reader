#!/bin/zsh
# Nightly local regression run (no remote CI required).
# Invoked by launchd (see scripts/install-nightly-launchd.sh) or manually:
#   zsh -l scripts/nightly-local.sh
#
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
DOCKER_WAIT_SEC=180
KEEP_LOGS=14

mkdir -p "$LOG_DIR"
STAMP="$(date +%Y-%m-%d_%H%M%S)"
LOG="$LOG_DIR/nightly-$STAMP.log"

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[nightly] another run holds $LOCK_DIR; skipping" >>"$LOG"
  exit 0
fi
trap 'rmdir "$LOCK_DIR" 2>/dev/null' EXIT

FAILED_STEPS=()

run_step() {
  local name="$1"
  shift
  local started_sec=$SECONDS
  echo "\n===== [$name] $(date '+%H:%M:%S') =====" >>"$LOG"
  if "$@" >>"$LOG" 2>&1; then
    echo "===== [$name] PASS ($((SECONDS - started_sec))s) =====" >>"$LOG"
  else
    echo "===== [$name] FAIL ($((SECONDS - started_sec))s) =====" >>"$LOG"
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

cd "$REPO_ROOT" || exit 1
echo "[nightly] repo=$REPO_ROOT head=$(git rev-parse --short HEAD) dirty=$(git status --porcelain | wc -l | tr -d ' ')" >>"$LOG"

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
