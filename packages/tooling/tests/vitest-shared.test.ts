import { describe, expect, it } from "vitest";
import {
  DEFAULT_HOOK_TIMEOUT_MS,
  DEFAULT_TEST_TIMEOUT_MS,
  createSharedVitestConfig,
  sharedVitestConfig,
} from "../vitest.shared";

describe("@pcr/tooling vitest.shared", () => {
  it("provides deterministic defaults with physical millisecond timeouts", () => {
    expect(sharedVitestConfig.test?.environment).toBe("node");
    expect(sharedVitestConfig.test?.testTimeout).toBe(DEFAULT_TEST_TIMEOUT_MS);
    expect(sharedVitestConfig.test?.hookTimeout).toBe(DEFAULT_HOOK_TIMEOUT_MS);
    expect(sharedVitestConfig.test?.clearMocks).toBe(true);
    expect(sharedVitestConfig.test?.restoreMocks).toBe(true);
    expect(sharedVitestConfig.test?.include).toEqual(["tests/**/*.test.ts", "tests/**/*.test.tsx"]);
  });

  it("allows scoped overrides without mutating defaults", () => {
    const custom = createSharedVitestConfig({
      environment: "jsdom",
      include: ["tests/unit/**/*.test.tsx"],
      testTimeoutMs: 5_000,
      hookTimeoutMs: 3_000,
    });

    expect(custom.test?.environment).toBe("jsdom");
    expect(custom.test?.include).toEqual(["tests/unit/**/*.test.tsx"]);
    expect(custom.test?.testTimeout).toBe(5_000);
    expect(custom.test?.hookTimeout).toBe(3_000);
    expect(sharedVitestConfig.test?.environment).toBe("node");
  });
});
