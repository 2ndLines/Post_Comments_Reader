import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const workbenchHost = process.env.PCR_WORKBENCH_HOST?.trim() || "127.0.0.1";
const bffProxyTarget = process.env.PCR_BFF_PROXY_TARGET?.trim() || "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/motion")) {
            return "vendor-motion";
          }
          if (id.includes("node_modules/radix-ui") || id.includes("node_modules/@radix-ui")) {
            return "vendor-radix";
          }
          if (id.includes("node_modules/lucide-react")) {
            return "vendor-icons";
          }
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) {
            return "vendor-react";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: workbenchHost,
    port: 5179,
    strictPort: true,
    proxy: {
      "/v2": {
        target: bffProxyTarget,
        changeOrigin: false,
      },
      "/healthz": {
        target: bffProxyTarget,
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: workbenchHost,
    port: 5179,
    strictPort: true,
  },
});
