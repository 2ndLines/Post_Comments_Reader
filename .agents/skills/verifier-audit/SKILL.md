---
name: verifier-audit
description: >-
  Risk-tiered independent acceptance and adversarial boundary audit workflow
  for reviewers and Swarm verifiers before issuing [verified]/[APPROVED] or [changes-requested].
---

# Independent Verifier & Adversarial Reviewer Runbook

1. **Deliverable Assertion, Read-Only Discipline & Batch Inspection**:
   * Before reviewing any subagent worktree or branch, run `node scripts/verify-worktree-deliverable.mjs` (`--worktree <dir>` and/or `--branch <ref> --allow-paths <prefixes>`) to deterministically block zero-write hallucinations (`WORKTREE_EMPTY_DELIVERABLE`) and out-of-scope edits (`WORKTREE_SCOPE_VIOLATION`).
   * Never modify business source files (`packages/`, `apps/`, `ios/`, `contracts/`, `config/`). In `/swarm` mode, write acceptance scripts only under `eval/` or `evals/` and log findings in `.agents/todos/worker_verifier_TODO.md`.
   * Batch-read all changed files and relevant `AGENTS.md` / plan requirements in a single parallel turn.

2. **Incremental Gate & Adversarial Probe Verification**:
   * Run `node scripts/verify-test-guardrails.mjs` first; any FAIL is a blocking defect.
   * Run the **incremental gate** for the touched suite(s) (`node scripts/harness/run-gate.mjs --suite <suite>` and `node scripts/harness/run-gate.mjs --suite redlines`) rather than re-running unrelated legacy stacks.
   * For high-risk modules (quota billing, auth/Passkey reauth, KMS/DEK erasure, SSE window CAS, security sanitizers), execute targeted adversarial probes testing:
     - `NaN` / `Infinity` / negative / unsafe-integer inputs and `BigInt` serialization;
     - Expired or replayed tokens/nonces using virtual clock injection;
     - Cross-account `PRIVATE` cache access (`403`), cross-region token mismatch (`403`), and `SAME_LANG_VERBATIM` text immutability;
     - Value-level secret scrubbing and production Fail-Closed startup checks.

3. **Evidence Standard (`STATIC_REVIEW_WITHOUT_EVIDENCE`)**:
   * Label every finding as **measured** (test run, coverage report, reproduced failure) or **inferred** (grep, file names, reading). Coverage-type claims ("X is untested") require `make coverage-server` / `make coverage-ios` or a reproduced run; reading alone yields "inferred".
   * A green test only counts as evidence for a guard if removing the guard makes it fail; ask for or perform that mutation on high-risk changes.
   * Treat source-text assertions (`readFileSync` + `toContain`/`toMatch`) as weak evidence; they must state intent and must not pin an implementation (one pinned the exact racy `ON CONFLICT` form).

4. **Single-Round Exhaustive Verdict**:
   * Consolidate **all** blocking defects with exact `file:line` references and concrete reproduction inputs in a single `[CHANGES_REQUESTED]` response so the implementer can resolve everything in one pass.
   * Issue `[APPROVED]` / `[verified]` immediately once requirements, redlines, and adversarial checks exit `0`.
