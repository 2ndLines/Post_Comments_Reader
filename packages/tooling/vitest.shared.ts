import type { TestProjectConfiguration, UserConfig } from "vitest/config";

export interface SharedVitestOptions {
  readonly environment?: "node" | "jsdom" | "happy-dom";
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly setupFiles?: readonly string[];
  readonly passWithNoTests?: boolean;
  readonly testTimeoutMs?: number;
  readonly hookTimeoutMs?: number;
}

export const DEFAULT_TEST_TIMEOUT_MS = 15_000;
export const DEFAULT_HOOK_TIMEOUT_MS = 10_000;
export const DEFAULT_TEST_INCLUDE: readonly string[] = [
  "tests/**/*.test.ts",
  "tests/**/*.test.tsx",
];

export const WORKSPACE_VITEST_PROJECTS: readonly TestProjectConfiguration[] = [
  "packages/*/vitest.config.ts",
  "apps/admin-web/vitest.config.ts",
  "apps/testbench/*/vitest.config.ts",
  {
    extends: "./apps/server/vitest.config.ts",
    test: {
      name: "@pcr/server",
      root: "./apps/server",
      include: ["tests/**/*.test.ts"],
      exclude: ["**/node_modules/**", "**/dist/**", "tests/int/**/*.int.ts"],
    },
  },
];

function applyOptionalTestArrays(
  base: NonNullable<UserConfig["test"]>,
  options: SharedVitestOptions,
): void {
  if (options.exclude !== undefined) {
    base.exclude = [...options.exclude];
  }
  if (options.setupFiles !== undefined) {
    base.setupFiles = [...options.setupFiles];
  }
}

export function createSharedVitestConfig(options: SharedVitestOptions = {}): UserConfig {
  const testConfig: NonNullable<UserConfig["test"]> = {
    environment: options.environment ?? "node",
    include: [...(options.include ?? DEFAULT_TEST_INCLUDE)],
    testTimeout: options.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
    hookTimeout: options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
    passWithNoTests: options.passWithNoTests ?? false,
    clearMocks: true,
    restoreMocks: true,
  };
  applyOptionalTestArrays(testConfig, options);
  return { test: testConfig };
}

export function createRootVitestProjectsConfig(): UserConfig {
  return {
    test: {
      projects: [...WORKSPACE_VITEST_PROJECTS],
    },
  };
}

export const sharedVitestConfig: UserConfig = createSharedVitestConfig();

export default sharedVitestConfig;
