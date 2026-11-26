import type { UserConfig } from "vitest/config";

export interface SharedVitestOptions {
  readonly environment?: "node" | "jsdom" | "happy-dom";
  readonly include?: readonly string[];
  readonly testTimeoutMs?: number;
  readonly hookTimeoutMs?: number;
}

export const DEFAULT_TEST_TIMEOUT_MS = 15_000;
export const DEFAULT_HOOK_TIMEOUT_MS = 10_000;

export function createSharedVitestConfig(options: SharedVitestOptions = {}): UserConfig {
  return {
    test: {
      environment: options.environment ?? "node",
      include: [...(options.include ?? ["tests/**/*.test.ts", "tests/**/*.test.tsx"])],
      testTimeout: options.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
      hookTimeout: options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
      clearMocks: true,
      restoreMocks: true,
    },
  };
}

export const sharedVitestConfig: UserConfig = createSharedVitestConfig();

export default sharedVitestConfig;
