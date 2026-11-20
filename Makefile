SHELL := /bin/zsh
.PHONY: help status-inventory workbench generate-ios check-contracts lint-redlines lint-ios lint-bff lint-ai lint test-ios test-bff test-ai test harness-verify clean

IOS_SIM_NAME ?= iPhone 18 Pro

help:
	@echo "Available targets:"
	@echo "  make status-inventory - Print frontend/backend module inventory, file presence, and redline check"
	@echo "  make workbench        - Start local Project Progress Monitor & Backend Test Workbench (127.0.0.1:8790)"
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

lint: check-contracts lint-redlines lint-ios lint-bff lint-ai

test-ios: generate-ios
	@node scripts/harness/run-gate.mjs --suite ios

test-bff:
	@node scripts/harness/run-gate.mjs --suite bff

test-ai:
	@node scripts/harness/run-gate.mjs --suite ai

test: test-bff test-ai test-ios

harness-verify:
	@node scripts/harness/run-gate.mjs --suite all

clean:
	@rm -rf ios/DerivedData ios/build backend-bff/dist backend-bff/.wrangler
