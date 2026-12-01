#!/usr/bin/env node
/**
 * Claude Code hook adapter for the project harness (.claude/settings.json).
 *
 *   pre  (PreToolUse: Bash|Write|Edit|MultiEdit) -> scripts/harness/guard-pre-tool.mjs
 *        Translates Claude Code's {tool_name, tool_input, cwd} into the guard's
 *        {toolCall:{name,args}} payload. A guard "deny" blocks the tool (exit 2, reason on stderr).
 *   post (PostToolUse: Write|Edit|MultiEdit)    -> scripts/lint-redlines.mjs --files <path>
 *        Redline violations are fed back to Claude (exit 2) instead of being discarded.
 *
 * The guard itself is unchanged and stays the single source of policy for every agent runtime.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2];

let raw = '';
for await (const chunk of process.stdin) raw += chunk;

let input = {};
if (raw.trim()) {
  try {
    input = JSON.parse(raw);
  } catch {
    process.stderr.write('Harness Policy: Malformed Claude Code hook payload (fail-closed).\n');
    process.exit(mode === 'pre' ? 2 : 0);
  }
}

const toolName = String(input.tool_name ?? '');
const toolInput = input.tool_input ?? {};
const cwd = input.cwd || ROOT;

function toGuardCall() {
  switch (toolName) {
    case 'Bash':
      return { name: 'run_command', args: { CommandLine: String(toolInput.command ?? '') } };
    case 'Write':
      return { name: 'write_file', args: { Path: toolInput.file_path, Content: String(toolInput.content ?? '') } };
    case 'Edit':
      return { name: 'edit_file', args: { Path: toolInput.file_path, Replacement: String(toolInput.new_string ?? '') } };
    case 'MultiEdit': {
      const replacement = (toolInput.edits ?? []).map((e) => String(e.new_string ?? '')).join('\n');
      return { name: 'edit_file', args: { Path: toolInput.file_path, Replacement: replacement } };
    }
    default:
      return null;
  }
}

function runPre() {
  const toolCall = toGuardCall();
  if (toolCall === null) return 0;
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts/harness/guard-pre-tool.mjs')], {
    cwd: ROOT,
    input: JSON.stringify({ toolCall, cwd }),
    encoding: 'utf8',
    timeout: 5_000
  });
  if (res.error || res.status !== 0) {
    process.stderr.write(
      `Harness Policy: guard-pre-tool execution failed (fail-closed, status=${res.status ?? 'error'}).\n`
    );
    return 2;
  }
  let decision;
  try {
    decision = JSON.parse(String(res.stdout).trim().split('\n').pop() || '');
  } catch {
    process.stderr.write('Harness Policy: Unparseable guard-pre-tool output (fail-closed).\n');
    return 2;
  }
  if (decision?.decision !== 'allow') {
    process.stderr.write(`${decision?.reason ?? 'Blocked by project harness guard.'}\n`);
    return 2;
  }
  return 0;
}

function runPost() {
  const filePath = toolInput.file_path;
  if (!filePath) return 0;
  const abs = path.resolve(cwd, String(filePath));
  const relPath = path.relative(ROOT, abs).replace(/\\/g, '/');
  if (!relPath || relPath.startsWith('..') || !fs.existsSync(abs)) return 0;
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts/lint-redlines.mjs'), '--files', relPath], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 5_000
  });
  if (res.status === 0 || res.status === null) return 0;
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-20).join('\n');
  process.stderr.write(`Redline violation in ${relPath} (fix before continuing):\n${output}\n`);
  return 2;
}

process.exit(mode === 'pre' ? runPre() : mode === 'post' ? runPost() : 0);
