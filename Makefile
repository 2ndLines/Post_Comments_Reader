SHELL := /bin/zsh
.PHONY: help status-inventory verify-workspace verify-affected precheck unlock-referee lock-referee testbench-db testbench-db-migrate testbench-stack testbench-gates lint-packages lint-server lint-admin lint-testbench lint-ios generate-ios contracts-watch check-contracts verify-api-routes lint-redlines docs-lint lint test-packages test-server test-admin test-testbench test-int test-ios test-ios-ui coverage-server coverage-ios test dev-bff dev-admin-api dev-admin-web verify-anti-false-green guardrails harness-verify unattended-status unattended-dry-run unattended-once unattended-run task-list task-show task-create task-update task-delete task-merged task-requeue task-validate clean clean-cache

IOS_SIM_NAME ?= $(shell node scripts/harness/run-gate.mjs --print-ios-sim)
PCR_SPM_CACHE_DIR ?= $(HOME)/Library/Caches/pcr-spm

help:
	@echo "Available targets:"
	@echo "  make status-inventory        - Print frontend/backend module inventory, file presence, and redline check"
	@echo "  make precheck                - Run fast simulator-free compile & redline precheck before git commit"
	@echo "  make unlock-referee          - Host-only short-lived referee unlock token (default TTL_MIN=10)"
	@echo "  make lock-referee            - Immediately revoke active host referee unlock token"
	@echo "  make verify-workspace        - Verify monorepo dependency alignment and run pnpm verify (lint/typecheck/test)"
	@echo "  make verify-affected         - Run boundaries + affected contracts/lint/typecheck/test/build (optional BASE=<ref>)"
	@echo "  make dev-bff                 - Start converged Regional BFF service standalone (127.0.0.1:8787)"
	@echo "  make dev-admin-api           - Start converged Admin API service standalone (127.0.0.1:8791)"
	@echo "  make dev-admin-web           - Start converged Admin Web UI dev server (127.0.0.1:5178)"
	@echo "  make testbench-stack         - Start converged BFF + testbench-runner (APP_ENV=local) + testbench-web"
	@echo "  make testbench-gates         - Run CN & Intl testbench smoke gates"
	@echo "  make verify-anti-false-green - Enforce @pcr/server coverage floors and mutation/fault-injection canaries"
	@echo "  make contracts-watch         - Watch packages/contracts/src and regenerate changed artifacts on save"
	@echo "  make check-contracts         - Validate JSON Schemas, SQL DDL, and OpenAPI structure"
	@echo "  make guardrails            - Test/architecture guardrails G1-G11 (scripts/verify-test-guardrails.mjs)"
	@echo "  make lint-redlines           - Scan repository for PRD/SDD architecture & content redline violations"
	@echo "  make docs-lint               - Verify docs SSOT layout, index registration, links, boundaries, HLD cap & ADR sync"
	@echo "  make lint                    - Run contracts, redlines, docs-lint, workspace packages/apps lint+typecheck, and iOS SwiftLint/swift-format"
	@echo "  make generate-ios            - Generate Xcode project from ios/project.yml via XcodeGen"
	@echo "  make test-ios                - Build and run dual-bundle iOS unit tests + CN binary scan on Simulator"
	@echo "  make test-ios-ui             - Build and run iOS XCUITest UI automation suite on Simulator"
	@echo "  make coverage-server         - Per-file @pcr/server V8 coverage report (apps/server/coverage/index.html)"
	@echo "  make coverage-ios            - iOS CN unit-test line coverage report via xccov (ios/build/coverage)"
	@echo "  make test                    - Run all workspace unit/integration tests and iOS simulator tests"
	@echo "  make harness-verify          - Full deterministic verification gate for Agents & CI (--suite all)"
	@echo "  make unattended-status       - Inspect unattended queue status and dependency readiness"
	@echo "  make unattended-dry-run      - Validate queue admission and dependency graph without running agent"
	@echo "  make unattended-once         - Run 1 ready task (AGENT=agy|claude|codex|gemini, MODEL=, EFFORT=, CARD=, STRICT_SKILLS=1|0)"
	@echo "  make unattended-run          - Drain ready queue sequentially (AGENT=, MODEL=, MAX_TASKS=, MAX_MIN=, STRICT_SKILLS=1|0)"
	@echo "  make task-list               - List unattended task cards (optional BUCKET=pending|review|blocked|done)"
	@echo "  make task-show ID=<id>       - Show task card details and latest handoff"
	@echo "  make task-create ID=<id> GOAL=\"...\" PATHS=\"...\" CMD=\"...\" - Create validated task card in pending/ (optional SKILLS=)"
	@echo "  make task-update ID=<id>     - Update task card fields (GOAL=, PRIORITY=, DEPENDS=, PATHS=, CONTRACTS=, SKILLS=, AC=, CMD=)"
	@echo "  make task-delete ID=<id>     - Delete task card (optional BUCKET=)"
	@echo "  make task-merged ID=<id>     - Move human-merged review card to done/ to unlock dependents"
	@echo "  make task-requeue ID=<id>    - Move blocked card back to pending/"
	@echo "  make task-validate           - Validate pending task cards (optional ID=<id>)"

