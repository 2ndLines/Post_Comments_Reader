---
trigger: glob
globs: turbo.json, **/turbo.json, biome.json, **/biome.json, packages/tooling/**, **/tsconfig*.json, vitest.config.ts, **/vitest.config.ts, apps/**/vite.config.ts
paths:
  - "turbo.json"
  - "**/turbo.json"
  - "biome.json"
  - "**/biome.json"
  - "packages/tooling/**"
  - "**/tsconfig*.json"
  - "vitest.config.ts"
  - "**/vitest.config.ts"
  - "apps/**/vite.config.ts"
description: >-
  Design principles, schema-first lookup, and Do's & Don'ts for Turborepo task
  graphs, TypeScript incremental configs, Biome v2, Vite bundling, and Vitest.
---

# Build Graph, TypeScript, Linter & Bundler Configuration Principles

> **In-Scope**: Designing and maintaining `turbo.json` (root and package), `biome.json`, `packages/tooling/*`, `tsconfig*.json`, `vitest.config.ts`, and `vite.config.ts`.
> **Out-of-Scope**: Dependency versions belong to [runtime-deps-and-ci.md](runtime-deps-and-ci.md); test authoring belongs to [testing-discipline.md](testing-discipline.md). Enforced by [check-workspace-deps.test.mjs](../../scripts/check-workspace-deps.test.mjs).

## 1. Schema-First & Official-Primitive Discovery
- **Bind Local `$schema` & Read Bundled Docs**: Point every config at its installed schema (e.g., `./node_modules/turbo/schema.json`, `@biomejs/biome/configuration_schema.json`). Read `node_modules/turbo/docs/README.md` or query `Context7` for the exact installed version before editing task graphs, compiler flags, or CSS/VCS rules.
- **Benchmark Cold vs. Warm Behavior**: Validate config changes empirically using `--dry=json` (task-graph inspection) and `--force` vs. cached runs rather than copying generic boilerplate.

## 2. Core Configuration Principles
- **Layered Incrementalism (Package Cache + Intra-Package Cache)**: Combine Turborepo package-level task caching (`transit` nodes for parallel source-package checks, task-input `--affected` analysis) with isolated intra-package compiler caches (`incremental: true` writing `.tsbuildinfo` under `${configDir}/node_modules/.tmp/`).
- **Tight Cache-Invalidation Boundaries**: Declare cross-directory file reads explicitly via `$TURBO_ROOT$` in package `turbo.json` `inputs`, exclude pure documentation (`README.md`, `AGENTS.md`) from code tasks, disable caching on external-container integration suites, and enforce architectural layering via `boundaries.tags`.
- **Root Inheritance with Scoped Overrides**: Centralize strict compiler, linter, and test defaults in root/`@pcr/tooling`; apply narrow package-level overrides (`"extends": ["//"]` or `"root": false`) only where generated artifacts, byte-exact fixtures, or multi-tsconfig targets require isolation.

## 3. Do's & Don'ts

| Do | Don't |
| --- | --- |
| Leverage native VCS ignore integration (`vcs.useIgnoreFile`) and dialect parsers (e.g., Tailwind CSS directives) in linters. | Never maintain duplicate ignore lists by hand, globally ignore `.css` files, or pass redundant `--config-path` flags in subpackages. |
| Keep internal TS packages as Just-in-Time source exports compatible with native Node type stripping (`erasableSyntaxOnly`, `verbatimModuleSyntax`). | Never introduce cross-package TypeScript Project References (`composite: true`) that add a redundant `.d.ts` build/cache layer. |
| Isolate multi-tsconfig build-info files (`.app`, `.node`, `.test`), split web routes lazily (`React.lazy`), and share root Vitest `projects`. | Never put `pnpm-workspace.yaml` or wildcard `.env*` into `turbo.json` `globalDependencies` (triggers repo-wide cache invalidation). |

## 4. Mandatory Verification
- Run `node --test scripts/check-workspace-deps.test.mjs && pnpm boundaries`.
