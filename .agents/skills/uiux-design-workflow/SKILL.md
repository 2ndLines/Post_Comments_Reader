---
name: uiux-design-workflow
description: >-
  Project-agnostic UI/UX critical-path orchestration for Mobile Apps and Web
  Apps. Enforces single-target execution, serial multi-platform delivery under
  shared brand tokens, stage and master closed loops, lazy-loaded specialist
  skill dispatch, and real-viewport visual sign-off. Use when planning,
  designing, prototyping, building, redesigning, or auditing multi-step UI
  features, layouts, design systems, or microcopy; skip for single-property tweaks.
---

# UI/UX Critical-Path Orchestration Workflow

## Scope & Workflow Redlines

- **In-Scope**: Orchestrates end-to-end UI/UX design and presentation-layer implementation for a single frontend target (Mobile App or Web App), governing stage sequencing, closed-loop gates, specialist skill dispatch, missing-skill discovery, and rendered visual verification.
- **Out-of-Scope**: Repository-specific business rules, write-path allowlists, data contracts, and verification commands belong to the project's root rule files (such as `AGENTS.md` or `CLAUDE.md`). Low-level CSS/Swift syntax, spring math, and framework APIs belong to the dispatched specialist skills. Backend services and database schemas are excluded.

### Operating Redlines

- **Project Rules First**: Read the repository's root rule files before starting. Project-level prohibitions, directory permissions, and gate commands always override generic defaults.
- **Single-Target Execution & Serial Multi-Platform Delivery**: Execute the workflow for **one target platform at a time** (either Mobile App or Web App) so platform interaction idioms never bleed across targets. When a user prompt spans multiple platforms, first establish or read the **shared brand baseline** (brand palette, semantic status colors, typographic voice, icon stroke style, and copy tone), then run the full closed loop for one platform to completion before starting the next.
- **Exploration Isolation**: Build multi-variant explorations on an isolated temporary page or route. Never overwrite production files until a direction is chosen, and delete temporary exploration surfaces once promoted.
- **Execution Mode Safety**: In unattended background or subagent runs, never invoke interactive skills that pause for live human input, and never write to `.agents/skills/` if write permissions disallow it.
- **Context & Skill Restraint**: Load at most one primary build skill and one verification skill per stage, and never combine mutually exclusive style skills, preventing rule conflicts and context bloat.
- **Real-Viewport Sign-off**: Code compilation and unit tests cannot catch text clipping, z-index collisions, or dark-mode contrast collapse. Never declare UI work done without inspecting rendered light and dark screenshots.
- **Skill Installation Disclosure**: Any external skill installed during execution must be explicitly recorded in the final work report.

---

## Lazy-Loaded References (Read Only What Applies)

To protect context space, load reference files strictly on demand:

1. **Platform Skill Dispatch** (read **only the one** matching the active target platform):
   - Mobile App target (iOS native, mobile web prototype, React Native/Expo): read [references/mobile-dispatch.md](references/mobile-dispatch.md).
   - Web App target (dashboards, workbenches, desktop/responsive web, standalone sites): read [references/web-dispatch.md](references/web-dispatch.md).
2. **Missing Specialist Skill Discovery** (read **only when** encountering a specialized domain task not covered by any currently installed skill in `<skills>`):
   - Read [references/skill-discovery.md](references/skill-discovery.md) before running `find-skills` or installing packages. Skip completely for standard layout and styling tasks.

---

## Single-Target UI/UX Critical Path & Stage Sub-Loops

Follow the design dependency order below—structure and interaction skeleton precede visual skin, and visual skin precedes motion polish. Each stage runs an internal sub-loop (**Input → Specialist Execution → Exit Gate Self-Check → Fix In-Stage Before Advancing**).

*Tailoring*: For minor localized adjustments, jump directly to **Full-State UI & Microcopy** → **Stress Test & Real-Viewport Sign-off**. When layout direction is unambiguous, skip **High-Ambiguity Prototyping**.

