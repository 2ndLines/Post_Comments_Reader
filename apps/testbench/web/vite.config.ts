import { resolve } from "node:path";
import { resolveWebVendorChunk } from "@pcr/ui/vite-chunks";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const testbenchHost = process.env.PCR_TESTBENCH_WEB_HOST?.trim() || "127.0.0.1";
const testbenchPort = Number.parseInt(process.env.PCR_TESTBENCH_WEB_PORT?.trim() || "5180", 10);
const runnerTarget = process.env.PCR_TESTBENCH_RUNNER_TARGET?.trim() || "http://127.0.0.1:8790";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    host: testbenchHost,
    port: testbenchPort,
    strictPort: true,
    proxy: {
      "/api": {
        target: runnerTarget,
        changeOrigin: false,
      },
      "/local": {
        target: runnerTarget,
        changeOrigin: false,
      },
      "/healthz": {
        target: runnerTarget,
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: testbenchHost,
    port: testbenchPort,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: resolveWebVendorChunk,
      },
    },
  },
});
