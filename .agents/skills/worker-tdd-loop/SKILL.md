---
name: worker-tdd-loop
description: >-
  Standard Test-Driven Development, worker_<role>_TODO.md tracking, mistake-ledger
  check, and self-verification loop for Swarm feature workers before posting
  [ready-for-review] to the board.
---

# Worker TDD, Sub-TODO & Pre-Review Runbook

1. **Startup Pre-Checks & Role Lock**:
   * If running in an isolated workspace, write your role name (e.g., `backend-ai`, `backend-bff`, `workbench-web`) to `.swarm_role`.
   * Read `AGENTS.md`, `.agents/mistakes/MISTAKE_LEDGER.md` (to avoid known pitfalls), `.agents/specs/task_manifest.json`, and the shared contract spec `.agents/specs/workbench_v3_contracts.md`.
2. **Initialize Sub-TODO File (`.agents/todos/worker_<role>_TODO.md`)**:
   * Before editing production files, create `.agents/todos/worker_<role>_TODO.md`.
   * Keep a concise environment/progress snapshot header at the top, followed by granular `- [ ]` sub-tasks mapped explicitly to your assigned `MASTER_TODO.md` IDs.
   * Never edit `.agents/todos/MASTER_TODO.md` (Coordinator-only).
3. **Port & Process Discipline**:
   * During unit/integration self-tests, use in-memory test clients (`TestClient`, `app.request()`) or ephemeral OS ports (`127.0.0.1:0`) closed in `finally`.
   * **NEVER** bind or leave daemons running on standard ports (`8787`, `8788`, `5179`).
4. **TDD & Clean Implementation**:
   * Write deterministic tests covering normal, boundary, persistence, and error cases.
   * Respect complexity limits (BFF `<= 12`, Web `<= 15`), physical unit suffixes (`Ms`/`_ms`, `Sec`/`_sec`, `Bytes`/`_bytes`, `Lufs`/`_lufs`, `Dbtp`/`_dbtp`), zero banned platform vanity terms, zero inline lint suppressions, and zero `user_id` inside `backend-orchestrator/src/`.
   * **[Promoted Rule — `BIOME_COGNITIVE_COMPLEXITY`]**: Biome counts every `??` (nullish coalescing) and `?.` (optional chaining) branch toward cognitive complexity; extract field-default normalizers and sub-route handlers into small top-level pure functions (`<= 10` complexity) and never use `!` non-null assertions or `any`.
   * **iOS Swift Testing Standard**: All new or modified iOS unit tests (`SharedKitTests`, `IngestKitTests`, `AudioEngineTests`, `FeaturesTests`) MUST use modern Swift Testing (`import Testing`, `struct` suites, `@Test`, `#expect`, `try #require`, `#expect(throws:)`, `@Test(arguments:)`) per `ios/AGENTS.md` Section 4; `XCTest` is restricted to `PostCommentsReaderUITests` (`XCUIApplication`) and `measure` benchmarks.
5. **Evidence-Gated Sub-TODO Checkoff**:
   * As you complete and verify each sub-task, check it off `- [x]` **with inline evidence** (`file path` + `passing test name / exit code`). Never check off an unverified item.
6. **Mistake Logging**:
   * Whenever you hit a non-trivial bug, gate failure, or `[changes-requested]` rework, append an entry (`pattern_id`, root cause, fix) to `.agents/mistakes/mistakes_<role>.md` and mention `[mistake-logged: <pattern_id>]` on the board.
7. **Deterministic Gate & Handoff**:
   * Run your role's `verify_command` from `.agents/specs/task_manifest.json` until exit code is `0`.
   * Verify `git status --short` shows zero edits outside your `allowed_write_paths`.
   * Post `@verifier @coordinator [ready-for-review] <master_todo_ids> | sub-todo: .agents/todos/worker_<role>_TODO.md | gate exit=0 summary`.
