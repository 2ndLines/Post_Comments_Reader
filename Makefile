SHELL := /bin/zsh
.PHONY: help status-inventory workbench dev-orchestrator dev-bff workbench-web lint-workbench-web dev-admin verify-anti-false-green generate-ios check-contracts lint-redlines lint-ios lint-bff lint-ai lint-admin lint test-ios test-bff test-ai test-admin test harness-verify clean

IOS_SIM_NAME ?= iPhone 18 Pro

help:
	@echo "Available targets:"
	@echo "  make status-inventory        - Print frontend/backend module inventory, file presence, and redline check"
	@echo "  make workbench               - Start full decoupled stack: Orchestrator (8788) + BFF (8787) + Workbench Client (5179)"
	@echo "  make dev-orchestrator        - Start Python AI Orchestrator service standalone (127.0.0.1:8788)"
	@echo "  make dev-bff                 - Start TypeScript Regional BFF service standalone (127.0.0.1:8787)"
	@echo "  make workbench-web           - Start shadcn Workbench pure client dev server standalone (127.0.0.1:5179)"
	@echo "  make dev-admin               - Start Admin Console server (127.0.0.1:8791) & web UI (127.0.0.1:5178)"
	@echo "  make lint-workbench-web      - Run lint, typecheck, and build for the new workbench web frontend"
	@echo "  make verify-anti-false-green - Enforce coverage floors and mutation/fault-injection canaries"
	@echo "  make check-contracts  - Validate JSON Schemas, SQL DDL, and OpenAPI structure"
	@echo "  make lint-redlines    - Scan repository for PRD/SDD architecture & content redline violations"
	@echo "  make lint             - Run SwiftLint, swift-format, Biome, tsc, Ruff, and Mypy"
	@echo "  make generate-ios     - Generate Xcode project from ios/project.yml via XcodeGen"
	@echo "  make test-ios         - Build and run iOS unit tests on Simulator (compact diagnostic output)"
	@echo "  make test-bff         - Run TypeScript BFF unit & contract tests"
	@echo "  make test-ai          - Run Python AI Orchestrator unit & guard tests"
	@echo "  make test             - Run all automated test suites"
	@echo "  make harness-verify   - Full deterministic verification gate for Agents & Pre-commit"

check-contracts:
	@node scripts/lint-redlines.mjs --contracts-only

status-inventory:
	@node scripts/verify-module-inventory.mjs

workbench:
	@node --experimental-transform-types --no-warnings tools/workbench/server.mjs

dev-orchestrator:
	@cd backend-orchestrator && uv run python -m orchestrator.server

dev-bff:
	@cd backend-bff && node --experimental-transform-types --no-warnings run-server.mjs

workbench-web:
	@cd tools/workbench/web && pnpm run dev

lint-workbench-web:
	@cd tools/workbench/web && pnpm run lint && pnpm run typecheck && pnpm run test && pnpm run build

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

test-bff:
	@node scripts/harness/run-gate.mjs --suite bff

test-ai:
	@node scripts/harness/run-gate.mjs --suite ai

test-admin:
	@node scripts/harness/run-gate.mjs --suite admin

dev-admin:
	@cd admin-console && pnpm run dev

test: test-bff test-ai test-admin test-ios

harness-verify:
	@node scripts/harness/run-gate.mjs --suite all

clean:
	@rm -rf ios/DerivedData ios/build backend-bff/dist backend-bff/.wrangler admin-console/server/dist admin-console/web/dist
