# Domain Recipes for Unattended Task Cards

Use these verified templates when populating `allowed_write_paths`, `locked_contracts`,
and `acceptance_commands` (`CMD` separated by `;;`) for each repository domain.

## 1. Web UI & Shared `@pcr/ui`

- Typical `PATHS`:
  - Shared UI foundation: `packages/ui/src/,packages/ui/tests/,packages/ui/vitest.config.ts` (add `packages/ui/package.json,pnpm-lock.yaml` only when changing dependencies)
  - Admin Web: `apps/admin-web/src/,apps/admin-web/tests/,apps/admin-web/vitest.config.ts`
  - Testbench Web: `apps/testbench/web/src/,apps/testbench/web/tests/,apps/testbench/web/vitest.config.ts`
- Governing `CONTRACTS`:
  - `docs/adr/0014-web-ui-antd.md`, `.agents/rules/typescript-antd6.md`, `.agents/specs/DEFINITION_OF_DONE.md`
- Standard `CMD`:
  - UI package: `pnpm --filter @pcr/ui run lint && pnpm --filter @pcr/ui run typecheck && pnpm --filter @pcr/ui run test;;node --test scripts/check-workspace-deps.test.mjs;;node scripts/lint-redlines.mjs && node scripts/verify-test-guardrails.mjs`
  - Admin Web: `pnpm --filter @pcr/admin-web run lint && pnpm --filter @pcr/admin-web run typecheck && pnpm --filter @pcr/admin-web run test && pnpm --filter @pcr/admin-web run build;;node scripts/lint-redlines.mjs && node scripts/verify-test-guardrails.mjs`
  - Testbench Web: `pnpm --filter @pcr/testbench-web run lint && pnpm --filter @pcr/testbench-web run typecheck && pnpm --filter @pcr/testbench-web run test && pnpm --filter @pcr/testbench-web run build;;node scripts/lint-redlines.mjs && node scripts/verify-test-guardrails.mjs`

## 2. Server & Platform (`apps/server`, `apps/testbench/runner`)

- Typical `PATHS`:
  - Scoped module only (avoid `apps/server/src/` root unless cross-cutting): e.g. `apps/server/src/platform/db/,apps/server/tests/` or `apps/server/src/platform/redis/,apps/server/tests/`
- Governing `CONTRACTS`:
  - `apps/server/AGENTS.md`, `docs/governance/library-governance-registry.md`, `.agents/specs/DEFINITION_OF_DONE.md`
- Standard `CMD`:
  - `pnpm --filter @pcr/server run lint && pnpm --filter @pcr/server run typecheck && pnpm --filter @pcr/server run test;;node scripts/lint-redlines.mjs && node scripts/verify-test-guardrails.mjs`
  - Add `node scripts/verify-api-route-alignment.mjs` when modifying HTTP routes.
  - Add `pnpm contracts:check` when touching `packages/contracts/`.

## 3. iOS Client (`ios/`)

- Typical `PATHS`:
  - Narrow to feature/service target: e.g. `ios/App/AppShell/Services/,ios/Tests/FeaturesTests/` or `ios/SharedKit/Security/,ios/Tests/SharedKitTests/`
- Governing `CONTRACTS`:
  - `ios/AGENTS.md`, `docs/adr/0011-ios-network-swift-openapi-generator.md`, `.agents/specs/DEFINITION_OF_DONE.md`
- Standard `CMD`:
  - `cd ios && swiftlint lint --strict --quiet;;node scripts/harness/run-gate.mjs --suite ios;;node scripts/lint-redlines.mjs && node scripts/verify-test-guardrails.mjs`
- Note: Touching `ios/project.yml`, `ios/SharedKit/Security/`, `ios/App/AudioEngine/`, or `ios/ConvergedAPI/` escalates the card to `CRITICAL` (lands in `review/` for human merge).

## 4. Governance Registry Batch Conversion (`docs/governance/library-governance-registry.md`)

- Group tightly coupled items in the same module (e.g. `S-01` pg Pool error listener + production timeouts) into one focused card; keep unrelated subsystems (`S-01` pg vs `S-02` ioredis vs `S-09` Hono middleware) in separate cards so a blocker in one never stalls the others.
- **Prevent registry merge conflicts**: When creating multiple parallel or independent cards (especially `MEDIUM`/`CRITICAL` cards landing in `review/`), keep `docs/governance/library-governance-registry.md` read-only in `locked_contracts` and omit it from `allowed_write_paths` so concurrent branches do not collide on adjacent table rows (update registry statuses on `main` after branches merge). Only add it to `allowed_write_paths` for a standalone single-card fix when no other active cards touch the registry.
- Remember that `CRITICAL` paths (`apps/server/src/platform/db/`, `apps/server/src/platform/redis/`, `apps/server/src/entry/`) will land in `review/` and require `Mutation-Proof` in commit messages when modifying high-risk guard paths listed in `.agents/harness/risk-map.json`.

## 5. Cross-Stack Contracts (`packages/contracts/`) & Referee Lock Boundary

- **Check whether `pnpm contracts:gen` touches protected `contracts/`**: The top-level `contracts/` directory is referee-protected (`validate-task-card.mjs` and `guard-pre-tool.mjs` reject any task card that puts `contracts/` in `allowed_write_paths`).
  - If the schema or enum change modifies exported JSON Schemas under `contracts/*.schema.json` (e.g., changes touching `common.ts`, `admin.ts`, `streams.ts`, `inbox.ts`, `eval-suite.ts`, or `ClientCanonicalPostSchema`), **do not queue `packages/contracts/` as an unattended card**. Instead, land the contract + `pnpm contracts:gen` change manually on `main` (with host referee unlock `make unlock-referee TTL_MIN=10` → commit → `make lock-referee`), then queue independent downstream `apps/server/` and `ios/` cards.
  - Only when the change stays strictly outside protected `contracts/` may `packages/contracts/` be queued as an upstream `locked_feature` card (`CRITICAL` tier, lands in `review/` for human merge + `pnpm task merged <id>` before downstream `apps/server/` and `ios/` cards unlock).
