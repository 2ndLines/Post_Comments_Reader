---
name: worker-tdd-loop
description: >-
  Standard Test-Driven Development and self-verification loop for Swarm feature
  workers before posting [ready-for-review] to the board.
---

# Worker TDD & Pre-Review Checklist

1. **Lock Role Marker**: On startup in an isolated `share` workspace, write your assigned role name (e.g., `ios-ingest`, `ios-audio`, `backend-bff`, `backend-ai`) to `.swarm_role` in your workspace root so the local Harness `PreToolUse` guard enforces your exact write scope.
2. **Read Authoritative Contracts**: Read your module's `AGENTS.md` and every contract listed under `readonly_inputs` in `.agents/specs/task_manifest.json`.
3. **Write Failing Tests First**: Implement deterministic unit, boundary, and fault-injection tests covering all SDD invariants for your module before implementing production logic.
4. **Implement Clean Production Logic**: Respect file/function complexity limits, mandatory physical unit suffixes (`Ms`, `Sec`, `Bytes`, `Lufs`), and zero global mutable singletons.
5. **Run Deterministic Gate**:
   * Execute your role's `verify_command` from `.agents/specs/task_manifest.json`.
   * Run `git status --short` and `git diff --name-only` to confirm zero files outside `allowed_write_paths` were touched.
6. **Commit & Handoff**: Commit cleanly in your workspace (never pass `--no-verify`), then post `@verifier [ready-for-review] <wbs_id> | branch/commit | concise test output summary`.