### 1. Context, Primary Action & Subtractive Scope
- **Action**: Identify the physical usage context (e.g., one-handed on-the-go vs. focused desktop review), define the **single primary action** per screen, and perform a **subtractive pass**—cutting or demoting internal system statuses, redundant badges, and duplicate entry points that do not aid the user's immediate decision.
- **Exit Gate**: Every screen has one clear focal point; non-essential metadata is removed or tucked into secondary surfaces.

### 2. Information Architecture, Interaction Model & State Graph
- **Action**: Define navigation entry/exit paths, choose the structural interaction model (inline update, bottom sheet, push navigation, or direct gesture) *before* styling, and enumerate the complete state graph (default, loading, empty, permission-gated, error).
- **Exit Gate**: Zero dead-end screens, unambiguous wayfinding, and every state accounted for before writing UI components.

### 3. High-Ambiguity Prototyping *(Optional — run when layout or state logic is contested)*
- **Action**: Diverge on genuinely distinct structural axes or validate complex state transitions in an isolated surface.
- **Exit Gate**: A single validated direction is selected (and temporary exploration files are cleaned up after promotion).

### 4. Brand Token Alignment & Visual Hierarchy
- **Action**: Inherit the shared cross-platform brand baseline or establish semantic light/dark color tokens, optical type scale, spacing rhythm, and corner radii. Express hierarchy through weight, contrast, and whitespace rather than competing accent colors.
- **Exit Gate**: Semantic tokens cover both light and dark modes with legible contrast and zero ad-hoc hardcoded hex clutter.

### 5. Full-State UI & Plain Microcopy Implementation
- **Action**: Build all states from Stage 2 against Stage 4 tokens using realistic domain copy. Run a de-slopping pass (`unslop` if installed) to strip decorative AI clichés, emoji icons, and vague filler prose.
- **Exit Gate**: All states compile cleanly, copy states concrete actions and conditions, and visual hierarchy reads at a glance.

### 6. Tactile Feedback, Motion Restraint & Accessibility
- **Action**: Add immediate pointer-down feedback and interruptible transitions where spatial continuity helps comprehension; strip animations from high-frequency or keyboard-driven surfaces; honor `prefers-reduced-motion`, `prefers-reduced-transparency`, and `prefers-contrast`.
- **Exit Gate**: Compositor-friendly motion, minimum touch/click targets respected, visible keyboard focus rings, and graceful reduced-motion fallbacks.

### 7. Stress Testing & Real-Viewport Sign-off
- **Action**: Inject worst-case data (long unbroken strings, empty lists, extremes, narrow viewports), run project lint/typecheck/test/redline commands, and capture rendered light/dark screenshots via the bundled script for visual inspection:
  ```bash
  node <this-skill-dir>/scripts/capture_screenshots.mjs \
    --url "<file_or_http_url>" \
    --out-dir "<scratch_output_dir>" \
    --presets "<default,dark_and_key_state_presets>" \
    --prefix "<run_prefix>" \
    --size "<width,height>"
  ```
- **Exit Gate**: All project checks exit `0`, and every captured screenshot is inspected via file reader confirming zero clipping, overlap, or contrast failure. (If headless Chrome is unavailable in the environment, report the blocker honestly rather than claiming visual verification passed.)

---

## Master Closed Loop & Defect Rollback

Verify end-to-end closure against the starting baseline before handoff:

1. **Multi-Axis Sign-off**: Confirm complete Stage 2 state coverage, Stage 4 brand token consistency, passing project gates, verified light/dark screenshots, and (if any skill was installed) the disclosure table from `references/skill-discovery.md`.
2. **Root-Cause Rollback**: When verification fails, route back to the originating stage rather than patching symptoms:
   - Missing state or broken user flow → roll back to **Stage 2**;
   - Fragmented colors/type or cross-platform brand drift → roll back to **Stage 4**;
   - Crowded layout, overflow, or AI template tells → roll back to **Stage 1 (subtractive pass)** or **Stage 5**;
   - Janky, sluggish, or gratuitous motion → roll back to **Stage 6**.
3. **Knowledge Capture & Next-Target Handoff**: Sync validated decisions into design documentation (using `learn-taste` when persisting user corrections). If additional platforms remain in a multi-platform request, start the next platform's Stage 1 anchored to the same brand baseline.
