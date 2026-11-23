#!/usr/bin/env node
/**
 * Production-Homologous Local Stack Supervisor (v3.0).
 *
 * Launches the decoupled 3-process architecture without storing any backend
 * state, vendor secrets, or TTS audio caches inside tools/workbench/:
 *   1. backend-orchestrator (Python FastAPI) -> http://127.0.0.1:8788
 *   2. backend-bff          (TypeScript Hono) -> http://127.0.0.1:8787
 *   3. workbench-web        (React + shadcn)  -> http://127.0.0.1:5179
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CURRENT_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(CURRENT_FILE), "../..");

const ORCHESTRATOR_HOST = process.env.PCR_ORCHESTRATOR_HOST || "127.0.0.1";
const ORCHESTRATOR_PORT = process.env.PCR_ORCHESTRATOR_PORT || "8788";
const BFF_HOST = process.env.PCR_BFF_HOST || "127.0.0.1";
const BFF_PORT = process.env.PCR_BFF_PORT || "8787";
const WEB_PORT = process.env.PCR_WEB_PORT || "5179";

function spawnSupervisedProcess(label, command, args, cwd, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const pipeLines = (stream, isErr) => {
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) {
          const out = `[${label}] ${line}\n`;
          if (isErr) process.stderr.write(out);
          else process.stdout.write(out);
        }
      }
    });
  };

  pipeLines(child.stdout, false);
  pipeLines(child.stderr, true);
  return child;
}

export function startWorkbenchStack() {
  const children = [];
  let shuttingDown = false;

  const shutdownAll = (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const proc of children) {
      if (!proc.killed) {
        proc.kill("SIGTERM");
      }
    }
    setTimeout(() => process.exit(exitCode), 250).unref();
  };

  const aiProc = spawnSupervisedProcess(
    "orchestrator",
    "uv",
    ["run", "python", "-m", "orchestrator.server"],
    path.join(REPO_ROOT, "backend-orchestrator"),
    {
      PCR_ORCHESTRATOR_HOST: ORCHESTRATOR_HOST,
      PCR_ORCHESTRATOR_PORT: ORCHESTRATOR_PORT,
    },
  );
  children.push(aiProc);

  const bffProc = spawnSupervisedProcess(
    "bff",
    process.execPath,
    ["--experimental-transform-types", "--no-warnings", "run-server.mjs"],
    path.join(REPO_ROOT, "backend-bff"),
    {
      PCR_BFF_HOST: BFF_HOST,
      PCR_BFF_PORT: BFF_PORT,
      PCR_ORCHESTRATOR_URL: `http://${ORCHESTRATOR_HOST}:${ORCHESTRATOR_PORT}`,
    },
  );
  children.push(bffProc);

  const webProc = spawnSupervisedProcess(
    "workbench-web",
    "pnpm",
    ["run", "dev", "--", "--host", "127.0.0.1", "--port", WEB_PORT, "--strictPort"],
    path.join(REPO_ROOT, "tools/workbench/web"),
  );
  children.push(webProc);

  for (const proc of children) {
    proc.on("exit", (code) => {
      if (!shuttingDown && code !== 0 && code !== null) {
        process.stderr.write(`Child process exited unexpectedly with code ${code}; stopping stack.\n`);
        shutdownAll(code);
      }
    });
  }

  process.on("SIGINT", () => shutdownAll(0));
  process.on("SIGTERM", () => shutdownAll(0));

  process.stdout.write(
    [
      "Post&Comments Reader v3 Decoupled Stack starting:",
      `  - AI Orchestrator : http://${ORCHESTRATOR_HOST}:${ORCHESTRATOR_PORT}`,
      `  - Regional BFF    : http://${BFF_HOST}:${BFF_PORT}`,
      `  - Workbench Client: http://127.0.0.1:${WEB_PORT}`,
      "",
    ].join("\n"),
  );

  return { children, shutdownAll };
}

const isDirectRun =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === CURRENT_FILE;

if (isDirectRun) {
  startWorkbenchStack();
}
