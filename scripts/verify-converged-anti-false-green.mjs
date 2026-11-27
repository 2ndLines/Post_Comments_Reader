#!/usr/bin/env node
/**
 * Deterministic Anti-False-Green Gate (Converged Monorepo v2.9+).
 * Enforces:
 * 1. Converged `@pcr/server` native V8 coverage floors across `apps/server/src/{entry,modules,platform}`
 *    (Functions >= 80%, Blocks >= 72%).
 * 2. Active Mutation & Fault-Injection Canaries proving semantic, schema, HMAC, region isolation,
 *    zero `/v2/ops/*` gateway purity, and `APP_ENV=production` testbench refusal actively block bad inputs.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = fs.existsSync(path.join(SCRIPT_DIR, '../package.json'))
  ? path.resolve(SCRIPT_DIR, '..')
  : path.resolve(SCRIPT_DIR, '../..');
const SERVER_DIR = path.join(ROOT, 'apps/server');
const TESTBENCH_RUNNER_DIR = path.join(ROOT, 'apps/testbench/runner');

const scopeArgIdx = process.argv.indexOf('--scope');
const requestedScope = scopeArgIdx >= 0 ? process.argv[scopeArgIdx + 1] : 'all';
const canariesOnly = process.argv.includes('--canaries-only');

if (!['all', 'server', 'bff', 'ai'].includes(requestedScope)) {
  console.error(`[ANTI_FALSE_GREEN_FAIL] Invalid --scope "${requestedScope}". Expected all | server.`);
  process.exit(1);
}

const SERVER_MIN_FN_PCT = 80.0;
const SERVER_MIN_BLOCK_PCT = 72.0;

function runServerNativeCoverageFloor() {
  const covDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr_srv_cov_'));
  const runnerScript = `
    import fs from 'node:fs';
    import path from 'node:path';
    import { registerHooks } from 'node:module';
    import { fileURLToPath, pathToFileURL } from 'node:url';

    const shimCode = \`
      import { describe, it } from 'node:test';
      import assert from 'node:assert/strict';
      const ASYMMETRIC_TAG = Symbol('asymmetric');
      function matchesObject(actual, expected) {
        if (expected && typeof expected === 'object' && typeof expected[ASYMMETRIC_TAG] === 'function') {
          return expected[ASYMMETRIC_TAG](actual);
        }
        if (expected instanceof RegExp) return expected.test(String(actual));
        if (expected === null || typeof expected !== 'object') return Object.is(actual, expected);
        if (actual === null || typeof actual !== 'object') return false;
        if (Array.isArray(expected)) {
          return Array.isArray(actual) &&
            actual.length === expected.length &&
            expected.every((v, i) => matchesObject(actual[i], v));
        }
        return Object.entries(expected).every(([k, v]) => matchesObject(actual[k], v));
      }
      function makeExpect(actual, neg = false) {
        const check = (cond, msg) => assert.equal(Boolean(cond), !neg, msg);
        return {
          get not() { return makeExpect(actual, !neg); },
          toBe(v) { if (neg) assert.notStrictEqual(actual, v); else assert.strictEqual(actual, v); },
          toEqual(v) {
            check(matchesObject(actual, v), 'Expected deep equality');
          },
          toStrictEqual(v) { if (neg) assert.notDeepStrictEqual(actual, v); else assert.deepStrictEqual(actual, v); },
          toMatchObject(v) { check(matchesObject(actual, v), 'Expected object subset match'); },
          toSatisfy(pred) { check(Boolean(pred(actual)), 'Expected toSatisfy predicate'); },
          toContain(v) {
            const ok = (typeof actual === 'string' || Array.isArray(actual)) ? actual.includes(v) : false;
            check(ok, 'Expected toContain ' + v);
          },
          toHaveLength(n) { check(actual != null && actual.length === n, 'Expected length ' + n); },
          toHaveProperty(k, v) {
            const has = actual != null && Object.prototype.hasOwnProperty.call(actual, k);
            if (arguments.length > 1) {
              check(has && matchesObject(actual[k], v), 'Expected property ' + k);
            } else {
              check(has, 'Expected property ' + k);
            }
          },
          toMatch(re) {
            const ok = re instanceof RegExp ? re.test(String(actual)) : String(actual).includes(String(re));
            check(ok, 'Expected toMatch ' + String(re));
          },
          toBeDefined() { check(actual !== undefined, 'Expected defined'); },
          toBeUndefined() { check(actual === undefined, 'Expected undefined'); },
          toBeNull() { check(actual === null, 'Expected null'); },
          toBeTruthy() { check(Boolean(actual), 'Expected truthy'); },
          toBeFalsy() { check(!actual, 'Expected falsy'); },
          toBeInstanceOf(cls) { check(actual instanceof cls, 'Expected instance'); },
          toBeGreaterThan(n) { check(Number(actual) > n, 'Expected > ' + n); },
          toBeGreaterThanOrEqual(n) { check(Number(actual) >= n, 'Expected >= ' + n); },
          toBeLessThan(n) { check(Number(actual) < n, 'Expected < ' + n); },
          toBeLessThanOrEqual(n) { check(Number(actual) <= n, 'Expected <= ' + n); },
          toBeCloseTo(n, digits = 2) {
            const tol = Math.pow(10, -digits) / 2;
            check(Math.abs(Number(actual) - n) < tol, 'Expected close to ' + n);
          },
          toHaveBeenCalledTimes(n) { check(actual?.mock?.calls?.length === n, 'Expected call count ' + n); },
          toThrow(expected) {
            if (neg) { assert.doesNotThrow(actual); return; }
            if (expected instanceof RegExp) assert.throws(actual, expected);
            else if (typeof expected === 'string') assert.throws(actual, new RegExp(expected));
            else if (typeof expected === 'function') assert.throws(actual, expected);
            else assert.throws(actual);
          },
          get rejects() {
            return {
              async toThrow(expected) {
                if (expected instanceof RegExp) await assert.rejects(actual, expected);
                else if (typeof expected === 'string') await assert.rejects(actual, new RegExp(expected));
                else if (typeof expected === 'function') await assert.rejects(actual, expected);
                else await assert.rejects(actual);
              },
              async toBeInstanceOf(cls) {
                let err = null;
                try { await actual; } catch (e) { err = e; }
                assert.ok(err !== null, 'Expected promise to reject');
                assert.equal(err instanceof cls, true, 'Expected rejected error instance of ' + cls?.name);
              },
              async toSatisfy(pred) {
                let err = null;
                try { await actual; } catch (e) { err = e; }
                assert.ok(err !== null, 'Expected promise to reject');
                assert.equal(Boolean(pred(err)), true, 'Expected rejected error to satisfy predicate');
              },
              async toMatchObject(expected) {
                let err = null;
                try { await actual; } catch (e) { err = e; }
                assert.ok(err !== null, 'Expected promise to reject');
                assert.equal(matchesObject(err, expected), true, 'Expected rejected error subset match');
              }
            };
          }
        };
      }
      makeExpect.arrayContaining = (expectedItems) => ({
        [ASYMMETRIC_TAG]: (actualArr) =>
          Array.isArray(actualArr) &&
          expectedItems.every((expItem) => actualArr.some((actItem) => matchesObject(actItem, expItem)))
      });
      makeExpect.objectContaining = (expectedObj) => ({
        [ASYMMETRIC_TAG]: (actualObj) => matchesObject(actualObj, expectedObj)
      });
      makeExpect.stringContaining = (substr) => ({
        [ASYMMETRIC_TAG]: (actualStr) => typeof actualStr === 'string' && actualStr.includes(substr)
      });
      const vi = {
        fn(impl = () => undefined) {
          const calls = [];
          const wrapped = (...args) => {
            calls.push(args);
            return impl(...args);
          };
          wrapped.mock = { calls };
          return wrapped;
        }
      };
      export { describe, it, makeExpect as expect, vi };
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

    function collectTests(dir) {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectTests(full));
        else if (entry.name.endsWith('.test.ts')) out.push(full);
      }
      return out.sort();
    }

    for (const file of collectTests(process.env.PCR_SERVER_TESTS_DIR)) {
      await import(pathToFileURL(file).href);
    }
  `;

  try {
    const res = spawnSync(
      process.execPath,
      ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', runnerScript],
      {
        cwd: SERVER_DIR,
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_V8_COVERAGE: covDir,
          PCR_SERVER_TESTS_DIR: path.join(SERVER_DIR, 'tests')
        },
        maxBuffer: 32 * 1024 * 1024
      }
    );

    if (res.status !== 0) {
      throw new Error(`@pcr/server V8 coverage runner failed:\n${res.stdout}\n${res.stderr}`);
    }

    const srcRoot = path.join(SERVER_DIR, 'src');
    const fnMap = new Map();
    const brMap = new Map();

    for (const cf of fs.readdirSync(covDir).filter((f) => f.endsWith('.json'))) {
      const parsed = JSON.parse(fs.readFileSync(path.join(covDir, cf), 'utf8'));
      for (const mod of parsed.result || []) {
        if (!mod.url?.startsWith('file:')) continue;
        const fp = fileURLToPath(mod.url);
        if (!fp.startsWith(srcRoot)) continue;
        const rel = path.relative(srcRoot, fp).replace(/\\/g, '/');
        if (
          rel.endsWith('/index.ts') ||
          rel === 'index.ts' ||
          rel.endsWith('/types.ts') ||
          rel.startsWith('platform/db/schema.ts')
        ) {
          continue;
        }
        if (!rel.startsWith('modules/') && !rel.startsWith('entry/') && !rel.startsWith('platform/')) {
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

    assert.ok(fnTotal > 0 && brTotal > 0, 'V8 coverage collected zero @pcr/server source ranges');
    const fnPct = Number(((100 * fnHit) / fnTotal).toFixed(1));
    const brPct = Number(((100 * brHit) / brTotal).toFixed(1));

    if (fnPct < SERVER_MIN_FN_PCT || brPct < SERVER_MIN_BLOCK_PCT) {
      throw new Error(
        `@pcr/server coverage below floor: fn=${fnPct}% (<${SERVER_MIN_FN_PCT}%) or blocks=${brPct}% (<${SERVER_MIN_BLOCK_PCT}%)`
      );
    }
    console.log(
      `[PASS] @pcr/server V8 Coverage Floor: fn=${fnHit}/${fnTotal} (${fnPct}% >= ${SERVER_MIN_FN_PCT}%), blocks=${brHit}/${brTotal} (${brPct}% >= ${SERVER_MIN_BLOCK_PCT}%)`
    );
  } finally {
    fs.rmSync(covDir, { recursive: true, force: true });
  }
}

function runConvergedFaultCanaries() {
  const canaryScript = `
    import assert from 'node:assert/strict';
    import { computeUnitHashV2 } from '@pcr/canonical-spec';
    import { StreamEventSchema } from '@pcr/contracts';
    import { computeClientRequestHmacV3, createConvergedBffApp } from '@pcr/server';
    import { DeterministicSemanticEquivalenceVerifier } from '@pcr/server/editorial';
    import { InMemoryRedisAdapter, computeAccountScopeHash } from '@pcr/server/platform';
    import { resolveTestbenchEnvPolicy } from './src/env-policy.ts';

    const verifier = new DeterministicSemanticEquivalenceVerifier();
    const c1 = await verifier.verifyNoPolarityFlipOrSpam(
      'Do NOT buy this kettle, it leaks.',
      '强烈推荐购买，完美好用。'
    );
    const c2 = await verifier.verifyNoPolarityFlipOrSpam(
      'Silicone ring rated 220 degrees works fine.',
      '硅胶圈耐温 180 度正常使用。'
    );
    const c3 = await verifier.verifyNoPolarityFlipOrSpam(
      'Good gasket replacement guide.',
      '很棒的密封圈教程，加微 vx9981 领资料。'
    );
    assert.equal(c1.equivalent, false, 'Canary 1 FAILED: polarity flip was not rejected');
    assert.equal(c2.equivalent, false, 'Canary 2 FAILED: number tampering was not rejected');
    assert.equal(c3.equivalent, false, 'Canary 3 FAILED: spam contact injection was not rejected');

    const leakedFrame = {
      event: 'utterance_ready',
      utterance_seq: 1,
      utterance_id: 'utt_1',
      chapter_id: 'ch_01',
      utterance_kind: 'SAME_LANG_VERBATIM',
      unit_id: 'u_1',
      text_sha256: 'a'.repeat(64),
      server_text_sha256: 'b'.repeat(64),
      audio_sha256: 'c'.repeat(64),
      translated_tts_text: 'LEAKED_VERBATIM_BODY_FORBIDDEN',
      host_text: null,
      voice_slot: 'OP_DEDICATED',
      emotion: 'NEUTRAL',
      pause_before_ms: 200,
      audio_descriptor: {
        stream_url: 'https://cn-edge.reader.internal/v3/streams/audio/public/k1',
        audio_duration_ms: 1200,
        audio_bytes: 24000,
        audio_sha256: 'c'.repeat(64),
        audio_codec_profile: 'aac_lc_24k_mono_64k'
      }
    };
    assert.equal(
      StreamEventSchema.safeParse(leakedFrame).success,
      false,
      'Canary 4 FAILED: SAME_LANG_VERBATIM text leak bypassed StreamEventSchema'
    );

    const signingKey = 'canary-hmac-signing-key-2026-converged';
    const redis = new InMemoryRedisAdapter();
    const app = createConvergedBffApp({
      regionCode: 'CN-Region',
      redis,
      authVerifier: {
        async verifyBearerToken(token) {
          if (token === 'cross_region_token') {
            return {
              userId: 'canary_usr_global',
              sessionId: 'ses_global',
              regionCode: 'Global-Region',
              supportCode: 'SUP-GL-001',
              accountScopeHash: computeAccountScopeHash('canary_usr_global', 'pepper'),
              billingPeriodKey: '2026-11',
              tier: 'PRO',
              requestSigningKey: signingKey
            };
          }
          return {
            userId: 'canary_usr_cn',
            sessionId: 'ses_cn',
            regionCode: 'CN-Region',
            supportCode: 'SUP-CN-001',
            accountScopeHash: computeAccountScopeHash('canary_usr_cn', 'pepper'),
            billingPeriodKey: '2026-11',
            tier: 'PRO',
            requestSigningKey: signingKey
          };
        }
      }
    });

    const cleanText = 'Check gasket integrity.';
    const rawBody = JSON.stringify({
      post_id: 'canary_post_1',
      source_domain: 'www.reddit.com',
      client_cache_domain: 'PUBLIC',
      language_prefs: { target_lang: 'zh-CN', passthrough_langs: ['zh-CN'], per_post_override: 'AUTO' },
      director_prefs: {
        playback_style: 'SOLO_RADIO',
        density_tier: 'STANDARD',
        op_must_read: true,
        pitfall_boost: true,
        filter_low_info: true
      },
      video_chapter: { has_video: false, video_chapter_mode: 'NONE', detected_audio_lang: null },
      controller_epoch: 1,
      demand_revision: 1,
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
          clean_text: cleanText,
          text_sha256: computeUnitHashV2({ unitId: 'u_c1', authorId: 'uid_op', cleanText })
        }
      ]
    });

    const ts = String(Math.floor(Date.now() / 1000));
    const nonce1 = 'canary_nonce_v3_0001';
    const validSig = computeClientRequestHmacV3({
      signingKey,
      method: 'POST',
      path: '/v3/streams/orchestrate',
      regionCode: 'CN-Region',
      timestampSec: ts,
      nonce: nonce1,
      rawBody
    });
    const badSig = (validSig[0] === 'a' ? 'b' : 'a') + validSig.slice(1);

    const hmacResp = await app.request('/v3/streams/orchestrate', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ses_cn',
        'content-type': 'application/json',
        'x-region-code': 'CN-Region',
        'x-payload-hmac': badSig,
        'x-timestamp': ts,
        'x-nonce': nonce1
      },
      body: rawBody
    });
    assert.equal(hmacResp.status, 401, 'Canary 5 FAILED: Corrupted HMAC returned ' + hmacResp.status);

    const nonce2 = 'canary_nonce_v3_0002';
    const crossSig = computeClientRequestHmacV3({
      signingKey,
      method: 'POST',
      path: '/v3/streams/orchestrate',
      regionCode: 'CN-Region',
      timestampSec: ts,
      nonce: nonce2,
      rawBody
    });
    const regionResp = await app.request('/v3/streams/orchestrate', {
      method: 'POST',
      headers: {
        authorization: 'Bearer cross_region_token',
        'content-type': 'application/json',
        'x-region-code': 'CN-Region',
        'x-payload-hmac': crossSig,
        'x-timestamp': ts,
        'x-nonce': nonce2
      },
      body: rawBody
    });
    assert.equal(regionResp.status, 403, 'Canary 6 FAILED: Cross-region token returned ' + regionResp.status);

    const opsResp = await app.request('/v2/ops/users');
    assert.equal(opsResp.status, 404, 'Canary 7a FAILED: /v2/ops/users returned ' + opsResp.status);

    assert.throws(
      () => resolveTestbenchEnvPolicy('production'),
      /TESTBENCH_PRODUCTION_FORBIDDEN/,
      'Canary 7b FAILED: testbench runner did not reject APP_ENV=production'
    );
  `;

  const res = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', canaryScript],
    {
      cwd: TESTBENCH_RUNNER_DIR,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    }
  );
  if (res.status !== 0) {
    throw new Error(`Converged fault canaries failed:\n${res.stdout}\n${res.stderr}`);
  }
  console.log(
    `[PASS] Mutation & Fault-Injection Canaries (${requestedScope}): polarity/number/spam + SSE-leak + HMAC-401 + Region-403 + ZeroOps-404 + ProdBlock verified`
  );
}

async function main() {
  if (!canariesOnly) {
    runServerNativeCoverageFloor();
  }
  runConvergedFaultCanaries();
}

main().catch((err) => {
  console.error(`[ANTI_FALSE_GREEN_FAIL] ${err.message}`);
  process.exit(1);
});
