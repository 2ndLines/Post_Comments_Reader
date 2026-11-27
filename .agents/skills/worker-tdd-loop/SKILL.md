---
name: worker-tdd-loop
description: >-
  Standard Test-Driven Development, batch tool execution, pre-review defense checklist,
  and incremental gate verification loop for feature workers and subagents.
---

# Worker TDD, Batch Execution & Pre-Review Runbook

1. **Batch Context Read & Worktree Bootstrap**:
   * In your **first turn**, issue parallel `read_file` calls to load `AGENTS.md`, the target module's `AGENTS.md` (e.g., `apps/server/AGENTS.md`, `ios/AGENTS.md`), `.agents/mistakes/MISTAKE_LEDGER.md`, and all target source/test files you plan to touch. **Never** read files one per turn.
   * If running inside an isolated worktree (`Workspace: "share"`) where `node_modules` is absent, link dependencies once via `pnpm install --frozen-lockfile --prefer-offline` before running TypeScript checks or Vitest.
   * When operating in `/swarm` mode, write your role name to `.swarm_role` and track sub-tasks in `.agents/todos/worker_<role>_TODO.md` (never edit `.agents/todos/MASTER_TODO.md`).

2. **Port & Process Discipline**:
   * Use in-memory test clients (`app.request()`) or ephemeral OS ports (`127.0.0.1:0`) closed inside `finally`.
   * **NEVER** bind or leave background processes on standard ports (`8787`, `8788`, `8791`, `5178`, `5179`).

3. **Mandatory Pre-Review Defense Checklist (Prevent First-Pass Rejections)**:
   Every implementation and test suite MUST satisfy all promoted rules below before reporting completion:
   * **Cognitive Complexity & Strict Types (`BIOME_COGNITIVE_COMPLEXITY`)**: Keep every function `<= 10` cognitive complexity (Biome counts every `??` and `?.`); extract normalizers and validators into pure helper functions. Zero `any`, zero `!` non-null assertions / force-unwraps, and zero inline lint/type suppressions.
   * **Finite Number & BigInt Guards (`NON_FINITE_NUMBER_AND_BIGINT_GUARD`)**: Guard all numeric inputs, timestamps, millicredits (`*_mc`), micro-currencies (`*_micros`), and pagination bounds with `Number.isFinite` / `Number.isSafeInteger` (explicitly test `NaN`, `Infinity`, `-Infinity`, negative numbers); convert `bigint` safely before JSON serialization.
   * **Comprehensive Secret & Ciphertext Scrubbing (`SENSITIVE_KEY_AND_SECRET_VALUE_SCRUB`)**: Scrub both sensitive keys (`*_enc`, `*-enc`, `*Enc`, `*dek*`, tokens, keys) AND raw secret patterns inside string values (PEM blocks, `Bearer <token>`, `sk-*`), and sanitize upstream error messages before returning HTTP responses.
   * **Injectable Clock (`VIRTUAL_CLOCK_INJECTION_MISSING`)**: Any TTL, replay window, Passkey reauth window, or expiry check must accept an injectable clock (`nowMs?: () => number` / Swift `Clock` or `() -> Date`), and UI submit handlers must re-evaluate current time at submission rather than trusting stale render closures.
   * **Physical Unit Suffixes & Domain Redlines**: Enforce explicit unit suffixes (`Ms`/`_ms`, `Sec`/`_sec`, `Hours`/`_hours`, `Bytes`/`_bytes`, `Lufs`/`_lufs`, `Dbtp`/`_dbtp`, `Mc`/`_mc`, `Micros`/`_micros`), zero banned platform vanity terms, zero `userId` in editorial/LLM/TTS substrates, and modern Swift Testing (`import Testing`, `#expect`, `try #require`) for all iOS unit tests.

4. **Strict Red-Green TDD, Precheck & Worktree Branch Persistence**:
   * Batch write failing tests covering normal paths, adversarial boundary inputs (from the Mandatory Pre-Review Defense Checklist above), and concurrency/persistence invariants; run the target package test once to confirm **RED**.
   * Batch write/edit the minimal clean implementation; run **only the affected module's incremental gate** (`node scripts/harness/run-gate.mjs --suite <suite>` or `pnpm --filter <pkg> run lint && pnpm --filter <pkg> run typecheck && pnpm --filter <pkg> run test` + `node scripts/lint-redlines.mjs`) until exit code is `0` (**GREEN**). Do NOT repeatedly run unrelated full-stack or Simulator suites unless your task touches `ios/` or golden vectors.
   * **Linked Worktrees (`Workspace: "share"`)**: Verify `git status --short` has zero unintended artifacts, stage and `git commit` directly onto your worktree branch (`.githooks/pre-commit` automatically detects `[ -f .git ]` and runs Simulator-free `scripts/run-worktree-fast-gate.mjs` so your commit is persisted in shared `.git/objects`), confirm `node scripts/verify-worktree-deliverable.mjs --branch HEAD --base main`, and report your `branch name`, `commit SHA`, `changed files`, and `exact test counts & exit codes`.
   * **Main Repository (`[ -d .git ]`)**: After multi-file edits or `git merge --squash`, run `make precheck` (`node scripts/precheck-compile.mjs`) first to clear all cross-file static/compile errors in seconds before executing a single `git commit` full gate.
