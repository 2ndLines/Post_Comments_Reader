#!/usr/bin/env node
/**
 * Concurrent launcher for @pcr/admin-server (127.0.0.1:8791) and @pcr/admin-web (5178).
 * Keeps child stdin pipes open so Vite 6 never receives a premature EOF from shell backgrounding (&).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const children = [
  spawn("pnpm", ["--dir", path.join(ROOT, "server"), "run", "dev"], {
    stdio: ["pipe", "inherit", "inherit"],
    env: process.env,
  }),
  spawn("pnpm", ["--dir", path.join(ROOT, "web"), "run", "dev"], {
    stdio: ["pipe", "inherit", "inherit"],
    env: process.env,
  }),
];

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
  }
  setTimeout(() => process.exit(exitCode), 150).unref();
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

for (const child of children) {
  child.on("exit", (code) => {
    if (!shuttingDown && code !== 0) {
      console.error(`[admin-console] Child process exited with code ${code ?? 1}`);
      shutdown(code ?? 1);
    }
  });
}
