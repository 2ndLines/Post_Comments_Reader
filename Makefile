SHELL := /bin/zsh
.PHONY: help dev-bff dev-admin-api dev-admin-web testbench-db testbench-db-migrate testbench-stack contracts-watch precheck verify-affected verify-workspace verify-api-routes lint-redlines docs-lint guardrails lint generate-ios lint-ios test-int test-ios test-ios-ui testbench-gates coverage-server coverage-ios verify-anti-false-green test harness-verify unlock-referee lock-referee task unattended unattended-status unattended-dry-run unattended-once unattended-run clean clean-cache

IOS_SIM_NAME ?= $(shell node scripts/harness/run-gate.mjs --print-ios-sim)
PCR_SPM_CACHE_DIR ?= $(HOME)/Library/Caches/pcr-spm
AGENT ?= agy

help:
	@echo "Core Makefile targets (subpackage commands use pnpm / turbo):"
	@echo "  [Dev & Stack]"
	@echo "    make dev-bff / dev-admin-api / dev-admin-web  - Start local BFF (:8787), Admin API (:8791), or Admin Web (:5178)"
	@echo "    make testbench-db / testbench-db-migrate      - Start local Postgres (:55432) / apply testbench DB migrations"
	@echo "    make testbench-stack                          - Start BFF + testbench-runner (APP_ENV=local) + testbench-web"
	@echo "    make contracts-watch                          - Watch packages/contracts/src and regenerate artifacts on save"
	@echo "  [Fast Check & Gates]"
	@echo "    make precheck                                 - Fast simulator-free redline & TS/Swift compile check"
	@echo "    make verify-affected [BASE=<ref>]             - Run boundaries + affected contracts/lint/typecheck/test/build"
	@echo "    make lint / lint-redlines / docs-lint         - Full static lint / redline scan / docs SSOT & link gate"
	@echo "    make guardrails / verify-api-routes           - Architecture guardrails G1-G11 / route alignment smoke check"
	@echo "    make harness-verify                           - Full phase-end deterministic verification (--suite all)"
	@echo "  [Test & Coverage]"
	@echo "    make test / test-int / testbench-gates        - All workspace + iOS tests / real-DB int tests / dual-region smoke"
	@echo "    make generate-ios / lint-ios / test-ios       - Generate Xcode project / SwiftLint+format / dual-bundle iOS tests"
	@echo "    make test-ios-ui                              - Run iOS XCUITest UI automation suite on Simulator"
	@echo "    make coverage-server / coverage-ios           - Generate @pcr/server V8 or iOS CN xccov coverage report"
	@echo "    make verify-anti-false-green                  - Enforce coverage floors and mutation/fault-injection canaries"
	@echo "  [Ops, Queue & Clean]"
	@echo "    make unlock-referee [TTL_MIN=10] / lock-referee - Issue or revoke host-only referee unlock token"
	@echo "    pnpm task <list|show|create|update|delete|merged|requeue|validate> (or: make task ARGS=\"...\")"
	@echo "    make unattended-status / unattended-once / unattended-run (or: pnpm unattended <status|once|run> ...)"
	@echo "    make clean / clean-cache                      - Remove build outputs / clear .turbo and .tsbuildinfo caches"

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

contracts-watch:
	@pnpm run contracts:watch

precheck:
	@node scripts/precheck-compile.mjs

verify-affected:
	@$(if $(BASE),TURBO_SCM_BASE="$(BASE)" ,)pnpm run verify:affected

verify-workspace:
	@node --test scripts/check-workspace-deps.test.mjs && pnpm verify

verify-api-routes:
	@node scripts/verify-api-route-alignment.mjs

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

lint: verify-api-routes lint-redlines docs-lint guardrails lint-ios
	@pnpm run boundaries
	@pnpm exec turbo run //#contracts:check //#lint:scripts lint typecheck

test-int:
	@pnpm run test:int

testbench-gates:
	@APP_ENV=local pnpm testbench gates --region cn --suite smoke
	@APP_ENV=local pnpm testbench gates --region intl --suite smoke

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

verify-anti-false-green:
	@node scripts/harness/verify-anti-false-green.mjs

test: test-ios
	@pnpm exec turbo run test build

harness-verify:
	@node scripts/harness/run-gate.mjs --suite all

unlock-referee:
	@node scripts/referee-unlock-token.mjs issue --ttl-min $(or $(TTL_MIN),10)

lock-referee:
	@node scripts/referee-unlock-token.mjs revoke

task:
	@pnpm run task $(ARGS)

unattended:
	@pnpm run unattended $(ARGS)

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

clean:
	@rm -rf ios/DerivedData ios/build apps/admin-web/dist apps/testbench/web/dist

clean-cache:
	@rm -rf .turbo packages/*/node_modules/.tmp apps/*/node_modules/.tmp apps/testbench/*/node_modules/.tmp
