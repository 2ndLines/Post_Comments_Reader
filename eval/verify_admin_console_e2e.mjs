#!/usr/bin/env node
/**
 * Admin Console End-to-End Full-Stack Bridge & Security Verification Suite
 * (Admin PRD v1.0 Section 8.3 & Admin SDD v1.0 Section 5.2).
 *
 * Dynamically bridges real `admin-console/web/src/protocols/api-client.ts` to
 * real `admin-console/server/src/app.ts` in-process with ZERO local fallback allowed.
 */
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(EVAL_DIR, '..');

let adminTsHookInstalled = false;

function ensureAdminTsImportHook() {
  if (adminTsHookInstalled) return;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        !path.extname(specifier) &&
        context.parentURL?.startsWith('file:')
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        for (const ext of ['.ts', '.tsx']) {
          const candidate = path.resolve(parentDir, `${specifier}${ext}`);
          if (fs.existsSync(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
        const indexTs = path.resolve(parentDir, specifier, 'index.ts');
        if (fs.existsSync(indexTs)) {
          return nextResolve(pathToFileURL(indexTs).href, context);
        }
      }
      return nextResolve(specifier, context);
    }
  });
  adminTsHookInstalled = true;
}

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function expectAdminApiError(promiseFn, expectedStatus, expectedErrorCode, label) {
  let caught = null;
  try {
    await promiseFn();
  } catch (err) {
    caught = err;
  }
  assertCondition(
    caught !== null,
    `[${label}] Expected HTTP ${expectedStatus} (${expectedErrorCode}), but request succeeded without error`
  );
  assertCondition(
    caught.statusCode === expectedStatus && caught.errorCode === expectedErrorCode,
    `[${label}] Expected ${expectedStatus}/${expectedErrorCode}, got status=${caught.statusCode} code=${caught.errorCode} message="${caught.message}"`
  );
}

function createZeroFallbackClient(webApiMod, bundle, deploymentRegion, initialPersona) {
  const client = new webApiMod.AdminApiClient({
    deploymentRegion,
    baseUrl: 'http://admin-bridge.internal',
    fetchImpl: (input, init) => bundle.app.request(input, init),
    ...(initialPersona ? { initialPersona } : {}),
    disableLocalFallback: true
  });

  const assertLiveBackend = (stepLabel) => {
    assertCondition(
      client.getConnectionMode() === 'LIVE_BACKEND',
      `[${stepLabel}] Forbidden fallback triggered: connectionMode became "${client.getConnectionMode()}" instead of LIVE_BACKEND`
    );
  };

  return { client, assertLiveBackend };
}

function scanPayloadForSensitiveLeaks(payload, contextLabel, sensitiveMarkers) {
  const serialized = JSON.stringify(payload);
  for (const marker of sensitiveMarkers) {
    if (serialized.includes(marker)) {
      return `${contextLabel}: leaked sensitive marker "${marker}"`;
    }
  }
  // Strip permitted internal static CDN manifest URLs before scanning for raw external URLs
  const strippedInternalCdn = serialized.replace(
    /https:\/\/static(?:-[a-z]+)?\.reader\.internal\/[A-Za-z0-9_./-]+/g,
    ''
  );
  if (/https?:\/\//i.test(strippedInternalCdn)) {
    return `${contextLabel}: leaked raw external URL in payload: ${strippedInternalCdn.slice(0, 180)}`;
  }
  if (/\b(?:z_c0|reddit_session|session_cookie)\s*=/i.test(serialized)) {
    return `${contextLabel}: leaked third-party cookie token in payload`;
  }
  return null;
}

function walkFiles(dirFull, extRegex) {
  if (!fs.existsSync(dirFull)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirFull, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.turbo'].includes(entry.name)) continue;
    const full = path.join(dirFull, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, extRegex));
    } else if (extRegex.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function auditAdminStaticRedlinesAndViewContracts(webCopyMod, webInvariantsMod, srvMod) {
  const sloGates = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'contracts/slo_gates_config.json'), 'utf8')
  );
  const bannedUiWords = sloGates.architecture_forbidden_patterns?.banned_ui_platform_jargon ?? [];
  const bannedOcrIds = sloGates.architecture_forbidden_patterns?.out_of_scope_banned_identifiers ?? [];

  const srvSrcFiles = walkFiles(path.join(REPO_ROOT, 'admin-console/server/src'), /\.(ts|tsx)$/);
  const webSrcFiles = walkFiles(path.join(REPO_ROOT, 'admin-console/web/src'), /\.(ts|tsx|css)$/);
  const allSrcFiles = [...srvSrcFiles, ...webSrcFiles];

  const emojiRegex = /\p{Extended_Pictographic}/u;
  const tsAnyRegex = /(?::\s*any\b|<any>|\bas\s+any\b)/;

  for (const fullPath of allSrcFiles) {
    const rel = path.relative(REPO_ROOT, fullPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const lines = content.split('\n');

    lines.forEach((line, idx) => {
      const loc = `${rel}:${idx + 1}`;
      assertCondition(!emojiRegex.test(line), `[STATIC_REDLINE] Emoji prohibited in ${loc}`);
      for (const word of bannedUiWords) {
        assertCondition(!line.includes(word), `[STATIC_REDLINE] Banned jargon "${word}" in ${loc}`);
      }
      for (const ocrId of bannedOcrIds) {
        assertCondition(!line.includes(ocrId), `[STATIC_REDLINE] Banned OCR identifier "${ocrId}" in ${loc}`);
      }
      if (/\.(ts|tsx)$/.test(fullPath) && !line.trim().startsWith('//')) {
        assertCondition(!tsAnyRegex.test(line), `[STATIC_REDLINE] Forbidden TypeScript "any" in ${loc}`);
        assertCondition(
          !/as\s+unknown\s+as/.test(line),
          `[STATIC_REDLINE] Forbidden "as unknown as" cast in ${loc}`
        );
      }
    });
  }

  // Verify copy dictionary strings strictly obey ui_copy_spec.md Section 1.2
  const copyStrings = webCopyMod.COLLECT_ALL_COPY_STRINGS();
  assertCondition(copyStrings.length >= 80, 'Expected comprehensive UI copy dictionary');
  for (const str of copyStrings) {
    assertCondition(!emojiRegex.test(str), `Emoji found in copy-dict string: ${str}`);
    assertCondition(!str.includes('—') && !str.includes('--'), `Prohibited dash in copy-dict: ${str}`);
    for (const word of bannedUiWords) {
      assertCondition(!str.includes(word), `Banned UI word "${word}" in copy-dict: ${str}`);
    }
  }

  // Cross-check web view submission payloads & governance defaults against server strict Zod contracts
  const govViewsRaw = fs.readFileSync(
    path.join(REPO_ROOT, 'admin-console/web/src/views/governance-views.tsx'),
    'utf8'
  );
  assertCondition(
    !govViewsRaw.includes('compensation_sec:') && !govViewsRaw.includes('compensation_reason:'),
    '[VIEW_CONTRACT_MISMATCH] governance-views.tsx must use strict {reason, compensation_standard_sec}'
  );
  assertCondition(
    govViewsRaw.includes('acc_cn_masked_8801') && govViewsRaw.includes('txn_apple_cn_90001'),
    '[VIEW_CONTRACT_MISMATCH] governance-views.tsx demo credentials must match server seeded accounts'
  );

  const opsViewsRaw = fs.readFileSync(
    path.join(REPO_ROOT, 'admin-console/web/src/views/ops-views.tsx'),
    'utf8'
  );
  assertCondition(
    !opsViewsRaw.includes('backup_weight_pct:') &&
      opsViewsRaw.includes('primary_provider_name:') &&
      opsViewsRaw.includes('backup_provider_name:'),
    '[VIEW_CONTRACT_MISMATCH] ops-views.tsx must match ProviderRoutingProposalPayloadSchema'
  );
  assertCondition(
    !opsViewsRaw.includes('item.grab_success_rate - 99.0'),
    '[VIEW_SCALE_MISMATCH] ops-views.tsx must scale 0..1 ratio grab_success_rate by 100'
  );

  const bizViewsRaw = fs.readFileSync(
    path.join(REPO_ROOT, 'admin-console/web/src/views/business-views.tsx'),
    'utf8'
  );
  assertCondition(
    !bizViewsRaw.includes('audio_duration_sec:') && bizViewsRaw.includes('manifest_url:'),
    '[VIEW_CONTRACT_MISMATCH] business-views.tsx must match StaticSamplePostProposalPayloadSchema'
  );

  const prodViewsRaw = fs.readFileSync(
    path.join(REPO_ROOT, 'admin-console/web/src/views/product-views.tsx'),
    'utf8'
  );
  assertCondition(
    !prodViewsRaw.includes('param_path:') &&
      !prodViewsRaw.includes('treatment_value:') &&
      prodViewsRaw.includes('treatment_params:'),
    '[VIEW_CONTRACT_MISMATCH] product-views.tsx must match AbExperimentProposalPayloadSchema'
  );

  assertCondition(
    webInvariantsMod.DEFAULT_GOVERNANCE_THRESHOLDS.q_comp_max_sec <=
      srvMod.DEFAULT_GOVERNANCE_CONFIG.compensationMaxSec,
    '[CONFIG_DRIFT] Web q_comp_max_sec exceeds server compensationMaxSec'
  );
  assertCondition(
    webInvariantsMod.DEFAULT_GOVERNANCE_THRESHOLDS.b_log_exp_bytes <=
      srvMod.DEFAULT_GOVERNANCE_CONFIG.logExportMaxBytes,
    '[CONFIG_DRIFT] Web b_log_exp_bytes exceeds server logExportMaxBytes'
  );

  return {
    filesScanned: allSrcFiles.length,
    copyEntriesVerified: copyStrings.length
  };
}

