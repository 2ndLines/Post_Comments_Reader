---
name: unattended-tasks
description: Split a locked SPEC or maintenance request into atomic, validated unattended task cards (`.scratch/tasks/pending/{task_id}.json`) via `pnpm task create`.
disable-model-invocation: true
---

# Unattended Tasks (Atomic Task Card Builder)

Turn locked technical SPECs (`docs/specs/<slug>.md`, especially their **Execution Slices**
table), `spec-kit` bundles (`spec.md` + `plan.md`), governance registry items, or narrow
maintenance requests into deterministic, validated unattended task cards that headless
agents (`agy`, `claude`, `codex`, `gemini`) can execute cleanly without stalling on
ambiguity or violating repository boundaries.

## Core Principles

- **One SPEC to many atomic cards**: A SPEC defines the complete target outcome, whereas
  each task card is the smallest independently buildable, verifiable unit (ideally
  `max_non_test_files <= 15`, `max_duration_min <= 30`) so every card leaves `main` green
  and avoids burning a whole multi-part batch on one circuit-breaker retry.
- **Keep cross-card technical intent anchored in one place**: Independent headless runs
  share no conversation memory. Anchor all cards derived from a `spec-kit` feature to
  both `spec.md` and `plan.md`; for pure technical SPECs under `docs/specs/`, include a
  compact **Execution Slices** table inside the SPEC instead of creating a parallel plan
  file.
- **Separate generic DoD from task-specific AC**: Never copy global or domain engineering
  gates into task SPECs. Reference `.agents/specs/DEFINITION_OF_DONE.md` for engineering
  floors, and put only behavior-specific Acceptance Criteria (`AC-*`) in the task SPEC
  and card.
- **Keep `main` clean**: Store task cards exclusively under `.scratch/tasks/pending/`
  (git-ignored) via `pnpm task create` or `scripts/unattended.mjs`. Writing untracked cards
  into tracked directories triggers `DEFERRED_MAIN_WORKTREE_DIRTY` during auto-merge.
- **Prevent wasted headless tokens**: Always wire `depends_on` when a downstream card
  relies on an upstream card (especially `MEDIUM`/`CRITICAL` cards that land in `review/`
  for human approval rather than auto-merging to `main`).

## Workflow

### Step 1: Parallel Context Discovery

In your first turn, batch-read the relevant repository context rather than guessing paths:
1. Run `make unattended-status` and `git status --short` to inspect existing `pending`,
   `review`, `blocked`, and `done` task IDs, priorities, dependencies, and whether any
   target `locked_contracts` files are still uncommitted on `main`.
2. Read `.agents/harness/risk-map.json` (to anticipate `LOW` / `MEDIUM` / `CRITICAL` tiering
   and blast-radius limits) and `.agents/specs/DEFINITION_OF_DONE.md`.
3. Read the input SPEC (`docs/specs/<slug>.md` or `specs/<NNN>/spec.md` + `plan.md`),
   target source directories, related ADRs (`docs/adr/`), and module `AGENTS.md` so
   `allowed_write_paths` and `locked_contracts` reflect real files.
4. Consult `references/domain-recipes.md` in this skill folder for verified per-domain
   `acceptance_commands` templates.

### Step 2: Decide Technical Blueprint & Whether a Task-Level SPEC Is Required

- **If upstream comes from `spec-kit` (`specs/<NNN-feature>/`)**: Because `spec.md` is
  technology-agnostic, verify that `specs/<NNN-feature>/plan.md` (and `data-model.md` if
  applicable) is already finalized and committed before creating cards; if `plan.md` is
  missing, ask the user to run `/speckit-plan` first rather than letting headless workers
  invent divergent designs. Put both `spec.md` and `plan.md` in every derived card's
  `locked_contracts`.
- **If drafting a pure technical migration or cross-module `locked_feature`** (alters
  public component/API signatures, migrates libraries, or carries design choices a
  headless agent would otherwise guess) and no `docs/specs/<topic>.md` exists yet:
  - Recommend running `/unattended-spec` first (user-invoked) to draft and lock the
    technical SPEC with an **Execution Slices** table; if the user asks to draft it inline
    within the current turn, follow `.agents/skills/unattended-spec/references/tech-spec-template.md`
    (single source of truth — do not invent a separate parallel plan document) and confirm
    the draft before queuing cards.
  - Surface any genuine product or policy trade-offs as concise **Option A (Recommended)
    vs Option B** choices rather than vague open-ended questions.
- **Skip a separate SPEC** for narrow `type: "maintenance"` work (localized bug fix,
  missing guard/listener, targeted unit test addition) where existing ADRs or governance
  items already define the exact behavior unambiguously.

### Step 3: Split into Atomic Cards & Decouple Risk

Split large requests so each card is independently verifiable, stays within
`.agents/harness/risk-map.json` budgets, and avoids escalating unrelated code to higher
review tiers:
- **Consume `Execution Slices` first when present**: If the input `docs/specs/<slug>.md`
  already defines an **Execution Slices** table, map each `无人值守卡` row directly to a
  task card, skip rows marked `人工前置` (surface them as manual prerequisites to land on
  `main` before running downstream cards), and assign non-colliding `priority` integers
  incrementing above the highest active priority from `make unattended-status`.
