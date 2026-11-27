SHELL := /bin/zsh
.PHONY: help status-inventory verify-workspace workbench workbench-docker workbench-stop workbench-docker-stop testbench-stack lint-testbench dev-orchestrator dev-bff workbench-web lint-workbench-web test-workbench verify-mainline dev-admin verify-anti-false-green generate-ios check-contracts lint-redlines lint-ios lint-bff lint-ai lint-admin lint test-ios test-ios-ui test-bff test-ai test-admin test harness-verify clean

IOS_SIM_NAME ?= iPhone 18 Pro

help:
	@echo "Available targets:"
	@echo "  make status-inventory        - Print frontend/backend module inventory, file presence, and redline check"
	@echo "  make verify-workspace        - Verify monorepo dependency alignment and run pnpm verify (lint/typecheck/test)"
	@echo "  make workbench               - Start stack on host (default; auto-stops project Docker containers first)"
	@echo "  make testbench-stack         - Start converged BFF + testbench-runner (APP_ENV=local) + testbench-web"
	@echo "  make lint-testbench          - Run lint, typecheck, tests, and build for @pcr/testbench-runner and @pcr/testbench-web"
	@echo "  make workbench-docker        - Start stack in local Docker (auto-stops host workbench first)"
	@echo "  make workbench-stop          - Stop host workbench processes on 8787/8788/5179"
	@echo "  make workbench-docker-stop   - Stop project Docker containers (preserves volumes & other projects)"
	@echo "  make dev-orchestrator        - Start Python AI Orchestrator service standalone (127.0.0.1:8788)"
	@echo "  make dev-bff                 - Start TypeScript Regional BFF service standalone (127.0.0.1:8787)"
	@echo "  make workbench-web           - Start shadcn Workbench pure client dev server standalone (127.0.0.1:5179)"
	@echo "  make dev-admin               - Start Admin Console server (127.0.0.1:8791) & web UI (127.0.0.1:5178)"
	@echo "  make lint-workbench-web      - Run lint, typecheck, and build for the new workbench web frontend"
	@echo "  make test-workbench          - Run Workbench Web & Extension gate checks"
	@echo "  make verify-mainline         - Run Workbench v3/v4 live black-box mainline integration suites"
	@echo "  make verify-anti-false-green - Enforce coverage floors and mutation/fault-injection canaries"
	@echo "  make check-contracts  - Validate JSON Schemas, SQL DDL, and OpenAPI structure"
	@echo "  make lint-redlines    - Scan repository for PRD/SDD architecture & content redline violations"
	@echo "  make lint             - Run SwiftLint, swift-format, Biome, tsc, Ruff, and Mypy"
	@echo "  make generate-ios     - Generate Xcode project from ios/project.yml via XcodeGen"
	@echo "  make test-ios         - Build and run iOS unit tests on Simulator (compact diagnostic output)"
	@echo "  make test-ios-ui      - Build and run iOS XCUITest UI automation suite on Simulator"
	@echo "  make test-bff         - Run TypeScript BFF unit & contract tests"
	@echo "  make test-ai          - Run Python AI Orchestrator unit & guard tests"
	@echo "  make test             - Run all automated test suites"
	@echo "  make harness-verify   - Full deterministic verification gate for Agents & Pre-commit"

check-contracts:
	@node scripts/lint-redlines.mjs --contracts-only

status-inventory:
	@node scripts/verify-module-inventory.mjs

verify-workspace:
	@node --test scripts/check-workspace-deps.test.mjs && pnpm verify

workbench-stop:
	@set -e; \
	sup_pids=$$(pgrep -f "tools/workbench/server\.mjs" 2>/dev/null || true); \
	if [ -n "$$sup_pids" ]; then \
		echo "[workbench] Stopping host supervisor..."; \
		kill -TERM $${=sup_pids} 2>/dev/null || true; \
	fi; \
	host_pids=$$(lsof -tiTCP:8787 -iTCP:8788 -iTCP:5179 -sTCP:LISTEN 2>/dev/null | sort -u | while IFS= read -r p; do \
		[ -z "$$p" ] && continue; \
		comm=$$(ps -p "$$p" -o comm= 2>/dev/null || true); \
		case "$$comm" in *[Dd]ocker*) ;; *) echo "$$p" ;; esac; \
	done); \
	if [ -n "$$host_pids" ]; then \
		echo "[workbench] Stopping host processes on 8787/8788/5179..."; \
		kill -TERM $${=host_pids} 2>/dev/null || true; \
	fi; \
	for _i in 1 2 3 4 5 6 7 8 9 10; do \
		rem=$$(lsof -tiTCP:8787 -iTCP:8788 -iTCP:5179 -sTCP:LISTEN 2>/dev/null | sort -u | while IFS= read -r p; do \
			[ -z "$$p" ] && continue; \
			comm=$$(ps -p "$$p" -o comm= 2>/dev/null || true); \
			case "$$comm" in *[Dd]ocker*) ;; *) echo "$$p" ;; esac; \
		done); \
		[ -z "$$rem" ] && break; \
		sleep 0.5; \
	done

