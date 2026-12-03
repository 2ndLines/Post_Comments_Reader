import { describe, expect, it } from "vitest";
import {
  createRootVitestProjectsConfig,
  createSharedVitestConfig,
  DEFAULT_HOOK_TIMEOUT_MS,
  DEFAULT_TEST_TIMEOUT_MS,
  sharedVitestConfig,
  WORKSPACE_VITEST_PROJECTS,
} from "../vitest.shared";

describe("@pcr/tooling vitest.shared", () => {
  it("provides deterministic defaults with physical millisecond timeouts", () => {
    expect(sharedVitestConfig.test?.environment).toBe("node");
    expect(sharedVitestConfig.test?.testTimeout).toBe(DEFAULT_TEST_TIMEOUT_MS);
    expect(sharedVitestConfig.test?.hookTimeout).toBe(DEFAULT_HOOK_TIMEOUT_MS);
    expect(sharedVitestConfig.test?.passWithNoTests).toBe(false);
    expect(sharedVitestConfig.test?.clearMocks).toBe(true);
    expect(sharedVitestConfig.test?.restoreMocks).toBe(true);
    expect(sharedVitestConfig.test?.include).toEqual(["tests/**/*.test.ts", "tests/**/*.test.tsx"]);
  });

  it("allows scoped overrides including setupFiles and exclude without mutating defaults", () => {
    const custom = createSharedVitestConfig({
      environment: "jsdom",
      include: ["tests/unit/**/*.test.tsx"],
      exclude: ["tests/int/**/*.int.ts"],
      setupFiles: ["./tests/setup.ts"],
      testTimeoutMs: 5_000,
      hookTimeoutMs: 3_000,
    });

    expect(custom.test?.environment).toBe("jsdom");
    expect(custom.test?.include).toEqual(["tests/unit/**/*.test.tsx"]);
    expect(custom.test?.exclude).toEqual(["tests/int/**/*.int.ts"]);
    expect(custom.test?.setupFiles).toEqual(["./tests/setup.ts"]);
    expect(custom.test?.testTimeout).toBe(5_000);
    expect(custom.test?.hookTimeout).toBe(3_000);
    expect(sharedVitestConfig.test?.environment).toBe("node");
    expect(sharedVitestConfig.test?.setupFiles).toBeUndefined();
  });

  it("defines root multi-project orchestration covering packages and apps", () => {
    const rootCfg = createRootVitestProjectsConfig();
    expect(rootCfg.test?.projects).toEqual(WORKSPACE_VITEST_PROJECTS);
    expect(rootCfg.test?.projects).toContain("packages/*/vitest.config.ts");
    expect(rootCfg.test?.projects).toContain("apps/admin-web/vitest.config.ts");
    expect(rootCfg.test?.projects).toContain("apps/testbench/*/vitest.config.ts");
  });
});
