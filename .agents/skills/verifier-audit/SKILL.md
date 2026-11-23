---
name: verifier-audit
description: >-
  Standard independent mainline black-box integration acceptance and audit
  workflow for the Swarm verifier role before issuing [verified] or
  [changes-requested].
---

# Independent Verifier Mainline Acceptance Runbook

1. **Read-Only Discipline & Pre-Checks**:
   * Read `AGENTS.md`, `.agents/mistakes/MISTAKE_LEDGER.md`, `.agents/todos/MASTER_TODO.md`, and `.agents/specs/workbench_v3_contracts.md`.
   * Never edit business source files (`contracts/`, `ios/`, `backend-bff/`, `backend-orchestrator/`, `tools/workbench/web/`). You may only write acceptance runners/fixtures under `eval/`, `.agents/todos/worker_verifier_TODO.md`, and `.agents/mistakes/mistakes_verifier.md`.
2. **Audit Worker Sub-TODO & Write Scope**:
   * Verify the author's `.agents/todos/worker_<role>_TODO.md` has every sub-task checked off `[x]` with concrete file + test evidence, and no unauthorized paths were modified.
   * Run `make lint-redlines` to ensure zero architecture or content redline violations.
3. **Mainline Black-Box Integration Acceptance (NEVER Just Re-Run Author Unit Tests)**:
   * Author unit tests may rely on mocks; re-running them alone is insufficient.
   * Write and execute **independent black-box integration acceptance scripts under `eval/`** from the mainline client perspective against real spawned server processes (using ephemeral ports or Coordinator-managed test instances with isolated temp runtime directories):
     - Real HTTP / SSE wire requests & HMAC / Bearer verification;
     - Process kill + restart persistence recovery (accounts, hashed passwords, vendor configs, billing, prompt versions, `PUBLIC` audio cache);
     - Production-homologous `PUBLIC` cache hit (`cache_hit: true`, zero extra TTS billing) vs cross-account `PRIVATE` slice `403` isolation;
     - Batch comment directing `text_sha256` zero-tampering & prompt evolution version generation;
     - Multi-user concurrent task execution (singleflight cache coalescing, atomic quota deduction without negative oversell, zero HTTP 5xx).
4. **Mistake Tracking & Evidence-Based Verdict**:
   * Track your acceptance items in `.agents/todos/worker_verifier_TODO.md`.
   * If any mainline integration check fails or any requirement is missing: log/report `pattern_id` and post `@<author> @coordinator [changes-requested] <master_todo_id> | failing eval script & reproduction payload/response`.
   * Only when all mainline integration acceptance scripts and `lint-redlines` exit `0`: post `@coordinator [verified] <master_todo_ids> | eval runner path & observed metrics`.