workbench-docker-stop:
	@if docker info >/dev/null 2>&1; then \
		cids=$$(docker compose --profile dev --profile infra ps -q 2>/dev/null || true); \
		if [ -n "$$cids" ]; then \
			echo "[workbench-docker] Stopping project Docker containers..."; \
			docker compose --profile dev --profile infra down; \
		fi; \
	fi

workbench: workbench-docker-stop workbench-stop
	@node --experimental-transform-types --no-warnings tools/workbench/server.mjs

workbench-docker:
	@docker info >/dev/null 2>&1 || { echo "[workbench-docker] Docker daemon 未运行，请先启动 Docker Desktop 后重试。"; exit 1; }
	@$(MAKE) --no-print-directory workbench-stop
	@COMPOSE_BAKE=false docker compose --profile dev up --build

dev-orchestrator:
	@cd backend-orchestrator && uv run python -m orchestrator.server

dev-bff:
	@cd backend-bff && node --experimental-transform-types --no-warnings run-server.mjs

workbench-web:
	@cd tools/workbench/web && pnpm run dev

lint-workbench-web:
	@cd tools/workbench/web && pnpm run lint && pnpm run typecheck && pnpm run test && pnpm run build

testbench-stack:
	@set -e; \
	trap 'kill 0 2>/dev/null || true' INT TERM EXIT; \
	pnpm --filter @pcr/server dev & \
	APP_ENV=local pnpm --filter @pcr/testbench-runner dev & \
	pnpm --filter @pcr/testbench-web dev & \
	wait

lint-testbench:
	@pnpm --filter @pcr/testbench-runner lint && pnpm --filter @pcr/testbench-runner typecheck && pnpm --filter @pcr/testbench-runner test
	@pnpm --filter @pcr/testbench-web lint && pnpm --filter @pcr/testbench-web typecheck && pnpm --filter @pcr/testbench-web test && pnpm --filter @pcr/testbench-web build

verify-anti-false-green:
	@node scripts/harness/verify-anti-false-green.mjs

lint-redlines:
	@node scripts/lint-redlines.mjs

generate-ios:
	@cd ios && xcodegen generate --quiet

lint-ios:
	@cd ios && swiftlint lint --strict --quiet
	@xcrun swift-format lint --strict --recursive ios/SharedKit ios/IngestKit ios/ShareExtension ios/App ios/Tests

lint-bff:
	@cd backend-bff && pnpm run lint && pnpm run typecheck

lint-ai:
	@cd backend-orchestrator && uv run ruff check . && uv run mypy --strict src tests

lint-admin:
	@cd admin-console/server && pnpm run lint && pnpm run typecheck
	@cd admin-console/web && pnpm run lint && pnpm run typecheck

lint: check-contracts lint-redlines lint-ios lint-bff lint-ai lint-admin

test-ios: generate-ios
	@node scripts/harness/run-gate.mjs --suite ios

test-ios-ui: generate-ios
	@cd ios && xcodebuild test \
		-project PostCommentsReader.xcodeproj \
		-scheme PostCommentsReaderUITests \
		-destination "platform=iOS Simulator,name=$(IOS_SIM_NAME)" \
		-derivedDataPath DerivedData \
		CODE_SIGNING_ALLOWED=NO \
		-quiet

test-bff:
	@node scripts/harness/run-gate.mjs --suite bff

test-ai:
	@node scripts/harness/run-gate.mjs --suite ai

test-admin:
	@node scripts/harness/run-gate.mjs --suite admin

test-workbench:
	@node scripts/harness/run-gate.mjs --suite workbench-web
	@node scripts/harness/run-gate.mjs --suite workbench-ext

verify-mainline:
	@node --experimental-transform-types --no-warnings eval/verify_workbench_v3_mainline.mjs
	@node --experimental-transform-types --no-warnings eval/verify_workbench_v4_platform.mjs

dev-admin:
	@cd admin-console && pnpm run dev

test: test-bff test-ai test-admin test-workbench test-ios

harness-verify:
	@node scripts/harness/run-gate.mjs --suite all

clean:
	@rm -rf .turbo ios/DerivedData ios/build backend-bff/dist backend-bff/.wrangler admin-console/server/dist admin-console/web/dist tools/workbench/web/dist apps/testbench/web/dist
