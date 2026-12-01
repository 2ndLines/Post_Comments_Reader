#!/usr/bin/env node
/**
 * Automated Verify-Red Gate (B-VER-01).
 * Proves newly added or modified tests actually FAIL against the base revision
 * before passing on head, blocking vacuous/tautological tests that pass regardless of implementation.
 *
 * Usage:
 *   node scripts/harness/verify-red.mjs --base main --head HEAD [--verify-green]
 *   node scripts/harness/verify-red.mjs --repo <dir> --base <ref> --head <ref> [--files a.test.mjs]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RUNNABLE_TEST_RE = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.(?:ts|tsx|js|mjs))$/;

function cleanGitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runGit(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${res.stderr || res.stdout}`);
  }
  return res.stdout || '';
}

function readPackageName(pkgDir) {
  const pkgJson = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pkgJson)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgJson, 'utf8')).name ?? null;
  } catch {
    return null;
  }
}

export function resolveTestCommand(worktreeDir, relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.endsWith('.test.mjs') || norm.endsWith('.test.js')) {
    return { cmd: process.execPath, args: ['--test', norm], cwd: worktreeDir };
  }

  const workspacePrefixes = [
    'apps/server',
    'apps/admin-web',
    'apps/testbench/runner',
    'apps/testbench/web'
  ];
  for (const prefix of workspacePrefixes) {
    if (norm.startsWith(`${prefix}/`)) {
      const pkgName = readPackageName(path.join(worktreeDir, prefix));
      if (pkgName) {
        const subRel = norm.slice(prefix.length + 1);
        return {
          cmd: 'pnpm',
          args: ['--filter', pkgName, 'exec', 'vitest', 'run', subRel],
          cwd: worktreeDir
        };
      }
    }
  }

  const pkgMatch = norm.match(/^(packages\/[^/]+)\/(.+)$/);
  if (pkgMatch) {
    const pkgName = readPackageName(path.join(worktreeDir, pkgMatch[1]));
    if (pkgName) {
      return {
        cmd: 'pnpm',
        args: ['--filter', pkgName, 'exec', 'vitest', 'run', pkgMatch[2]],
        cwd: worktreeDir
      };
    }
  }

  return {
    cmd: process.execPath,
    args: ['--experimental-transform-types', '--no-warnings', '--test', norm],
    cwd: worktreeDir
  };
}

function symlinkNodeModules(sourceRepo, targetWorktree) {
  const createdLinks = [];
  const linkIfNeeded = (relDir) => {
    const src = path.join(sourceRepo, relDir, 'node_modules');
    const dstParent = path.join(targetWorktree, relDir);
    const dst = path.join(dstParent, 'node_modules');
    if (fs.existsSync(src) && fs.existsSync(dstParent) && !fs.existsSync(dst)) {
      fs.symlinkSync(src, dst, 'dir');
      createdLinks.push(dst);
    }
  };

  linkIfNeeded('.');
  for (const relDir of [
    'apps/server',
    'apps/admin-web',
    'apps/testbench/runner',
    'apps/testbench/web'
  ]) {
    linkIfNeeded(relDir);
  }
  const packagesDir = path.join(sourceRepo, 'packages');
  if (fs.existsSync(packagesDir)) {
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        linkIfNeeded(path.join('packages', entry.name));
      }
    }
  }
  return createdLinks;
}

function collectChangedTestFiles(repoDir, baseRef, headRef, explicitFiles) {
  if (Array.isArray(explicitFiles) && explicitFiles.length > 0) {
    return explicitFiles
      .map((f) => f.trim().replace(/\\/g, '/'))
      .filter((f) => f && RUNNABLE_TEST_RE.test(f));
  }
  const out = runGit(['diff', '--name-only', '--diff-filter=AM', `${baseRef}..${headRef}`], repoDir);
  return out
    .split('\n')
    .map((l) => l.trim().replace(/\\/g, '/'))
    .filter((f) => f && RUNNABLE_TEST_RE.test(f));
}

function readHeadFileContent(repoDir, headRef, relPath) {
  const res = spawnSync('git', ['show', `${headRef}:${relPath}`], {
    cwd: repoDir,
    encoding: 'utf8',
    env: cleanGitEnv()
  });
  if (res.status !== 0) {
    throw new Error(`Unable to read ${headRef}:${relPath}: ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function runTestSpec(spec) {
  const startedMs = Date.now();
  const res = spawnSync(spec.cmd, spec.args, {
    cwd: spec.cwd,
    encoding: 'utf8',
    env: { ...cleanGitEnv(), FORCE_COLOR: '0', PCR_GATE_TELEMETRY: '0' },
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024
  });
  return {
    status: res.status,
    duration_ms: Date.now() - startedMs,
    output_tail: `${res.stdout ?? ''}\n${res.stderr ?? ''}`
      .split('\n')
      .map((l) => l.trimEnd())
      .filter(Boolean)
      .slice(-15)
      .join('\n')
  };
}

export function verifyRed({
  repoDir = ROOT,
  baseRef = 'HEAD~1',
  headRef = 'HEAD',
  explicitFiles = null,
  verifyGreen = false
}) {
  const testFiles = collectChangedTestFiles(repoDir, baseRef, headRef, explicitFiles);
  if (testFiles.length === 0) {
    return {
      ok: true,
      status: 'SKIPPED_NO_TEST_CHANGES',
      base: baseRef,
      head: headRef,
      checked: [],
      failures: []
    };
  }

  const tmpBaseParent = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr_verify_red_'));
  const tmpWt = path.join(tmpBaseParent, 'base_wt');
  const tmpHeadWt = path.join(tmpBaseParent, 'head_wt');
  const results = [];
  const failures = [];
  let createdLinks = [];
  let headLinks = [];

  try {
    runGit(['worktree', 'add', '--detach', tmpWt, baseRef], repoDir);
    createdLinks = symlinkNodeModules(repoDir, tmpWt);
    if (verifyGreen) {
      runGit(['worktree', 'add', '--detach', tmpHeadWt, headRef], repoDir);
      headLinks = symlinkNodeModules(repoDir, tmpHeadWt);
    }

    for (const relPath of testFiles) {
      const content = readHeadFileContent(repoDir, headRef, relPath);
      const targetAbs = path.join(tmpWt, relPath);
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      fs.writeFileSync(targetAbs, content, 'utf8');

      const baseSpec = resolveTestCommand(tmpWt, relPath);
      const baseRun = runTestSpec(baseSpec);
      const redOnBase = baseRun.status !== 0;

      const entry = {
        file: relPath,
        base_exit: baseRun.status,
        red_on_base: redOnBase,
        base_duration_ms: baseRun.duration_ms
      };

      if (!redOnBase) {
        failures.push({
          code: 'FALSE_GREEN_ON_BASE',
          file: relPath,
          message: `Test "${relPath}" passed on base "${baseRef}" (exit 0); expected RED failure before implementation.`
        });
      }

      if (verifyGreen) {
        const headSpec = resolveTestCommand(tmpHeadWt, relPath);
        const headRun = runTestSpec(headSpec);
        entry.head_exit = headRun.status;
        entry.green_on_head = headRun.status === 0;
        if (headRun.status !== 0) {
          failures.push({
            code: 'FAILED_ON_HEAD',
            file: relPath,
            message: `Test "${relPath}" failed on head "${headRef}" (exit ${headRun.status}).`
          });
        }
      }

      results.push(entry);
    }
  } finally {
    for (const link of [...createdLinks, ...headLinks]) {
      try {
        fs.unlinkSync(link);
      } catch {
        // Best-effort symlink cleanup before worktree removal
      }
    }
    spawnSync('git', ['worktree', 'remove', '--force', tmpWt], {
      cwd: repoDir,
      encoding: 'utf8',
      env: cleanGitEnv()
    });
    if (verifyGreen) {
      spawnSync('git', ['worktree', 'remove', '--force', tmpHeadWt], {
        cwd: repoDir,
        encoding: 'utf8',
        env: cleanGitEnv()
      });
    }
    fs.rmSync(tmpBaseParent, { recursive: true, force: true });
  }

  return {
    ok: failures.length === 0,
    status: failures.length === 0 ? 'RED_VERIFIED' : 'VERIFY_RED_FAILED',
    base: baseRef,
    head: headRef,
    checked: results,
    failures
  };
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith('--')) return null;
  return val;
}

function main() {
  const argv = process.argv.slice(2);
  const repoDir = path.resolve(readFlag(argv, '--repo') ?? ROOT);
  const baseRef = readFlag(argv, '--base') ?? 'HEAD~1';
  const headRef = readFlag(argv, '--head') ?? 'HEAD';
  const filesArg = readFlag(argv, '--files');
  const explicitFiles = filesArg ? filesArg.split(',').map((s) => s.trim()).filter(Boolean) : null;
  const verifyGreen = argv.includes('--verify-green');

  const verdict = verifyRed({ repoDir, baseRef, headRef, explicitFiles, verifyGreen });
  console.log(JSON.stringify(verdict, null, 2));
  if (!verdict.ok) {
    for (const f of verdict.failures) {
      console.error(`[${f.code}] ${f.message}`);
    }
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
