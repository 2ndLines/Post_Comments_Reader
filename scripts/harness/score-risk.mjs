#!/usr/bin/env node
/**
 * Deterministic Diff-Based Risk Scorer (B-ORC-01).
 * Single source of truth: `.agents/harness/risk-map.json`.
 * Strict monotonic escalation (LOW -> MEDIUM -> CRITICAL); never downgrades.
 *
 * Usage:
 *   node scripts/harness/score-risk.mjs --files a.ts,b.ts
 *   node scripts/harness/score-risk.mjs --staged
 *   node scripts/harness/score-risk.mjs --base main --head HEAD
 *   node scripts/harness/score-risk.mjs --list-modules
 *   node scripts/harness/score-risk.mjs --staged --check-guard-changed
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_RISK_MAP_PATH = path.join(ROOT, '.agents/harness/risk-map.json');
const TIER_RANK = { LOW: 0, MEDIUM: 1, CRITICAL: 2 };
const ASSERTION_LINE_RE =
  /(\bexpect\s*\(|#expect\s*\(|#require\s*\(|\bassert(?:\.\w+)?\s*\(|\bXCTAssert)/;

function cleanGitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  return env;
}

function normalizeRel(filePath) {
  return String(filePath ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isTestFilePath(relPath) {
  const norm = normalizeRel(relPath);
  return (
    norm.startsWith('ios/Tests/') ||
    /(?:^|\/)tests\//.test(norm) ||
    norm.startsWith('eval/') ||
    norm.startsWith('evals/') ||
    /\.(?:test|spec|int)\.(?:ts|tsx|js|mjs)$/.test(norm) ||
    /Tests\.swift$/.test(norm)
  );
}

export function loadRiskMap(mapPath = DEFAULT_RISK_MAP_PATH) {
  return JSON.parse(fs.readFileSync(mapPath, 'utf8'));
}

function matchesTierSpec(norm, spec) {
  const exact = spec?.exact_paths ?? [];
  if (exact.includes(norm)) return { matched: true, rule: norm };
  for (const prefix of spec?.path_prefixes ?? []) {
    if (norm === prefix.slice(0, -1) || norm.startsWith(prefix)) {
      return { matched: true, rule: prefix };
    }
  }
  return { matched: false, rule: null };
}

export function classifyFile(relPath, riskMap) {
  const norm = normalizeRel(relPath);
  for (const tier of ['CRITICAL', 'MEDIUM', 'LOW']) {
    const hit = matchesTierSpec(norm, riskMap.tiers?.[tier]);
    if (hit.matched) {
      return { file: norm, tier, rule: hit.rule };
    }
  }
  return {
    file: norm,
    tier: riskMap.default_unmatched_tier ?? 'MEDIUM',
    rule: 'DEFAULT_UNMATCHED'
  };
}

function topDomainOf(norm) {
  const parts = norm.split('/').filter(Boolean);
  if (parts.length === 0) return 'root';
  if (parts[0] === 'apps' || parts[0] === 'packages') {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0];
  }
  return parts[0];
}

export function scoreChanges({
  files = [],
  deletedFiles = [],
  assertionNetDelta = 0,
  riskMap = loadRiskMap()
}) {
  const uniqueFiles = [...new Set(files.map(normalizeRel).filter(Boolean))].sort();
  const uniqueDeleted = [...new Set(deletedFiles.map(normalizeRel).filter(Boolean))].sort();
  const classifications = uniqueFiles.map((f) => classifyFile(f, riskMap));

  let tier = 'LOW';
  const reasons = [];
  const escalate = (nextTier, code, detail) => {
    if (TIER_RANK[nextTier] > TIER_RANK[tier]) {
      tier = nextTier;
    }
    reasons.push({ code, tier: nextTier, detail });
  };

  for (const item of classifications) {
    if (TIER_RANK[item.tier] > 0) {
      escalate(item.tier, 'PATH_TIER_MATCH', `${item.file} -> ${item.tier} (${item.rule})`);
    }
  }

  const nonTestFiles = uniqueFiles.filter((f) => !isTestFilePath(f));
  const maxNonTest = riskMap.auto_merge_policy?.max_non_test_files_for_low ?? 15;
  if (nonTestFiles.length > maxNonTest) {
    escalate(
      'MEDIUM',
      'BLAST_RADIUS_FILE_COUNT',
      `${nonTestFiles.length} non-test files exceeds LOW limit (${maxNonTest})`
    );
  }

  const topDomains = new Set(nonTestFiles.map(topDomainOf));
  const maxDomains = riskMap.auto_merge_policy?.max_top_domains_for_low ?? 2;
  if (topDomains.size > maxDomains) {
    escalate(
      'MEDIUM',
      'BLAST_RADIUS_DOMAIN_COUNT',
      `${topDomains.size} top domains (${[...topDomains].join(', ')}) exceeds LOW limit (${maxDomains})`
    );
  }

  const deletedTests = uniqueDeleted.filter(isTestFilePath);
  if (deletedTests.length > 0) {
    escalate('MEDIUM', 'TEST_FILE_DELETED', `deleted test file(s): ${deletedTests.join(', ')}`);
  }

  if (Number.isFinite(assertionNetDelta) && assertionNetDelta < 0) {
    escalate(
      'MEDIUM',
      'TEST_ASSERTION_NET_SHRINK',
      `net assertion delta in modified test files is ${assertionNetDelta}`
    );
  }

  const policy = riskMap.auto_merge_policy ?? {};
  const tierConfig = riskMap.tiers?.[tier] ?? {};
  const autoMergeLocalMain =
    uniqueFiles.length > 0 &&
    tier === (policy.enabled_tier ?? 'LOW') &&
    Boolean(tierConfig.auto_merge_local_main) &&
    deletedTests.length === 0 &&
    assertionNetDelta >= 0;

  return {
    tier,
    auto_merge_local_main: autoMergeLocalMain,
    target_branch: policy.target_branch ?? 'main',
    push_remote: Boolean(policy.push_remote),
    scope_profile: policy.scope_profile ?? 'standard',
    requires_adversarial_review: Boolean(tierConfig.requires_adversarial_review),
    requires_verify_red: Boolean(tierConfig.requires_verify_red),
    requires_full_gate: Boolean(tierConfig.requires_full_gate),
    file_count: uniqueFiles.length,
    non_test_file_count: nonTestFiles.length,
    assertion_net_delta: assertionNetDelta,
    reasons,
    files: classifications
  };
}

export function matchCommitGuardFiles(files, riskMap = loadRiskMap()) {
  const regexes = (riskMap.commit_msg_guard_patterns ?? []).map((p) => new RegExp(p));
  return [...new Set(files.map(normalizeRel).filter(Boolean))]
    .filter((f) => regexes.some((re) => re.test(f)))
    .sort();
}

function runGit(args, repoDir) {
  const res = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8', env: cleanGitEnv() });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout || '';
}

function computeTestAssertionDelta(diffText) {
  let inTestFile = false;
  let delta = 0;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('+++ b/')) {
      inTestFile = isTestFilePath(line.slice(6));
      continue;
    }
    if (line.startsWith('+++ /dev/null') || line.startsWith('--- ')) {
      continue;
    }
    if (!inTestFile) continue;
    if (line.startsWith('+') && ASSERTION_LINE_RE.test(line.slice(1))) {
      delta += 1;
    } else if (line.startsWith('-') && ASSERTION_LINE_RE.test(line.slice(1))) {
      delta -= 1;
    }
  }
  return delta;
}

function collectGitChanges({ repoDir, staged, baseRef, headRef }) {
  const diffRange = staged ? ['--cached'] : [`${baseRef}...${headRef}`];
  const nameStatusOut = runGit(['diff', '--name-status', ...diffRange], repoDir);
  const files = [];
  const deletedFiles = [];
  for (const line of nameStatusOut.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('\t');
    const status = parts[0] ?? '';
    const rel = parts[parts.length - 1] ?? '';
    if (!rel) continue;
    files.push(rel);
    if (status.startsWith('D')) {
      deletedFiles.push(rel);
    }
  }
  const unifiedDiff = runGit(['diff', '-U0', ...diffRange], repoDir);
  const assertionNetDelta = computeTestAssertionDelta(unifiedDiff);
  return { files, deletedFiles, assertionNetDelta };
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith('--')) return null;
  return val;
}

function listModules(riskMap) {
  const rows = [];
  for (const tier of ['CRITICAL', 'MEDIUM', 'LOW']) {
    const spec = riskMap.tiers?.[tier] ?? {};
    for (const p of spec.path_prefixes ?? []) rows.push({ tier, kind: 'prefix', path: p });
    for (const p of spec.exact_paths ?? []) rows.push({ tier, kind: 'exact', path: p });
  }
  return rows;
}

function main() {
  const argv = process.argv.slice(2);
  const mapPath = readFlag(argv, '--risk-map') ?? DEFAULT_RISK_MAP_PATH;
  const repoDir = path.resolve(readFlag(argv, '--repo') ?? ROOT);
  const riskMap = loadRiskMap(mapPath);

  if (argv.includes('--list-modules')) {
    console.log(JSON.stringify({ version: riskMap.version, policy: riskMap.auto_merge_policy, modules: listModules(riskMap) }, null, 2));
    return;
  }

  const filesArg = readFlag(argv, '--files');
  const staged = argv.includes('--staged');
  const baseRef = readFlag(argv, '--base') ?? 'main';
  const headRef = readFlag(argv, '--head') ?? 'HEAD';

  let changes;
  if (filesArg !== null) {
    changes = {
      files: filesArg.split(',').map((s) => s.trim()).filter(Boolean),
      deletedFiles: [],
      assertionNetDelta: 0
    };
  } else {
    changes = collectGitChanges({ repoDir, staged, baseRef, headRef });
  }

  if (argv.includes('--check-guard-changed')) {
    const guardFiles = matchCommitGuardFiles(changes.files.filter((f) => !changes.deletedFiles.includes(f)), riskMap);
    if (guardFiles.length > 0) {
      process.stdout.write(`${guardFiles.join('\n')}\n`);
    }
    return;
  }

  const result = scoreChanges({ ...changes, riskMap });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
