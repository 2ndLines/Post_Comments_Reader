import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5178,
    strictPort: true,
    proxy: {
      "/admin/v1": {
        target: process.env.ADMIN_API_ORIGIN ?? "http://127.0.0.1:8791",
        changeOrigin: true,
      },
    },
  },
});
