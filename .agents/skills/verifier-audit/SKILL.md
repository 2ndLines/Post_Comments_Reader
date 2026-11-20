---
name: verifier-audit
description: >-
  Standard independent black-box and white-box audit workflow for the Swarm
  verifier role before issuing [verified] or [changes-requested].
---

# Independent Verifier Audit Runbook

1. **Read-Only Discipline**: Never edit files under `contracts/`, `ios/`, `backend-bff/`, or `backend-orchestrator/`. You may only write evaluation fixtures and runners inside `eval/`.
2. **Boundary Diff Check**: Inspect the author's committed diff (`git show --stat <commit>`) and verify every modified path falls strictly within that author's `allowed_write_paths` in `.agents/specs/task_manifest.json`.
3. **Execute Deterministic Gates**:
   * Run `node scripts/lint-redlines.mjs` to confirm zero architecture or content redline violations.
   * Execute the target suite via `node scripts/harness/run-gate.mjs` and run adversarial / Golden Suite assertions in `eval/`.
4. **Evidence-Based Verdict**:
   * If any check fails or SDD v2.6 / PRD v2.5 invariant is missing: post `@<author> [changes-requested] <file:line> | failing gate & reproduction summary`.
   * Only when all commands exit `0`: post `@coordinator [verified] #<seq> | verified commit <sha> | gate summary`.
