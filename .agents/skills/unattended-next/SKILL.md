---
name: unattended-next
description: >-
  Preflight, execute, and triage the next ready (or explicitly specified) single unattended
  task card in this repository via `make unattended-once` (`scripts/unattended.mjs once`).
  Make sure to use this skill whenever the user wants to run one unattended task, advance
  the next ready task card, execute a specific card ID/path headlessly in an isolated
  worktree, or asks "跑下一张无人值守任务", "试跑下一张任务卡", "无人值守跑这个卡",
  "执行 unattended-next", or "执行 unattended-once". For creating task cards use
  `unattended-create-task`; for continuously draining the ready queue use `unattended-loop`.
---

# Unattended Next (Single-Task Headless Runner)

Run exactly one unattended task card through the repository's deterministic external
harness (`scripts/unattended.mjs once` → isolated `git worktree`, referee `PreToolUse`
lock, `verify-red`, real-diff risk scoring, circuit breaker, and local-only merge queue),
then interpret the handoff/report into concrete next actions.

## Core Principles

- **Preflight before burning tokens**: Always check queue readiness, `git status`, and
  agent CLI availability before launching a headless run. Uncommitted tracked changes
  on `main` do not stop execution, but they cause `LOW`-risk tasks to defer at merge time
  (`DEFERRED_MAIN_WORKTREE_DIRTY`).
- **Know the `--card` bypass trap**:
  - Without `CARD=`, `make unattended-once` runs through `runUnattendedQueue({ maxTasks: 1 })`:
    it picks the highest-priority ready card (respecting `depends_on`), automatically moves
    the card from `pending/` to `done/` / `review/` / `blocked/`, and emits `report_json` +
    `report_md`.
  - With explicit `CARD=<id|path>`, `scripts/unattended.mjs once` invokes `runUnattendedTask`
    directly: it **skips `depends_on` readiness checks and does not move queue bucket files**.
    Verify upstream dependencies first and remind the user to update queue buckets if needed.
- **No `sleep` polling, no `git push`**: Run the command asynchronously and wait for
  completion notification. The harness enforces local-only merges and never pushes.

## Workflow

### Step 1: Parallel Preflight Discovery

Run these read-only checks in parallel before launching anything:
1. `make unattended-status` — inspect `pending`, `review`, `blocked`, and `done` cards
   and dependency readiness.
2. `git status --short` — detect dirty tracked files on `main` (untracked `.scratch/`
   files are git-ignored and safe).
3. `which <agent>` (default `agy`; supported: `agy`, `claude`, `codex`, `gemini`) — fail
   fast if the requested CLI is missing on `PATH` and list which supported CLIs are installed.

If `git status --short` shows dirty tracked files on `main`, warn the user clearly that a
`LOW`-risk completion will defer (`DEFERRED_MAIN_WORKTREE_DIRTY`) and ask whether to
proceed anyway or commit/stash first — never discard or rewrite user changes.

### Step 2: Select & Validate the Target Card

- **Queue mode (default, no `CARD=`)**:
  - Confirm at least one `pending` card has `readiness: "READY"`.
  - If none are ready, stop without launching and report the exact blocker (e.g., upstream
    card waiting in `review/` → merge branch and run `make task-merged ID=<upstream>`;
    upstream in `blocked/` → inspect with `make task-show ID=<upstream>` and fix/requeue;
    `INVALID_CARD` or `CYCLE_DETECTED` → fix card first).
- **Direct card mode (user specified a task ID or path)**:
  - Run `make task-show ID=<id>` and `make task-validate ID=<id>`.
  - Inspect `depends_on`: if any upstream task is not in `done/` (and not already landed
    on `main`), warn the user before executing because direct `CARD=` mode bypasses queue
    dependency checks.

### Step 3: Launch `make unattended-once` Asynchronously

Construct the exact `Makefile` command using only explicitly requested or confirmed
parameters (omit unset variables):

```bash
make unattended-once \
  AGENT=<agy|claude|codex|gemini> \
  MODEL="<optional-model>" \
  EFFORT="<optional-effort>" \
  CARD="<optional-task-id-or-path>" \
  BASE="<optional-base-branch>"
```

Run it asynchronously (single cards default to a 30-minute budget; set a short
`WaitMsBeforeAsync` such as `500` and a reasonable `NotificationTimeoutSeconds`, e.g.
`600`) and stop calling tools until the completion notification arrives. Never poll in a
loop or use `sleep`.

### Step 4: Inspect Outcome & Report Concrete Next Actions

When the run finishes, read the printed JSON summary plus
`.agents/harness/runs/<task_id>/handoff.json` (and `report_md` if queue mode produced one).
Present a concise status report based on the external harness verdict:

| Final Status | What Happened | Next Action to Surface |
| --- | --- | --- |
| `DONE` | `LOW`-risk diff passed verification, `verify-red`, and local merge queue onto `main` | Summarize commit and `AC-*` evidence; remind user `git push` is manual. If direct `CARD=` mode was used and downstream cards depend on it, remind user to move the card from `pending/` to `done/`. |
| `READY_FOR_HUMAN_REVIEW` | `MEDIUM` or `CRITICAL` diff passed verification and is staged on `unattended/<task_id>` | Show branch name, risk tier, and changed files; after manual review & merge to `main`, run `make task-merged ID=<task_id>` to unlock dependents. |
| `NEEDS_HUMAN` | Agent hit spec ambiguity, conflict, or missing decision; branch preserved | Surface the exact questions/options from `handoff.json`; once decided, update the spec/card (`make task-update`) and run `make task-requeue ID=<task_id>`. |
| `BLOCKED` / `REJECTED_ADMISSION` / `DEFERRED` | Circuit breaker tripped, `verify-red` failed, card invalid, or `main` dirty | Quote the concrete root cause and log path from `handoff.json`; give exact remediation (`git status` cleanup, card fix, or `make task-requeue ID=<task_id>`). |

For full runtime protocol and state definitions, refer to `docs/unattended_mode_README.md`
and `.agents/specs/UNATTENDED_PROTOCOL.md` without duplicating their rules here.
