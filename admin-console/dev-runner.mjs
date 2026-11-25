#!/usr/bin/env node
/**
 * Concurrent launcher for @pcr/admin-server (127.0.0.1:8791) and @pcr/admin-web (5178).
 * Keeps child stdin pipes open so Vite 6 never receives a premature EOF from shell backgrounding (&).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const adminRegion = process.env.ADMIN_REGION ?? "Global-Region";
const childEnv = {
  ...process.env,
  ADMIN_REGION: adminRegion,
  VITE_ADMIN_REGION: process.env.VITE_ADMIN_REGION ?? adminRegion,
};

const isPosix = process.platform !== "win32";

const children = [
  spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", "src/dev-server.ts"], {
    cwd: path.join(ROOT, "server"),
    stdio: ["pipe", "inherit", "inherit"],
    env: childEnv,
    detached: isPosix,
  }),
  spawn("pnpm", ["--dir", path.join(ROOT, "web"), "run", "dev"], {
    stdio: ["pipe", "inherit", "inherit"],
    env: childEnv,
    detached: isPosix,
  }),
];

function terminateChildTree(child) {
  if (!child.pid) return;
  if (isPosix) {
    try {
      process.kill(-child.pid, "SIGTERM");
      return;
    } catch {
      // Fall through if process group already exited
    }
  }
  if (!child.killed) {
    try {
      child.kill("SIGTERM");
    } catch {
      // Ignore already exited child
    }
  }
}

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    terminateChildTree(child);
  }
  setTimeout(() => process.exit(exitCode), 150).unref();
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0));
process.on("exit", () => {
  for (const child of children) {
    terminateChildTree(child);
  }
});

for (const child of children) {
  child.on("exit", (code) => {
    if (!shuttingDown && code !== 0) {
      console.error(`[admin-console] Child process exited with code ${code ?? 1}`);
      shutdown(code ?? 1);
    }
  });
}
