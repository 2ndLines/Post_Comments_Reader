---
name: unattended-create-task
description: >-
  Draft task-level SPECs and create validated unattended execution task cards
  (`.scratch/tasks/pending/{task_id}.json`) for this repository using `make task-create`
  and `scripts/unattended.mjs`. Make sure to use this skill whenever the user wants to
  turn governance registry items, bugs, refactors, or feature requests into unattended
  background tasks, queue items, overnight/headless runs, or task cards — even if they
  just say "加入无人值守队列", "帮我生成后台任务", "挂机跑这个改造", or "拆成任务卡".
  Only handles SPEC drafting and task-card creation; use `unattended-next` to run the next
  single task or `unattended-loop` to continuously drain the queue.
---

# Unattended Create Task (SPEC + Task Card Builder)

Turn natural-language requests or governance registry items into deterministic,
validated unattended task cards that headless agents (`agy`, `claude`, `codex`, `gemini`)
can execute cleanly without stalling on ambiguity or violating repository boundaries.

## Core Principles

- **Separate generic DoD from task-specific AC**: Never copy global or domain engineering
  gates into task SPECs. Reference `.agents/specs/DEFINITION_OF_DONE.md` for engineering
  floors, and put only behavior-specific Acceptance Criteria (`AC-*`) in the task SPEC
  and card.
- **Keep `main` clean**: Store task cards exclusively under `.scratch/tasks/pending/`
  (git-ignored) via `make task-create` or `scripts/unattended.mjs`. Writing untracked cards
  into tracked directories triggers `DEFERRED_MAIN_WORKTREE_DIRTY` during auto-merge.
- **Prevent wasted headless tokens**: Always wire `depends_on` when a downstream card
  relies on an upstream card (especially `MEDIUM`/`CRITICAL` cards that land in `review/`
  for human approval rather than auto-merging to `main`).

## Workflow

### Step 1: Parallel Context Discovery

In your first turn, batch-read the relevant repository context rather than guessing paths:
1. Run `make unattended-status` to inspect existing `pending`, `review`, `blocked`, and `done`
   task IDs, priorities, and dependencies.
2. Read `.agents/harness/risk-map.json` (to anticipate `LOW` / `MEDIUM` / `CRITICAL` tiering
   and blast-radius limits) and `.agents/specs/DEFINITION_OF_DONE.md`.
3. Read the target source directories, related ADRs (`docs/adr/`), and module `AGENTS.md`
   so `allowed_write_paths` and `locked_contracts` reflect real files.
4. Consult `references/domain-recipes.md` in this skill folder for verified per-domain
   `acceptance_commands` templates.

### Step 2: Decide Whether a Task-Level SPEC Is Required

- **Require a lightweight task SPEC (`docs/specs/<task_id>.md`)** when the task is
  `type: "locked_feature"`, crosses multiple modules, alters public component/API
  signatures, migrates libraries, or carries design choices a headless agent would
  otherwise have to guess (which causes `NEEDS_HUMAN` halts).
  - Keep the SPEC concise and strictly scoped to:
    1. **Scope (In-Scope / Out-of-Scope)**
    2. **Interface, Dependency, or Behavior Contract** (exact exports, compatibility rules, edge cases)
    3. **Falsifiable Acceptance Criteria (`AC-1`, `AC-2`, ...)**
  - Present the SPEC draft and ask for human confirmation before queuing the card, unless
    the user explicitly approved skipping confirmation.
  - Decide pure technical details directly in the SPEC, but surface any genuine product or
    policy trade-offs (e.g., conflict retention, fallback UX, cross-task boundary choices)
    as concise **Option A (Recommended) vs Option B** choices with plain pros/cons rather
    than vague open-ended questions.
- **Skip a separate SPEC** for narrow `type: "maintenance"` work (localized bug fix,
  missing guard/listener, targeted unit test addition) where existing ADRs or governance
  items already define the exact behavior unambiguously.

### Step 3: Split Tasks & Wire Dependencies

Split large requests so each card stays well within `.agents/harness/risk-map.json` budgets:
- Separate dependency/lockfile or shared foundation work (`pnpm-lock.yaml`, `packages/ui`,
  `packages/contracts`) into an upstream card with a lower `priority` number (smaller runs first).
- Put downstream app migrations or independent module fixes into separate cards pointing
  `depends_on` at the upstream `task_id` only when truly dependent.
- Never include protected referee paths (`contracts/`, `scripts/harness/`, `.githooks/`,
  `AGENTS.md`, `biome.json`, `ios/.swiftlint.yml`, etc.) or wildcards (`*`) in
  `allowed_write_paths` — `validate-task-card.mjs` rejects them.

### Step 4: Create & Deterministically Validate Cards

Create each card through the repository CLI so schema validation runs before writing:

```bash
make task-create \
  ID=<kebab-case-id> \
  TYPE=<maintenance|locked_feature> \
  PRIORITY=<int> \
  GOAL="<concrete verifiable outcome>" \
  PATHS="<comma-separated repo-relative paths>" \
  CMD="<cmd1>;;<cmd2>" \
  DEPENDS="<comma-separated upstream task_ids>" \
  CONTRACTS="<comma-separated existing spec/ADR paths>" \
  AC="AC-1:<falsifiable check>;AC-2:<falsifiable check>" \
  MAX_MIN=<minutes> \
  MAX_FILES=<non-test-file-cap>
```

Tips:
- Separate multiple acceptance commands with double semicolons `;;` (single commands may
  contain `&&`).
- Wrap `CMD` or `GOAL` in single quotes `'...'` if they contain `$` or double quotes.
- Always include `.agents/specs/DEFINITION_OF_DONE.md` in `CONTRACTS` for `locked_feature`
  cards alongside the task SPEC and governing ADR.
- If a card needs minor adjustment after creation, use `make task-update ID=<id> ...`
  instead of hand-editing JSON blindly.

After creating or updating cards, **always verify deterministically**:

```bash
make task-validate && make unattended-dry-run
```

Confirm every card reports `ok: true`, `cycle_detected: 0`, and `invalid: 0`. Clean up the
dry-run report file if unwanted, or leave it for audit.

### Step 5: Report Ready Queue to the User

Summarize concisely in a table:
- `task_id`, `priority`, `type`, `depends_on`
- Expected risk tier from `.agents/harness/risk-map.json` (`LOW` auto-merges to local
  `main`; `MEDIUM`/`CRITICAL` lands on `unattended/<task_id>` in `review/` for human merge)
- Key `AC-*` highlights and the exact command or sibling skill to start:
  - Next single task: `/unattended-next` (runs `make unattended-once AGENT=agy|claude|codex|gemini`)
  - Continuous queue drain: `/unattended-loop` (runs `make unattended-run AGENT=agy|claude|codex|gemini`)