contracts-watch:
	@pnpm run contracts:watch

check-contracts:
	@node scripts/lint-redlines.mjs --contracts-only

verify-api-routes:
	@node scripts/verify-api-route-alignment.mjs

status-inventory:
	@node scripts/verify-module-inventory.mjs

precheck:
	@node scripts/precheck-compile.mjs

unlock-referee:
	@node scripts/referee-unlock-token.mjs issue --ttl-min $(or $(TTL_MIN),10)

lock-referee:
	@node scripts/referee-unlock-token.mjs revoke

verify-workspace:
	@node --test scripts/check-workspace-deps.test.mjs && pnpm verify

verify-affected:
	@$(if $(BASE),TURBO_SCM_BASE="$(BASE)" ,)pnpm run verify:affected

dev-bff:
	@pnpm --filter @pcr/server dev:local

dev-admin-api:
	@cd apps/server && node --no-warnings src/entry/admin-api.ts

dev-admin-web:
	@pnpm --filter @pcr/admin-web dev

testbench-db:
	@PCR_DOCKER_POSTGRES_PORT=55432 docker compose --profile infra up -d postgres

testbench-db-migrate:
	@PCR_TESTBENCH_DATABASE_URL=postgres://pcr:pcr_local_dev_only@127.0.0.1:55432/pcr_global pnpm --filter @pcr/testbench-runner run db:migrate

testbench-stack:
	@set -e; \
	trap 'kill 0 2>/dev/null || true' INT TERM EXIT; \
	pnpm --filter @pcr/server dev:local & \
	PCR_TESTBENCH_DATABASE_URL=postgres://pcr:pcr_local_dev_only@127.0.0.1:55432/pcr_global APP_ENV=local pnpm --filter @pcr/testbench-runner dev & \
	pnpm --filter @pcr/testbench-web dev & \
	wait

testbench-gates:
	@APP_ENV=local pnpm testbench gates --region cn --suite smoke
	@APP_ENV=local pnpm testbench gates --region intl --suite smoke

lint-packages:
	@pnpm exec turbo run lint typecheck --filter="./packages/*"

lint-server:
	@pnpm exec turbo run lint typecheck --filter=@pcr/server

lint-admin:
	@pnpm exec turbo run lint typecheck --filter=@pcr/admin-web

lint-testbench:
	@pnpm exec turbo run lint typecheck --filter=@pcr/testbench-runner --filter=@pcr/testbench-web

verify-anti-false-green:
	@node scripts/harness/verify-anti-false-green.mjs

lint-redlines:
	@node scripts/lint-redlines.mjs

docs-lint:
	@node scripts/verify-docs-ssot.mjs

guardrails:
	@node scripts/verify-test-guardrails.mjs

generate-ios:
	@cd ios && xcodegen generate --use-cache --quiet

lint-ios:
	@cd ios && swiftlint lint --strict --quiet
	@xcrun swift-format lint --strict --recursive ios/SharedKit ios/IngestKit ios/ShareExtension ios/App ios/Tests

lint: check-contracts verify-api-routes lint-redlines docs-lint guardrails lint-ios
	@pnpm run boundaries
	@pnpm exec turbo run //#contracts:check lint typecheck

test-packages:
	@pnpm exec turbo run test --filter="./packages/*"

test-server:
	@pnpm exec turbo run test --filter=@pcr/server

test-admin:
	@pnpm exec turbo run test build --filter=@pcr/admin-web

test-testbench:
	@pnpm exec turbo run test build --filter=@pcr/testbench-runner --filter=@pcr/testbench-web

test-int:
	@pnpm run test:int

test-ios: generate-ios
	@node scripts/harness/run-gate.mjs --suite ios

test-ios-ui: generate-ios
	@cd ios && xcodebuild test \
		-project PostCommentsReader.xcodeproj \
		-scheme PostCommentsReaderUITests \
		-destination "platform=iOS Simulator,name=$(IOS_SIM_NAME)" \
		-derivedDataPath DerivedData \
		-clonedSourcePackagesDirPath "$(PCR_SPM_CACHE_DIR)" \
		-skipPackagePluginValidation \
		CODE_SIGNING_ALLOWED=NO \
		-quiet

coverage-server:
	@pnpm --filter @pcr/server run test:coverage

