---
trigger: glob
globs: Makefile, scripts/*.mjs, scripts/*.sh, scripts/lib/**, .githooks/**, packages/contracts/src/cli.ts
paths:
  - "Makefile"
  - "scripts/*.mjs"
  - "scripts/*.sh"
  - "scripts/lib/**"
  - ".githooks/**"
  - "packages/contracts/src/cli.ts"
description: >-
  Design principles and Do's & Don'ts for Makefile command ergonomics, shared
  script substrates, Plan A + Plan B codegen/gates, and Git hook lifecycles.
---

# Command Surface, Script Substrate & Gate Design Principles

> **In-Scope**: Designing and maintaining `Makefile`, `scripts/*`, `scripts/lib/*`, `.githooks/*`, and codegen CLI entrypoints.
> **Out-of-Scope**: Multi-agent worktree orchestration and referee locks belong to [orchestration.md](orchestration.md). Enforced by [lint-scripts.mjs](../../scripts/lint-scripts.mjs) and [check-workspace-deps.test.mjs](../../scripts/check-workspace-deps.test.mjs).

## 1. Core Infrastructure Design Principles
- **Plan A (Active Ergonomics) + Plan B (Deterministic Gate) Symmetry**: Never rely solely on a commit/CI failure (Plan B) when active automation (Plan A) can keep artifacts synchronized during development (e.g., pairing opt-in `--watch-path` codegen with `--check` drift gates).
- **Idempotent File Emission**: Any generator or sync script must compare output bytes before writing and skip unchanged files to preserve `mtime` and avoid triggering downstream Xcode plugins, bundlers, or watchers.
- **Shared Execution Substrate**: Centralize timed step execution, Git dirty/staged discovery, log denoising, and toolchain CLI flag construction in shared library modules ([toolchain-exec.mjs](../../scripts/lib/toolchain-exec.mjs)) so cache and compiler flags never drift across fast-check, worktree, and full gates.
- **Git Hook Lifecycle Fidelity**: Match gates to real Git hook semantics (`man githooks`) and the repository's actual branching/remote topology — remember local `git merge` invokes neither `pre-commit` nor `pre-push`.

## 2. Do's & Don'ts

| Do | Don't |
| --- | --- |
| Keep `Makefile` curated to a compact screen of high-frequency stack, fast-check, gate, coverage, and clean workflows. | Never bloat `Makefile` with per-package passthrough targets (`lint-<pkg>`) or multi-flag CRUD wrappers that belong in a unified CLI script. |
| Keep every new or modified script under Biome static & cognitive-complexity gates (`pnpm run lint:scripts`, complexity `<= 10`). | Never copy-paste `spawnSync` wrappers or `xcodebuild`/`turbo` flag arrays across scripts, and never expand legacy lint exclusion lists. |
| Update downstream command references in inventory checks, skills, and docs atomically when renaming `Makefile` or root scripts. | Never design gates that mutate tracked files silently during `--check` mode or contend on shared stateful directories concurrently. |

## 3. Mandatory Verification
- Run `pnpm run lint:scripts`, `node --test scripts/check-workspace-deps.test.mjs`, and (when touching hooks/harness paths) `node scripts/verify-harness-inventory.mjs --skip-review-dates`.
