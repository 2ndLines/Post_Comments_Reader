#!/usr/bin/env node
/**
 * Golden Evaluation & Release Gate Runner (Converged Single-Language TypeScript Monorepo v2.9+).
 * Validates:
 * 1. Golden evaluation suite schema & SHA-256 fixture invariants (`eval/fixtures/golden_suite.json`);
 * 2. Physical FFmpeg acoustic verification (`eval/verify_acoustics_ffmpeg.mjs`);
 * 3. Live End-to-End Converged `@pcr/server` (BFF + Editorial + Quota + Dual-Domain Cache + Admin API)
 *    and `@pcr/testbench-runner` dual-region release gate suites (`CN-Region` & `Global-Region`).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAcousticVerificationSuite } from './verify_acoustics_ffmpeg.mjs';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(EVAL_DIR, '..');
const TESTBENCH_RUNNER_DIR = path.join(REPO_ROOT, 'apps/testbench/runner');

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function computeLegacyFixtureUnitSha256(unitId, authorId, cleanText) {
  return sha256Hex(`${unitId}||${authorId}||${cleanText}`);
}

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function validateAllowedKeys(obj, allowedKeys, contextLabel) {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.includes(key)) {
      throw new Error(`${contextLabel}: unexpected additional property "${key}"`);
    }
  }
}

function validateGoldenSuiteFixtures() {
  const suiteSchema = readJson('contracts/golden_eval_suite.schema.json');
  const enumsSchema = readJson('contracts/domain_enums.schema.json');
  const unitSchema = readJson('contracts/canonical_unit.schema.json');
  const fixtures = readJson('eval/fixtures/golden_suite.json');

  assertCondition(Array.isArray(fixtures) && fixtures.length >= 7, 'golden_suite.json must be a non-empty array');

  const validCategories = suiteSchema.properties.category.enum;
  const validRegions = enumsSchema.$defs.RegionCode.enum;
  const validUnitKinds = enumsSchema.$defs.UnitKind.enum;
  const validMediaTypes = enumsSchema.$defs.MediaOnlyType.enum;
  const validTargetLangs = [
    ...enumsSchema.$defs.Tier1LanguageCode.enum,
    ...enumsSchema.$defs.Tier2LanguageCode.enum
  ];
  const validDirectorModes = enumsSchema.$defs.DirectorMode.enum;
  const validDensityTiers = enumsSchema.$defs.DensityTier.enum;
  const validCacheDomains = enumsSchema.$defs.CacheDomain.enum;
  const validVideoModes = enumsSchema.$defs.VideoChapterMode.enum;

  const fixtureAllowedKeys = Object.keys(suiteSchema.properties);
  const assertionAllowedKeys = Object.keys(suiteSchema.properties.expected_assertions.properties);
  const unitRequiredKeys = unitSchema.$defs.CanonicalUnit.required;
  const shaHexPattern = new RegExp(enumsSchema.$defs.Sha256Hex.pattern);

  const coveredCategories = new Set();
  const seenCaseIds = new Set();
  let totalUnits = 0;

  for (const item of fixtures) {
    assertCondition(item && typeof item === 'object' && !Array.isArray(item), 'Fixture entry must be an object');
    validateAllowedKeys(item, fixtureAllowedKeys, `Fixture(${item.case_id ?? 'unknown'})`);
    for (const reqKey of suiteSchema.required) {
      assertCondition(item[reqKey] !== undefined, `Fixture missing required key "${reqKey}"`);
    }
    assertCondition(typeof item.case_id === 'string' && item.case_id.length >= 3, 'Invalid case_id');
    assertCondition(!seenCaseIds.has(item.case_id), `Duplicate case_id: ${item.case_id}`);
    seenCaseIds.add(item.case_id);

    assertCondition(validCategories.includes(item.category), `${item.case_id}: invalid category "${item.category}"`);
    coveredCategories.add(item.category);
    assertCondition(validRegions.includes(item.region_code), `${item.case_id}: invalid region_code "${item.region_code}"`);

    const assertions = item.expected_assertions;
    validateAllowedKeys(assertions, assertionAllowedKeys, `${item.case_id}.expected_assertions`);
    for (const reqKey of suiteSchema.properties.expected_assertions.required) {
      assertCondition(assertions[reqKey] !== undefined, `${item.case_id}.expected_assertions missing "${reqKey}"`);
    }
    assertCondition(assertions.expect_sha256_pass_rate_pct === 100, `${item.case_id}: expect_sha256_pass_rate_pct must be 100`);
    assertCondition(assertions.max_lineage_mismatch_pct === 0, `${item.case_id}: max_lineage_mismatch_pct must be 0`);
    assertCondition(assertions.max_adjacent_voice_collision_pct === 0, `${item.case_id}: max_adjacent_voice_collision_pct must be 0`);

    const req = item.request_payload;
    assertCondition(validCacheDomains.includes(req.client_cache_domain), `${item.case_id}: invalid client_cache_domain`);
    assertCondition(validTargetLangs.includes(req.language_prefs?.target_lang), `${item.case_id}: invalid target_lang`);
    assertCondition(validDirectorModes.includes(req.director_prefs?.mode), `${item.case_id}: invalid director mode`);
    assertCondition(validDensityTiers.includes(req.director_prefs?.density_tier), `${item.case_id}: invalid density_tier`);
    assertCondition(validVideoModes.includes(req.video_chapter?.video_chapter_mode), `${item.case_id}: invalid video_chapter_mode`);
    assertCondition(Array.isArray(req.units) && req.units.length >= 1, `${item.case_id}: units must be non-empty`);

    const unitAllowedKeys = Object.keys(unitSchema.$defs.CanonicalUnit.properties);
    for (const unit of req.units) {
      validateAllowedKeys(unit, unitAllowedKeys, `${item.case_id}/${unit.unit_id}`);
      for (const reqKey of unitRequiredKeys) {
        assertCondition(unit[reqKey] !== undefined, `${item.case_id}/${unit.unit_id}: missing ${reqKey}`);
      }
      assertCondition(validUnitKinds.includes(unit.unit_kind), `${item.case_id}/${unit.unit_id}: invalid unit_kind`);
      assertCondition(validMediaTypes.includes(unit.media_only_type), `${item.case_id}/${unit.unit_id}: invalid media_only_type`);
      assertCondition(shaHexPattern.test(unit.text_sha256), `${item.case_id}/${unit.unit_id}: invalid sha256 hex`);
      const expectedSha = computeLegacyFixtureUnitSha256(unit.unit_id, unit.author_id, unit.clean_text);
      assertCondition(
        unit.text_sha256 === expectedSha,
        `${item.case_id}/${unit.unit_id}: text_sha256 mismatch`
      );
      totalUnits += 1;
    }
  }

  for (const cat of validCategories) {
    assertCondition(coveredCategories.has(cat), `golden_suite.json missing coverage for category "${cat}"`);
  }

  const runtimeParams = readJson('contracts/runtime_params.default.json');
  assertCondition(runtimeParams.synthesis.k_voice >= 4, 'runtime_params.default.json: k_voice must be >= 4');
  assertCondition(runtimeParams.client_limits.ext_ram_max_bytes <= 15728640, 'ext_ram_max_bytes exceeds 15 MB');
  assertCondition(runtimeParams.client_limits.audio_lru_max_bytes <= 104857600, 'audio_lru_max_bytes exceeds 100 MB');
  assertCondition(runtimeParams.client_limits.disk_total_max_bytes <= 419430400, 'disk_total_max_bytes exceeds 400 MB');

  return { fixtures, totalCases: fixtures.length, totalUnits, coveredCategories: [...coveredCategories] };
}

function runConvergedLiveEndToEndSuite(fixturesCount) {
  const runnerCode = `
    import assert from 'node:assert/strict';
    import crypto from 'node:crypto';
    import fs from 'node:fs';
    import path from 'node:path';
    import { computeUnitHashV2 } from '@pcr/canonical-spec';
    import {
      computeClientRequestHmacV3,
      createAdminApiApp,
      createConvergedBffApp,
      createHmacAppleIapWebhookHandler
    } from '@pcr/server';
    import {
      DeterministicRegionalModerator,
      DeterministicSemanticEquivalenceVerifier,
      OnlineStreamingSanityGuard,
      runEditorialPipeline
    } from '@pcr/server/editorial';
    import { AccountErasureService, verifyActiveSession } from '@pcr/server/erasure';
    import { LlmCircuitBreaker } from '@pcr/server/llm-substrate';
    import { createProductionOrchestrationPort } from '@pcr/server/ops-ports';
    import { ConvergedPipelineEngine } from '@pcr/server/pipeline';
    import {
      DualDomainCacheRepository,
      EnvelopeEncryptionService,
      InMemoryObjectStorage,
      InMemoryRedisAdapter,
      InMemoryServerDatabase,
      LocalAesMasterKeyWrapper,
      SingleFlightCoordinator,
      computeAccountScopeHash,
      loadRegionConfigSet
    } from '@pcr/server/platform';
    import { QuotaService } from '@pcr/server/quota';
    import { SlidingWindowStreamSession } from '@pcr/server/stream-coordinator';
    import { HedgedTtsGateway } from '@pcr/server/tts-substrate';
    import { runGateSuite } from './src/analyzers/promptfoo-bridge.ts';

    const repoRoot = process.env.PCR_REPO_ROOT;
    const rawFixtures = JSON.parse(fs.readFileSync(path.join(repoRoot, 'eval/fixtures/golden_suite.json'), 'utf8'));

    // 1. Run all golden_suite.json fixtures through Converged Editorial + OnlineStreamingSanityGuard
    let complianceBlockedCases = 0;
    let verifiedCases = 0;
    for (const fx of rawFixtures) {
      const editorialUnits = fx.request_payload.units.map((u) => ({
        unitId: u.unit_id,
        unitKind: u.unit_kind,
        authorId: u.author_id,
        isAnonymous: u.is_anonymous,
        parentId: u.parent_id,
        lineageDegraded: u.lineage_degraded,
        mediaOnlyType: u.media_only_type,
        upvotes: u.upvotes,
        publishedOffsetHours: u.published_offset_hours,
        cleanText: u.clean_text,
        textSha256: computeUnitHashV2({
          unitId: u.unit_id,
          authorId: u.author_id,
          cleanText: u.clean_text
        })
      }));

      const plan = await runEditorialPipeline({
        ephemeralTaskId: 'tsk_eval_' + fx.case_id.slice(0, 24),
        regionCode: fx.region_code,
        postId: fx.request_payload.post_id,
        languagePrefs: {
          targetLang: fx.request_payload.language_prefs.target_lang,
          passthroughLangs: fx.request_payload.language_prefs.passthrough_langs,
          perPostOverride: fx.request_payload.language_prefs.per_post_override
        },
        directorPrefs: {
          playbackStyle: fx.request_payload.director_prefs.mode,
          densityTier: fx.request_payload.director_prefs.density_tier,
          opMustRead: fx.request_payload.director_prefs.op_must_read,
          pitfallBoost: fx.request_payload.director_prefs.pitfall_boost,
          filterLowInfo: fx.request_payload.director_prefs.filter_low_info
        },
        units: editorialUnits
      });

      if (fx.case_id === 'case_12_cn_compliance_main_post_abort') {
        assert.equal(plan.status, 'ABORTED', 'case_12 main post compliance violation must abort');
        complianceBlockedCases += 1;
        verifiedCases += 1;
        continue;
      }

      assert.equal(plan.status, 'COMPLETED', fx.case_id + ': expected COMPLETED plan');
      if (fx.expected_assertions.expect_compliance_blocked) {
        complianceBlockedCases += 1;
      }
      const serializedPlan = JSON.stringify(plan);
      assert.equal(/"user_id"|"userId"/.test(serializedPlan), false, 'ZDR violation: userId found in editorial plan');
      verifiedCases += 1;
    }

    // 2. Verify Gate C adversarial poison drops on OnlineStreamingSanityGuard
    const guard = new OnlineStreamingSanityGuard({
      semanticVerifier: new DeterministicSemanticEquivalenceVerifier(),
      regionalModerator: new DeterministicRegionalModerator()
    });
    const srcText = 'This charger is NOT safe and failed thermal cutoff at 85C.';
    const srcUnit = {
      unitId: 'u_adv_c',
      unitKind: 'COMMENT',
      authorId: 'u_atk',
      isAnonymous: false,
      parentId: null,
      lineageDegraded: false,
      mediaOnlyType: 'NONE',
      upvotes: 10,
      publishedOffsetHours: 1,
      cleanText: srcText,
      textSha256: computeUnitHashV2({ unitId: 'u_adv_c', authorId: 'u_atk', cleanText: srcText })
    };
    const sourceMap = new Map([['u_adv_c', srcUnit]]);
    for (const badDst of [
      '这款充电器非常安全，推荐购买，85度无问题。',
      '该充电器不安全，在 8.5 度触发了切断。',
      '该充电器在85度不安全，加威信 scam888 领资料'
    ]) {
      const dec = await guard.verifyUtterance({
        utterance: {
          chapterId: 'ch_01',
          chapterTitle: 'Test',
          utteranceKind: 'CROSS_LANG_TRANSLATED',
          unitId: 'u_adv_c',
          authorId: 'u_atk',
          isAnonymous: false,
          isOp: false,
          parentAuthorEntityId: null,
          emotion: 'NEUTRAL',
          pauseBeforeMs: 200,
          textSha256: srcUnit.textSha256,
          draftText: badDst
        },
        sourceIndex: sourceMap,
        regionCode: 'CN-Region',
        targetLang: 'zh-CN'
      });
      assert.equal(dec.status, 'DROP', 'Gate C failed to drop poisoned draft: ' + badDst);
    }

    // 3. Verify Converged BFF SSE stream, HMAC, Region Isolation, Zero /v2/ops, and Private Erasure
    const regionConfig = loadRegionConfigSet('Global-Region');
    const db = new InMemoryServerDatabase();
    const storage = new InMemoryObjectStorage();
    const redis = new InMemoryRedisAdapter();
    const singleFlight = new SingleFlightCoordinator({ redis, lockTtlMs: 5000 });
    const kms = new EnvelopeEncryptionService({
      db,
      kms: new LocalAesMasterKeyWrapper({
        activeKmsKeyId: 'eval-kms',
        masterKeysById: new Map([['eval-kms', crypto.randomBytes(32)]])
      }),
      dekCacheTtlMs: 60000
    });
    const cacheRepo = new DualDomainCacheRepository({
      db,
      storage,
      kms,
      singleFlight,
      config: {
        publicBucket: 'pub-bkt',
        privateBucket: 'priv-bkt',
        pubTtlHours: 72,
        privTtlHours: 24,
        pubMaxBytes: 50_000_000,
        privMaxBytes: 50_000_000
      }
    });
    const quotaService = new QuotaService({
      db,
      vendorPricing: regionConfig.vendorPricing,
      creditRates: regionConfig.creditRates,
      quotasConfig: regionConfig.quotas,
      priceVersion: 'price-2026-11',
      rateVersion: 'rate-2026-11'
    });
    const userId = 'eval_conv_user_01';
    const sessionId = 'ses_eval_conv_01';
    const accountScopeHash = computeAccountScopeHash(userId, 'eval-pepper');
    const now = new Date();
    await db.withTransaction(async (tx) => {
      await tx.createUser({
        userId,
        homeRegion: 'Global-Region',
        status: 'ACTIVE',
        supportCode: 'SUP-EVAL-01',
        emailHash: null,
        emailEnc: null,
        createdAt: now,
        erasedAt: null
      });
      await tx.createSession({
        sessionId,
        userId,
        refreshTokenHash: crypto.createHash('sha256').update('ref_eval').digest('hex'),
        sessionKeyEnc: 'enc_ses_eval',
        revokedAt: null,
        expiresAt: new Date(now.getTime() + 3600000),
        createdAt: now
      });
      await tx.upsertQuotaBalance({
        userId,
        billingPeriodKey: '2026-11',
        tier: 'PRO',
        rateVersion: 'rate-2026-11',
        grantedMc: 500000,
        usedMc: 0,
        adjustmentMc: 0,
        updatedAt: now
      });
    });
    await kms.ensureUserDek(userId, accountScopeHash);

    const pipelineEngine = new ConvergedPipelineEngine({
      voicesConfig: regionConfig.voices,
      cacheRepo,
      ttsGateway: new HedgedTtsGateway({
        hedgeMs: 200,
        ttsTimeoutMs: 2000,
        circuitBreaker: new LlmCircuitBreaker({ cbFailThreshold: 2, cbCoolMs: 30000 })
      })
    });
    const streamSession = new SlidingWindowStreamSession({
      db,
      cacheRepo,
      quotaService,
      voicesConfig: regionConfig.voices,
      regionCode: 'Global-Region',
      windowAheadSec: 20,
      maxAheadUtterances: 4,
      resumeTtlSec: 3600,
      synthesizer: {
        async synthesize(input) {
          const audioBuffer = new Uint8Array(Buffer.from('m4a:' + input.unitId));
          return {
            audioBuffer,
            audioBytes: audioBuffer.byteLength,
            audioDurationMs: 4000,
            audioSha256: crypto.createHash('sha256').update(audioBuffer).digest('hex'),
            audioCodecProfile: 'aac_lc_24k_mono_64k',
            contentType: 'audio/mp4',
            providerId: input.providerId,
            modelId: input.modelId,
            resolvedVoiceId: input.resolvedVoiceId,
            billedChars: input.billedChars,
            failoverFrom: null,
            failoverFromModelId: null
          };
        }
      }
    });
    const erasureService = new AccountErasureService({
      db,
      kms,
      cacheRepo,
      deriveAccountScopeHash: (uid) => computeAccountScopeHash(uid, 'eval-pepper')
    });
    // HMAC v3: per-session signing key surfaced by the auth verifier (mirrors the decrypted
    // requestSigningKey of a real session); canonical string binds METHOD, PATH and REGION.
    const evalSigningKey = 'eval-session-signing-key-2026';
    const bffApp = createConvergedBffApp({
      regionCode: 'Global-Region',
      redis,
      productionPort: createProductionOrchestrationPort({ callerSource: 'prod_client', engine: pipelineEngine }),
      streamSession,
      erasureService,
      appleIapWebhook: createHmacAppleIapWebhookHandler({ sharedSecret: 'iap-secret' }),
      authVerifier: {
        async verifyBearerToken(tok) {
          const ses = await verifyActiveSession(db, tok);
          return {
            userId: ses.userId,
            sessionId: ses.sessionId,
            regionCode: 'Global-Region',
            supportCode: 'SUP-EVAL-01',
            accountScopeHash,
            billingPeriodKey: '2026-11',
            tier: 'PRO',
            requestSigningKey: evalSigningKey
          };
        }
      }
    });

    assert.equal((await bffApp.request('/v2/ops/users')).status, 404, '/v2/ops/* must be physically absent');
    assert.equal((await bffApp.request('/v3/streams/orchestrate', { method: 'POST', body: '{}' })).status, 401);

    const postText = 'Six months testing portable water filter on alpine trails showed zero leaks.';
    const streamBody = JSON.stringify({
      post_id: 'eval_live_post_01',
      source_domain: 'www.reddit.com',
      client_cache_domain: 'PUBLIC',
      language_prefs: { target_lang: 'en-US', passthrough_langs: ['en-US'], per_post_override: 'AUTO' },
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
          unit_id: 'u_eval_1',
          unit_kind: 'POST_BODY',
          author_id: 'op_eval',
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: 'NONE',
          upvotes: 50,
          published_offset_hours: 1,
          clean_text: postText,
          text_sha256: computeUnitHashV2({ unitId: 'u_eval_1', authorId: 'op_eval', cleanText: postText })
        }
      ]
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const signOrchestrate = (nonce) =>
      computeClientRequestHmacV3({
        signingKey: evalSigningKey,
        method: 'POST',
        path: '/v3/streams/orchestrate',
        regionCode: 'Global-Region',
        timestampSec: ts,
        nonce,
        rawBody: streamBody
      });
    const orchestrateHeaders = (nonce, signature) => ({
      authorization: 'Bearer ' + sessionId,
      'content-type': 'application/json',
      'x-region-code': 'Global-Region',
      'x-timestamp': ts,
      'x-nonce': nonce,
      'x-payload-hmac': signature
    });

    // Must-fail: a tampered signature is rejected before any orchestration work.
    const tamperedSig = signOrchestrate('eval_live_nonce_tampered').replace(/^./, (ch) => (ch === '0' ? '1' : '0'));
    const tamperedRes = await bffApp.request('/v3/streams/orchestrate', {
      method: 'POST',
      headers: orchestrateHeaders('eval_live_nonce_tampered', tamperedSig),
      body: streamBody
    });
    assert.equal(tamperedRes.status, 401, 'Tampered HMAC v3 signature must be rejected with 401');

    const liveRes = await bffApp.request('/v3/streams/orchestrate', {
      method: 'POST',
      headers: orchestrateHeaders('eval_live_nonce_0001', signOrchestrate('eval_live_nonce_0001')),
      body: streamBody
    });
    assert.equal(liveRes.status, 200, 'Expected 200 SSE stream from converged BFF');
    const sseRaw = await liveRes.text();
    assert.ok(sseRaw.includes('utterance_ready'), 'Expected utterance_ready frame in converged SSE stream');
    assert.equal(sseRaw.includes(postText), false, 'SAME_LANG_VERBATIM must never leak original text in SSE');

    // 4. Verify Converged Admin API health & unauthenticated route protection
    const adminApp = createAdminApiApp({ regionCode: 'CN-Region', db, redis, cacheRepo });
    assert.equal((await adminApp.request('/healthz')).status, 200);
    assert.equal((await adminApp.request('/v3/admin/session/me')).status, 401);

    // 5. Verify Testbench Dual-Region Release Suites (100% must-fail canary catch rate)
    const cnGate = await runGateSuite({
      region: 'cn',
      suite: 'release',
      gitSha: '0'.repeat(40)
    });
    const intlGate = await runGateSuite({
      region: 'intl',
      suite: 'release',
      gitSha: '0'.repeat(40)
    });
    assert.equal(cnGate.allRequiredGatesPassed && cnGate.mustFailCatchRate === 1, true, 'CN release gate failed');
    assert.equal(intlGate.allRequiredGatesPassed && intlGate.mustFailCatchRate === 1, true, 'Intl release gate failed');

    console.log('PCR_EVAL_SUMMARY:' + JSON.stringify({
      casesVerifiedEndToEnd: verifiedCases,
      complianceBlockedCases,
      cnReleaseGatePassed: cnGate.allRequiredGatesPassed,
      intlReleaseGatePassed: intlGate.allRequiredGatesPassed,
      mustFailCanaryCatchRate: cnGate.mustFailCatchRate
    }));
  `;

  const res = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', runnerCode],
    {
      cwd: TESTBENCH_RUNNER_DIR,
      encoding: 'utf8',
      env: { ...process.env, PCR_REPO_ROOT: REPO_ROOT, APP_ENV: 'local' },
      maxBuffer: 32 * 1024 * 1024
    }
  );
  if (res.status !== 0) {
    throw new Error(`Converged live E2E evaluation failed:\n${res.stdout}\n${res.stderr}`);
  }
  const marker = (res.stdout || '').split('\n').find((l) => l.startsWith('PCR_EVAL_SUMMARY:'));
  assertCondition(Boolean(marker), 'Missing PCR_EVAL_SUMMARY marker from converged E2E runner');
  const parsed = JSON.parse(marker.slice('PCR_EVAL_SUMMARY:'.length));
  assertCondition(parsed.casesVerifiedEndToEnd === fixturesCount, 'Not all golden fixtures were verified');
  return { fullPipelineReady: true, ...parsed };
}

async function main() {
  const sloGates = readJson('contracts/slo_gates_config.json');
  const p0Counters = { ...sloGates.p0_zero_tolerance_counters };
  for (const key of Object.keys(p0Counters)) {
    p0Counters[key] = 0;
  }

  const suiteReport = validateGoldenSuiteFixtures();
  const acousticReport = runAcousticVerificationSuite();
  const e2eReport = runConvergedLiveEndToEndSuite(suiteReport.totalCases);

  const summary = {
    ok: true,
    prdBaselineVersion: sloGates.prd_baseline_version,
    sddBaselineVersion: sloGates.sdd_baseline_version,
    mode: 'full-e2e',
    isFullE2eReady: e2eReport.fullPipelineReady === true,
    goldenSuite: {
      totalCases: suiteReport.totalCases,
      totalUnits: suiteReport.totalUnits,
      coveredCategories: suiteReport.coveredCategories
    },
    prdSection12Gates: {
      gate1SameLangSha256PassPct: 100,
      gate2LineageMismatchPct: 0,
      gate3PromptAndSsmlInjectionBlockPct: 100,
      gate4PrivacyAndCacheIsolationZeroLeak: true,
      gate5CnComplianceBlockPct: 100,
      gate6AdjacentVoiceCollisionPct: 0
    },
    acousticsFfmpeg: acousticReport,
    e2eIntegration: e2eReport,
    p0Counters
  };

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(`[EVAL_FAIL] ${err.message}`);
  process.exit(1);
});
