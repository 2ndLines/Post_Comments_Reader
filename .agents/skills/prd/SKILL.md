---
name: prd
description: >-
  Author, extend, and audit production-grade Product Requirements Documents (PRDs)
  and feature requirement specs for software and AI-powered systems. Use whenever
  the user asks to draft a PRD or product spec, add features or scenarios to
  docs/prd/*.md, review or stress-test requirements for business closure, boundary
  leaks, exception handling, or measurable acceptance gates—even if they do not
  explicitly say "PRD". Do not use for architecture design docs (SDDs), database/API
  code schemas, or implementation plans.
---

# Product Requirements Document (PRD) Authoring & Audit

A PRD defines **who** acts, **under what preconditions**, **what observable outcome** occurs, **how failures degrade**, and **what falsifiable metric proves completion**. Keep technical implementation details, database schemas, route paths, and sprint code-gap trackers out of the PRD—those belong in architecture specs and module inventories.

**Language rule:** Although these instructions are in English, always write or edit the target PRD and user-facing audit reports in the language of the target document or the user's prompt.

---

## Mode Selection

Choose the workflow matching the user's intent:

- **Mode A — Audit / Review** (user asks to review, critique, check, or stress-test an existing PRD): Run the audit checklist and `scripts/audit-prd.mjs` **without** modifying the PRD. Present structured findings and wait for explicit approval before editing.
- **Mode B — Author / Extend** (user asks to write a new PRD, add features, or apply approved audit fixes): Resolve business forks first, draft or update the PRD, then run `scripts/audit-prd.mjs` until all structural, symbol, and measurability checks pass.

---

## Mode A: Auditing an Existing PRD

1. **Run deterministic lint first** to surface mechanical defects immediately:
   ```bash
   node .agents/skills/prd/scripts/audit-prd.mjs <path-to-prd.md>
   ```
2. **Gather cross-document facts** by reading referenced parent PRDs, contracts, or architecture indexes yourself—never ask the user for facts already in the repository.
3. **Evaluate every section** against the four core standards below (Boundary Discipline, Requirement Rigor, Business Closure, and Symbol & Default Hygiene).
4. **Report concisely** before any file write:
   - Group findings by severity (*Must-Fix Blockers / Logical Contradictions*, *Efficiency & Fairness Improvements*, *Spec & Symbol Hygiene*).
   - For each finding, state: **Location** → **Concrete Defect** → **Real-World Consequence** → **Recommended Fix**.
   - Auto-decide technical/formatting fixes; surface only genuine **business trade-offs or default thresholds** (with recommended defaults) for user sign-off.
   - **Completion criterion:** Every `Must` module, cross-environment boundary, exception path, data retention rule, and `$symbol$` reference has been verified, and zero unapproved writes were made.

---

## Mode B: Authoring or Updating a PRD

1. **Clarify only business forks (Decision Layering)**:
   - Surface product scope, regional rollout order, user-visible policy, pricing/quota trade-offs, and SLA targets as plain-language options with concrete pros/cons.
   - Settle engineering decoupling, protocol mechanics, and mathematical formulations yourself or defer them to the architecture spec.
2. **Structure the PRD** using the canonical sections below (adapt sub-sections to the domain, keeping sections 1, 5, 7, 8, and 9 mandatory):
   1. **Scope, Version History & Symbol Tables**
      - *In-Scope & Out-of-Scope*: State owned responsibilities, excluded adjacent domains (with pointers to their owner specs), and hard product redlines.
      - *Owned Parameters Table*: Symbol, meaning, unit & bounds, initial/default value (for uncalibrated or tunable parameters owned by this domain).
      - *External Reference Symbols Table*: Symbol, meaning, unit, and authoritative owner document. Reference upstream targets (e.g., latency SLOs, loudness targets, legal deadlines, memory caps) strictly via symbols—copying upstream literal numbers causes silent cross-document drift when the owner tunes them.
   2. **Positioning, Principles & Measurable Goals**
   3. **Actors, Roles & Privilege Guardrails** (include solo-operator live re-authentication rules and hard ceilings on AI/automation service identities, such as non-approver caps and lower per-run spend limits)
   4. **End-to-End Scenarios** (traceable to module IDs)
   5. **Functional Requirements** (unique IDs `<DOMAIN>-<MODULE>-<NN>`, priority `Must` vs. `Should`)
   6. **Non-Functional Requirements** (latency/duration bounds, minimum concurrency guarantees, reproducibility, schedule-aligned availability & recovery time objective, supported clients/locales)
   7. **Security, Isolation, Cost Controls & Data Lifecycle Table**
   8. **Pre-Launch Acceptance Gates**
   9. **Open Questions with Executable Defaults**
3. **Verify before finishing**:
   Run `node .agents/skills/prd/scripts/audit-prd.mjs <path-to-prd.md>` and fix every reported issue in one batch.
   - **Completion criterion:** `audit-prd.mjs` exits `0`, 100% of `Must` modules and security clauses map to falsifiable acceptance gates in Section 8, and zero source file paths or code identifiers leak into prose.

---

## Core Quality Standards

### 1. Boundary & Single-Responsibility Discipline
- **Domain purity:** Describe domain concepts (*canonical post payload*, *author identifier*, *enabled regions in versioned config*) rather than source paths (`packages/...`, `apps/...`) or code structs. Track transient implementation gaps in engineering inventories, not inside the PRD.
- **Cross-environment consistency:** Check that operational flows respect network and trust boundaries (e.g., a staging-only tool isolated from production cannot query live production admin state; read versioned config or signed attestations instead).

### 2. Requirement Rigor (Paired Flows, Measurability & AI Guardrails)
- **Pair every happy path with its failure & recovery path:** Specify behavior on malformed/oversized input, upstream timeout or error, quota/budget exhaustion mid-run, signature verification failure, key rotation overlap, duplicate submission (idempotent overwrite vs. reject), and human review missed deadlines or persistent tie-breaking.
- **Replace vague adjectives with falsifiable bounds:** Convert words like *fast, lightweight, small sample, safety margin, prominent warning, business hours, several* into parameterized symbols with units, explicit required UI fields, or exact zero-tolerance counts (`= 0`, `= 100%`). Use relative phrasing (*the following modules*, *the stages below*) for mutable list counts so adding a module never invalidates prose counts.
- **Fence non-deterministic AI & speech capabilities** with four deterministic guardrails:
  1. *Semantic & permission boundary*: What the model may emit (e.g., ordering, enum tags) vs. what it must never rewrite.
  2. *Verification & fault attribution*: Deterministic fallback on validation failure, plus clear separation between **system-under-test failure** (`Failed`) and **evaluator/ASR/judge infrastructure failure** (`Incomplete` after retry)—so vendor flakiness is never misdiagnosed as product corruption.
  3. *Anti-self-grading evaluation*: Prefer heterogeneous judge models (different family/vendor from the generator), pin judge prompt versions, and aggregate $K$ repeats by worst-case outcome.
  4. *Split cost ledgers & tiered circuit breakers*: Enforce per-run, agent-run, per-suite, and daily spend caps. Strictly separate **Single-Pass Production Cost** (used for unit economics and pricing calibration) from **Evaluation Overhead Cost** (ASR back-checks, judge LLM calls, extra $K-1$ repeat runs) so test instrumentation never inflates production cost estimates.

### 3. Six-Stage Business Closure Matrix
Verify every core feature closes all stages below; any missing stage is a broken loop:

| Stage | Closure Question |
| :--- | :--- |
| **Trigger** | Which role initiates it, under what preconditions, and how are unauthorized or invalid triggers rejected upfront? |
| **Processing & Degradation** | How does state transition normally, and how does the system atomically roll back, fail over, or shed load when dependencies fail? (e.g., atomic swap only after a full batch succeeds.) |
| **User-Visible Outcome** | What exact state, error reason, and next action does the actor see, while respecting privacy and anti-vanity-metric redlines? |
| **Operational Control** | Who is alerted on breach or SLA expiry (including local fallback banners if the alert channel itself fails), and how do operators inspect, stop bleeding, compensate, and record append-only scrubbed audits? |
| **Automated Verification** | Which pre-launch gate verifies it, do scenario fixtures cover 100% of rule branches alongside **must-fail canaries**, and are unready upstream dependencies marked `Incomplete` rather than silently skipped? |
| **Data Lifecycle** | For **every** artifact produced (records, intermediate files, report-referenced evidence, imports, audits, recordings, local secrets), what is its retention symbol, how is evidence kept alive as long as the report citing it, and how is it physically purged at expiry or account erasure? |

### 4. Symbol Closure & Executable Defaults
- **Bidirectional symbol closure:** Every custom symbol in the body must appear in Section 1's symbol tables, and every symbol defined in Section 1.3 must be referenced in the body (no orphan definitions).
- **Executable defaults in Open Questions:** Every row in the Open Questions table (`ID | Question | Impact | Default Before Resolution`) must state a concrete, runnable numeric or policy default—never leave the default column as `TBD` or *"to be decided by X"*. Teams build and test against the default; resolution updates config and the table without restructuring requirements.
