import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AdminBearerClaims,
  type AdminRole,
  AiGuardMetricsResponseSchema,
  ErasureTrackingJobItemSchema,
  IngestionHealthResponseSchema,
  OperationsOverviewResponseSchema,
  ProviderAndCacheStatusResponseSchema,
  type RegionCode,
  RuntimeDataTelemetryAdapter,
  type RuntimeParams,
  RuntimeParamsSchema,
  SanitizedAccountSupportViewSchema,
  SanitizedExceptionRecordSchema,
  SloSummaryResponseSchema,
  SqliteGovernanceStore,
  StaticSamplePostItemSchema,
  createAdminServerBundle,
  encodeAdminBearerToken,
  loadLiveInitialRateCards,
  loadLiveInitialRuntimeParams,
} from "../src/index.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PARAMS_PATH = path.resolve(
  TEST_DIR,
  "../../../contracts/runtime_params.default.json",
);
const BASE_PARAMS: RuntimeParams = RuntimeParamsSchema.parse(
  JSON.parse(fs.readFileSync(DEFAULT_PARAMS_PATH, "utf8")),
);

const createdDirs: string[] = [];

afterEach(() => {
  while (createdDirs.length > 0) {
    const target = createdDirs.pop();
    if (target) {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function authHeaders(options: {
  adminId: string;
  roles: AdminRole[];
  region?: RegionCode;
  idempotencyKey?: string;
}): Record<string, string> {
  const region = options.region ?? "Global-Region";
  const claims: AdminBearerClaims = {
    admin_id: options.adminId,
    display_name: options.adminId,
    bound_region: region,
    roles: options.roles,
    mfa_verified: true,
    last_active_epoch_ms: Date.now(),
  };
  return {
    Authorization: `Bearer ${encodeAdminBearerToken(claims)}`,
    "Content-Type": "application/json",
    "X-Admin-Region": region,
    ...(options.idempotencyKey ? { "X-Idempotency-Key": options.idempotencyKey } : {}),
  };
}

function seedTempRuntimeDirs(): {
  bffDataDir: string;
  orchestratorDataDir: string;
  nowMs: number;
  targetCacheSha: string;
  targetCacheFile: string;
} {
  const root = makeTempDir("pcr-runtime-data-");
  const bffDataDir = path.join(root, "bff-data");
  const orchestratorDataDir = path.join(root, "orch-data");
  const nowMs = Date.now();
  const targetCacheSha = sha256Hex("audio_segment_alpha");
  const cacheKey = `pub_aud_v24_${targetCacheSha}`;
  const targetCacheFile = path.join(bffDataDir, "public-audio-cache", `${cacheKey}.audio`);

  fs.mkdirSync(path.dirname(targetCacheFile), { recursive: true });
  fs.writeFileSync(targetCacheFile, "FAKE_AUDIO_BYTES", "utf8");

  writeJson(path.join(bffDataDir, "users.json"), {
    version: 1,
    users: [
      {
        account_id: "usr_gl_pro",
        email: "secret-pro@example.com",
        username: "secret_username_pro",
        home_region: "Global-Region",
        subscription_tier: "PRO",
        password_salt_hex: "deadbeef",
        password_hash_hex: "SENSITIVE_PASSWORD_HASH_NEVER_LEAK",
        erased: false,
        erased_at_ms: null,
        ios_prefs: { director_prefs: { mode: "ROUNDTABLE", density_tier: "STANDARD" } },
        mounted_task: { task_id: "tsk_active_1" },
        created_at_ms: nowMs - 2 * 86_400_000,
        updated_at_ms: nowMs - 60_000,
      },
      {
        account_id: "usr_gl_free",
        email: "secret-free@example.com",
        home_region: "Global-Region",
        subscription_tier: "FREE",
        erased: false,
        erased_at_ms: null,
        ios_prefs: { director_prefs: { mode: "SOLO_RADIO", density_tier: "BRIEF" } },
        mounted_task: null,
        created_at_ms: nowMs - 86_400_000,
        updated_at_ms: nowMs - 3_600_000,
      },
      {
        account_id: "usr_gl_erased",
        home_region: "Global-Region",
        subscription_tier: "FREE",
        erased: true,
        erased_at_ms: nowMs - 5 * 3_600_000,
        created_at_ms: nowMs - 5 * 86_400_000,
        updated_at_ms: nowMs - 5 * 3_600_000,
      },
      {
        account_id: "usr_cn_plus",
        email: "secret-cn@example.com",
        home_region: "CN-Region",
        subscription_tier: "PLUS",
        erased: false,
        erased_at_ms: null,
        ios_prefs: { director_prefs: { mode: "ROUNDTABLE", density_tier: "STANDARD" } },
        mounted_task: null,
        created_at_ms: nowMs - 86_400_000,
        updated_at_ms: nowMs - 86_400_000,
      },
    ],
  });

  writeJson(path.join(bffDataDir, "quota_ledger.json"), {
    version: 1,
    accounts: {
      usr_gl_pro: {
        remaining_quota_ms: 120_000_000,
        daily_date_key: "2026-11-24",
        daily_calls_used: 3,
      },
      usr_gl_free: { remaining_quota_ms: 0, daily_date_key: "2026-11-24", daily_calls_used: 1 },
    },
    receipts: {
      rcp_1: {
        billingReceiptKey: "rcp_1",
        userId: "usr_gl_pro",
        cacheDomain: "PRIVATE",
        ephemeralTaskId: "tsk_1",
        publicCacheKeys: [],
        utteranceIds: ["u_1"],
        cachedEvents: [{ event_name: "quota_exhausted_handover" }],
        createdAtEpochMs: nowMs - 120_000,
      },
    },
  });

  writeJson(path.join(bffDataDir, "public-audio-cache/index.json"), {
    version: 1,
    hit_count: 6,
    miss_count: 14,
    entries: {
      [cacheKey]: {
        cache_key: cacheKey,
        duration_ms: 4200,
        audio_sha256: targetCacheSha,
        size_bytes: 20480,
        created_at_ms: nowMs - 600_000,
        voice_used: "v1",
        provider_used: "tts_live_1",
        archived_normalized: false,
      },
    },
  });

  writeJson(path.join(bffDataDir, "tts_vendors.json"), {
    version: 1,
    vendors: [
      {
        id: "tts_live_1",
        display_name: "DeepSeek TTS Live",
        region: "Global-Region",
        enabled: true,
        timeout_ms: 12000,
        billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 0.45 },
      },
    ],
  });

  writeJson(path.join(bffDataDir, "routing_policy.json"), {
    t_hedge_ms: 650,
    t_tts_timeout_ms: 12000,
    usd_to_cny_rate: 7.2,
    free_tier_prefer_macos_offline: true,
    public_domain_whitelist: ["https://www.reddit.com/r/swift?secret=1", "news.ycombinator.com"],
    updated_at_ms: nowMs - 10_000,
  });

  writeJson(path.join(bffDataDir, "test-reports/runs.json"), {
    version: 1,
    runs: [
      {
        run_id: "run_live_001",
        created_at_ms: nowMs - 180_000,
        run_kind: "QUALITY_PIPELINE",
        region_code: "Global-Region",
        subscription_tier: "PRO",
        gate_status: "WARN",
        gate_checks: [
          {
            dimension: "CONCURRENCY_CACHE",
            check_id: "slice_p95_latency_slo",
            label: "P95 SLO",
            status: "WARN",
          },
          {
            dimension: "SECURITY_REDLINES",
            check_id: "private_isolation_ok",
            label: "Isolation",
            status: "PASS",
          },
        ],
        metrics: {
          total_requests: 12,
          success_rate_pct: 100,
          p50_latency_ms: 420,
          p95_latency_ms: 910,
          p99_latency_ms: 1240,
          rps: 2.5,
          cache_hit_rate_pct: 30,
          sanity_pass_rate_pct: 98,
          quality_score: 4.5,
          llm_cost_cny: 0.036,
          tts_cost_cny: 0.324,
          cache_saved_cost_cny: 0.072,
          usd_to_cny_rate: 7.2,
        },
      },
    ],
  });

  writeJson(path.join(bffDataDir, "recommended_feed.json"), {
    version: 1,
    records: [
      {
        post_id: "sample_gl_espresso",
        region: "Global-Region",
        status: "PUBLISHED",
        is_sample: true,
        card: {
          title: "Espresso Maintenance Guide",
          source_domain: "public.samples.internal",
          source_url: "https://evil-external-leak.example/private?token=999",
          detected_source_lang: "en-US",
        },
        audio_warmup: {
          slice_count: 1,
          cache_keys: [cacheKey],
        },
      },
    ],
  });

  writeJson(path.join(bffDataDir, "billing_transactions.json"), {
    version: 1,
    transactions: {
      txn_gl_9001: {
        transaction_id: "txn_gl_9001",
        original_transaction_id: "orig_gl_9001",
        account_scope_hash: sha256Hex("scope_v26||usr_gl_pro"),
        product_id: "com.pcr.global.pro.monthly",
        tier: "PRO",
        expires_at_epoch_ms: nowMs + 30 * 86_400_000,
        verified_at_epoch_ms: nowMs - 86_400_000,
        amount_usd: 14.99,
      },
    },
  });

  writeJson(path.join(orchestratorDataDir, "batch_sessions.json"), {
    sessions: {
      sess_1: {
        session_id: "sess_1",
        source_domain: "https://www.reddit.com/r/coffee/comments/abc",
        detected_source_lang: "zh-CN",
        total_units: 5,
        units: [{ clean_text: "SENSITIVE_RAW_COMMENT_BODY_SHOULD_NEVER_APPEAR" }],
      },
      sess_2: {
        session_id: "sess_2",
        source_domain: "x.com",
        detected_source_lang: "es-ES",
        total_units: 3,
      },
    },
  });

  writeJson(path.join(orchestratorDataDir, "llm_vendors.json"), {
    vendors: [
      {
        id: "gemini-global",
        display_name: "Gemini Flash-Lite",
        region: "Global-Region",
        enabled: true,
        billing: {
          currency: "USD",
          input_price_per_1m_tokens: 0.1,
          output_price_per_1m_tokens: 0.4,
        },
      },
    ],
  });

  return { bffDataDir, orchestratorDataDir, nowMs, targetCacheSha, targetCacheFile };
}

describe("Persistent SQLite Governance Store & Live Runtime Data Adapter", () => {
  it("persists clean baseline without fake seed rows and recovers approved state across DB reopens", async () => {
    const tmpDir = makeTempDir("pcr-sqlite-persist-");
    const dbPath = path.join(tmpDir, "admin_governance.sqlite");
    const runtimeDirs = seedTempRuntimeDirs();
    const initialParams = loadLiveInitialRuntimeParams(runtimeDirs.bffDataDir, BASE_PARAMS);
    const initialCards = loadLiveInitialRateCards(
      runtimeDirs.bffDataDir,
      runtimeDirs.orchestratorDataDir,
    );

    expect(initialParams.synthesis.t_tts_timeout_ms).toBe(1000);
    expect(initialParams.synthesis.t_hedge_ms).toBe(650);

    const store1 = new SqliteGovernanceStore({
      dbPath,
      seedDemoData: false,
      initialRuntimeParams: initialParams,
      initialRateCards: initialCards,
    });
    expect(store1.listChangeRequests("Global-Region")).toHaveLength(0);
    expect(store1.listAuditLogs("Global-Region", 50)).toHaveLength(0);
    expect(store1.listGrowthRollups("Global-Region", "2026-01-01", "2026-12-31")).toHaveLength(0);
    expect(store1.listRateCards("Global-Region").length).toBeGreaterThanOrEqual(2);

    const telemetry = new RuntimeDataTelemetryAdapter({
      bffDataDir: runtimeDirs.bffDataDir,
      orchestratorDataDir: runtimeDirs.orchestratorDataDir,
    });
    const bundle = createAdminServerBundle({
      config: { serverRegion: "Global-Region" },
      store: store1,
      telemetry,
      liveDataProvider: telemetry,
    });

    const nextParams: RuntimeParams = {
      ...initialParams,
      synthesis: { ...initialParams.synthesis, t_hedge_ms: 580 },
    };
    // PM attempting to modify DEVOPS-owned synthesis.t_hedge_ms must be blocked with 403 ADMIN_RBAC_FORBIDDEN
    const pmForbiddenRes = await bundle.app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: authHeaders({
        adminId: "adm_pm_live",
        roles: ["PM"],
        idempotencyKey: "idem-persist-pm-forbidden-1",
      }),
      body: JSON.stringify({
        request_kind: "RUNTIME_PARAMS",
        ticket_ref_id: "OPS-PERSIST-FORBIDDEN",
        after_payload: nextParams,
      }),
    });
    expect(pmForbiddenRes.status).toBe(403);

    const submitRes = await bundle.app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: authHeaders({
        adminId: "adm_devops_live",
        roles: ["DEVOPS"],
        idempotencyKey: "idem-persist-submit-1",
      }),
      body: JSON.stringify({
        request_kind: "RUNTIME_PARAMS",
        ticket_ref_id: "OPS-PERSIST-1",
        after_payload: nextParams,
      }),
    });
    expect(submitRes.status).toBe(201);
    const submitted = (await submitRes.json()) as { request_id: string };

    const approveRes = await bundle.app.request(
      `/admin/v1/governance/change-requests/${submitted.request_id}/approve`,
      {
        method: "POST",
        headers: authHeaders({
          adminId: "adm_approver_live",
          roles: ["APPROVER"],
          idempotencyKey: "idem-persist-approve-1",
        }),
        body: JSON.stringify({ review_comment: "Verified live param persistence" }),
      },
    );
    expect(approveRes.status).toBe(200);
    store1.close();

    const updatedPolicy = JSON.parse(
      fs.readFileSync(path.join(runtimeDirs.bffDataDir, "routing_policy.json"), "utf8"),
    ) as { t_hedge_ms: number };
    expect(updatedPolicy.t_hedge_ms).toBe(580);

    const store2 = new SqliteGovernanceStore({ dbPath, seedDemoData: false });
    const reopenedParams = store2.getActiveRuntimeParamsView("Global-Region");
    expect(reopenedParams.activeVersionSeq).toBe(2);
    expect(reopenedParams.activeParams.synthesis.t_hedge_ms).toBe(580);
    expect(store2.listAuditLogs("Global-Region", 50).length).toBeGreaterThanOrEqual(2);
    store2.close();
  });

  it("reads real runtime BFF/orchestrator telemetry without PII or external URL leaks and mutates disk on compensation/purge", async () => {
    const tmp = seedTempRuntimeDirs();
    const store = new SqliteGovernanceStore({
      seedAnchorEpochMs: tmp.nowMs,
      seedDemoData: false,
      initialRuntimeParams: loadLiveInitialRuntimeParams(tmp.bffDataDir, BASE_PARAMS),
      initialRateCards: loadLiveInitialRateCards(tmp.bffDataDir, tmp.orchestratorDataDir),
    });
    const telemetry = new RuntimeDataTelemetryAdapter({
      bffDataDir: tmp.bffDataDir,
      orchestratorDataDir: tmp.orchestratorDataDir,
      clockEpochMs: () => tmp.nowMs,
    });
    const bundle = createAdminServerBundle({
      config: { serverRegion: "Global-Region" },
      store,
      telemetry,
      liveDataProvider: telemetry,
      clockEpochMs: () => tmp.nowMs,
    });

    const opsHeaders = authHeaders({
      adminId: "adm_super",
      roles: ["DEVOPS", "PM", "OPERATIONS", "SUPPORT", "APPROVER"],
    });

    const sloRes = await bundle.app.request("/admin/v1/observability/slo-summary?window_min=60", {
      headers: opsHeaders,
    });
    expect(sloRes.status).toBe(200);
    const slo = SloSummaryResponseSchema.parse(await sloRes.json());
    expect(slo.active_sse_streams).toBe(1);
    expect(slo.ttfa_same_lang_cold_p95_ms).toBe(910);
    expect(slo.current_qps).toBe(2.5);

    const aiRes = await bundle.app.request(
      "/admin/v1/observability/ai-guard-metrics?window_min=60",
      {
        headers: opsHeaders,
      },
    );
    const ai = AiGuardMetricsResponseSchema.parse(await aiRes.json());
    expect(ai.tier_1_share_pct).toBe(50);
    expect(ai.tier_2_share_pct).toBe(50);

    const domainRes = await bundle.app.request(
      "/admin/v1/observability/ingestion-health?window_min=60",
      {
        headers: opsHeaders,
      },
    );
    const domains = IngestionHealthResponseSchema.parse(await domainRes.json());
    const domainNames = domains.domains.map((d) => d.source_domain);
    expect(domainNames).toContain("reddit.com");
    expect(domainNames).toContain("news.ycombinator.com");
    expect(domainNames).toContain("x.com");

    const provRes = await bundle.app.request("/admin/v1/ops/providers/status", {
      headers: opsHeaders,
    });
    const prov = ProviderAndCacheStatusResponseSchema.parse(await provRes.json());
    expect(prov.tts_routes[0]?.provider_name).toBe("DeepSeek TTS Live");
    expect(prov.public_cache.storage_used_bytes).toBe(20480);
    expect(prov.public_cache.hit_rate_pct).toBe(30);
    expect(prov.public_cache.lufs_archive_backlog_count).toBe(1);
    expect(prov.private_cache.active_encrypted_objects).toBe(1);

    const today = new Date(tmp.nowMs).toISOString().slice(0, 10);
    const weekAgo = new Date(tmp.nowMs - 7 * 86_400_000).toISOString().slice(0, 10);
    const ovRes = await bundle.app.request(
      `/admin/v1/operations/overview?start_date=${weekAgo}&end_date=${today}`,
      { headers: opsHeaders },
    );
    const ov = OperationsOverviewResponseSchema.parse(await ovRes.json());
    expect(ov.tier_counts).toEqual({ free_accounts: 1, plus_accounts: 0, pro_accounts: 1 });
    expect(ov.quota_402_blocks).toBe(1);
    expect(ov.net_subscription_revenue).toBe(14.99);

    const samplesRes = await bundle.app.request("/admin/v1/operations/sample-posts", {
      headers: opsHeaders,
    });
    const samplesBody = (await samplesRes.json()) as { samples: unknown[] };
    const sample = StaticSamplePostItemSchema.parse(samplesBody.samples[0]);
    expect(sample.sample_id).toBe("sample_gl_espresso");
    expect(sample.manifest_url).toMatch(/^https:\/\/static-gl\.reader\.internal\/samples\//);
    expect(sample.package_size_bytes).toBe(20480);

    const erasureRes = await bundle.app.request("/admin/v1/compliance/erasure-jobs", {
      headers: opsHeaders,
    });
    const erasureBody = (await erasureRes.json()) as { jobs: unknown[] };
    const erasedJob = ErasureTrackingJobItemSchema.parse(erasureBody.jobs[0]);
    expect(erasedJob.masked_account_ref).toBe("usr_gl_erased");
    expect(erasedJob.job_status).toBe("COMPLETED");

    const logRes = await bundle.app.request(
      `/admin/v1/ops/logs/search?start_epoch_ms=${tmp.nowMs - 3_600_000}&end_epoch_ms=${tmp.nowMs + 60_000}`,
      { headers: opsHeaders },
    );
    const logsBody = (await logRes.json()) as { records: unknown[] };
    expect(logsBody.records).toHaveLength(1);
    const logRec = SanitizedExceptionRecordSchema.parse(logsBody.records[0]);
    expect(logRec.error_code).toBe("GATE_WARN_SLICE_P95_LATENCY_SLO");

    // Account lookup by StoreKit txn ID & strict PII stripping
    const lookupRes = await bundle.app.request("/admin/v1/support/account-lookup", {
      method: "POST",
      headers: opsHeaders,
      body: JSON.stringify({ store_transaction_id: "txn_gl_9001", ticket_ref_id: "CS-LIVE-1" }),
    });
    expect(lookupRes.status).toBe(200);
    const rawLookupText = await lookupRes.text();
    expect(rawLookupText).not.toContain("secret-pro@example.com");
    expect(rawLookupText).not.toContain("SENSITIVE_PASSWORD_HASH");
    const acctView = SanitizedAccountSupportViewSchema.parse(JSON.parse(rawLookupText));
    expect(acctView.masked_account_id).toBe("usr_gl_pro");
    expect(acctView.remaining_monthly_standard_sec).toBe(120_000);

    // Cross-region lookup is strictly denied
    const crossLookupRes = await bundle.app.request("/admin/v1/support/account-lookup", {
      method: "POST",
      headers: opsHeaders,
      body: JSON.stringify({ exact_masked_account_id: "usr_cn_plus", ticket_ref_id: "CS-LIVE-2" }),
    });
    expect(crossLookupRes.status).toBe(404);

    // Quota compensation updates quota_ledger.json on disk
    const compSubmit = await bundle.app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: authHeaders({
        adminId: "adm_sup_1",
        roles: ["SUPPORT"],
        idempotencyKey: "idem-live-comp-sub-1",
      }),
      body: JSON.stringify({
        request_kind: "QUOTA_COMPENSATION",
        ticket_ref_id: "CS-LIVE-3",
        after_payload: {
          masked_account_id: "usr_gl_pro",
          compensation_standard_sec: 600,
          reason: "SYSTEM_FAULT_DEDUCTION",
        },
      }),
    });
    const compCr = (await compSubmit.json()) as { request_id: string };
    const compApprove = await bundle.app.request(
      `/admin/v1/governance/change-requests/${compCr.request_id}/approve`,
      {
        method: "POST",
        headers: authHeaders({
          adminId: "adm_app_1",
          roles: ["APPROVER"],
          idempotencyKey: "idem-live-comp-app-1",
        }),
        body: JSON.stringify({ review_comment: "Verified deduction error" }),
      },
    );
    expect(compApprove.status).toBe(200);
    const updatedLedger = JSON.parse(
      fs.readFileSync(path.join(tmp.bffDataDir, "quota_ledger.json"), "utf8"),
    ) as { accounts: Record<string, { remaining_quota_ms: number }> };
    expect(updatedLedger.accounts.usr_gl_pro?.remaining_quota_ms).toBe(120_600_000);

    // Cache purge unlinks audio file and index entry on disk
    const purgeRes = await bundle.app.request("/admin/v1/ops/public-cache/purge", {
      method: "POST",
      headers: authHeaders({
        adminId: "adm_ops_purge_1",
        roles: ["DEVOPS"],
        idempotencyKey: "idem-live-purge-1",
      }),
      body: JSON.stringify({
        content_sha256: tmp.targetCacheSha,
        reason_code: "CORRUPTED_FRAME",
      }),
    });
    expect(purgeRes.status).toBe(200);
    expect(fs.existsSync(tmp.targetCacheFile)).toBe(false);
    const postPurgeProv = ProviderAndCacheStatusResponseSchema.parse(
      await (
        await bundle.app.request("/admin/v1/ops/providers/status", { headers: opsHeaders })
      ).json(),
    );
    expect(postPurgeProv.public_cache.storage_used_bytes).toBe(0);
    expect(postPurgeProv.public_cache.lufs_archive_backlog_count).toBe(0);

    store.close();
  });
});