- **Isolate high-risk foundations from `LOW`-risk implementation**: Put `CRITICAL`/`MEDIUM`
  prerequisites (`pnpm-lock.yaml`, shared root providers, package manifests, or contract
  foundations) in a small upstream card with a lower `priority` number for one focused
  human review. Keep subsequent pure source/test cards strictly inside `LOW`-risk paths
  (e.g., `packages/ui/src/`, `packages/ui/tests/`) so they can auto-merge to local `main`.
- **Separate test-framework setup from behavior tests**: Never install a new test runtime
  (such as `jsdom` / `@testing-library/react`) and write new component interaction tests in
  the same card; otherwise `verify-red` on the old `base` passes only because the package
  is missing rather than proving the old behavior fails.
- **Keep every intermediate state green and test downstream impact**: Each card must leave
  the repository compiling and passing tests on its own. When refactoring a shared package
  (like `@pcr/ui`), include affected downstream `test` commands (not just `typecheck` and
  `build`) in `acceptance_commands` so regressions in consuming apps are caught immediately.
- **Assign disjoint `AC-*` ownership & exact `depends_on`**: Each card derived from a
  shared SPEC owns a non-overlapping subset of `AC-*` and declares `depends_on` only on
  true prerequisites.
- **Respect protected referee boundaries**: Never include protected referee paths
  (`contracts/`, `scripts/harness/`, `.githooks/`, `AGENTS.md`, `biome.json`,
  `ios/.swiftlint.yml`, etc.) or wildcards (`*`) in `allowed_write_paths` —
  `validate-task-card.mjs` rejects them.

### Step 4: Create & Deterministically Validate Cards

Create each card through the repository CLI so schema validation runs before writing:

```bash
pnpm task create \
  --id <kebab-case-id> \
  --type <maintenance|locked_feature> \
  --priority <int> \
  --goal "<concrete verifiable outcome>" \
  --paths "<comma-separated repo-relative paths>" \
  --cmd "<cmd1>;;<cmd2>" \
  --depends-on "<comma-separated upstream task_ids>" \
  --contracts "<comma-separated existing spec/ADR paths>" \
  --skills "<optional comma-separated skill short names>" \
  --ac "AC-1:<falsifiable check>;AC-2:<falsifiable check>" \
  --max-min <minutes> \
  --max-files <non-test-file-cap>
```

Tips:
- Separate multiple acceptance commands with double semicolons `;;` (single commands may
  contain `&&`).
- Wrap `--cmd` or `--goal` in single quotes `'...'` if they contain `$` or double quotes.
- Always include `.agents/specs/DEFINITION_OF_DONE.md` in `--contracts` for `locked_feature`
  cards alongside the task SPEC and governing ADR.
- `pnpm task create` automatically attaches deterministic baseline `skills`
  (`superpowers/test-driven-development`, `worker-tdd-loop`, plus `write-swift` for `ios/`).
  Pass additional intent-specific engineering skills via `--skills "..."` using short names
  (or `<plugin>/<name>` when disambiguating global plugins, e.g. `vercel-react-best-practices`);
  do **not** attach interactive/creative brainstorming or visual-exploration skills to headless cards.
- If a card needs minor adjustment after creation, use `pnpm task update <id> ...`
  instead of hand-editing JSON blindly.

After creating or updating cards, **always verify deterministically**:

```bash
pnpm task validate && make unattended-dry-run
```

Confirm every card reports `ok: true`, `cycle_detected: 0`, and `invalid: 0`. The dry-run
snapshot report is written under git-ignored `.agents/harness/runs/` and does not dirty
`git status`.

### Step 5: Report Ready Queue to the User

Summarize concisely in a table:
- `task_id`, `priority`, `type`, `depends_on`
- Expected risk tier from `.agents/harness/risk-map.json` (`LOW` auto-merges to local
  `main`; `MEDIUM`/`CRITICAL` lands on `unattended/<task_id>` in `review/` for human merge)
- **Commit gate check**: If `git status --short` showed any `locked_contracts` file (such
  as a newly written `docs/specs/<slug>.md`, `docs/README.md`, or `specs/<NNN>/plan.md`)
  is still uncommitted on `main`, surface a clear blocker warning telling the user to
  commit those files to `main` first — isolated worktrees branch from `main` `HEAD`, so
  uncommitted SPECs will be missing inside the worktree and dirty `main` will defer `LOW`
  merges (`DEFERRED_MAIN_WORKTREE_DIRTY`).
- Key `AC-*` highlights and the exact command or sibling skill to start:
  - Next single task: `/unattended-next` (runs `make unattended-once AGENT=agy|claude|codex|gemini`)
  - Continuous queue drain: `/unattended-loop` (runs `make unattended-run AGENT=agy|claude|codex|gemini`)
