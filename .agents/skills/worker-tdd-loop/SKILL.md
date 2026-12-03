---
name: worker-tdd-loop
description: >-
  Project-specific batch tool execution, pre-review defense checklist,
  worktree bootstrap, and incremental gate verification loop for feature workers
  and unattended subagents (complements superpowers/test-driven-development).
---

# Worker Execution, Pre-Review Defense & Incremental Gate Runbook

1. **Batch Context Read & Worktree Bootstrap**:
   * In your **first turn**, issue parallel file reads (whatever your runtime calls them: `read_file`, `Read`, ...) to load `AGENTS.md`, the target module's `AGENTS.md` (e.g., `apps/server/AGENTS.md`, `ios/AGENTS.md`), `.agents/mistakes/MISTAKE_LEDGER.md`, and all target source/test files you plan to touch. **Never** read files one per turn.
   * If running inside an isolated worktree (`Workspace: "share"` or unattended worktree) where `node_modules` is absent, link dependencies once via `pnpm install --frozen-lockfile --prefer-offline` before running TypeScript checks or Vitest.

2. **Port & Process Discipline**:
   * Use in-memory test clients (`app.request()`) or ephemeral OS ports (`127.0.0.1:0`) closed inside `finally`.
   * **NEVER** bind or leave background processes on standard ports (`8787`, `8788`, `8791`, `5178`, `5179`).

3. **Mandatory Pre-Review Defense Checklist (Prevent First-Pass Rejections)**:
   Every implementation and test suite MUST satisfy all promoted rules below before reporting completion:
   * **Cognitive Complexity & Strict Types (`BIOME_COGNITIVE_COMPLEXITY`)**: Keep every function `<= 10` cognitive complexity (Biome counts every `??` and `?.`); extract normalizers and validators into pure helper functions. Zero `any`, zero `!` non-null assertions / force-unwraps, and zero inline lint/type suppressions.
   * **Finite Number & BigInt Guards (`NON_FINITE_NUMBER_AND_BIGINT_GUARD`)**: Guard all numeric inputs, timestamps, millicredits (`*_mc`), micro-currencies (`*_micros`), and pagination bounds with `Number.isFinite` / `Number.isSafeInteger` (explicitly test `NaN`, `Infinity`, `-Infinity`, negative numbers); convert `bigint` safely before JSON serialization.
   * **Comprehensive Secret & Ciphertext Scrubbing (`SENSITIVE_KEY_AND_SECRET_VALUE_SCRUB`)**: Scrub both sensitive keys (`*_enc`, `*-enc`, `*Enc`, `*dek*`, tokens, keys) AND raw secret patterns inside string values (PEM blocks, `Bearer <token>`, `sk-*`), and sanitize upstream error messages before returning HTTP responses.
   * **Injectable Clock (`VIRTUAL_CLOCK_INJECTION_MISSING`)**: Any TTL, replay window, Passkey reauth window, or expiry check must accept an injectable clock (`nowMs?: () => number` / Swift `Clock` or `() -> Date`), and UI submit handlers must re-evaluate current time at submission rather than trusting stale render closures.
   * **Doubles Need Contracts (`MOCK_LABELED_AS_INTEGRATION_TEST`, `ON_CONFLICT_NON_ARBITER_UNIQUE`)**: Touching a port that has an in-memory double (e.g. `DbTransactionPort`) means adding/adjusting the dual-backend case in `apps/server/tests/int/database-port-contract.int.ts`; billing/lock/idempotency changes need a concurrent Postgres case. Never use a targeted `ON CONFLICT ... DO NOTHING` on a table with more than one unique key.
   * **Mutation Proof for Guards**: For any test that protects a lock, idempotency key, signature, authorization or integrity check, remove the guard once and confirm the test fails before committing; record it as a `Mutation-Proof:` commit trailer (`.githooks/commit-msg` enforces this for high-risk paths).
   * **Auth Negative Cases (`DEV_AUTH_BYPASS_FALSE_GREEN`)**: Every signed or authenticated route needs a tampered/expired/replayed request asserting `401` next to the positive case.
   * **Async Ordering & Bounded Waits (`ASYNC_SUBSCRIPTION_RACE_IN_TESTS`)**: Attach listeners/subscriptions before triggering the event; give system-service suites (StoreKit, audio session) `.timeLimit`; never "fix" pass-alone/fail-together tests with retries or sleeps, and log any test you remove from automation in `docs/testing/manual-checklist.md`.
   * **Dependency Hygiene (`DEPENDENCY_PEER_VARIANT_SPLIT`)**: After adding a dependency run `pnpm dedupe` and the package typecheck; declare native build scripts in `pnpm-workspace.yaml` `allowBuilds`.
   * **Physical Unit Suffixes & Domain Redlines**: Enforce explicit unit suffixes (`Ms`/`_ms`, `Sec`/`_sec`, `Hours`/`_hours`, `Bytes`/`_bytes`, `Lufs`/`_lufs`, `Dbtp`/`_dbtp`, `Mc`/`_mc`, `Micros`/`_micros`), zero banned platform vanity terms, zero `userId` in editorial/LLM/TTS substrates, and modern Swift Testing (`import Testing`, `#expect`, `try #require`) for all iOS unit tests.