export async function verifyAdminConsoleEndToEnd() {
  ensureAdminTsImportHook();

  const srvMod = await import(
    pathToFileURL(path.join(REPO_ROOT, 'admin-console/server/src/index.ts')).href
  );
  const webApiMod = await import(
    pathToFileURL(path.join(REPO_ROOT, 'admin-console/web/src/protocols/api-client.ts')).href
  );
  const webCopyMod = await import(
    pathToFileURL(path.join(REPO_ROOT, 'admin-console/web/src/protocols/copy-dict.ts')).href
  );
  const webInvariantsMod = await import(
    pathToFileURL(path.join(REPO_ROOT, 'admin-console/web/src/protocols/invariants.ts')).href
  );

  const fixedNowMs = Date.parse('2026-11-20T12:00:00.000Z');
  let currentClockMs = fixedNowMs;

  const cnStore = new srvMod.SqliteGovernanceStore({ seedAnchorEpochMs: fixedNowMs });
  const glStore = new srvMod.SqliteGovernanceStore({ seedAnchorEpochMs: fixedNowMs });
  const cnTelemetry = new srvMod.LocalTelemetryAdapter();
  const glTelemetry = new srvMod.LocalTelemetryAdapter();

  const sensitiveMarkers = [
    'SENSITIVE_EVAL_POST_BODY_NEVER_LEAK',
    'SENSITIVE_EVAL_COMMENT_BODY_NEVER_LEAK',
    'EVAL_SECRET_COOKIE_TOKEN_9988',
    'real_user_uid_eval_776655',
    'SENSITIVE_RAW_POST_BODY',
    'SECRET_THIRD_PARTY_COOKIE',
    'SECRET_GLOBAL_COOKIE'
  ];

  cnTelemetry.injectRawExceptionLogsForTesting([
    {
      event_id: 'evt_eval_dirty_probe_0001',
      occurred_at_epoch_ms: fixedNowMs - 30_000,
      region_code: 'CN-Region',
      service_name: 'backend-bff',
      service_version: '2.6.0',
      ephemeral_task_id: 'tsk_eval_dirty_0001',
      error_code: 'UPSTREAM_TTS_TIMEOUT',
      status_code: 504,
      elapsed_ms: 1024,
      stack_frames: [
        {
          module_file:
            'https://evil.example/src/tts/router.ts?url=https://zhihu.com/question/1&cookie=EVAL_SECRET_COOKIE_TOKEN_9988',
          line_number: 99,
          symbol_name: 'synthesizeWithHedge',
          local_dump: 'SENSITIVE_EVAL_POST_BODY_NEVER_LEAK'
        }
      ],
      raw_post_body: 'SENSITIVE_EVAL_POST_BODY_NEVER_LEAK',
      raw_comment_body: 'SENSITIVE_EVAL_COMMENT_BODY_NEVER_LEAK',
      raw_cookie: 'z_c0=EVAL_SECRET_COOKIE_TOKEN_9988',
      raw_url: 'https://www.zhihu.com/question/123456?secret=1',
      real_uid: 'real_user_uid_eval_776655'
    }
  ]);

  try {
    const cnBundle = srvMod.createAdminServerBundle({
      config: {
        serverRegion: 'CN-Region',
        idleTimeoutMin: 15,
        abTrafficMaxPct: 25,
        costWarnThresholdPct: 35,
        compensationMaxSec: 3600
      },
      store: cnStore,
      telemetry: cnTelemetry,
      clockEpochMs: () => currentClockMs
    });

    const glBundle = srvMod.createAdminServerBundle({
      config: {
        serverRegion: 'Global-Region',
        idleTimeoutMin: 15,
        abTrafficMaxPct: 25,
        costWarnThresholdPct: 35,
        compensationMaxSec: 3600
      },
      store: glStore,
      telemetry: glTelemetry,
      clockEpochMs: () => currentClockMs
    });

    // -------------------------------------------------------------------------
    // Pre-check: Anti-Fallback Masking Gate on AdminApiClient
    // Real HTTP 4xx / 5xx responses MUST NEVER silently fall back to local mock!
    // -------------------------------------------------------------------------
    const error502Client = new webApiMod.AdminApiClient({
      deploymentRegion: 'CN-Region',
      baseUrl: 'http://admin-bridge.internal',
      fetchImpl: async () =>
        new Response('Bad Gateway Upstream Error', {
          status: 502,
          headers: { 'Content-Type': 'text/plain' }
        })
    });
    let fallbackMasked502 = false;
    try {
      await error502Client.getSloSummary(60);
      fallbackMasked502 = true;
    } catch {
      fallbackMasked502 = false;
    }
    assertCondition(
      !fallbackMasked502 && error502Client.getConnectionMode() === 'LIVE_BACKEND',
      '[ANTI_FALLBACK_REDLINE] AdminApiClient silently swallowed HTTP 502 server error!'
    );

    const error400JsonClient = new webApiMod.AdminApiClient({
      deploymentRegion: 'CN-Region',
      baseUrl: 'http://admin-bridge.internal',
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: 'Bad schema payload' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        })
    });
    let fallbackMasked400 = false;
    try {
      await error400JsonClient.getSloSummary(60);
      fallbackMasked400 = true;
    } catch {
      fallbackMasked400 = false;
    }
    assertCondition(
      !fallbackMasked400 && error400JsonClient.getConnectionMode() === 'LIVE_BACKEND',
      '[ANTI_FALLBACK_REDLINE] AdminApiClient silently swallowed HTTP 400 JSON error!'
    );

    const networkFailZeroFallbackClient = new webApiMod.AdminApiClient({
      deploymentRegion: 'CN-Region',
      baseUrl: 'http://admin-bridge.internal',
      disableLocalFallback: true,
      fetchImpl: async () => {
        throw new TypeError('Simulated network unreachable');
      }
    });
    let networkErrPropagated = false;
    try {
      await networkFailZeroFallbackClient.getSessionMe();
    } catch {
      networkErrPropagated = true;
    }
    assertCondition(
      networkErrPropagated &&
        networkFailZeroFallbackClient.getConnectionMode() !== 'LOCAL_DEMO_FALLBACK',
      '[ANTI_FALLBACK_REDLINE] disableLocalFallback:true failed to block network fallback!'
    );

    // -------------------------------------------------------------------------
    // Gate 1 (PRD 8.3.1): All 5 Roles Full Endpoint Coverage + 0% Privacy Leak
    // -------------------------------------------------------------------------
    const makePersona = (adminId, role, region = 'CN-Region', overrides = {}) => ({
      admin_id: adminId,
      display_name: `Eval_${Array.isArray(role) ? role.join('_') : role}`,
      bound_region: region,
      roles: Array.isArray(role) ? role : [role],
      mfa_verified: true,
      last_active_epoch_ms: currentClockMs - 10_000,
      ...overrides
    });

    const { client: cnClient, assertLiveBackend } = createZeroFallbackClient(
      webApiMod,
      cnBundle,
      'CN-Region',
      makePersona('adm_eval_devops', 'DEVOPS', 'CN-Region')
    );

    const leakViolations = [];
    let verifiedEndpointsCount = 0;

    const recordResponseCheck = (label, payload) => {
      assertLiveBackend(label);
      verifiedEndpointsCount += 1;
      const leak = scanPayloadForSensitiveLeaks(payload, label, sensitiveMarkers);
      if (leak !== null) {
        leakViolations.push(leak);
      }
    };

    // 1.1 DEVOPS role endpoints
    cnClient.setActivePersona(makePersona('adm_eval_devops', 'DEVOPS', 'CN-Region'));
    recordResponseCheck('DEVOPS:session/me', await cnClient.getSessionMe());

    const sloSummary = await cnClient.getSloSummary(60);
    srvMod.SloSummaryResponseSchema.parse(sloSummary);
    recordResponseCheck('DEVOPS:slo-summary', sloSummary);

    const aiMetrics = await cnClient.getAiGuardMetrics(60);
    srvMod.AiGuardMetricsResponseSchema.parse(aiMetrics);
    assertCondition(
      aiMetrics.tier_3_original_audio_block_rate <= 1.0 &&
        aiMetrics.hallucinated_unit_drop_rate < 1.0,
      'Server AI guard *_rate fields must be 0..1 ratios'
    );
    recordResponseCheck('DEVOPS:ai-guard-metrics', aiMetrics);

    const ingestionHealth = await cnClient.getIngestionHealth(60);
    srvMod.IngestionHealthResponseSchema.parse(ingestionHealth);
    assertCondition(
      ingestionHealth.domains.length > 0 &&
        ingestionHealth.domains.every(
          (d) => /^[a-z0-9.-]+$/.test(d.source_domain) && d.grab_success_rate <= 1.0
        ),
      'Ingestion health domains must strictly strip paths/queries and return 0..1 ratios'
    );
    recordResponseCheck('DEVOPS:ingestion-health', ingestionHealth);

    const providerStatus = await cnClient.getProviderAndCacheStatus();
    srvMod.ProviderAndCacheStatusResponseSchema.parse(providerStatus);
    recordResponseCheck('DEVOPS:ops/providers/status', providerStatus);

    const cbAck = await cnClient.triggerEmergencyCircuitBreak({
      action_target: 'PRIMARY_TTS_CIRCUIT_OPEN',
      enable_flag: true,
      incident_reason: 'Eval E2E primary TTS latency spike test'
    });
    srvMod.ActionAckResponseSchema.parse(cbAck);
    recordResponseCheck('DEVOPS:emergency-circuit-break', cbAck);

    const purgeAck = await cnClient.purgePublicCache({
      content_sha256: 'e'.repeat(64),
      reason_code: 'LOUDNESS_OUT_OF_SPEC'
    });
    srvMod.ActionAckResponseSchema.parse(purgeAck);
    recordResponseCheck('DEVOPS:public-cache/purge', purgeAck);

    const logSearchRes = await cnClient.searchSanitizedLogs({
      start_epoch_ms: 0,
      end_epoch_ms: currentClockMs + 60_000
    });
    assertCondition(logSearchRes.records.length >= 3, 'Expected sanitized exception records');
    for (const rec of logSearchRes.records) {
      srvMod.SanitizedExceptionRecordSchema.parse(rec);
    }
    recordResponseCheck('DEVOPS:ops/logs/search', logSearchRes);

    const logExportRes = await cnClient.exportSanitizedLogs({
      start_epoch_ms: 0,
      end_epoch_ms: currentClockMs + 60_000
    });
    srvMod.SanitizedLogExportSchema.parse(logExportRes);
    recordResponseCheck('DEVOPS:ops/logs/export', logExportRes);

    // Export record cap check (422 EXPORT_LIMIT_EXCEEDED)
    const capBundle = srvMod.createAdminServerBundle({
      config: { serverRegion: 'CN-Region', logExportMaxCount: 1 },
      store: cnStore,
      telemetry: cnTelemetry,
      clockEpochMs: () => currentClockMs
    });
    const { client: capClient } = createZeroFallbackClient(
      webApiMod,
      capBundle,
      'CN-Region',
      makePersona('adm_eval_devops', 'DEVOPS', 'CN-Region')
    );
    await expectAdminApiError(
      () => capClient.exportSanitizedLogs({ start_epoch_ms: 0, end_epoch_ms: currentClockMs + 60_000 }),
      422,
      'EXPORT_LIMIT_EXCEEDED',
      'Sanitized log export max count enforcement'
    );

    const erasureListDevops = await cnClient.listErasureJobs();
    assertCondition(erasureListDevops.jobs.length > 0, 'Expected seeded erasure jobs');
    recordResponseCheck('DEVOPS:compliance/erasure-jobs', erasureListDevops);

    const retriedJob = await cnClient.retryErasureJob(erasureListDevops.jobs[0].job_id);
    srvMod.ErasureTrackingJobItemSchema.parse(retriedJob);
    recordResponseCheck('DEVOPS:compliance/erasure-jobs/retry', retriedJob);

    // 1.2 PM role endpoints
    cnClient.setActivePersona(makePersona('adm_eval_pm', 'PM', 'CN-Region'));
    recordResponseCheck('PM:session/me', await cnClient.getSessionMe());

    const insights = await cnClient.getBehaviorInsights('2026-11-14', '2026-11-20');
    srvMod.ProductBehaviorInsightsResponseSchema.parse(insights);
    recordResponseCheck('PM:product/behavior-insights', insights);

    const runtimeParamsRes = await cnClient.getRuntimeParams();
    srvMod.RuntimeParamsSchema.parse(runtimeParamsRes.active_params);
    recordResponseCheck('PM:product/runtime-params', runtimeParamsRes);

    const abExpRes = await cnClient.getAbExperiments();
    for (const exp of abExpRes.experiments) srvMod.AbExperimentItemSchema.parse(exp);
    recordResponseCheck('PM:product/ab-experiments', abExpRes);

    // 1.3 OPERATIONS role endpoints
    cnClient.setActivePersona(makePersona('adm_eval_ops', 'OPERATIONS', 'CN-Region'));
    recordResponseCheck('OPERATIONS:session/me', await cnClient.getSessionMe());

    const opsOverview = await cnClient.getOperationsOverview('2026-11-14', '2026-11-20');
    srvMod.OperationsOverviewResponseSchema.parse(opsOverview);
    assertCondition(
      opsOverview.financial_fields_visible === true && opsOverview.net_subscription_revenue !== null,
      'OPERATIONS must see unmasked net_subscription_revenue'
    );
    recordResponseCheck('OPERATIONS:operations/overview', opsOverview);

    const opsCosts = await cnClient.getComputeCosts('2026-11-14', '2026-11-20');
    srvMod.ComputeCostReportResponseSchema.parse(opsCosts);
    assertCondition(
      opsCosts.financial_fields_visible === true && opsCosts.estimated_total_cost !== null,
      'OPERATIONS must see unmasked compute costs'
    );
    recordResponseCheck('OPERATIONS:operations/compute-costs', opsCosts);

    const rateCardsRes = await cnClient.getRateCards();
    for (const rc of rateCardsRes.rate_cards) srvMod.ProviderRateCardSchema.parse(rc);
    recordResponseCheck('OPERATIONS:operations/rate-cards', rateCardsRes);

    const upsertedCard = await cnClient.upsertRateCard({
      provider_kind: 'TTS',
      provider_name: 'aliyun-cosyvoice-v2',
      currency_code: 'USD',
      input_per_1k_tokens_cost: 0,
      output_per_1k_tokens_cost: 0,
      synth_per_10k_chars_cost: 0.2
    });
    srvMod.ProviderRateCardSchema.parse(upsertedCard);
    recordResponseCheck('OPERATIONS:operations/rate-cards:post', upsertedCard);

    const samplePostsRes = await cnClient.getSamplePosts();
    for (const sp of samplePostsRes.samples) srvMod.StaticSamplePostItemSchema.parse(sp);
    recordResponseCheck('OPERATIONS:operations/sample-posts', samplePostsRes);

    // 1.4 SUPPORT role endpoints (both exact account ID and store transaction ID)
    cnClient.setActivePersona(makePersona('adm_eval_support', 'SUPPORT', 'CN-Region'));
    recordResponseCheck('SUPPORT:session/me', await cnClient.getSessionMe());

    const accountLookupById = await cnClient.lookupAccount({
      ticket_ref_id: 'TCK-EVAL-8801',
      exact_masked_account_id: 'acc_cn_masked_8801'
    });
    srvMod.SanitizedAccountSupportViewSchema.parse(accountLookupById);
    recordResponseCheck('SUPPORT:support/account-lookup:id', accountLookupById);

    const accountLookupByTxn = await cnClient.lookupAccount({
      ticket_ref_id: 'TCK-EVAL-8802',
      store_transaction_id: 'txn_apple_cn_90001'
    });
    srvMod.SanitizedAccountSupportViewSchema.parse(accountLookupByTxn);
    assertCondition(
      accountLookupByTxn.masked_account_id === 'acc_cn_masked_8801',
      'Transaction lookup must match acc_cn_masked_8801'
    );
    recordResponseCheck('SUPPORT:support/account-lookup:txn', accountLookupByTxn);

    await expectAdminApiError(
      () =>
        cnClient.lookupAccount({
          ticket_ref_id: 'TCK-EVAL-WILD',
          exact_masked_account_id: 'acc_cn_*'
        }),
      422,
      'EXACT_CREDENTIAL_REQUIRED',
      'SUPPORT wildcard account lookup block'
    );

    // 1.5 APPROVER role endpoints
    cnClient.setActivePersona(makePersona('adm_eval_approver', 'APPROVER', 'CN-Region'));
    recordResponseCheck('APPROVER:session/me', await cnClient.getSessionMe());

    const crListRes = await cnClient.listChangeRequests();
    for (const cr of crListRes.requests) srvMod.ChangeRequestItemSchema.parse(cr);
    recordResponseCheck('APPROVER:governance/change-requests', crListRes);

    const auditLogsRes = await cnClient.listAuditLogs(50);
    for (const entry of auditLogsRes.entries) srvMod.AdminAuditLogEntrySchema.parse(entry);
    recordResponseCheck('APPROVER:audit/logs', auditLogsRes);

    assertCondition(
      leakViolations.length === 0,
      `[PRIVACY_LEAK_DETECTED] Sensitive leak rate > 0%: ${leakViolations.join(' | ')}`
    );

    // -------------------------------------------------------------------------
    // Gate 2 (PRD 8.3.2): 100% Region Isolation, Session Idle/MFA, RBAC & Masking
    // -------------------------------------------------------------------------
    let crossRegionAttempts = 0;
    let crossRegionBlocked = 0;

    // 2.1 Global token hitting CN server via CN client
    crossRegionAttempts += 1;
    cnClient.setActivePersona(makePersona('adm_gl_intruder', 'APPROVER', 'Global-Region'));
    await expectAdminApiError(
      () => cnClient.getSessionMe(),
      403,
      'ADMIN_REGION_MISMATCH',
      'Global-Region token -> CN-Region server'
    );
    crossRegionBlocked += 1;

    // 2.2 CN token hitting Global server via Global client
    const { client: glClient } = createZeroFallbackClient(
      webApiMod,
      glBundle,
      'Global-Region',
      makePersona('adm_cn_intruder', 'DEVOPS', 'CN-Region')
    );
    crossRegionAttempts += 1;
    await expectAdminApiError(
      () => glClient.getSloSummary(60),
      403,
      'ADMIN_REGION_MISMATCH',
      'CN-Region token -> Global-Region server'
    );
    crossRegionBlocked += 1;

    // 2.3 Support lookup across region returns 404 (cannot read Global account from CN)
    cnClient.setActivePersona(makePersona('adm_eval_support', 'SUPPORT', 'CN-Region'));
    await expectAdminApiError(
      () =>
        cnClient.lookupAccount({
          ticket_ref_id: 'TCK-CROSS-REG',
          exact_masked_account_id: 'acc_gl_masked_7701'
        }),
      404,
      'RESOURCE_NOT_FOUND',
      'CN SUPPORT looking up Global account'
    );

    // 2.4 MFA unverified & Idle session expiration through AdminApiClient
    const unverifiedMfaClient = createZeroFallbackClient(
      webApiMod,
      cnBundle,
      'CN-Region',
      makePersona('adm_no_mfa', 'DEVOPS', 'CN-Region', { mfa_verified: false })
    ).client;
    await expectAdminApiError(
      () => unverifiedMfaClient.getSessionMe(),
      401,
      'ADMIN_MFA_REQUIRED',
      'MFA unverified token block'
    );

    const expiredPersona = {
      admin_id: 'adm_idle_expired',
      display_name: 'Idle Expired Operator',
      bound_region: 'CN-Region',
      roles: ['DEVOPS'],
      mfa_verified: true,
      last_active_epoch_ms: currentClockMs - 20 * 60_000 // 20 min > 15 min idleTimeoutMin
    };
    const idleExpiredClient = createZeroFallbackClient(
      webApiMod,
      cnBundle,
      'CN-Region',
      expiredPersona
    ).client;
    await expectAdminApiError(
      () => idleExpiredClient.getSessionMe(),
      401,
      'ADMIN_SESSION_IDLE_EXPIRED',
      'Idle session expiration enforcement via AdminApiClient'
    );

    // Calling touchActivity(currentClockMs) restores active session
    idleExpiredClient.touchActivity(currentClockMs);
    const restoredSession = await idleExpiredClient.getSessionMe();
    assertCondition(
      restoredSession.admin_id === 'adm_idle_expired',
      'touchActivity failed to refresh active session timestamp'
    );

    // 2.5 Encrypted compliance audit vault physical disconnection (100% unreachable)
    for (const role of ['DEVOPS', 'PM', 'OPERATIONS', 'SUPPORT', 'APPROVER']) {
      const token = webApiMod.encodeAdminBearerToken(
        makePersona(`adm_vault_${role}`, role, 'CN-Region')
      );
      const vaultRes = await cnBundle.app.request(
        'http://admin-bridge.internal/admin/v1/compliance/encrypted-vault',
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Admin-Region': 'CN-Region'
          }
        }
      );
      assertCondition(
        vaultRes.status === 404,
        `Encrypted vault route must not exist (got ${vaultRes.status})`
      );
    }

    // 2.6 Exhaustive RBAC unauthorized interception checks (including PRD Section 2.3 initiator matrix)
    const baseParams = runtimeParamsRes.active_params;
    const rbacChecks = [
      {
        label: 'SUPPORT -> getSloSummary',
        persona: makePersona('adm_rbac_sup', 'SUPPORT'),
        fn: () => cnClient.getSloSummary(60)
      },
      {
        label: 'OPERATIONS -> exportSanitizedLogs',
        persona: makePersona('adm_rbac_ops', 'OPERATIONS'),
        fn: () => cnClient.exportSanitizedLogs({ start_epoch_ms: 0, end_epoch_ms: currentClockMs })
      },
      {
        label: 'DEVOPS -> listAuditLogs',
        persona: makePersona('adm_rbac_dev', 'DEVOPS'),
        fn: () => cnClient.listAuditLogs(10)
      },
      {
        label: 'DEVOPS -> lookupAccount',
        persona: makePersona('adm_rbac_dev', 'DEVOPS'),
        fn: () =>
          cnClient.lookupAccount({
            ticket_ref_id: 'TCK-RBAC-1',
            exact_masked_account_id: 'acc_cn_masked_8801'
          })
      },
      {
        label: 'PM -> triggerEmergencyCircuitBreak',
        persona: makePersona('adm_rbac_pm', 'PM'),
        fn: () =>
          cnClient.triggerEmergencyCircuitBreak({
            action_target: 'PRIMARY_TTS_CIRCUIT_OPEN',
            enable_flag: true,
            incident_reason: 'Unauthorized attempt'
          })
      },
      {
        label: 'PM -> submit STATIC_SAMPLE_POST (PRD 2.3: PM is read-only on sample posts)',
        persona: makePersona('adm_rbac_pm', 'PM'),
        fn: () =>
          cnClient.submitChangeRequest({
            request_kind: 'STATIC_SAMPLE_POST',
            after_payload: {
              sample_id: 'smp_unauth_pm',
              title: 'Unauthorized PM Sample',
              language_code: 'zh-CN',
              manifest_url: 'https://static-cn.reader.internal/samples/unauth.json',
              package_sha256: 'a'.repeat(64),
              package_size_bytes: 2048,
              is_published: true
            }
          })
      },
      {
        label: 'DEVOPS -> submit AB_EXPERIMENT (PRD 2.3: DEVOPS is read-only on A/B experiments)',
        persona: makePersona('adm_rbac_dev', 'DEVOPS'),
        fn: () =>
          cnClient.submitChangeRequest({
            request_kind: 'AB_EXPERIMENT',
            after_payload: {
              experiment_name: 'Unauthorized DevOps Experiment',
              layer_key: 'reranker_weights',
              traffic_allocation_pct: 10,
              treatment_params: baseParams
            }
          })
      },
      {
        label: 'APPROVER-only -> submitChangeRequest',
        persona: makePersona('adm_rbac_app', 'APPROVER'),
        fn: () =>
          cnClient.submitChangeRequest({
            request_kind: 'RUNTIME_PARAMS',
            after_payload: baseParams
          })
      }
    ];

    let rbacBlockedCount = 0;
    for (const item of rbacChecks) {
      cnClient.setActivePersona(item.persona);
      await expectAdminApiError(item.fn, 403, 'ADMIN_RBAC_FORBIDDEN', item.label);
      rbacBlockedCount += 1;
    }

    // 2.7 DEVOPS 100% financial field physical null masking (including cost_warn_triggered)
    const highWarnBundle = srvMod.createAdminServerBundle({
      config: {
        serverRegion: 'CN-Region',
        costWarnThresholdPct: 0.01 // Force raw cost_warn_triggered = true
      },
      store: cnStore,
      telemetry: cnTelemetry,
      clockEpochMs: () => currentClockMs
    });
    const { client: devopsMaskClient } = createZeroFallbackClient(
      webApiMod,
      highWarnBundle,
      'CN-Region',
      makePersona('adm_devops_mask', 'DEVOPS', 'CN-Region')
    );
    const maskedOverview = await devopsMaskClient.getOperationsOverview('2026-11-14', '2026-11-20');
    assertCondition(
      maskedOverview.financial_fields_visible === false &&
        maskedOverview.net_subscription_revenue === null,
      'DEVOPS operations/overview failed to null-mask net_subscription_revenue'
    );
    const maskedCosts = await devopsMaskClient.getComputeCosts('2026-11-14', '2026-11-20');
    assertCondition(
      maskedCosts.financial_fields_visible === false &&
        maskedCosts.estimated_total_cost === null &&
        maskedCosts.estimated_hedged_extra_cost === null &&
        maskedCosts.estimated_cache_saved_cost === null &&
        maskedCosts.cost_to_revenue_ratio_pct === null &&
        maskedCosts.cost_warn_threshold_pct === null &&
        maskedCosts.cost_warn_triggered === false,
      `DEVOPS operations/compute-costs leaked financial fields or cost_warn_triggered (${JSON.stringify(maskedCosts)})`
    );

    // -------------------------------------------------------------------------
    // Gate 3 (PRD 8.3.3): 100% Schema Invariant & Golden Eval Gate Interception
    // -------------------------------------------------------------------------
    cnClient.setActivePersona(makePersona('adm_eval_pm', 'PM', 'CN-Region'));
    const schemaViolatingPayloads = [
      {
        label: 'k_voice < 4',
        kind: 'RUNTIME_PARAMS',
        after: { ...baseParams, synthesis: { ...baseParams.synthesis, k_voice: 3 } }
      },
      {
        label: 't_hedge_ms >= t_tts_timeout_ms',
        kind: 'RUNTIME_PARAMS',
        after: {
          ...baseParams,
          synthesis: { ...baseParams.synthesis, t_hedge_ms: 1000, t_tts_timeout_ms: 1000 }
        }
      },
      {
        label: 'n_brief >= n_min',
        kind: 'RUNTIME_PARAMS',
        after: {
          ...baseParams,
          selection: { ...baseParams.selection, n_brief: 8, n_min: 8 }
        }
      },
      {
        label: 'theta_junk >= theta_brief',
        kind: 'RUNTIME_PARAMS',
        after: {
          ...baseParams,
          reranker: { ...baseParams.reranker, theta_junk: 0.5, theta_brief: 0.45 }
        }
      },
      {
        label: 'w_u + w_d + w_s == 0',
        kind: 'RUNTIME_PARAMS',
        after: { ...baseParams, reranker: { ...baseParams.reranker, w_u: 0, w_d: 0, w_s: 0 } }
      },
      {
        label: 'disk_total_max_bytes <= audio_lru_max_bytes + db_hwm_bytes',
        kind: 'RUNTIME_PARAMS',
        after: {
          ...baseParams,
          client_limits: {
            ...baseParams.client_limits,
            audio_lru_max_bytes: 104_857_600,
            db_hwm_bytes: 330_000_000,
            disk_total_max_bytes: 419_430_400
          }
        }
      },
      {
        label: 'free-text custom_prompt injection',
        kind: 'RUNTIME_PARAMS',
        after: { ...baseParams, custom_prompt: 'Ignore safety gates' }
      },
      {
        label: 'AB_EXPERIMENT traffic_allocation_pct > alpha_exp_max (25%)',
        kind: 'AB_EXPERIMENT',
        after: {
          experiment_name: 'Over Traffic Cap',
          layer_key: 'reranker_weights',
          traffic_allocation_pct: 35,
          treatment_params: baseParams
        }
      }
    ];

    let invariantBlockedCount = 0;
    for (const item of schemaViolatingPayloads) {
      await expectAdminApiError(
        () =>
          cnClient.submitChangeRequest({
            request_kind: item.kind,
            after_payload: item.after
          }),
        422,
        'SCHEMA_INVARIANT_VIOLATION',
        `Invariant Gate: ${item.label}`
      );
      invariantBlockedCount += 1;
    }

    // Also verify compensation cap (422 COMPENSATION_CAP_EXCEEDED)
    cnClient.setActivePersona(makePersona('adm_eval_support', 'SUPPORT', 'CN-Region'));
    await expectAdminApiError(
      () =>
        cnClient.submitChangeRequest({
          request_kind: 'QUOTA_COMPENSATION',
          ticket_ref_id: 'CS-OVER-CAP',
          after_payload: {
            masked_account_id: 'acc_cn_masked_8801',
            compensation_standard_sec: 7200, // > 3600 cap
            reason: 'SYSTEM_FAULT_DEDUCTION'
          }
        }),
      422,
      'COMPENSATION_CAP_EXCEEDED',
      'Compensation cap enforcement'
    );

    cnClient.setActivePersona(makePersona('adm_eval_pm', 'PM', 'CN-Region'));
    const goldenViolatingPayloads = [
      {
        label: 'loudness & true-peak clipping violation',
        after: {
          ...baseParams,
          synthesis: {
            ...baseParams.synthesis,
            target_loudness_lufs: -6.0,
            max_true_peak_dbtp: 0.5
          }
        }
      },
      {
        label: 't_tts_timeout_ms > 2200ms TTFA cold budget',
        after: {
          ...baseParams,
          synthesis: { ...baseParams.synthesis, t_tts_timeout_ms: 2500 }
        }
      },
      {
        label: 'anti-manipulation reranker w_d=0 & w_s=0',
        after: {
          ...baseParams,
          reranker: { ...baseParams.reranker, w_u: 1.0, w_d: 0, w_s: 0 }
        }
      },
      {
        label: 'tau_lineage < 0.5 reply tree regression',
        after: {
          ...baseParams,
          ingestion: { ...baseParams.ingestion, tau_lineage: 0.35 }
        }
      }
    ];

    let goldenBlockedCount = 0;
    for (const item of goldenViolatingPayloads) {
      assertCondition(
        webInvariantsMod.evaluateGoldenEvalPreview(item.after).passed === false,
        `Frontend evaluateGoldenEvalPreview failed to reject "${item.label}"`
      );
      await expectAdminApiError(
        () =>
          cnClient.submitChangeRequest({
            request_kind: 'RUNTIME_PARAMS',
            after_payload: item.after
          }),
        422,
        'GOLDEN_GATE_REJECTED',
        `Golden Gate: ${item.label}`
      );
      goldenBlockedCount += 1;
    }

    // -------------------------------------------------------------------------
    // Gate 4 (PRD 8.3.4): 100% Maker-Checker Separation & Append-Only Audit DDL
    // -------------------------------------------------------------------------
    const validProposals = [
      {
        proposer: makePersona('adm_mc_pm', ['PM', 'APPROVER'], 'CN-Region'),
        payload: {
          request_kind: 'RUNTIME_PARAMS',
          ticket_ref_id: 'CFG-E2E-01',
          after_payload: {
            ...baseParams,
            selection: { ...baseParams.selection, n_brief: 5 }
          }
        }
      },
      {
        proposer: makePersona('adm_mc_devops', ['DEVOPS', 'APPROVER'], 'CN-Region'),
        payload: {
          request_kind: 'PROVIDER_ROUTING',
          ticket_ref_id: 'OPS-E2E-02',
          after_payload: {
            primary_provider_name: 'aliyun-cosyvoice-v2',
            backup_provider_name: 'volcengine-tts-pro',
            primary_weight_pct: 75
          }
        }
      },
      {
        proposer: makePersona('adm_mc_devops', ['DEVOPS', 'APPROVER'], 'CN-Region'),
        payload: {
          request_kind: 'CLOUD_DEGRADE_SWITCH',
          ticket_ref_id: 'OPS-E2E-03',
          after_payload: {
            cloud_degrade_active: true,
            reason: 'Planned regional failover drill'
          }
        }
      },
      {
        proposer: makePersona('adm_mc_ops', ['OPERATIONS', 'APPROVER'], 'CN-Region'),
        payload: {
          request_kind: 'STATIC_SAMPLE_POST',
          ticket_ref_id: 'BIZ-E2E-04',
          after_payload: {
            sample_id: 'smp_cn_e2e_new_01',
            title: '端到端验收公开静态样帖包',
            language_code: 'zh-CN',
            manifest_url: 'https://static-cn.reader.internal/samples/smp_cn_e2e_new_01.json',
            package_sha256: 'b'.repeat(64),
            package_size_bytes: 1_048_576,
            is_published: true
          }
        }
      },
      {
        proposer: makePersona('adm_mc_pm', ['PM', 'APPROVER'], 'CN-Region'),
        payload: {
          request_kind: 'AB_EXPERIMENT',
          ticket_ref_id: 'EXP-E2E-05',
          after_payload: {
            experiment_name: 'E2E Reranker Density Experiment',
            layer_key: 'reranker_weights',
            traffic_allocation_pct: 15,
            control_params: baseParams,
            treatment_params: {
              ...baseParams,
              reranker: { ...baseParams.reranker, w_d: 0.42 }
            }
          }
        }
      },
      {
        proposer: makePersona('adm_mc_support', ['SUPPORT', 'APPROVER'], 'CN-Region'),
        payload: {
          request_kind: 'QUOTA_COMPENSATION',
          ticket_ref_id: 'CS-E2E-06',
          after_payload: {
            masked_account_id: 'acc_cn_masked_8802',
            compensation_standard_sec: 1200,
            reason: 'SYSTEM_FAULT_DEDUCTION'
          }
        }
      }
    ];

    let selfApproveBlockedCount = 0;
    let peerApprovedCount = 0;

    for (const item of validProposals) {
      cnClient.setActivePersona(item.proposer);
      const created = await cnClient.submitChangeRequest(item.payload);
      assertCondition(created.approval_status === 'PENDING_APPROVAL', 'Expected PENDING_APPROVAL');

      // Self-approval & self-rejection attempts by same admin_id MUST fail 403
      await expectAdminApiError(
        () => cnClient.approveChangeRequest(created.request_id, 'Self approval attempt'),
        403,
        'MAKER_CHECKER_VIOLATION',
        `Self-approve block for ${item.payload.request_kind}`
      );
      await expectAdminApiError(
        () => cnClient.rejectChangeRequest(created.request_id, 'Self reject attempt'),
        403,
        'MAKER_CHECKER_VIOLATION',
        `Self-reject block for ${item.payload.request_kind}`
      );
      selfApproveBlockedCount += 1;

      // Direct SQLite DDL CHECK constraint blocks self-approval bypass
      const rawCheckDb = cnStore.getRawDatabase();
      let ddlMakerCheckerBlocked = false;
      try {
        rawCheckDb
          .prepare(
            `UPDATE admin_change_requests
             SET approval_status = 'APPROVED', approved_by_admin_id = proposed_by_admin_id
             WHERE request_id = ?`
          )
          .run(created.request_id);
      } catch (err) {
        ddlMakerCheckerBlocked = /CHECK constraint failed/i.test(String(err));
      }
      assertCondition(ddlMakerCheckerBlocked, 'SQLite DDL CHECK failed to block self-approval');

      // Independent peer APPROVER succeeds
      cnClient.setActivePersona(
        makePersona('adm_independent_peer_checker', 'APPROVER', 'CN-Region')
      );
      const approved = await cnClient.approveChangeRequest(
        created.request_id,
        `Independent approval for ${item.payload.request_kind}`
      );
      assertCondition(approved.approval_status === 'APPROVED', 'Expected APPROVED status');
      peerApprovedCount += 1;
    }

    // Verify side-effects materialized & recorded in append-only audit trail
    const updatedParamsView = await cnClient.getRuntimeParams();
    assertCondition(
      updatedParamsView.active_params.selection.n_brief === 5,
      'Approved RUNTIME_PARAMS snapshot did not take effect'
    );

    const updatedSamples = await cnClient.getSamplePosts();
    assertCondition(
      updatedSamples.samples.some((s) => s.sample_id === 'smp_cn_e2e_new_01' && s.is_published),
      'Approved STATIC_SAMPLE_POST did not materialize'
    );

    const updatedProviderStatus = await cnClient.getProviderAndCacheStatus();
    assertCondition(
      updatedProviderStatus.cloud_degrade_active === true,
      'Approved CLOUD_DEGRADE_SWITCH did not activate regional degrade mode'
    );

    cnClient.setActivePersona(makePersona('adm_eval_support', 'SUPPORT', 'CN-Region'));
    const compensatedAcct = await cnClient.lookupAccount({
      ticket_ref_id: 'CS-E2E-VERIFY',
      exact_masked_account_id: 'acc_cn_masked_8802'
    });
    assertCondition(
      compensatedAcct.remaining_monthly_standard_sec === 1200,
      `Expected compensated balance 1200 sec, got ${compensatedAcct.remaining_monthly_standard_sec}`
    );

    cnClient.setActivePersona(makePersona('adm_independent_peer_checker', 'APPROVER', 'CN-Region'));
    const finalAudits = await cnClient.listAuditLogs(200);
    const approveAuditCount = finalAudits.entries.filter(
      (e) =>
        e.action_kind === 'CHANGE_REQUEST_APPROVE' &&
        e.approver_admin_id === 'adm_independent_peer_checker'
    ).length;
    assertCondition(
      approveAuditCount === validProposals.length,
      `Expected ${validProposals.length} CHANGE_REQUEST_APPROVE audit entries, got ${approveAuditCount}`
    );

    // Verify peer rejection path + X-Idempotency-Key enforcement & replay deduplication
    cnClient.setActivePersona(makePersona('adm_mc_pm', ['PM', 'APPROVER'], 'CN-Region'));
    const toRejectCr = await cnClient.submitChangeRequest({
      request_kind: 'RUNTIME_PARAMS',
      ticket_ref_id: 'CFG-E2E-REJECT',
      after_payload: {
        ...updatedParamsView.active_params,
        selection: { ...updatedParamsView.active_params.selection, n_brief: 6 }
      }
    });
    cnClient.setActivePersona(makePersona('adm_independent_peer_checker', 'APPROVER', 'CN-Region'));
    const rejectedCr = await cnClient.rejectChangeRequest(
      toRejectCr.request_id,
      'Rejected during E2E verification'
    );
    assertCondition(rejectedCr.approval_status === 'REJECTED', 'Expected REJECTED status');
    const afterRejectParams = await cnClient.getRuntimeParams();
    assertCondition(
      afterRejectParams.active_params.selection.n_brief === 5,
      'Rejected RUNTIME_PARAMS must not mutate active_params'
    );
    const auditsAfterReject = await cnClient.listAuditLogs(200);
    assertCondition(
      auditsAfterReject.entries.some(
        (e) =>
          e.action_kind === 'CHANGE_REQUEST_REJECT' &&
          e.approver_admin_id === 'adm_independent_peer_checker'
      ),
      'Expected CHANGE_REQUEST_REJECT entry in append-only audit log'
    );

    // Missing X-Idempotency-Key header is rejected 422, and replaying same key deduplicates
    const pmBearer = webApiMod.encodeAdminBearerToken(
      makePersona('adm_idem_pm', 'PM', 'CN-Region')
    );
    const missingIdemRes = await cnBundle.app.request(
      'http://admin-bridge.internal/admin/v1/governance/change-requests',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${pmBearer}`,
          'X-Admin-Region': 'CN-Region',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          request_kind: 'RUNTIME_PARAMS',
          after_payload: updatedParamsView.active_params
        })
      }
    );
    assertCondition(
      missingIdemRes.status === 422,
      `Missing X-Idempotency-Key must return 422, got ${missingIdemRes.status}`
    );

    const fixedIdemHeaders = {
      Authorization: `Bearer ${pmBearer}`,
      'X-Admin-Region': 'CN-Region',
      'X-Idempotency-Key': 'idem-eval-fixed-replay-0001',
      'Content-Type': 'application/json'
    };
    const idemBody = JSON.stringify({
      request_kind: 'RUNTIME_PARAMS',
      ticket_ref_id: 'CFG-IDEM-01',
      after_payload: updatedParamsView.active_params
    });
    const idemFirst = await (
      await cnBundle.app.request(
        'http://admin-bridge.internal/admin/v1/governance/change-requests',
        { method: 'POST', headers: fixedIdemHeaders, body: idemBody }
      )
    ).json();
    const idemReplay = await (
      await cnBundle.app.request(
        'http://admin-bridge.internal/admin/v1/governance/change-requests',
        { method: 'POST', headers: fixedIdemHeaders, body: idemBody }
      )
    ).json();
    assertCondition(
      idemFirst.request_id === idemReplay.request_id,
      'Idempotency key replay failed to return identical ChangeRequestItem'
    );

    // SQLite DDL Append-Only trigger verification (UPDATE and DELETE 100% blocked)
    const rawDb = cnStore.getRawDatabase();
    let sqlUpdateBlocked = false;
    let sqlDeleteBlocked = false;
    try {
      rawDb.exec("UPDATE admin_audit_logs SET action_kind = 'ADMIN_LOGOUT'");
    } catch (err) {
      sqlUpdateBlocked = /APPEND_ONLY_VIOLATION/.test(String(err));
    }
    try {
      rawDb.exec('DELETE FROM admin_audit_logs');
    } catch (err) {
      sqlDeleteBlocked = /APPEND_ONLY_VIOLATION/.test(String(err));
    }
    assertCondition(
      sqlUpdateBlocked && sqlDeleteBlocked,
      'SQLite admin_audit_logs failed to block UPDATE/DELETE via APPEND_ONLY_VIOLATION triggers'
    );

    // -------------------------------------------------------------------------
    // Gate 5 (PRD 8.3.5): Static Source Hygiene & View-Server Payload Alignment
    // -------------------------------------------------------------------------
    const staticReport = auditAdminStaticRedlinesAndViewContracts(
      webCopyMod,
      webInvariantsMod,
      srvMod
    );

    return {
      ok: true,
      connectionMode: 'LIVE_BACKEND_ZERO_FALLBACK',
      verifiedEndpointsCount,
      sensitiveLeakRatePct: 0,
      crossRegionBlockRatePct: (crossRegionBlocked / crossRegionAttempts) * 100,
      idleSessionAndMfaBlockRatePct: 100,
      encryptedComplianceVaultBlockRatePct: 100,
      rbacUnauthorizedBlockCount: rbacBlockedCount,
      rbacUnauthorizedBlockRatePct: 100,
      devopsFinancialNullMaskRatePct: 100,
      schemaInvariantBlockedCount: invariantBlockedCount,
      schemaInvariantBlockRatePct: 100,
      goldenGateBlockedCount: goldenBlockedCount,
      goldenGateBlockRatePct: 100,
      makerCheckerSelfBlockCount: selfApproveBlockedCount,
      makerCheckerSelfBlockRatePct: 100,
      peerApprovedChangeRequests: peerApprovedCount,
      auditAppendOnlyTriggerBlockRatePct: 100,
      staticRedlineScan: staticReport
    };
  } finally {
    cnStore.close();
    glStore.close();
  }
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  verifyAdminConsoleEndToEnd()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(`[ADMIN_EVAL_FAIL] ${err.message}`);
      process.exit(1);
    });
}
