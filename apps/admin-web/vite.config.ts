import { resolve } from "node:path";
import { resolveWebVendorChunk } from "@pcr/ui/vite-chunks";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const adminWebHost = process.env.PCR_ADMIN_WEB_HOST?.trim() || "127.0.0.1";
const adminWebPort = Number.parseInt(process.env.PCR_ADMIN_WEB_PORT?.trim() || "5181", 10);
const adminApiTarget = process.env.PCR_ADMIN_API_TARGET?.trim() || "http://127.0.0.1:8791";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    host: adminWebHost,
    port: adminWebPort,
    strictPort: true,
    proxy: {
      "/v3/admin": {
        target: adminApiTarget,
        changeOrigin: false,
      },
      "/healthz": {
        target: adminApiTarget,
        changeOrigin: false,
      },
      "/readyz": {
        target: adminApiTarget,
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: adminWebHost,
    port: adminWebPort,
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