coverage-ios: generate-ios
	@rm -rf ios/build/coverage && mkdir -p ios/build/coverage
	@cd ios && xcodebuild test \
		-project PostCommentsReader.xcodeproj \
		-scheme PostCommentsReaderCN \
		-destination "platform=iOS Simulator,name=$(IOS_SIM_NAME)" \
		-derivedDataPath DerivedData \
		-clonedSourcePackagesDirPath "$(PCR_SPM_CACHE_DIR)" \
		-skipPackagePluginValidation \
		-enableCodeCoverage YES \
		-resultBundlePath build/coverage/cn.xcresult \
		CODE_SIGNING_ALLOWED=NO \
		-quiet
	@xcrun xccov view --report --only-targets ios/build/coverage/cn.xcresult | tee ios/build/coverage/summary.txt

test: test-ios
	@pnpm exec turbo run test build

harness-verify:
	@node scripts/harness/run-gate.mjs --suite all

AGENT ?= agy

unattended-status:
	@node scripts/unattended.mjs status

unattended-dry-run:
	@node scripts/unattended.mjs run --dry-run

unattended-once:
	@node scripts/unattended.mjs once \
		--agent "$(AGENT)" \
		$(if $(MODEL),--model "$(MODEL)",) \
		$(if $(EFFORT),--effort "$(EFFORT)",) \
		$(if $(CARD),--card "$(CARD)",) \
		$(if $(BASE),--base "$(BASE)",) \
		$(if $(filter 0 false off,$(STRICT_SKILLS)),--no-strict-skills,)

unattended-run:
	@node scripts/unattended.mjs run \
		--agent "$(AGENT)" \
		$(if $(MODEL),--model "$(MODEL)",) \
		$(if $(EFFORT),--effort "$(EFFORT)",) \
		$(if $(MAX_TASKS),--max-tasks "$(MAX_TASKS)",) \
		$(if $(MAX_MIN),--max-total-min "$(MAX_MIN)",) \
		$(if $(BASE),--base "$(BASE)",) \
		$(if $(filter 0 false off,$(STRICT_SKILLS)),--no-strict-skills,)

task-list:
	@node scripts/unattended.mjs task list $(if $(BUCKET),--bucket "$(BUCKET)",)

task-show:
	@node scripts/unattended.mjs task show "$(ID)" $(if $(BUCKET),--bucket "$(BUCKET)",)

task-create:
	@node scripts/unattended.mjs task create \
		--id "$(ID)" \
		--goal "$(GOAL)" \
		--paths "$(PATHS)" \
		--cmd "$(CMD)" \
		$(if $(TYPE),--type "$(TYPE)",) \
		$(if $(PRIORITY),--priority "$(PRIORITY)",) \
		$(if $(DEPENDS),--depends-on "$(DEPENDS)",) \
		$(if $(CONTRACTS),--contracts "$(CONTRACTS)",) \
		$(if $(SKILLS),--skills "$(SKILLS)",) \
		$(if $(AC),--ac "$(AC)",) \
		$(if $(MAX_MIN),--max-min "$(MAX_MIN)",) \
		$(if $(MAX_FILES),--max-files "$(MAX_FILES)",)

task-update:
	@node scripts/unattended.mjs task update "$(ID)" \
		$(if $(BUCKET),--bucket "$(BUCKET)",) \
		$(if $(GOAL),--goal "$(GOAL)",) \
		$(if $(TYPE),--type "$(TYPE)",) \
		$(if $(PRIORITY),--priority "$(PRIORITY)",) \
		$(if $(DEPENDS),--depends-on "$(DEPENDS)",) \
		$(if $(PATHS),--paths "$(PATHS)",) \
		$(if $(CONTRACTS),--contracts "$(CONTRACTS)",) \
		$(if $(SKILLS),--skills "$(SKILLS)",) \
		$(if $(AC),--ac "$(AC)",) \
		$(if $(CMD),--cmd "$(CMD)",) \
		$(if $(MAX_MIN),--max-min "$(MAX_MIN)",) \
		$(if $(MAX_FILES),--max-files "$(MAX_FILES)",)

task-delete:
	@node scripts/unattended.mjs task delete "$(ID)" $(if $(BUCKET),--bucket "$(BUCKET)",)

task-merged:
	@node scripts/unattended.mjs task merged "$(ID)"

task-requeue:
	@node scripts/unattended.mjs task requeue "$(ID)"

task-validate:
	@node scripts/unattended.mjs task validate $(if $(ID),"$(ID)",)

clean:
	@rm -rf ios/DerivedData ios/build apps/admin-web/dist apps/testbench/web/dist

clean-cache:
	@rm -rf .turbo packages/*/node_modules/.tmp apps/*/node_modules/.tmp apps/testbench/*/node_modules/.tmp
