import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { extractReasonCodes, recordGateEvent, telemetryFile } from "./harness/gate-telemetry.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = new Date("2026-11-28T12:00:00Z");

function tmpEnv(extra = {}) {
  return { PCR_GATE_LOG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "gate-tel-")), ...extra };
}

function readLines(env) {
  return fs
    .readFileSync(telemetryFile(env, NOW), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
}

test("records one JSON line per event into a monthly file", () => {
  const env = tmpEnv();
  assert.equal(
    recordGateEvent(
      { source: "s", gate: "g", status: "pass", duration_ms: 5 },
      { env, now: NOW, cwd: ROOT },
    ),
    true,
  );
  recordGateEvent({ source: "s", gate: "g2", status: "fail" }, { env, now: NOW, cwd: ROOT });
  const lines = readLines(env);
  assert.equal(path.basename(telemetryFile(env, NOW)), "gates-2026-11.jsonl");
  assert.deepEqual(
    lines.map((l) => [l.gate, l.status]),
    [
      ["g", "pass"],
      ["g2", "fail"],
    ],
  );
  assert.equal(lines[0].ts, NOW.toISOString());
});

test("without PCR_GATE_LOG_DIR the log stays inside the project, git-ignored", () => {
  const file = telemetryFile({}, NOW);
  assert.equal(file, path.join(ROOT, ".agents/harness/logs/gates-2026-11.jsonl"));
  const ignored = spawnSync("git", ["check-ignore", "-q", file], { cwd: ROOT });
  assert.equal(ignored.status, 0);
});

test("PCR_GATE_TELEMETRY=0 disables recording", () => {
  const env = tmpEnv({ PCR_GATE_TELEMETRY: "0" });
  assert.equal(
    recordGateEvent({ source: "s", gate: "g", status: "pass" }, { env, now: NOW, cwd: ROOT }),
    false,
  );
  assert.equal(fs.existsSync(telemetryFile(env, NOW)), false);
});

test("an unwritable log location never throws", () => {
  const blocker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gate-tel-")), "file");
  fs.writeFileSync(blocker, "");
  const env = { PCR_GATE_LOG_DIR: path.join(blocker, "sub") };
  assert.equal(
    recordGateEvent({ source: "s", gate: "g", status: "fail" }, { env, now: NOW, cwd: ROOT }),
    false,
  );
});

test("only upper-case reason codes are extracted, never free text", () => {
  const output =
    "HARNESS_PATH_MISSING foo: secret body text https://example.com/x\nERROR plain\nHARNESS_PATH_MISSING again";
  assert.deepEqual(extractReasonCodes(output), ["HARNESS_PATH_MISSING"]);
  assert.equal(
    extractReasonCodes(Array.from({ length: 20 }, (_, i) => `CODE_${i}`).join(" ")).length,
    10,
  );
});

test("a guard denial is recorded with its policy name and without the command", () => {
  const {
    PCR_ALLOW_REFEREE_EDIT: _allow,
    PCR_AGENT_ROLE: _role,
    PCR_GATE_TELEMETRY: _off,
    ...base
  } = process.env;
  const env = {
    ...base,
    ...tmpEnv(),
    PCR_REFEREE_TOKEN_PATH_OVERRIDE: path.join(os.tmpdir(), "pcr-none.json"),
  };
  const secret = "git push --force origin main # TOKEN_SHOULD_NOT_BE_LOGGED";
  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/harness/guard-pre-tool.mjs")], {
    cwd: ROOT,
    input: JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: secret } } }),
    encoding: "utf8",
    env,
  });
  assert.equal(JSON.parse(res.stdout.trim()).decision, "deny");
  const file = telemetryFile(env, new Date());
  const raw = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(raw, /TOKEN_SHOULD_NOT_BE_LOGGED|origin main/);
  const last = raw
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .at(-1);
  assert.deepEqual(
    [last.source, last.status, last.policy, last.tool],
    ["guard", "deny", "Harness Policy", "run_command"],
  );
});
