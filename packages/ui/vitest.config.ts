import { createSharedVitestConfig } from "@pcr/tooling/vitest.shared";

export default createSharedVitestConfig({
  environment: "jsdom",
  setupFiles: ["./tests/setup.ts"],
});