4. **Harness Feedback & Unattended Handoff (`B-INT-02`)**:
   * **Escape analysis**: every `fix` commit carries a `Harness-Escape: <inventory id | none> (<why it got through>)` trailer (enforced by `.githooks/commit-msg`).
   * **Friction**: when a rule, gate or hook forces clearly worse code, conflicts with another rule, or blocks a legitimate action (false positive), keep complying (or stop) and append a row to `.agents/mistakes/FRICTION_LOG.md`. Never work around it.
   * **Spec Gap Escalation & Handoff**: never invent missing business requirements or encode guesses into tests. In unattended mode (`PCR_UNATTENDED=1`), follow `.agents/harness/templates/task-handoff.template.json` and write your structured handoff JSON to `PCR_AGENT_REPORT_PATH` (including `implementation_choices`, `public_interfaces`, `deferred_items`, `pitfalls`, plus `status`/`summary`/`assumptions`); for missing core specs, conflicting requirements, or security/billing/contract ambiguity, stop immediately and write `status: "NEEDS_HUMAN"` with `{ "kind": "spec_gap", "files": [...], "conflict": "...", "options": [...] }`.

5. **Red-Green Verification, Incremental Gates & Branch Persistence**:
   * Follow strict Red-Green TDD (paired with `superpowers/test-driven-development`): write failing tests covering normal paths, adversarial boundary inputs (from the Mandatory Pre-Review Defense Checklist above), and concurrency/persistence invariants; confirm **RED** before writing the minimal clean implementation.
   * Run `node scripts/verify-test-guardrails.mjs` (< 1 s) before reporting; a new gap must be closed with a test, never added to `scripts/guardrails/baseline.json`.
   * Run **only the affected module's incremental gate** (`node scripts/harness/run-gate.mjs --suite <suite>` or `pnpm --filter <pkg> run lint && pnpm --filter <pkg> run typecheck && pnpm --filter <pkg> run test` + `node scripts/lint-redlines.mjs`) until exit code is `0` (**GREEN**). Do NOT repeatedly run unrelated full-stack or Simulator suites unless your task touches `ios/` or golden vectors.
   * **Interactive Linked Worktrees (`Workspace: "share"`, `/swarm`)**: Verify `git status --short` has zero unintended artifacts, stage and `git commit` directly onto your worktree branch (`.githooks/pre-commit` automatically runs Simulator-free `scripts/run-worktree-fast-gate.mjs`), confirm `node scripts/verify-worktree-deliverable.mjs --branch HEAD --base main`, and report your `branch name`, `commit SHA`, `changed files`, and `exact test counts & exit codes`.
   * **Unattended Worktrees (`PCR_UNATTENDED=1`)**: Leave clean changes inside `allowed_write_paths` and write `PCR_AGENT_REPORT_PATH`; the external runner handles final commit, risk scoring, `verify-red`, and local merge queue.
   * **Main Repository (`[ -d .git ]`)**: After multi-file edits or `git merge --squash`, run `make precheck` (`node scripts/precheck-compile.mjs`) first to clear all cross-file static/compile errors in seconds before executing a single `git commit` full gate.

6. **Shell & Toolchain Pitfalls (`SHELL_ZSH_GLOB_WORDSPLIT`)**:
   * The user shell is zsh: quote glob-like arguments (`grep --include='*.swift'`), and use `bash -c '...'` when a loop relies on word-splitting an unquoted variable.
   * Run builds/tests expected to exceed ~2 minutes in the background; never run two `xcodebuild` invocations against the same `DerivedData` concurrently; use a dedicated simulator, not the one the user is working in.
