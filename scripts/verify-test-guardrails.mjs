#!/usr/bin/env node
/**
 * Test & architecture guardrails (deterministic, no network, < 2 s).
 *
 * Each check encodes a lesson from a real incident (see .agents/mistakes/MISTAKE_LEDGER.md).
 * Ratcheted checks compare against scripts/guardrails/baseline.json: a NEW gap fails, and a
 * baseline entry that is now covered also fails until it is removed (the baseline only shrinks).
 *
 *   node scripts/verify-test-guardrails.mjs                 # verify
 *   node scripts/verify-test-guardrails.mjs --write-baseline # regenerate ratchet baseline (humans only)
 *   node scripts/verify-test-guardrails.mjs --only G1,G3     # subset
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordGateEvent } from './harness/gate-telemetry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = path.join(ROOT, 'scripts/guardrails/baseline.json');
const WRITE_BASELINE = process.argv.includes('--write-baseline');
const onlyIdx = process.argv.indexOf('--only');
const ONLY = onlyIdx >= 0 ? new Set(String(process.argv[onlyIdx + 1] ?? '').split(',')) : null;

const SERVER_TESTS = path.join(ROOT, 'apps/server/tests');
const CONTRACT_SUITE = path.join(SERVER_TESTS, 'int/database-port-contract.int.ts');
const UOW = path.join(ROOT, 'apps/server/src/platform/db/uow.ts');
const SCHEMA = path.join(ROOT, 'apps/server/src/platform/db/schema.ts');
const POSTGRES_DB = path.join(ROOT, 'apps/server/src/platform/db/postgres-db.ts');
const PROJECT_YML = path.join(ROOT, 'ios/project.yml');
const IOS_TESTS = path.join(ROOT, 'ios/Tests');
const LOCKFILE = path.join(ROOT, 'pnpm-lock.yaml');
const NIGHTLY = path.join(ROOT, 'scripts/nightly-local.sh');

const WARNINGS_EXCEPTION_ALLOWLIST = new Set(['StoreKitTests', 'StoreKitTestsIntl']);
const REAL_DEPENDENCY_MARKER =
  /\b(PostgreSqlContainer|GenericContainer|PostgresServerDatabase|IoRedisAdapter)\b/;
const DOUBLE_TYPE_MARKER = /\b(Mock|Stub|Fake|InMemory)[A-Z]\w*/;

// ---------------------------------------------------------------- helpers
const rel = (abs) => path.relative(ROOT, abs);
const read = (abs) => fs.readFileSync(abs, 'utf8');

function walk(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'DerivedData') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return {};
  return JSON.parse(read(BASELINE_PATH));
}

function ratchet(id, current, baseline, label) {
  const allowed = new Set(baseline[id] ?? []);
  const errors = [];
  for (const item of current) {
    if (!allowed.has(item)) errors.push(`${label}: ${item}`);
  }
  const currentSet = new Set(current);
  for (const item of allowed) {
    if (!currentSet.has(item)) {
      errors.push(`now covered, remove from baseline (${id}): ${item}`);
    }
  }
  return errors;
}

function loadRoutes() {
  const script = `
    const m = await import(${JSON.stringify(path.join(ROOT, 'packages/contracts/src/routes.ts'))});
    const pick = (o) => Object.values(o).map(({ id, method, path, hmacRequired, debugOnly }) =>
      ({ id, method, path, hmacRequired, debugOnly: Boolean(debugOnly) }));
    process.stdout.write(JSON.stringify({ client: pick(m.CLIENT_ROUTE_BY_ID), admin: pick(m.ADMIN_ROUTE_BY_ID) }));
  `;
  const res = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', script],
    { cwd: ROOT, encoding: 'utf8' }
  );
  if (res.status !== 0) throw new Error(`cannot load route contracts:\n${res.stderr}`);
  return JSON.parse(res.stdout);
}

