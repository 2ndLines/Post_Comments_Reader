---
trigger: glob
globs: .node-version, .npmrc, pnpm-workspace.yaml, package.json, apps/**/package.json, packages/**/package.json, Dockerfile, **/Dockerfile, docker-compose.yml, .github/workflows/**
paths:
  - ".node-version"
  - ".npmrc"
  - "pnpm-workspace.yaml"
  - "package.json"
  - "apps/**/package.json"
  - "packages/**/package.json"
  - "Dockerfile"
  - "**/Dockerfile"
  - "docker-compose.yml"
  - ".github/workflows/**"
description: >-
  Design principles, official-doc verification workflow, and Do's & Don'ts for
  maintaining runtime baselines, workspace dependency catalogs, containers, and CI.
---

# Runtime, Dependency Catalog & CI/Container Design Principles

> **In-Scope**: Designing and maintaining `.node-version`, `.npmrc`, `pnpm-workspace.yaml`, `package.json` manifests, `Dockerfile`, `docker-compose.yml`, and `.github/workflows/*` as a lockstep delivery chain.
> **Out-of-Scope**: Task-graph, compiler, and linter configs belong to [ts-toolchain-design.md](ts-toolchain-design.md); local `Makefile` and gate scripts belong to [scripts-and-gates-design.md](scripts-and-gates-design.md). Enforced by [check-workspace-deps.test.mjs](../../scripts/check-workspace-deps.test.mjs) and guardrail `G7`.

## 1. Official-Docs & Release Verification Workflow
- **Check Migration & Deprecation Notes Before Upgrades**: Before changing Node, package-manager, GitHub Action, or container versions, consult version-pinned official docs (`Context7` / release notes) to remove obsolete runtime flags, adopt native runtime features, and verify lockfile/peer compatibility.
- **Evaluate Library Fit Before Adding Dependencies**: Check architectural decisions ([architecture-decisions.md](architecture-decisions.md)) and existing workspace packages first so each capability maps to a single canonical library.

## 2. Chain-Reaction Design Principles
- **Canonical Version Authority**: Anchor each runtime and tool version in a single canonical source (`.node-version` for Node, root `packageManager` for pnpm, `pnpm-workspace.yaml` `catalog:` for shared packages) and propagate or assert lockstep alignment across `engines`, `@types/*`, `Dockerfile` build/runtime stages, and CI `node-version-file`.
- **Hermetic & Minimal Production Images**: Use workspace graph pruning (`turbo prune --docker`) in multi-stage builds; keep runtime stages free of package managers, build CLIs, and floating `:latest` tags, and ensure proper PID 1 signal forwarding and healthchecks.
- **CI Scope Proportionality**: Match checkout depth to graph analysis needs (blobless full-history checkout for PR `--affected` verification; full verification on trunk pushes and release `workflow_call` reuse).

## 3. Do's & Don'ts

| Do | Don't |
| --- | --- |
| Declare shared dependencies in `pnpm-workspace.yaml` `catalog:`, reference `"catalog:"` in subpackages, and run `pnpm dedupe` after manifest edits. | Never hardcode divergent shared dependency versions in subpackages, leave orphan catalog entries, or split `vitest` peer variants in `pnpm-lock.yaml`. |
| Keep shared UI library framework dependencies (`react`, `antd`, icons) in `peerDependencies`. | Never bundle host UI frameworks in shared library `dependencies` (causes duplicate runtime instances). |
| Update `Dockerfile` tool pins, CI setup steps, and alignment tests atomically when bumping runtime or build-tool versions. | Never duplicate `pnpm` version literals in GitHub Actions `pnpm/action-setup` when root `packageManager` is declared. |

## 4. Mandatory Verification
- Run `node --test scripts/check-workspace-deps.test.mjs` and `node scripts/verify-test-guardrails.mjs`.
