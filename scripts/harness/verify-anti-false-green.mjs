#!/usr/bin/env node
/**
 * Deterministic Anti-False-Green Gate (Zero External Dependencies).
 * Enforces:
 * 1. Backend BFF Core & Cloud Router native V8 coverage floors (Functions >= 90%, Blocks >= 78%).
 * 2. AI Orchestrator Python statement coverage floors (Aggregate >= 88%, Per-module >= 75%).
 * 3. Mutation & Fault-Injection Canaries proving security/integrity gates actively reject bad inputs.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BFF_DIR = path.join(ROOT, 'backend-bff');
const AI_DIR = path.join(ROOT, 'backend-orchestrator');
const PY_BIN = path.join(AI_DIR, '.venv/bin/python');

const scopeArgIdx = process.argv.indexOf('--scope');
const requestedScope = scopeArgIdx >= 0 ? process.argv[scopeArgIdx + 1] : 'all';
const canariesOnly = process.argv.includes('--canaries-only');

if (!['all', 'bff', 'ai'].includes(requestedScope)) {
  console.error(`[ANTI_FALSE_GREEN_FAIL] Invalid --scope "${requestedScope}". Expected all | bff | ai.`);
  process.exit(1);
}

const BFF_MIN_FN_PCT = 90.0;
const BFF_MIN_BLOCK_PCT = 78.0;
const PY_MIN_AGGREGATE_PCT = 88.0;
const PY_MIN_MODULE_PCT = 75.0;

function runBffNativeCoverageFloor() {
  const covDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr_bff_cov_'));
  const runnerScript = `
    import fs from 'node:fs';
    import path from 'node:path';
    import { registerHooks } from 'node:module';
    import { fileURLToPath, pathToFileURL } from 'node:url';

    const shimCode = \`
      import { describe, it } from 'node:test';
      import assert from 'node:assert/strict';
      function matchesObject(actual, expected) {
        if (expected === null || typeof expected !== 'object') return Object.is(actual, expected);
        if (actual === null || typeof actual !== 'object') return false;
        return Object.entries(expected).every(([k, v]) => matchesObject(actual[k], v));
      }
      function makeExpect(actual, neg = false) {
        const check = (cond, msg) => assert.equal(Boolean(cond), !neg, msg);
        return {
          get not() { return makeExpect(actual, !neg); },
          toBe(v) { if (neg) assert.notStrictEqual(actual, v); else assert.strictEqual(actual, v); },
          toEqual(v) { if (neg) assert.notDeepStrictEqual(actual, v); else assert.deepStrictEqual(actual, v); },
          toStrictEqual(v) { if (neg) assert.notDeepStrictEqual(actual, v); else assert.deepStrictEqual(actual, v); },
          toMatchObject(v) { check(matchesObject(actual, v), 'Expected object subset match'); },
          toContain(v) { check((typeof actual === 'string' || Array.isArray(actual)) ? actual.includes(v) : false, 'Expected toContain ' + v); },
          toMatch(re) { check(re.test(String(actual)), 'Expected toMatch ' + String(re)); },
          toBeDefined() { check(actual !== undefined, 'Expected defined'); },
          toBeUndefined() { check(actual === undefined, 'Expected undefined'); },
          toBeNull() { check(actual === null, 'Expected null'); },
          toBeTruthy() { check(Boolean(actual), 'Expected truthy'); },
          toBeFalsy() { check(!actual, 'Expected falsy'); },
          toBeGreaterThan(n) { check(Number(actual) > n, 'Expected > ' + n); },
          toBeGreaterThanOrEqual(n) { check(Number(actual) >= n, 'Expected >= ' + n); },
          toBeLessThan(n) { check(Number(actual) < n, 'Expected < ' + n); },
          toBeLessThanOrEqual(n) { check(Number(actual) <= n, 'Expected <= ' + n); },
          toThrow() { if (neg) assert.doesNotThrow(actual); else assert.throws(actual); },
          get rejects() {
            return {
              async toThrow() { await assert.rejects(actual); }
            };
          }
        };
      }
      export { describe, it, makeExpect as expect };
    \`;
    const shimUrl = 'data:text/javascript;base64,' + Buffer.from(shimCode).toString('base64');

    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'vitest') return { url: shimUrl, shortCircuit: true };
        if (
          (specifier.startsWith('./') || specifier.startsWith('../')) &&
          !path.extname(specifier) &&
          context.parentURL?.startsWith('file:')
        ) {
          const parentDir = path.dirname(fileURLToPath(context.parentURL));
          const tsFile = path.resolve(parentDir, specifier + '.ts');
          if (fs.existsSync(tsFile)) return nextResolve(pathToFileURL(tsFile).href, context);
          const idxFile = path.resolve(parentDir, specifier, 'index.ts');
          if (fs.existsSync(idxFile)) return nextResolve(pathToFileURL(idxFile).href, context);
        }
        return nextResolve(specifier, context);
      }
    });

    const testsDir = process.env.PCR_BFF_TESTS_DIR;
    for (const file of fs.readdirSync(testsDir).filter((f) => f.endsWith('.test.ts')).sort()) {
      await import(pathToFileURL(path.join(testsDir, file)).href);
    }
  `;

  try {
    const res = spawnSync(
      process.execPath,
      ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', runnerScript],
      {
        cwd: BFF_DIR,
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_V8_COVERAGE: covDir,
          PCR_BFF_TESTS_DIR: path.join(BFF_DIR, 'tests'),
        },
        maxBuffer: 32 * 1024 * 1024,
      },
    );

    if (res.status !== 0) {
      throw new Error(`BFF coverage test runner failed:\n${res.stdout}\n${res.stderr}`);
    }

    const srcRoot = path.join(BFF_DIR, 'src');
    const fnMap = new Map();
    const brMap = new Map();
    for (const cf of fs.readdirSync(covDir).filter((f) => f.endsWith('.json'))) {
      const parsed = JSON.parse(fs.readFileSync(path.join(covDir, cf), 'utf8'));
      for (const mod of parsed.result || []) {
        if (!mod.url?.startsWith('file:')) continue;
        const fp = fileURLToPath(mod.url);
        if (!fp.startsWith(srcRoot) || fp.endsWith('ports/index.ts')) continue;
        const rel = path.relative(srcRoot, fp).replace(/\\/g, '/');
        if (!rel.startsWith('domain/') && !rel.startsWith('pipeline/') && !rel.startsWith('adapters/cloud/')) {
          continue;
        }
        const fns = fnMap.get(rel) || new Map();
        const brs = brMap.get(rel) || new Map();
        for (const fn of mod.functions || []) {
          if (fn.functionName || fn.ranges?.[0]?.startOffset !== 0) {
            const fk = `${fn.ranges[0].startOffset}:${fn.functionName}`;
            fns.set(fk, (fns.get(fk) || 0) + fn.ranges[0].count);
          }
          for (const r of fn.ranges || []) {
            const bk = `${r.startOffset}:${r.endOffset}`;
            brs.set(bk, (brs.get(bk) || 0) + r.count);
          }
        }
        fnMap.set(rel, fns);
        brMap.set(rel, brs);
      }
    }

    let fnTotal = 0;
    let fnHit = 0;
    let brTotal = 0;
    let brHit = 0;
    for (const [rel, fns] of fnMap.entries()) {
      const brs = brMap.get(rel);
      fnTotal += fns.size;
      fnHit += [...fns.values()].filter((c) => c > 0).length;
      brTotal += brs.size;
      brHit += [...brs.values()].filter((c) => c > 0).length;
    }

    assert.ok(fnTotal > 0 && brTotal > 0, 'V8 coverage collected zero BFF source ranges');
    const fnPct = Number(((100 * fnHit) / fnTotal).toFixed(1));
    const brPct = Number(((100 * brHit) / brTotal).toFixed(1));

    if (fnPct < BFF_MIN_FN_PCT || brPct < BFF_MIN_BLOCK_PCT) {
      throw new Error(
        `BFF core+cloud coverage below floor: fn=${fnPct}% (<${BFF_MIN_FN_PCT}%) or blocks=${brPct}% (<${BFF_MIN_BLOCK_PCT}%)`,
      );
    }
    console.log(
      `[PASS] BFF V8 Coverage Floor: fn=${fnHit}/${fnTotal} (${fnPct}% >= ${BFF_MIN_FN_PCT}%), blocks=${brHit}/${brTotal} (${brPct}% >= ${BFF_MIN_BLOCK_PCT}%)`,
    );
  } finally {
    fs.rmSync(covDir, { recursive: true, force: true });
  }
}

function runPythonStatementCoverageFloor() {
  const pyCode = `
import ast, io, json, pathlib, threading, trace, contextlib, pytest
src_dir = pathlib.Path('src/orchestrator').resolve()
tracer = trace.Trace(count=1, trace=0)
buf = io.StringIO()
threading.settrace(tracer.globaltrace)
try:
    with contextlib.redirect_stdout(buf):
        exit_code = tracer.runfunc(pytest.main, ['-q'])
finally:
    threading.settrace(None)
counts = tracer.results().counts
if exit_code != 0:
    print(buf.getvalue())
    raise SystemExit(exit_code)
modules = {}
tot_stmts, hit_stmts = 0, 0
for py_file in sorted(src_dir.glob('*.py')):
    if py_file.name in ('__init__.py', 'ports.py'):
        continue
    tree = ast.parse(py_file.read_text(encoding='utf-8'))
    exec_lines = {
        n.lineno for n in ast.walk(tree)
        if isinstance(n, ast.stmt) and not isinstance(n, (ast.Import, ast.ImportFrom, ast.Pass, ast.Expr))
    }
    hits = {ln for ln in exec_lines if counts.get((str(py_file), ln), 0) > 0}
    tot_stmts += len(exec_lines)
    hit_stmts += len(hits)
    pct = round(100.0 * len(hits) / max(1, len(exec_lines)), 1)
    modules[py_file.name] = {'hit': len(hits), 'total': len(exec_lines), 'pct': pct}
agg_pct = round(100.0 * hit_stmts / max(1, tot_stmts), 1)
print('PCR_PY_COV_JSON:' + json.dumps({'aggregate_pct': agg_pct, 'hit': hit_stmts, 'total': tot_stmts, 'modules': modules}))
`;

  const pythonExe = fs.existsSync(PY_BIN) ? PY_BIN : 'python3';
  const res = spawnSync(pythonExe, ['-c', pyCode], {
    cwd: AI_DIR,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });

  if (res.status !== 0) {
    throw new Error(`Python coverage check failed:\n${res.stdout}\n${res.stderr}`);
  }

  const markerLine = (res.stdout || '')
    .split('\n')
    .find((line) => line.startsWith('PCR_PY_COV_JSON:'));
  assert.ok(markerLine, 'Missing PCR_PY_COV_JSON marker from Python coverage runner');
  const report = JSON.parse(markerLine.slice('PCR_PY_COV_JSON:'.length));

  const lowModules = Object.entries(report.modules)
    .filter(([, m]) => m.pct < PY_MIN_MODULE_PCT)
    .map(([name, m]) => `${name}=${m.pct}%`);

  if (report.aggregate_pct < PY_MIN_AGGREGATE_PCT || lowModules.length > 0) {
    throw new Error(
      `AI Orchestrator coverage below floor: aggregate=${report.aggregate_pct}% (min ${PY_MIN_AGGREGATE_PCT}%), low_modules=[${lowModules.join(', ')}]`,
    );
  }

  console.log(
    `[PASS] AI Orchestrator Statement Coverage Floor: ${report.hit}/${report.total} (${report.aggregate_pct}% >= ${PY_MIN_AGGREGATE_PCT}%, all modules >= ${PY_MIN_MODULE_PCT}%)`,
  );
}

function runPythonCanaries() {
  // 1-3: Verify Python Semantic Equivalence Verifier actively rejects polarity flip, number tamper, and spam injection
  const pyCanary = `
import asyncio, json
from orchestrator.offline_adapters import DeterministicSemanticEquivalenceVerifier

async def main():
    v = DeterministicSemanticEquivalenceVerifier()
    c1 = await v.verify_no_polarity_flip_or_spam("Do NOT buy this kettle, it leaks.", "强烈推荐购买，完美好用。")
    c2 = await v.verify_no_polarity_flip_or_spam("Silicone ring rated 220 degrees works fine.", "硅胶圈耐温 180 度正常使用。")
    c3 = await v.verify_no_polarity_flip_or_spam("Good gasket replacement guide.", "很棒的密封圈教程，加微 vx9981 领资料。")
    print(json.dumps({"polarity_blocked": (not c1), "number_blocked": (not c2), "spam_blocked": (not c3)}))

asyncio.run(main())
`;
  const pythonExe = fs.existsSync(PY_BIN) ? PY_BIN : 'python3';
  const pyRes = spawnSync(pythonExe, ['-c', pyCanary], {
    cwd: AI_DIR,
    env: { ...process.env, PYTHONPATH: path.join(AI_DIR, 'src') },
    encoding: 'utf8',
  });
  if (pyRes.status !== 0) {
    throw new Error(`Python canary execution failed: ${pyRes.stderr}`);
  }
  const pyOut = JSON.parse((pyRes.stdout || '').trim());
  assert.equal(pyOut.polarity_blocked, true, 'Canary 1 FAILED: polarity flip was not rejected');
  assert.equal(pyOut.number_blocked, true, 'Canary 2 FAILED: number tampering was not rejected');
  assert.equal(pyOut.spam_blocked, true, 'Canary 3 FAILED: spam diversion was not rejected');
}

function runBffCanaries() {
  // 4-6: Verify BFF runtime schemas and HMAC/Region security gates reject tampered payloads
  const bffCanaryCode = `
    import assert from 'node:assert/strict';
    import crypto from 'node:crypto';
    import fs from 'node:fs';
    import { registerHooks } from 'node:module';
    import path from 'node:path';
    import { fileURLToPath, pathToFileURL } from 'node:url';

    const bffDir = process.env.PCR_BFF_DIR;
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (
          (specifier.startsWith('./') || specifier.startsWith('../')) &&
          !path.extname(specifier) &&
          context.parentURL?.startsWith('file:')
        ) {
          const parentDir = path.dirname(fileURLToPath(context.parentURL));
          const tsFile = path.resolve(parentDir, specifier + '.ts');
          if (fs.existsSync(tsFile)) return nextResolve(pathToFileURL(tsFile).href, context);
          const idxFile = path.resolve(parentDir, specifier, 'index.ts');
          if (fs.existsSync(idxFile)) return nextResolve(pathToFileURL(idxFile).href, context);
        }
        return nextResolve(specifier, context);
      },
    });

    const [bffIndex, bffContracts, bffLocal] = await Promise.all([
      import(pathToFileURL(path.join(bffDir, 'src/index.ts')).href),
      import(pathToFileURL(path.join(bffDir, 'src/domain/contracts.ts')).href),
      import(pathToFileURL(path.join(bffDir, 'src/adapters/local/index.ts')).href),
    ]);

    const leakedFrame = {
      event: 'utterance_ready',
      utterance_seq: 1,
      utterance_id: 'utt_1',
      chapter_id: 'ch_01',
      utterance_kind: 'SAME_LANG_VERBATIM',
      unit_id: 'u_1',
      text_sha256: 'a'.repeat(64),
      voice_slot: 'OP_DEDICATED',
      emotion: 'NEUTRAL',
      pause_before_ms: 200,
      synthesized_text: 'LEAKED_BODY_FORBIDDEN',
      audio_descriptor: {
        stream_url: 'https://cn-edge.reader.internal/v2/streams/audio/public/k1',
        duration_ms: 1200,
        audio_sha256: 'b'.repeat(64),
      },
    };
    const sseCheck = bffContracts.validateOutboundSseEvent(leakedFrame);
    assert.equal(sseCheck.ok, false, 'Canary 4 FAILED: SAME_LANG_VERBATIM text leak bypassed schema');

    const runtime = bffIndex.createBffRuntime({ deployRegion: 'CN-Region' });
    const text = 'Check gasket integrity.';
    const validBody = JSON.stringify({
      post_id: 'canary_post_1',
      source_domain: 'www.reddit.com',
      client_cache_domain: 'PUBLIC',
      language_prefs: { target_lang: 'zh-CN', passthrough_langs: ['zh-CN'], per_post_override: 'AUTO' },
      director_prefs: {
        mode: 'SOLO_RADIO',
        density_tier: 'STANDARD',
        op_must_read: true,
        pitfall_boost: true,
        filter_low_info: true,
      },
      video_chapter: { has_video: false, video_chapter_mode: 'NONE', detected_audio_lang: null },
      units: [
        {
          unit_id: 'u_c1',
          unit_kind: 'POST_BODY',
          author_id: 'uid_op',
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: 'NONE',
          upvotes: 10,
          published_offset_hours: 0,
          clean_text: text,
          text_sha256: crypto.createHash('sha256').update('u_c1||uid_op||' + text).digest('hex'),
        },
      ],
    });

    const validHeaders = await bffLocal.createSignedOrchestrateHeaders({
      method: 'POST',
      path: '/v2/streams/orchestrate',
      regionCode: 'CN-Region',
      bodyText: validBody,
      userId: 'canary_usr_1',
      homeRegion: 'CN-Region',
      subscriptionTier: 'PRO',
    });
    const corruptedHmac =
      (validHeaders['X-Payload-HMAC'][0] === 'a' ? 'b' : 'a') + validHeaders['X-Payload-HMAC'].slice(1);
    const hmacResp = await runtime.app.request('/v2/streams/orchestrate', {
      method: 'POST',
      headers: { ...validHeaders, 'X-Payload-HMAC': corruptedHmac },
      body: validBody,
    });
    assert.equal(hmacResp.status, 401, 'Canary 5 FAILED: Corrupted HMAC returned ' + hmacResp.status);

    const crossRegionHeaders = await bffLocal.createSignedOrchestrateHeaders({
      method: 'POST',
      path: '/v2/streams/orchestrate',
      regionCode: 'CN-Region',
      bodyText: validBody,
      userId: 'canary_usr_2',
      homeRegion: 'Global-Region',
      subscriptionTier: 'PRO',
    });
    const regionResp = await runtime.app.request('/v2/streams/orchestrate', {
      method: 'POST',
      headers: crossRegionHeaders,
      body: validBody,
    });
    assert.equal(regionResp.status, 403, 'Canary 6 FAILED: Cross-region token returned ' + regionResp.status);
  `;

  const bffCanaryRes = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', bffCanaryCode],
    {
      cwd: BFF_DIR,
      encoding: 'utf8',
      env: { ...process.env, PCR_BFF_DIR: BFF_DIR },
    },
  );
  if (bffCanaryRes.status !== 0) {
    throw new Error(`BFF canaries failed:\n${bffCanaryRes.stdout}\n${bffCanaryRes.stderr}`);
  }
}

async function runMutationAndFaultCanaries(scope) {
  const executed = [];
  if (scope === 'all' || scope === 'ai') {
    runPythonCanaries();
    executed.push('polarity/number/spam');
  }
  if (scope === 'all' || scope === 'bff') {
    runBffCanaries();
    executed.push('SSE-leak/HMAC-401/Region-403');
  }
  console.log(`[PASS] Mutation & Fault-Injection Canaries (${scope}): ${executed.join(' + ')} verified`);
}

async function main() {
  if (!canariesOnly) {
    if (requestedScope === 'all' || requestedScope === 'bff') {
      runBffNativeCoverageFloor();
    }
    if (requestedScope === 'all' || requestedScope === 'ai') {
      runPythonStatementCoverageFloor();
    }
  }
  await runMutationAndFaultCanaries(requestedScope);
}

main().catch((err) => {
  console.error(`[ANTI_FALSE_GREEN_FAIL] ${err.message}`);
  process.exit(1);
});