function routePattern(routePath) {
  const escaped = routePath
    .split('/')
    .map((seg) => (seg.startsWith(':') ? '[^/\'"`\\s?]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`${escaped}(?![A-Za-z0-9_/-])`);
}

function yamlTargetBlocks(yml) {
  const targetsStart = yml.indexOf('\ntargets:\n');
  const schemesStart = yml.indexOf('\nschemes:\n');
  const section = yml.slice(targetsStart, schemesStart > 0 ? schemesStart : undefined);
  const blocks = new Map();
  const re = /^ {2}([A-Za-z0-9_]+):\n([\s\S]*?)(?=^ {2}[A-Za-z0-9_]+:\n|(?![\s\S]))/gm;
  for (const m of section.matchAll(re)) blocks.set(m[1], m[2]);
  return blocks;
}

function yamlSchemeTestTargets(yml, scheme) {
  const schemes = yml.slice(yml.indexOf('\nschemes:\n'));
  const start = schemes.search(new RegExp(`^ {2}${scheme}:\\n`, 'm'));
  if (start < 0) return [];
  const rest = schemes.slice(start + 1);
  const next = rest.search(/^ {2}[A-Za-z0-9_]+:\n/m);
  const block = next > 0 ? rest.slice(0, next) : rest;
  const testIdx = block.indexOf('\n    test:\n');
  if (testIdx < 0) return [];
  const testBlock = block.slice(testIdx);
  return [...testBlock.matchAll(/^ {8}- (?:name: )?([A-Za-z0-9_]+)\s*$/gm)].map((m) => m[1]);
}

// ---------------------------------------------------------------- checks
const CHECKS = [
  {
    id: 'G1',
    title: 'Every DbTransactionPort method has a dual-backend contract case',
    ratchet: true,
    run() {
      const uow = read(UOW);
      const body = uow.slice(uow.indexOf('export interface DbTransactionPort'));
      const iface = body.slice(0, body.indexOf('\n}\n'));
      const methods = [...iface.matchAll(/^\s{2}([a-zA-Z]+)\(/gm)].map((m) => m[1]);
      const suite = fs.existsSync(CONTRACT_SUITE) ? read(CONTRACT_SUITE) : '';
      return methods.filter((m) => !new RegExp(`\\.${m}\\(`).test(suite)).sort();
    },
    label: 'port method without contract case'
  },
  {
    id: 'G2',
    title: 'Test names are honest about real vs. doubled dependencies',
    run() {
      const errors = [];
      for (const file of walk(path.join(SERVER_TESTS, 'int'), (f) => /\.(ts|mjs)$/.test(f))) {
        if (!REAL_DEPENDENCY_MARKER.test(read(file))) {
          errors.push(`${rel(file)} lives in tests/int but never touches a real dependency`);
        }
        if (/\.test\.ts$/.test(file)) {
          errors.push(`${rel(file)} must use the *.int.ts suffix (anti-false-green shim collects *.test.ts)`);
        }
      }
      for (const file of walk(SERVER_TESTS, (f) => /\.int\.(test\.)?ts$/.test(f))) {
        if (!file.startsWith(path.join(SERVER_TESTS, 'int') + path.sep)) {
          errors.push(`${rel(file)} is named *.int.* but is outside tests/int`);
        }
      }
      for (const file of walk(IOS_TESTS, (f) => f.endsWith('.swift'))) {
        const src = read(file);
        const declaresIntegration = /IntegrationTests\b/.test(path.basename(file)) ||
          /\b(struct|class|final class)\s+\w+IntegrationTests\b/.test(src);
        if (declaresIntegration && DOUBLE_TYPE_MARKER.test(src)) {
          errors.push(`${rel(file)} is named *IntegrationTests but uses test doubles -> *ComponentTests`);
        }
      }
      return errors;
    }
  },
  {
    id: 'G3',
    title: 'Every client/admin route is exercised over HTTP by at least one test',
    ratchet: true,
    run(ctx) {
      const corpus = ctx.httpTestCorpus();
      return [...ctx.routes.client, ...ctx.routes.admin]
        .filter((r) => !r.debugOnly)
        .filter((r) => !routePattern(r.path).test(corpus) && !corpus.includes(`.${r.id}.path`))
        .map((r) => `${r.method} ${r.path}`)
        .sort();
    },
    label: 'route without an HTTP-level test'
  },
  {
    id: 'G4',
    title: 'Every HMAC-signed route has a must-fail 401 case',
    ratchet: true,
    run(ctx) {
      return ctx.routes.client
        .filter((r) => r.hmacRequired)
        .filter((r) => !ctx.httpTestFiles().some((f) => {
          const src = ctx.fileText(f);
          return (routePattern(r.path).test(src) || src.includes(`.${r.id}.path`)) && /\b401\b/.test(src);
        }))
        .map((r) => `${r.method} ${r.path}`)
        .sort();
    },
    label: 'signed route without a 401 negative case'
  },
  {
    id: 'G5',
    title: 'iOS unit tests run under both CN and Intl hosts; module names match',
    run() {
      const yml = read(PROJECT_YML);
      const blocks = yamlTargetBlocks(yml);
      const errors = [];
      const cnSchemeTests = new Set(yamlSchemeTestTargets(yml, 'PostCommentsReaderCN'));
      const intlSchemeTests = new Set(yamlSchemeTestTargets(yml, 'PostCommentsReaderIntl'));
      for (const [name, block] of blocks) {
        if (!/type: bundle\.unit-test/.test(block) || !/target: PostCommentsReaderCN\b/.test(block)) continue;
        const twin = `${name}Intl`;
        const twinBlock = blocks.get(twin);
        if (!twinBlock) { errors.push(`${name} has no Intl-hosted twin ${twin}`); continue; }
        if (!/target: PostCommentsReaderIntl\b/.test(twinBlock)) errors.push(`${twin} is not hosted by PostCommentsReaderIntl`);
        const src = block.match(/- path: (Tests\/\S+)/)?.[1];
        if (src && !twinBlock.includes(`- path: ${src}`)) errors.push(`${twin} does not compile ${src}`);
        if (!cnSchemeTests.has(name)) errors.push(`${name} missing from PostCommentsReaderCN test targets`);
        if (!intlSchemeTests.has(twin)) errors.push(`${twin} missing from PostCommentsReaderIntl test targets`);
      }
      const moduleOf = (t) => blocks.get(t)?.match(/PRODUCT_MODULE_NAME: (\S+)/)?.[1];
      if (moduleOf('PostCommentsReaderCN') !== moduleOf('PostCommentsReaderIntl')) {
        errors.push('PostCommentsReaderCN and PostCommentsReaderIntl must share PRODUCT_MODULE_NAME');
      }
      return errors;
    }
  },
  {
    id: 'G6',
    title: 'SWIFT_TREAT_WARNINGS_AS_ERRORS: NO only in allowlisted targets',
    run() {
      const errors = [];
      for (const [name, block] of yamlTargetBlocks(read(PROJECT_YML))) {
        if (/SWIFT_TREAT_WARNINGS_AS_ERRORS: NO/.test(block) && !WARNINGS_EXCEPTION_ALLOWLIST.has(name)) {
          errors.push(`${name} disables warnings-as-errors (allowlist: ${[...WARNINGS_EXCEPTION_ALLOWLIST].join(', ')})`);
        }
      }
      return errors;
    }
  },
  {
    id: 'G7',
    title: 'Lockfile resolves a single vitest peer variant per version',
    run() {
      const counts = new Map();
      for (const m of read(LOCKFILE).matchAll(/^ {2}vitest@([0-9.]+)\(/gm)) {
        counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
      }
      return [...counts].filter(([, n]) => n > 1)
        .map(([v, n]) => `vitest@${v} has ${n} peer variants -> run \`pnpm dedupe\` (split vitest/vite breaks UserConfig types)`);
    }
  },
  {
    id: 'G8',
    title: 'No focused / silently skipped / reasonless disabled tests',
    run() {
      const errors = [];
      const tsTests = walk(ROOT, (f) => /\/(tests|eval)\/.*\.(test|int)\.(ts|tsx|mjs)$|\/eval\/[^/]+\.mjs$/.test(f));
      for (const file of tsTests) {
        read(file).split('\n').forEach((line, i) => {
          if (/\b(it|test|describe)\.(only|skip|todo)\(/.test(line)) errors.push(`${rel(file)}:${i + 1} ${line.trim()}`);
        });
      }
      for (const file of walk(IOS_TESTS, (f) => f.endsWith('.swift'))) {
        read(file).split('\n').forEach((line, i) => {
          if (/\.disabled\(\s*\)/.test(line) || /\.disabled\(\s*if:/.test(line) && !/\.disabled\(\s*if:[^,]+,\s*"/.test(line)) {
            errors.push(`${rel(file)}:${i + 1} .disabled needs a reason string`);
          }
        });
      }
      return errors;
    }
  },
  {
    id: 'G9',
    title: 'Suites driving system services carry a time limit',
    run() {
      return walk(IOS_TESTS, (f) => f.endsWith('.swift'))
        .filter((f) => /^import StoreKitTest\b/m.test(read(f)) && !/\.timeLimit\(/.test(read(f)))
        .map((f) => `${rel(f)} imports StoreKitTest without .timeLimit(...)`);
    }
  },
  {
    id: 'G10',
    title: 'Targeted ON CONFLICT only on tables with a single unique key',
    run() {
      const schema = read(SCHEMA);
      const uniqueCount = new Map();
      const tableRe = /export const (\w+) = pgTable\(\s*"[^"]+",\s*\{([\s\S]*?)\n\s*\}(?:,\s*\([^)]*\)\s*=>\s*(?:\[|\(?\{)([\s\S]*?)\]?\)?\s*)?\);/g;
      for (const m of schema.matchAll(tableRe)) {
        const cols = m[2] ?? '';
        const extra = m[3] ?? '';
        const n = (cols.match(/\.primaryKey\(\)|\.unique\(\)/g) ?? []).length +
          (extra.match(/primaryKey\(\{|unique\(|uniqueIndex\(/g) ?? []).length;
        uniqueCount.set(m[1], n);
      }
      const errors = [];
      read(POSTGRES_DB).split('\n').forEach((line, i) => {
        const t = line.match(/onConflictDoNothing\(\{\s*target:\s*(\w+)\./);
        if (t && (uniqueCount.get(t[1]) ?? 0) > 1) {
          errors.push(`postgres-db.ts:${i + 1} ON CONFLICT (${t[1]}.<col>) DO NOTHING on a table with ${uniqueCount.get(t[1])} unique keys: a racing insert can trip a non-arbiter index and raise 23505. Use an untargeted onConflictDoNothing() + re-read, and cover the race in the contract suite.`);
        }
      });
      return errors;
    }
  },
  {
    id: 'G11',
    title: 'Real-dependency suites cannot be silently skipped by the nightly',
    run() {
      const errors = [];
      for (const file of walk(path.join(SERVER_TESTS, 'int'), (f) => f.endsWith('.int.ts'))) {
        if (!/PCR_REQUIRE_REAL_DB/.test(read(file))) errors.push(`${rel(file)} must fail (not skip) when PCR_REQUIRE_REAL_DB=1 and Docker is missing`);
      }
      if (fs.existsSync(NIGHTLY) && !/PCR_REQUIRE_REAL_DB=1/.test(read(NIGHTLY))) {
        errors.push('scripts/nightly-local.sh must run real-dependency suites with PCR_REQUIRE_REAL_DB=1');
      }
      return errors;
    }
  }
];

// ---------------------------------------------------------------- runner
function makeContext() {
  const cache = new Map();
  const fileText = (f) => {
    if (!cache.has(f)) cache.set(f, read(f));
    return cache.get(f);
  };
  let files = null;
  const httpTestFiles = () => {
    files ??= [
      ...walk(SERVER_TESTS, (f) => /\.(test|int)\.ts$/.test(f)),
      ...walk(path.join(ROOT, 'eval'), (f) => f.endsWith('.mjs'))
    ].filter((f) => /\.request\(|fetch\(/.test(fileText(f)));
    return files;
  };
  let corpus = null;
  return {
    routes: loadRoutes(),
    fileText,
    httpTestFiles,
    httpTestCorpus: () => (corpus ??= httpTestFiles().map(fileText).join('\n'))
  };
}

const ctx = makeContext();
const baseline = loadBaseline();
const nextBaseline = { ...baseline };
let failed = 0;

for (const check of CHECKS) {
  if (ONLY && !ONLY.has(check.id)) continue;
  const startedMs = Date.now();
  const result = check.run(ctx);
  let errors = result;
  if (check.ratchet) {
    nextBaseline[check.id] = result;
    errors = WRITE_BASELINE ? [] : ratchet(check.id, result, baseline, check.label);
  }
  recordGateEvent({
    source: 'guardrails',
    gate: check.id,
    status: errors.length === 0 ? 'pass' : 'fail',
    duration_ms: Date.now() - startedMs,
    findings: errors.length,
    baseline_debt: check.ratchet ? result.length : 0
  });
  if (errors.length === 0) {
    const debt = check.ratchet && result.length ? ` (baseline debt: ${result.length})` : '';
    console.log(`[PASS] ${check.id} ${check.title}${debt}`);
  } else {
    failed += 1;
    console.log(`[FAIL] ${check.id} ${check.title}`);
    for (const e of errors) console.log(`       - ${e}`);
  }
}

if (WRITE_BASELINE) {
  fs.mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(nextBaseline, null, 2)}\n`);
  console.log(`[BASELINE] wrote ${rel(BASELINE_PATH)}`);
}
process.exit(failed === 0 ? 0 : 1);
