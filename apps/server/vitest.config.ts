import { createSharedVitestConfig } from "@pcr/tooling/vitest.shared";

// tests/int/*.int.ts hit real dependencies (Testcontainers Postgres). They use the
// `.int.ts` suffix so the node:test-based anti-false-green coverage gate, which
// collects `*.test.ts` under a minimal vitest shim, does not try to run them.
export default createSharedVitestConfig({
  include: ["tests/**/*.test.ts", "tests/int/**/*.int.ts"],
});
