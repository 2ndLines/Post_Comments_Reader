import { resolve } from "node:path";
import { createSharedVitestConfig } from "@pcr/tooling/vitest.shared";
import react from "@vitejs/plugin-react";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  createSharedVitestConfig({
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
  }),
  defineConfig({
    plugins: [react()],
    resolve: {
      alias: {
        "@": resolve(import.meta.dirname, "./src"),
      },
    },
  }),
);
