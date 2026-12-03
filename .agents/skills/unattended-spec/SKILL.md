---
name: unattended-spec
description: Draft a locked technical SPEC (`docs/specs/{slug}.md`) with Execution Slices and falsifiable ACs for library migrations, refactors, and unattended task cards.
disable-model-invocation: true
---

# Unattended Spec (Technical SPEC Builder)

Draft a concise, implementation-locked technical SPEC under `docs/specs/<slug>.md` for
library migrations, infrastructure upgrades, shared-package refactors, or cross-module
technical changes that have no new end-user business story (where `/speckit-specify` is
the wrong tool) and need a single technical anchor for downstream `/unattended-tasks`
atomic cards.

## Core Principles

- **Lock technical facts, never duplicate global policy**: Record only this change's exact
  dependencies, public symbols, compatibility contracts, execution slices, and falsifiable
  `AC-*`. Point to `.agents/specs/DEFINITION_OF_DONE.md`, `AGENTS.md`, and governing ADRs
  instead of restating them.
- **One technical anchor across multiple cards**: Whenever a SPEC spans multiple atomic
  cards, include an **Execution Slices** table inside `docs/specs/<slug>.md` (mapping
  each planned `task_id` to its `depends_on`, shared paths/exports handed off, and owned
  `AC-*` subset) rather than creating a separate parallel plan file.
- **Respect ADR and constitution gates**: Check `.agents/rules/architecture-decisions.md`
  and `.specify/memory/constitution.md` before drafting. Never bypass an adopted ADR — if
  the request conflicts with an ADR, stop and raise a decision-change request first.
- **No premature constants or mutable counts**: Keep uncalibrated runtime thresholds
  parameterized via `config/` symbols, and avoid hardcoding mutable section/item counts.

## Workflow

### Step 1: Parallel Discovery

Batch-read repository ground truth before proposing anything:
1. Target source directories, `package.json` / `ios/project.yml` / config files, and
   existing tests for the affected packages or apps.
2. Governing ADRs (`.agents/rules/architecture-decisions.md` and linked `docs/adr/*.md`),
   relevant `docs/lld/*.md`, `docs/governance/library-governance-registry.md`, and module
   `AGENTS.md`.
3. `.specify/memory/constitution.md`, `.agents/specs/DEFINITION_OF_DONE.md`, and
   `.agents/harness/risk-map.json` (to plan `CRITICAL`/`MEDIUM` vs `LOW` slice boundaries).

*Done when*: every file path, package version, exported symbol, and downstream consumer
cited in the draft has been verified directly in the repository.

### Step 2: Gate Check & Trade-Off Confirmation

- Verify zero conflicts with `.specify/memory/constitution.md`, adopted ADRs (`D-A`–`D-K`),
  and protected referee boundaries (`contracts/`, `.githooks/`, `scripts/harness/`,
  `AGENTS.md`, `biome.json`, `ios/.swiftlint.yml`). If a conflict exists, stop and surface
  it before writing any SPEC.
- Decide objective technical best practices autonomously. Surface only genuine scope,
  compatibility, or rollout trade-offs as concise **Option A (Recommended) vs Option B**
  choices with concrete impact, and confirm before writing when unresolved ambiguity exists.

*Done when*: zero ADR/constitution violations and zero unresolved scope or compatibility
trade-offs remain.

### Step 3: Draft `docs/specs/<slug>.md` from Template

1. Read `references/tech-spec-template.md` in this skill folder and follow its structure
   without leaving unexplained placeholder tokens.
2. Design **Execution Slices** so every planned card is atomic and leaves `main` green:
   - Use relative execution order (`Slice 1 -> Slice 2`) and mark each slice's execution
     mode (`无人值守卡` vs `人工前置` when touching protected referee paths such as
     `contracts/*.schema.json`). Leave concrete integer `priority` assignment to
     `/unattended-tasks` after it inspects `make unattended-status`.
   - Isolate `CRITICAL`/`MEDIUM` prerequisites (`pnpm-lock.yaml`, shared manifests, test
     runtime setup) into a small upstream slice so downstream pure source/test slices stay
     `LOW` risk.
   - Separate new test-framework installation (e.g., `jsdom`) from behavior tests so
     `verify-red` validates real behavior failure rather than missing packages.
   - Keep `AC-*` items falsifiable by automated commands (including affected downstream
     `test` commands, not only `typecheck`/`build`).
3. Write the finalized SPEC to `docs/specs/<slug>.md` and register it under the active
   task-level SPEC row in `docs/README.md` so `make docs-lint` stays green.

*Done when*: `docs/specs/<slug>.md` contains zero placeholders, zero duplicated global DoD
text, verifiable `AC-*` items, and valid relative Markdown links.

### Step 4: Deterministic Verification & Handoff

Run `make docs-lint` to verify SSOT index registration, relative links, and archive
boundaries. Summarize concisely for the user:
- SPEC path (`docs/specs/<slug>.md`) and `make docs-lint` result;
- Planned **Execution Slices** with execution mode (`无人值守卡` / `人工前置`), expected
  risk tiers (`CRITICAL`/`MEDIUM` vs `LOW`), and `AC-*` coverage;
- Mandatory commit handoff before downstream execution: instruct the user to review and
  commit `docs/specs/<slug>.md` and `docs/README.md` to `main` before launching any
  headless run (isolated worktrees branch from `main` `HEAD`, so an uncommitted SPEC is
  invisible inside the worktree and triggers `DEFERRED_MAIN_WORKTREE_DIRTY`), then invoke
  `/unattended-tasks` pointing at `docs/specs/<slug>.md`.
