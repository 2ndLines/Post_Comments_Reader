---
name: unattended-loop
description: >-
  Audit, dry-run, and continuously drain the unattended task queue in this repository via
  `make unattended-run` (`scripts/unattended.mjs run`). Make sure to use this skill
  whenever the user wants to loop through and drain all ready unattended tasks, run an
  overnight or batch headless session, process multiple queued task cards in dependency
  order, or asks "循环清空无人值守队列", "挂机跑完所有任务卡", "批量跑无人值守",
  "执行 unattended-loop", or "执行 unattended-run". For creating task cards use
  `unattended-create-task`; for running only the next single card use `unattended-next`.
---

# Unattended Loop (Continuous Queue Drainer)

Sequentially drain the `.scratch/tasks/pending/` queue through the repository's
deterministic queue scheduler (`scripts/unattended.mjs run` → `unattended-queue.mjs`),
enforcing pre-flight dry-run validation, dependency-cascade awareness, budget caps, and a
structured morning/batch handoff summary.

## Core Principles

- **Dry-run gate is mandatory**: Never launch a multi-task unattended drain without first
  running `make unattended-status` and `make unattended-dry-run` to prove `invalid: 0`
  and `cycle_detected: 0`. Note that `make unattended-dry-run` writes its snapshot report
  under git-ignored `.agents/harness/runs/` and does **not** dirty `git status` (if a
  strictly zero-write check is ever required, `make task-validate` validates cards without
  writing a report).
- **Forecast dependency stalls upfront**: `LOW`-risk cards auto-merge to local `main` and
  immediately unlock downstream `depends_on` cards; `MEDIUM` and `CRITICAL` cards stop in
  `review/` for human merge, which keeps their downstream dependents waiting until manual
  `make task-merged ID=<upstream>`. Surface this cascade upfront so the user knows which
  cards can actually run in one batch.
- **Guard token & time budgets**: Default queue caps are `MAX_TASKS=20` and `MAX_MIN=180`.
  Confirm the execution plan (ready cards, agent/model, budgets) before launching unless
  the user explicitly instructed an immediate unattended start and preflight is clean.
- **No `sleep` polling, no `git push`**: Run asynchronously and wait for completion. All
  automatic merges stay on local `main`.

## Workflow

### Step 1: Parallel Queue Audit & Preflight

Run these read-only checks in parallel:
1. `make unattended-status` — inspect all buckets (`pending`, `review`, `blocked`, `done`)
   and per-card readiness.
2. `make unattended-dry-run` — run deterministic admission and dependency-cycle validation
   without spawning any agent.
3. `git status --short` — check whether tracked changes on `main` will block `LOW`-risk
   auto-merges (`DEFERRED_MAIN_WORKTREE_DIRTY`).
4. `which <agent>` (default `agy`; supported: `agy`, `claude`, `codex`, `gemini`) — verify
   the target CLI exists on `PATH`.

Stop before launching if any of these hold:
- `invalid > 0` or `cycle_detected > 0` → report exact card errors and fix before running.
- Zero `READY` cards in `pending/` → explain why (empty queue, or all remaining cards wait
  on `review/` or `blocked/` upstreams) and list the exact unlock commands
  (`make task-merged ID=<id>` / `make task-requeue ID=<id>`).
- Dirty tracked files on `main` → warn the user that `LOW`-risk merges will defer and ask
  how to proceed without touching user files.

### Step 2: Confirm Batch Plan & Budgets

Present a compact pre-launch summary (skip waiting for confirmation only if preflight is
clean and the user explicitly requested an immediate start):
- **Ready cards in execution order** (`priority` ascending, `task_id` tie-breaker) and any
  downstream cards expected to pause behind `MEDIUM`/`CRITICAL` review gates.
- **Run parameters**: `AGENT` (default `agy`), `MODEL`, `EFFORT`, `MAX_TASKS` (default
  `20`), `MAX_MIN` (default `180`), `BASE` (default `main`).

### Step 3: Launch `make unattended-run` Asynchronously

Run the exact `Makefile` target with only specified/confirmed overrides:

```bash
make unattended-run \
  AGENT=<agy|claude|codex|gemini> \
  MODEL="<optional-model>" \
  EFFORT="<optional-effort>" \
  MAX_TASKS=<optional-int> \
  MAX_MIN=<optional-minutes> \
  BASE="<optional-base-branch>"
```

Execute asynchronously (`WaitMsBeforeAsync: 500`, `NotificationTimeoutSeconds: 900` or
scaled to `MAX_MIN`), then end the turn to wait for system notification. Never poll with
`sleep`.

### Step 4: Deliver Batch / Morning Summary

When the run exits, read:
1. The command's JSON output (`report_json`, `report_md`, and per-task outcomes);
2. `make unattended-status` for the final bucket snapshot;
3. `.agents/harness/runs/<task_id>/handoff.json` for any `NEEDS_HUMAN` or `BLOCKED` card.

Summarize cleanly in four groups:
- **Merged to local `main` (`DONE`)**: `task_id` list, commits, and reminder that `git push`
  remains manual.
- **Ready for human review (`review/`)**: `task_id`, `unattended/<task_id>` branch, risk
  tier, and exact post-merge command (`make task-merged ID=<id>`) to unlock dependents.
- **Needs human decision or blocked (`blocked/`)**: `task_id`, concrete root cause or open
  questions from `handoff.json`, and recovery command (`make task-update` /
  `make task-requeue ID=<id>`).
- **Remaining in `pending/`**: why each card did not run (waiting on `review/` upstream,
  upstream blocked, or `MAX_TASKS`/`MAX_MIN` budget reached), plus the path to `report_md`.

For queue architecture and failure codes, refer to `docs/unattended_mode_README.md` and
`.agents/specs/UNATTENDED_PROTOCOL.md`.
