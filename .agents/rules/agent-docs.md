---
trigger: glob
globs: AGENTS.md, **/AGENTS.md, **/CLAUDE.md, .agents/rules/**, .claude/rules/**, .specify/memory/**, docs/governance/**
paths:
  - "AGENTS.md"
  - "**/AGENTS.md"
  - "**/CLAUDE.md"
  - ".agents/rules/**"
  - ".claude/rules/**"
  - ".specify/memory/**"
  - "docs/governance/**"
description: >-
  Principles, official-doc grounding, coupling-graph modularity, wiring rules,
  and Do's & Don'ts for designing and maintaining high-efficiency agent rules
  and engineering governance documents.
---

# Designing & Maintaining Agent Rules and Governance Documents

> **In-Scope**: Architectural placement, coupling-based modularization, authoring quality, and machine wiring for `AGENTS.md`, `CLAUDE.md`, `.agents/rules/*.md`, `.specify/memory/constitution.md`, and `docs/governance/*.md`.
> **Out-of-Scope**: Harness asset schema and lifecycle rules belong to [META.md](../../.claude/rules/harness/META.md). Structural link and registration invariants are enforced by `make docs-lint` and `scripts/check-harness-rules.test.mjs`.

## 1. Coupling-Graph Modularity & Layer Placement
- **Map Chain Reactions Before Splitting**: Group domains into a rule or governance document based on real dependency and chain-reaction edges (files whose edits invalidate, break, or require lockstep updates in one another). Link weakly coupled neighbors via a brief pointer line.
- **Assign to the Narrowest Active Layer**:
  - **Root `AGENTS.md`**: Global source-of-truth priority, hard redlines, universal naming/quality floors, core verification commands, and on-demand loading pointers only.
  - **Module `AGENTS.md`**: Directory-specific verification commands, ownership boundaries, and non-obvious local pitfalls. Place a sibling `CLAUDE.md` containing only `@AGENTS.md`, register the module in root `AGENTS.md` §5, and exclude any `ios/` agent docs from `ios/project.yml` `sources.excludes`.
  - **Path-Scoped `.agents/rules/*.md`**: Cross-directory chain-reaction clusters triggered via matching `trigger: glob` / `globs` and `paths` frontmatter, paired with a relative symlink in `.claude/rules/` and registered in `.agents/harness/inventory.json`.
  - **`docs/governance/*.md`**: Cross-stack registries and resource ledgers with explicit `In-Scope` and `Out-of-Scope` headers.

## 2. Grounding in Official Docs & Sink-First Discipline
- **Verify Against Installed Schemas & Official Docs**: Before documenting tool capabilities, flags, or workflows, verify them against local package schemas/docs and version-pinned official documentation (`Context7` / platform docs).
- **Sink Checkable Invariants First ([META R3](../../.claude/rules/harness/META.md))**: Encode enforceable constraints in schemas, types, linters, or automated tests first. Prose documents must state which script enforces the invariant instead of repeating raw rules.
- **High-Signal Prose Only**: Restrict prose to boundaries, trade-offs, chain-reaction hazards, positive idioms ("use X primitive for Y"), anti-patterns, and runnable verification commands.

## 3. Authoring Do's & Don'ts

| Do | Don't |
| --- | --- |
| Explicitly separate `Current` (verified live behavior) from `Target` (planned design) and state which mode governs active work. | Never document uninstalled CLIs, unbuilt scripts, or planned directories as if they already exist (causes agent retry loops). |
| Keep every rule module compact and scoped to a cohesive chain-reaction cluster with explicit `In-Scope` / `Out-of-Scope` headers. | Never build monolithic catch-all governance documents mixing cloud infrastructure, local lint configs, and business workflows. |
| Reference code symbols, config files, and relative Markdown links as the canonical source of truth. | Never copy-paste mutable version numbers, threshold literals, item counts, or raw config blocks that silently drift from code. |
| Reconcile conflicts immediately using root `AGENTS.md` §1 priority when editing overlapping docs. | Never leave contradictory instructions across ADRs, governance docs, and module `AGENTS.md` files. |

## 4. Mandatory Verification
- Run `make docs-lint`, `node --test scripts/check-harness-rules.test.mjs`, and `node scripts/verify-harness-inventory.mjs --skip-review-dates`.
