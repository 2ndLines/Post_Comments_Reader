---
trigger: glob
globs: ios/project.yml, ios/Config/**, ios/.swiftlint.yml, ios/Tests/.swiftlint.yml, scripts/verify-ios-cn-binary.sh
paths:
  - "ios/project.yml"
  - "ios/Config/**"
  - "ios/.swiftlint.yml"
  - "ios/Tests/.swiftlint.yml"
  - "scripts/verify-ios-cn-binary.sh"
description: >-
  Design principles, Xcode/XcodeGen best practices, and Do's & Don'ts for iOS
  build performance, dual-bundle isolation, and twin-host test configuration.
---

# iOS Project Spec, Build Settings & Dual-Bundle Isolation Principles

> **In-Scope**: Designing and maintaining `ios/project.yml`, `ios/Config/*.xcconfig`, `ios/**/.swiftlint.yml`, and `scripts/verify-ios-cn-binary.sh`.
> **Out-of-Scope**: Swift application architecture, concurrency patterns, and service protocols belong to [ios/AGENTS.md](../../ios/AGENTS.md). Enforced by guardrails `G5`/`G6` ([verify-test-guardrails.mjs](../../scripts/verify-test-guardrails.mjs)), [check-harness-rules.test.mjs](../../scripts/check-harness-rules.test.mjs), and `verify-ios-cn-binary.sh`.

## 1. Official Toolchain & Spec Grounding
- **Consult Xcode & XcodeGen Specs Before Editing**: Verify build setting semantics, compilation caching keys, and scheme options against installed Xcode release notes / Apple build-settings documentation and XcodeGen spec schemas before modifying `.xcconfig` or `project.yml`.

## 2. Core Build & Isolation Principles
- **Configuration-Proportional Build Work**: Keep `Debug` builds fast by stripping release-only post-processing (`DEBUG_INFORMATION_FORMAT = dwarf` in Debug, `dwarf-with-dsym` in Release only) and enabling compiler caching, explicit modules, `xcodegen --use-cache`, and shared `-clonedSourcePackagesDirPath`.
- **Compile Shared Code Once Across Regional Bundles**: Isolate `#if PCR_REGION_*` conditionals to thin app-shell adapters; place region-agnostic business and engine code in shared internal frameworks so regional app targets (`CN` and `Intl`) link compiled modules instead of compiling identical Swift sources multiple times.
- **Compile-Time Regional Privacy Isolation**: Enforce regional SDK exclusion (zero external crash/analytics SDK linkage or symbols in the `CN` bundle) structurally in target dependencies and verify via binary symbol inspection.

## 3. Do's & Don'ts

| Do | Don't |
| --- | --- |
| Pin SPM packages with `exactVersion`, commit `Package.resolved`, and exclude any `AGENTS.md`/`CLAUDE.md` under `ios/` from bundle `sources`. | Never run concurrent `xcodebuild` processes against the same `DerivedData` path or disable `ENABLE_USER_SCRIPT_SANDBOXING` without explicit input/output declarations. |
| Mirror every app-hosted unit-test target across both `CN` and `Intl` hosts (`G5`), while running hostless framework test targets once. | Never duplicate hostless framework test targets across multiple schemes or disable `SWIFT_TREAT_WARNINGS_AS_ERRORS` outside the `G6` allowlist. |
| Apply SwiftLint safety redlines (`force_unwrapping`, `force_try`, `@unchecked Sendable`) to `Tests/` while relaxing only length thresholds in `Tests/.swiftlint.yml`. | Never exclude the entire `Tests/` tree from static concurrency and force-unwrap checks. |

## 4. Mandatory Verification
- Run `make generate-ios && make lint-ios && make guardrails && bash scripts/verify-ios-cn-binary.sh`.
