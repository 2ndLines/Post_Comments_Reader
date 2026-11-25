import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AbExperimentItemSchema,
  ActionAckResponseSchema,
  AdminAuditLogEntrySchema,
  type AdminBearerClaims,
  AdminErrorPayloadSchema,
  AdminLoginResponseSchema,
  type AdminRole,
  AdminSessionProfileSchema,
  AiGuardMetricsResponseSchema,
  ChangeRequestItemSchema,
  ComputeCostReportResponseSchema,
  DEFAULT_LOCAL_OPERATOR_PASSWORD,
  ErasureTrackingJobItemSchema,
  IngestionHealthResponseSchema,
  LocalTelemetryAdapter,
  OperationsOverviewResponseSchema,
  ProductBehaviorInsightsResponseSchema,
  ProviderAndCacheStatusResponseSchema,
  ProviderRateCardSchema,
  type RegionCode,
  RuntimeParamSnapshotMetaSchema,
  type RuntimeParams,
  RuntimeParamsSchema,
  SanitizedAccountSupportViewSchema,
  SanitizedExceptionRecordSchema,
  SanitizedLogExportSchema,
  SloSummaryResponseSchema,
  SqliteGovernanceStore,
  StaticSamplePostItemSchema,
  calculateComputeCostReport,
  createAdminServerBundle,
  encodeAdminBearerToken,
  extractGeneralizedRootDomain,
} from "../src/index.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PARAMS_PATH = path.resolve(
  TEST_DIR,
  "../../../contracts/runtime_params.default.json",
);
const BASE_RUNTIME_PARAMS: RuntimeParams = RuntimeParamsSchema.parse(
  JSON.parse(fs.readFileSync(DEFAULT_PARAMS_PATH, "utf8")),
);

const FIXED_NOW_EPOCH_MS = Date.parse("2026-11-20T12:00:00.000Z");

function makeAuthHeaders(options: {
  adminId?: string;
  roles: AdminRole[];
  boundRegion?: RegionCode;
  headerRegion?: string;
  mfaVerified?: boolean;
  lastActiveEpochMs?: number;
  idempotencyKey?: string;
}): Record<string, string> {
  const boundRegion = options.boundRegion ?? "CN-Region";
  const claims: AdminBearerClaims = {
    admin_id: options.adminId ?? "adm_test_01",
    display_name: "Admin Test Operator",
    bound_region: boundRegion,
    roles: options.roles,
    mfa_verified: options.mfaVerified ?? true,
    ...(options.lastActiveEpochMs !== undefined
      ? { last_active_epoch_ms: options.lastActiveEpochMs }
      : { last_active_epoch_ms: FIXED_NOW_EPOCH_MS - 60_000 }),
  };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${encodeAdminBearerToken(claims)}`,
    "Content-Type": "application/json",
  };
  const targetHeaderRegion = options.headerRegion ?? boundRegion;
  if (targetHeaderRegion.length > 0) {
    headers["X-Admin-Region"] = targetHeaderRegion;
  }
  if (options.idempotencyKey !== undefined) {
    headers["X-Idempotency-Key"] = options.idempotencyKey;
  }
  return headers;
}

describe("Zero-Trust Authentication, MFA, Idle Session & Strict Region Isolation", () => {
  it("rejects missing or malformed Authorization headers with 401 ADMIN_UNAUTHENTICATED", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    const noHeaderRes = await app.request("/admin/v1/session/me", {
      headers: { "X-Admin-Region": "CN-Region" },
    });
    expect(noHeaderRes.status).toBe(401);
    const noHeaderBody = AdminErrorPayloadSchema.parse(await noHeaderRes.json());
    expect(noHeaderBody.error_code).toBe("ADMIN_UNAUTHENTICATED");

    const badTokenRes = await app.request("/admin/v1/session/me", {
      headers: {
        Authorization: "Bearer invalid.jwt.segments",
        "X-Admin-Region": "CN-Region",
      },
    });
    expect(badTokenRes.status).toBe(401);
    const badTokenBody = AdminErrorPayloadSchema.parse(await badTokenRes.json());
    expect(badTokenBody.error_code).toBe("ADMIN_UNAUTHENTICATED");
  });

  it("rejects unverified MFA tokens with 401 ADMIN_MFA_REQUIRED", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });
    const res = await app.request("/admin/v1/session/me", {
      headers: makeAuthHeaders({
        roles: ["DEVOPS"],
        mfaVerified: false,
      }),
    });
    expect(res.status).toBe(401);
    const err = AdminErrorPayloadSchema.parse(await res.json());
    expect(err.error_code).toBe("ADMIN_MFA_REQUIRED");
  });

  it("rejects idle expired sessions exceeding idleTimeoutMin with 401 ADMIN_SESSION_IDLE_EXPIRED", async () => {
    const { app } = createAdminServerBundle({
      config: { idleTimeoutMin: 15 },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });
    const expiredLastActiveMs = FIXED_NOW_EPOCH_MS - 16 * 60_000;
    const res = await app.request("/admin/v1/session/me", {
      headers: makeAuthHeaders({
        roles: ["PM"],
        lastActiveEpochMs: expiredLastActiveMs,
      }),
    });
    expect(res.status).toBe(401);
    const err = AdminErrorPayloadSchema.parse(await res.json());
    expect(err.error_code).toBe("ADMIN_SESSION_IDLE_EXPIRED");
  });

  it("blocks all cross-region token or X-Admin-Region mismatches with 403 ADMIN_REGION_MISMATCH", async () => {
    const { app } = createAdminServerBundle({
      config: { serverRegion: "CN-Region" },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });

    // Case 1: Global-Region token hitting CN-Region server
    const crossServerRes = await app.request("/admin/v1/session/me", {
      headers: makeAuthHeaders({
        roles: ["DEVOPS"],
        boundRegion: "Global-Region",
        headerRegion: "Global-Region",
      }),
    });
    expect(crossServerRes.status).toBe(403);
    expect(AdminErrorPayloadSchema.parse(await crossServerRes.json()).error_code).toBe(
      "ADMIN_REGION_MISMATCH",
    );

    // Case 2: CN-Region token with mismatched X-Admin-Region header
    const badHeaderRes = await app.request("/admin/v1/session/me", {
      headers: makeAuthHeaders({
        roles: ["DEVOPS"],
        boundRegion: "CN-Region",
        headerRegion: "Global-Region",
      }),
    });
    expect(badHeaderRes.status).toBe(403);
    expect(AdminErrorPayloadSchema.parse(await badHeaderRes.json()).error_code).toBe(
      "ADMIN_REGION_MISMATCH",
    );

    // Case 3: Missing X-Admin-Region header
    const missingHeaderRes = await app.request("/admin/v1/session/me", {
      headers: makeAuthHeaders({
        roles: ["DEVOPS"],
        boundRegion: "CN-Region",
        headerRegion: "",
      }),
    });
    expect(missingHeaderRes.status).toBe(403);
    expect(AdminErrorPayloadSchema.parse(await missingHeaderRes.json()).error_code).toBe(
      "ADMIN_REGION_MISMATCH",
    );
  });

  it("returns valid AdminSessionProfile on matching region, MFA, and active window", async () => {
    const { app } = createAdminServerBundle({
      config: { serverRegion: "Global-Region", idleTimeoutMin: 25 },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });

    const res = await app.request("/admin/v1/session/me", {
      headers: makeAuthHeaders({
        adminId: "adm_gl_devops_01",
        roles: ["DEVOPS", "PM"],
        boundRegion: "Global-Region",
        headerRegion: "Global-Region",
      }),
    });
    expect(res.status).toBe(200);
    const profile = AdminSessionProfileSchema.parse(await res.json());
    expect(profile.admin_id).toBe("adm_gl_devops_01");
    expect(profile.bound_region).toBe("Global-Region");
    expect(profile.idle_timeout_min).toBe(25);
  });
});

describe("RBAC Role Gates & Financial Field Physical Null Masking", () => {
  it("blocks unauthorized role access across endpoints with 403 ADMIN_RBAC_FORBIDDEN", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    // SUPPORT cannot view SLO summary
    const sloForbidden = await app.request("/admin/v1/observability/slo-summary", {
      headers: makeAuthHeaders({ roles: ["SUPPORT"] }),
    });
    expect(sloForbidden.status).toBe(403);
    expect(AdminErrorPayloadSchema.parse(await sloForbidden.json()).error_code).toBe(
      "ADMIN_RBAC_FORBIDDEN",
    );

    // DEVOPS cannot view audit logs (APPROVER only)
    const auditForbidden = await app.request("/admin/v1/audit/logs", {
      headers: makeAuthHeaders({ roles: ["DEVOPS"] }),
    });
    expect(auditForbidden.status).toBe(403);
    expect(AdminErrorPayloadSchema.parse(await auditForbidden.json()).error_code).toBe(
      "ADMIN_RBAC_FORBIDDEN",
    );

    // PM cannot trigger emergency TTS circuit break (DEVOPS only)
    const cbForbidden = await app.request("/admin/v1/ops/providers/emergency-circuit-break", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["PM"], idempotencyKey: "idem_rbac_cb_0001" }),
      body: JSON.stringify({
        action_target: "PRIMARY_TTS_CIRCUIT_OPEN",
        enable_flag: true,
        incident_reason: "Testing RBAC block",
      }),
    });
    expect(cbForbidden.status).toBe(403);

    // DEVOPS cannot access single-account support lookup (SUPPORT | APPROVER only)
    const supportForbidden = await app.request("/admin/v1/support/account-lookup", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["DEVOPS"] }),
      body: JSON.stringify({
        ticket_ref_id: "TCK-9001",
        exact_masked_account_id: "acc_cn_masked_8801",
      }),
    });
    expect(supportForbidden.status).toBe(403);
  });

  it("blocks read-only roles from initiating STATIC_SAMPLE_POST (PM) and AB_EXPERIMENT (DEVOPS) with 403 ADMIN_RBAC_FORBIDDEN", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    // PM has read-only access to static sample posts; initiating STATIC_SAMPLE_POST must fail with 403
    const pmSampleForbidden = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_pm_readonly_smp",
        roles: ["PM"],
        idempotencyKey: "idem_pm_static_sample_403",
      }),
      body: JSON.stringify({
        request_kind: "STATIC_SAMPLE_POST",
        after_payload: {
          sample_id: "smp_cn_new_02",
          title: "Sample Post Attempt by PM",
          language_code: "zh-CN",
          manifest_url: "https://static-cn.reader.internal/samples/smp_cn_new_02/manifest.json",
          package_sha256: "e".repeat(64),
          package_size_bytes: 512_000,
          is_published: true,
        },
      }),
    });
    expect(pmSampleForbidden.status).toBe(403);
    expect(AdminErrorPayloadSchema.parse(await pmSampleForbidden.json()).error_code).toBe(
      "ADMIN_RBAC_FORBIDDEN",
    );

    // DEVOPS has read-only access to A/B experiments; initiating AB_EXPERIMENT must fail with 403
    const devopsExpForbidden = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_devops_readonly_exp",
        roles: ["DEVOPS"],
        idempotencyKey: "idem_devops_ab_exp_403",
      }),
      body: JSON.stringify({
        request_kind: "AB_EXPERIMENT",
        after_payload: {
          experiment_name: "DevOps Unauthorized Experiment",
          layer_key: "reranker_weights",
          traffic_allocation_pct: 10,
          treatment_params: BASE_RUNTIME_PARAMS,
        },
      }),
    });
    expect(devopsExpForbidden.status).toBe(403);
    expect(AdminErrorPayloadSchema.parse(await devopsExpForbidden.json()).error_code).toBe(
      "ADMIN_RBAC_FORBIDDEN",
    );
  });

  it("masks cost_warn_triggered to false for DEVOPS even when underlying cost warning is active", async () => {
    const { app } = createAdminServerBundle({
      config: { costWarnThresholdPct: 0.01 },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });

    const opsCostRes = await app.request(
      "/admin/v1/operations/compute-costs?start_date=2026-11-14&end_date=2026-11-20",
      { headers: makeAuthHeaders({ roles: ["OPERATIONS"] }) },
    );
    const opsCost = ComputeCostReportResponseSchema.parse(await opsCostRes.json());
    expect(opsCost.financial_fields_visible).toBe(true);
    expect(opsCost.cost_warn_triggered).toBe(true);

    const devopsCostRes = await app.request(
      "/admin/v1/operations/compute-costs?start_date=2026-11-14&end_date=2026-11-20",
      { headers: makeAuthHeaders({ roles: ["DEVOPS"] }) },
    );
    const devopsCost = ComputeCostReportResponseSchema.parse(await devopsCostRes.json());
    expect(devopsCost.financial_fields_visible).toBe(false);
    expect(devopsCost.cost_warn_triggered).toBe(false);
    expect(devopsCost.estimated_total_cost).toBeNull();
    expect(devopsCost.cost_to_revenue_ratio_pct).toBeNull();
  });

  it("masks all financial fields to null for DEVOPS while keeping them visible for OPERATIONS/PM/APPROVER", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    // 1. DEVOPS calling /operations/overview
    const devopsOverviewRes = await app.request(
      "/admin/v1/operations/overview?start_date=2026-11-14&end_date=2026-11-20",
      { headers: makeAuthHeaders({ roles: ["DEVOPS"] }) },
    );
    expect(devopsOverviewRes.status).toBe(200);
    const devopsOverview = OperationsOverviewResponseSchema.parse(await devopsOverviewRes.json());
    expect(devopsOverview.financial_fields_visible).toBe(false);
    expect(devopsOverview.net_subscription_revenue).toBeNull();
    expect(devopsOverview.dau_devices).toBeGreaterThan(0);

    // 2. DEVOPS calling /operations/compute-costs
    const devopsCostRes = await app.request(
      "/admin/v1/operations/compute-costs?start_date=2026-11-14&end_date=2026-11-20",
      { headers: makeAuthHeaders({ roles: ["DEVOPS"] }) },
    );
    expect(devopsCostRes.status).toBe(200);
    const devopsCost = ComputeCostReportResponseSchema.parse(await devopsCostRes.json());
    expect(devopsCost.financial_fields_visible).toBe(false);
    expect(devopsCost.estimated_total_cost).toBeNull();
    expect(devopsCost.estimated_hedged_extra_cost).toBeNull();
    expect(devopsCost.estimated_cache_saved_cost).toBeNull();
    expect(devopsCost.cost_to_revenue_ratio_pct).toBeNull();
    expect(devopsCost.cost_warn_threshold_pct).toBeNull();
    expect(devopsCost.cost_warn_triggered).toBe(false);
    expect(devopsCost.input_tokens_total).toBeGreaterThan(0);

    // 3. OPERATIONS calling both endpoints receives unmasked financials
    const opsOverviewRes = await app.request(
      "/admin/v1/operations/overview?start_date=2026-11-14&end_date=2026-11-20",
      { headers: makeAuthHeaders({ roles: ["OPERATIONS"] }) },
    );
    const opsOverview = OperationsOverviewResponseSchema.parse(await opsOverviewRes.json());
    expect(opsOverview.financial_fields_visible).toBe(true);
    expect(opsOverview.net_subscription_revenue).not.toBeNull();
    expect(opsOverview.net_subscription_revenue).toBeGreaterThan(0);

    const opsCostRes = await app.request(
      "/admin/v1/operations/compute-costs?start_date=2026-11-14&end_date=2026-11-20",
      { headers: makeAuthHeaders({ roles: ["OPERATIONS"] }) },
    );
    const opsCost = ComputeCostReportResponseSchema.parse(await opsCostRes.json());
    expect(opsCost.financial_fields_visible).toBe(true);
    expect(opsCost.estimated_total_cost).not.toBeNull();
    expect(opsCost.estimated_hedged_extra_cost).not.toBeNull();
    expect(opsCost.estimated_cache_saved_cost).not.toBeNull();
    expect(opsCost.cost_to_revenue_ratio_pct).not.toBeNull();
    expect(opsCost.cost_warn_threshold_pct).toBe(35);
  });

  it("accurately computes LLM stage spend, hedged TTS extra spend, cache savings, and cost_warn_triggered", () => {
    const report = calculateComputeCostReport({
      rollups: [
        {
          stat_date: "2026-11-20",
          region_code: "CN-Region",
          subscription_tier: "PLUS",
          llm_stage: "POST_SUMMARY",
          tts_provider_name: "aliyun-cosyvoice-v2",
          input_tokens_total: 100_000,
          output_tokens_total: 50_000,
          tts_primary_chars_total: 100_000,
          tts_hedged_extra_chars_total: 20_000,
          synthesized_standard_sec_total: 20_000,
          public_cache_saved_sec_total: 10_000,
        },
      ],
      rateCards: [
        {
          rate_card_id: "rc_llm_1",
          provider_kind: "LLM",
          provider_name: "qwen-plus",
          currency_code: "USD",
          input_per_1k_tokens_cost: 0.01,
          output_per_1k_tokens_cost: 0.02,
          synth_per_10k_chars_cost: 0,
          effective_from_epoch_ms: 0,
        },
        {
          rate_card_id: "rc_tts_1",
          provider_kind: "TTS",
          provider_name: "aliyun-cosyvoice-v2",
          currency_code: "USD",
          input_per_1k_tokens_cost: 0,
          output_per_1k_tokens_cost: 0,
          synth_per_10k_chars_cost: 1.0,
          effective_from_epoch_ms: 0,
        },
      ],
      netSubscriptionRevenue: 20.0,
      costWarnThresholdPct: 40.0,
    });

    // LLM: 100 * 0.01 + 50 * 0.02 = 2.0
    // Primary TTS: 10 * 1.0 = 10.0; Hedged Extra TTS: 2 * 1.0 = 2.0 => Total = 14.0
    // Cache saved chars = 10_000 sec * (100_000 / 20_000 chars/sec) = 50_000 chars => 5.0
    // Cost ratio = 14 / 20 = 70% > 40% => cost_warn_triggered = true
    expect(report.estimated_total_cost).toBe(14);
    expect(report.estimated_hedged_extra_cost).toBe(2);
    expect(report.estimated_cache_saved_cost).toBe(5);
    expect(report.cost_to_revenue_ratio_pct).toBe(70);
    expect(report.cost_warn_triggered).toBe(true);
  });
});

describe("Maker-Checker Separation of Duties & SQLite DDL Append-Only Audit Enforcement", () => {
  it("blocks self-approval at both HTTP application layer (403 MAKER_CHECKER_VIOLATION) and SQLite DDL CHECK constraint", async () => {
    const sqliteStore = new SqliteGovernanceStore({ seedAnchorEpochMs: FIXED_NOW_EPOCH_MS });
    const { app } = createAdminServerBundle({
      store: sqliteStore,
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });

    const candidateParams: RuntimeParams = {
      ...BASE_RUNTIME_PARAMS,
      selection: { ...BASE_RUNTIME_PARAMS.selection, n_brief: 5 },
    };

    // Dual-role admin submits change request
    const submitRes = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_dual_maker_01",
        roles: ["PM", "APPROVER"],
        idempotencyKey: "idem_submit_mc_0001",
      }),
      body: JSON.stringify({
        request_kind: "RUNTIME_PARAMS",
        after_payload: candidateParams,
      }),
    });
    expect(submitRes.status).toBe(201);
    const createdReq = ChangeRequestItemSchema.parse(await submitRes.json());
    expect(createdReq.approval_status).toBe("PENDING_APPROVAL");

    // 1. Application-level self-approval blocked with 403 MAKER_CHECKER_VIOLATION
    const selfApproveRes = await app.request(
      `/admin/v1/governance/change-requests/${createdReq.request_id}/approve`,
      {
        method: "POST",
        headers: makeAuthHeaders({
          adminId: "adm_dual_maker_01",
          roles: ["APPROVER"],
          idempotencyKey: "idem_self_approve_0001",
        }),
        body: JSON.stringify({ review_comment: "Attempting self approval" }),
      },
    );
    expect(selfApproveRes.status).toBe(403);
    expect(AdminErrorPayloadSchema.parse(await selfApproveRes.json()).error_code).toBe(
      "MAKER_CHECKER_VIOLATION",
    );

    // 2. Direct SQLite DDL CHECK constraint blocks self-approval bypass
    const rawDb = sqliteStore.getRawDatabase();
    expect(() => {
      rawDb
        .prepare(
          `UPDATE admin_change_requests
           SET approval_status = 'APPROVED', approved_by_admin_id = proposed_by_admin_id
           WHERE request_id = ?`,
        )
        .run(createdReq.request_id);
    }).toThrow(/CHECK constraint failed/i);

    // 3. Distinct APPROVER approves successfully, increments runtime snapshot version, and records audit log
    const beforeParamsRes = await app.request("/admin/v1/product/runtime-params", {
      headers: makeAuthHeaders({ roles: ["PM"] }),
    });
    const beforeParamsJson = (await beforeParamsRes.json()) as { active_version_seq: number };

    const peerApproveRes = await app.request(
      `/admin/v1/governance/change-requests/${createdReq.request_id}/approve`,
      {
        method: "POST",
        headers: makeAuthHeaders({
          adminId: "adm_independent_approver_99",
          roles: ["APPROVER"],
          idempotencyKey: "idem_peer_approve_0002",
        }),
        body: JSON.stringify({ review_comment: "Independent review passed all gates" }),
      },
    );
    expect(peerApproveRes.status).toBe(200);
    const approvedItem = ChangeRequestItemSchema.parse(await peerApproveRes.json());
    expect(approvedItem.approval_status).toBe("APPROVED");
    expect(approvedItem.approved_by_admin_id).toBe("adm_independent_approver_99");

    const afterParamsRes = await app.request("/admin/v1/product/runtime-params", {
      headers: makeAuthHeaders({ roles: ["PM"] }),
    });
    const afterParamsPayload = (await afterParamsRes.json()) as {
      active_version_seq: number;
      active_params: RuntimeParams;
      history: unknown[];
    };
    expect(afterParamsPayload.active_version_seq).toBe(beforeParamsJson.active_version_seq + 1);
    expect(afterParamsPayload.active_params.selection.n_brief).toBe(5);
    for (const snap of afterParamsPayload.history) {
      RuntimeParamSnapshotMetaSchema.parse(snap);
    }

    const auditRes = await app.request("/admin/v1/audit/logs?limit=10", {
      headers: makeAuthHeaders({
        adminId: "adm_independent_approver_99",
        roles: ["APPROVER"],
      }),
    });
    expect(auditRes.status).toBe(200);
    const auditPayload = (await auditRes.json()) as { entries: unknown[] };
    const parsedEntries = auditPayload.entries.map((entry) =>
      AdminAuditLogEntrySchema.parse(entry),
    );
    expect(
      parsedEntries.some(
        (entry) =>
          entry.action_kind === "CHANGE_REQUEST_APPROVE" &&
          entry.target_resource_id === createdReq.request_id &&
          entry.approver_admin_id === "adm_independent_approver_99",
      ),
    ).toBe(true);
  });

  it("physically aborts SQL UPDATE and DELETE on admin_audit_logs via APPEND_ONLY_VIOLATION triggers", () => {
    const sqliteStore = new SqliteGovernanceStore({ seedAnchorEpochMs: FIXED_NOW_EPOCH_MS });
    const rawDb = sqliteStore.getRawDatabase();

    const initialCount = sqliteStore.listAuditLogs("CN-Region", 100).length;
    expect(initialCount).toBeGreaterThan(0);

    expect(() => {
      rawDb.exec("UPDATE admin_audit_logs SET action_kind = 'ADMIN_LOGOUT'");
    }).toThrow(/APPEND_ONLY_VIOLATION/);

    expect(() => {
      rawDb.exec("DELETE FROM admin_audit_logs");
    }).toThrow(/APPEND_ONLY_VIOLATION/);

    expect(sqliteStore.listAuditLogs("CN-Region", 100).length).toBe(initialCount);
    sqliteStore.close();
  });
});

describe("Runtime Parameter Invariants, A/B Traffic Caps, Golden Eval Gate & Compensation Cap", () => {
  it("rejects runtime_params mathematical invariant violations with 422 SCHEMA_INVARIANT_VIOLATION", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    const invalidCases: RuntimeParams[] = [
      // n_brief >= n_min
      {
        ...BASE_RUNTIME_PARAMS,
        selection: { n_brief: 8, n_min: 8, n_max: 12, n_deep: 20 },
      },
      // w_u + w_d + w_s == 0
      {
        ...BASE_RUNTIME_PARAMS,
        reranker: { ...BASE_RUNTIME_PARAMS.reranker, w_u: 0, w_d: 0, w_s: 0 },
      },
      // theta_junk >= theta_brief
      {
        ...BASE_RUNTIME_PARAMS,
        reranker: { ...BASE_RUNTIME_PARAMS.reranker, theta_junk: 0.5, theta_brief: 0.45 },
      },
      // t_hedge_ms >= t_tts_timeout_ms
      {
        ...BASE_RUNTIME_PARAMS,
        synthesis: { ...BASE_RUNTIME_PARAMS.synthesis, t_hedge_ms: 1100, t_tts_timeout_ms: 1000 },
      },
      // audio_lru_max_bytes + db_hwm_bytes >= disk_total_max_bytes
      {
        ...BASE_RUNTIME_PARAMS,
        client_limits: {
          ...BASE_RUNTIME_PARAMS.client_limits,
          audio_lru_max_bytes: 104_857_600,
          db_hwm_bytes: 350_000_000,
          disk_total_max_bytes: 419_430_400,
        },
      },
    ];

    for (let idx = 0; idx < invalidCases.length; idx += 1) {
      const res = await app.request("/admin/v1/governance/change-requests", {
        method: "POST",
        headers: makeAuthHeaders({
          roles: ["PM"],
          idempotencyKey: `idem_inv_case_000${idx}`,
        }),
        body: JSON.stringify({
          request_kind: "RUNTIME_PARAMS",
          after_payload: invalidCases[idx],
        }),
      });
      expect(res.status).toBe(422);
      expect(AdminErrorPayloadSchema.parse(await res.json()).error_code).toBe(
        "SCHEMA_INVARIANT_VIOLATION",
      );
    }

    // k_voice < 4 schema violation
    const lowVoiceRes = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        roles: ["PM"],
        idempotencyKey: "idem_inv_kvoice_001",
      }),
      body: JSON.stringify({
        request_kind: "RUNTIME_PARAMS",
        after_payload: {
          ...BASE_RUNTIME_PARAMS,
          synthesis: { ...BASE_RUNTIME_PARAMS.synthesis, k_voice: 3 },
        },
      }),
    });
    expect(lowVoiceRes.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await lowVoiceRes.json()).error_code).toBe(
      "SCHEMA_INVARIANT_VIOLATION",
    );
  });

  it("rejects A/B experiments exceeding abTrafficMaxPct or 100% layer budget with 422 SCHEMA_INVARIANT_VIOLATION", async () => {
    const { app } = createAdminServerBundle({
      config: { abTrafficMaxPct: 30 },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });

    const overMaxRes = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        roles: ["PM"],
        idempotencyKey: "idem_ab_over_max_001",
      }),
      body: JSON.stringify({
        request_kind: "AB_EXPERIMENT",
        after_payload: {
          experiment_name: "Over Max Allocation",
          layer_key: "reranker_weights",
          traffic_allocation_pct: 40,
          treatment_params: BASE_RUNTIME_PARAMS,
        },
      }),
    });
    expect(overMaxRes.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await overMaxRes.json()).error_code).toBe(
      "SCHEMA_INVARIANT_VIOLATION",
    );
  });

  it("rejects acoustically unsafe or anti-injection breaking params with 422 GOLDEN_GATE_REJECTED", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    const dangerousLoudnessParams: RuntimeParams = {
      ...BASE_RUNTIME_PARAMS,
      synthesis: {
        ...BASE_RUNTIME_PARAMS.synthesis,
        target_loudness_lufs: -3.0,
        max_true_peak_dbtp: 1.2,
        t_sil_max_ms: 9000,
      },
    };

    const res = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        roles: ["DEVOPS"],
        idempotencyKey: "idem_golden_reject_001",
      }),
      body: JSON.stringify({
        request_kind: "RUNTIME_PARAMS",
        after_payload: dangerousLoudnessParams,
      }),
    });
    expect(res.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await res.json()).error_code).toBe("GOLDEN_GATE_REJECTED");
  });

  it("enforces compensationMaxSec cap (422 COMPENSATION_CAP_EXCEEDED) and credits ledger upon peer approval", async () => {
    const { app } = createAdminServerBundle({
      config: { compensationMaxSec: 1800 },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });

    // Exceeding cap
    const overCapRes = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_support_cn_01",
        roles: ["SUPPORT"],
        idempotencyKey: "idem_comp_over_cap_01",
      }),
      body: JSON.stringify({
        request_kind: "QUOTA_COMPENSATION",
        ticket_ref_id: "TCK-CN-8899",
        after_payload: {
          masked_account_id: "acc_cn_masked_8802",
          compensation_standard_sec: 3600,
          reason: "SYSTEM_FAULT_DEDUCTION",
        },
      }),
    });
    expect(overCapRes.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await overCapRes.json()).error_code).toBe(
      "COMPENSATION_CAP_EXCEEDED",
    );

    // Valid compensation submission + independent APPROVER approval + ledger verification
    const validSubRes = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_support_cn_01",
        roles: ["SUPPORT"],
        idempotencyKey: "idem_comp_valid_sub_02",
      }),
      body: JSON.stringify({
        request_kind: "QUOTA_COMPENSATION",
        ticket_ref_id: "TCK-CN-8900",
        after_payload: {
          masked_account_id: "acc_cn_masked_8802",
          compensation_standard_sec: 900,
          reason: "SLO_DEGRADATION_REDRESS",
        },
      }),
    });
    expect(validSubRes.status).toBe(201);
    const compReq = ChangeRequestItemSchema.parse(await validSubRes.json());

    const approveRes = await app.request(
      `/admin/v1/governance/change-requests/${compReq.request_id}/approve`,
      {
        method: "POST",
        headers: makeAuthHeaders({
          adminId: "adm_approver_cn_02",
          roles: ["APPROVER"],
          idempotencyKey: "idem_comp_approve_03",
        }),
        body: JSON.stringify({ review_comment: "Verified incident ticket TCK-CN-8900" }),
      },
    );
    expect(approveRes.status).toBe(200);

    const lookupRes = await app.request("/admin/v1/support/account-lookup", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_support_cn_01",
        roles: ["SUPPORT"],
      }),
      body: JSON.stringify({
        ticket_ref_id: "TCK-CN-8900",
        exact_masked_account_id: "acc_cn_masked_8802",
      }),
    });
    expect(lookupRes.status).toBe(200);
    const accountView = SanitizedAccountSupportViewSchema.parse(await lookupRes.json());
    expect(accountView.remaining_monthly_standard_sec).toBe(900);
    expect(accountView.recent_ledger_events[0]?.event_code).toBe("ADMIN_COMPENSATION_CREDIT");
  });
});

describe("Sanitized Exception Log Export, Root-Domain Stripping & Exact Support Lookup", () => {
  it("strips raw post text, full URLs, headers, and cookies from log search/export with zero sensitive leaks", async () => {
    const telemetry = new LocalTelemetryAdapter();
    telemetry.injectRawExceptionLogsForTesting([
      {
        event_id: "evt_dirty_injected_9999",
        occurred_at_epoch_ms: FIXED_NOW_EPOCH_MS - 10_000,
        region_code: "CN-Region",
        service_name: "backend-bff",
        service_version: "2.6.0",
        ephemeral_task_id: "tsk_dirty_test_9999",
        error_code: "UPSTREAM_SYNTHESIS_ERROR",
        status_code: 502,
        elapsed_ms: 812,
        stack_frames: [
          {
            module_file:
              "https://internal.example/src/bff/router.ts?post_url=https://zhihu.com/question/secret&cookie=LEAK_COOKIE_XYZ",
            line_number: 73,
            symbol_name: "handleStreamRequest",
            secret_dump: "LEAK_POST_BODY_SECRET_999",
          },
        ],
        clean_text: "LEAK_POST_BODY_SECRET_999",
        source_url: "https://www.zhihu.com/question/secret_private_thread?uid=real_user_777",
        cookie: "SESSION_COOKIE_NEVER_EXPORT_ABC123",
        request_headers: { Cookie: "SESSION_COOKIE_NEVER_EXPORT_ABC123" },
      },
    ]);

    const { app } = createAdminServerBundle({
      telemetry,
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });

    const searchRes = await app.request(
      `/admin/v1/ops/logs/search?start_epoch_ms=0&end_epoch_ms=${FIXED_NOW_EPOCH_MS}`,
      { headers: makeAuthHeaders({ roles: ["DEVOPS"] }) },
    );
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as { records: unknown[] };
    for (const rec of searchJson.records) {
      SanitizedExceptionRecordSchema.parse(rec);
    }

    const exportRes = await app.request("/admin/v1/ops/logs/export", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_devops_exporter_01",
        roles: ["DEVOPS"],
        idempotencyKey: "idem_log_export_clean_01",
      }),
      body: JSON.stringify({
        start_epoch_ms: 0,
        end_epoch_ms: FIXED_NOW_EPOCH_MS,
      }),
    });
    expect(exportRes.status).toBe(200);
    const rawExportText = await exportRes.text();
    const parsedExport = SanitizedLogExportSchema.parse(JSON.parse(rawExportText));
    expect(parsedExport.record_count).toBeGreaterThanOrEqual(3);

    const forbiddenSubstrings = [
      "LEAK_POST_BODY_SECRET_999",
      "SESSION_COOKIE_NEVER_EXPORT_ABC123",
      "LEAK_COOKIE_XYZ",
      "SENSITIVE_RAW_POST_BODY",
      "SECRET_THIRD_PARTY_COOKIE",
      "https://",
      "http://",
      "utm_token",
      "real_user_uid",
    ];
    for (const marker of forbiddenSubstrings) {
      expect(rawExportText.includes(marker)).toBe(false);
    }
  });

  it("rejects log exports exceeding logExportMaxCount or logExportMaxBytes with 422 EXPORT_LIMIT_EXCEEDED", async () => {
    const countLimited = createAdminServerBundle({
      config: { logExportMaxCount: 1 },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });
    const overCountRes = await countLimited.app.request("/admin/v1/ops/logs/export", {
      method: "POST",
      headers: makeAuthHeaders({
        roles: ["DEVOPS"],
        idempotencyKey: "idem_export_over_count_01",
      }),
      body: JSON.stringify({ start_epoch_ms: 0, end_epoch_ms: FIXED_NOW_EPOCH_MS }),
    });
    expect(overCountRes.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await overCountRes.json()).error_code).toBe(
      "EXPORT_LIMIT_EXCEEDED",
    );

    const byteLimited = createAdminServerBundle({
      config: { logExportMaxBytes: 300 },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });
    const overBytesRes = await byteLimited.app.request("/admin/v1/ops/logs/export", {
      method: "POST",
      headers: makeAuthHeaders({
        roles: ["DEVOPS"],
        idempotencyKey: "idem_export_over_bytes_01",
      }),
      body: JSON.stringify({ start_epoch_ms: 0, end_epoch_ms: FIXED_NOW_EPOCH_MS }),
    });
    expect(overBytesRes.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await overBytesRes.json()).error_code).toBe(
      "EXPORT_LIMIT_EXCEEDED",
    );
  });

  it("enforces exact credential requirement on support lookup and writes SINGLE_ACCOUNT_LOOKUP audit entry", async () => {
    const { app, store } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    // Missing both exact credentials
    const missingCredRes = await app.request("/admin/v1/support/account-lookup", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["SUPPORT"] }),
      body: JSON.stringify({ ticket_ref_id: "TCK-1001" }),
    });
    expect(missingCredRes.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await missingCredRes.json()).error_code).toBe(
      "EXACT_CREDENTIAL_REQUIRED",
    );

    // Wildcard attempt blocked
    const wildcardRes = await app.request("/admin/v1/support/account-lookup", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["SUPPORT"] }),
      body: JSON.stringify({
        ticket_ref_id: "TCK-1002",
        exact_masked_account_id: "acc_cn_*",
      }),
    });
    expect(wildcardRes.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await wildcardRes.json()).error_code).toBe(
      "EXACT_CREDENTIAL_REQUIRED",
    );

    // Valid store_transaction_id lookup succeeds and appends SINGLE_ACCOUNT_LOOKUP audit log
    const okRes = await app.request("/admin/v1/support/account-lookup", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_support_lookup_07",
        roles: ["SUPPORT"],
      }),
      body: JSON.stringify({
        ticket_ref_id: "TCK-1003",
        store_transaction_id: "txn_apple_cn_90001",
      }),
    });
    expect(okRes.status).toBe(200);
    const account = SanitizedAccountSupportViewSchema.parse(await okRes.json());
    expect(account.masked_account_id).toBe("acc_cn_masked_8801");

    const audits = store.listAuditLogs("CN-Region", 20);
    expect(
      audits.some(
        (entry) =>
          entry.action_kind === "SINGLE_ACCOUNT_LOOKUP" &&
          entry.actor_admin_id === "adm_support_lookup_07" &&
          entry.target_resource_id === "txn_apple_cn_90001",
      ),
    ).toBe(true);
  });
});

describe("Full Coverage of Remaining OpenAPI Endpoints & Strict Unknown-Field Rejection", () => {
  it("covers observability, ops actions, rate cards, sample posts, insights, experiments, reject, and erasure retry", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    // 1. SLO Summary, AI Guard Metrics & Root-Domain Ingestion Health
    const sloRes = await app.request("/admin/v1/observability/slo-summary?window_min=120", {
      headers: makeAuthHeaders({ roles: ["DEVOPS"] }),
    });
    expect(sloRes.status).toBe(200);
    const slo = SloSummaryResponseSchema.parse(await sloRes.json());
    expect(slo.window_min).toBe(120);

    const aiRes = await app.request("/admin/v1/observability/ai-guard-metrics?window_min=60", {
      headers: makeAuthHeaders({ roles: ["PM"] }),
    });
    expect(aiRes.status).toBe(200);
    AiGuardMetricsResponseSchema.parse(await aiRes.json());

    const ingRes = await app.request("/admin/v1/observability/ingestion-health", {
      headers: makeAuthHeaders({ roles: ["APPROVER"] }),
    });
    expect(ingRes.status).toBe(200);
    const ing = IngestionHealthResponseSchema.parse(await ingRes.json());
    expect(ing.domains.every((d) => /^[a-z0-9.-]+$/.test(d.source_domain))).toBe(true);
    expect(
      extractGeneralizedRootDomain("https://www.reddit.com/r/test/comments/1?token=abc#top"),
    ).toBe("reddit.com");

    // 2. Provider Status, Emergency Circuit Break & Public Cache Purge
    const cbRes = await app.request("/admin/v1/ops/providers/emergency-circuit-break", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["DEVOPS"], idempotencyKey: "idem_emerg_cb_0001" }),
      body: JSON.stringify({
        action_target: "PRIMARY_TTS_CIRCUIT_OPEN",
        enable_flag: true,
        incident_reason: "Primary TTS upstream latency spike above threshold",
      }),
    });
    expect(cbRes.status).toBe(200);
    ActionAckResponseSchema.parse(await cbRes.json());

    const provRes = await app.request("/admin/v1/ops/providers/status", {
      headers: makeAuthHeaders({ roles: ["DEVOPS"] }),
    });
    expect(provRes.status).toBe(200);
    const provStatus = ProviderAndCacheStatusResponseSchema.parse(await provRes.json());
    expect(provStatus.tts_routes[0]?.circuit_open).toBe(true);

    const purgeRes = await app.request("/admin/v1/ops/public-cache/purge", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["DEVOPS"], idempotencyKey: "idem_cache_purge_01" }),
      body: JSON.stringify({
        content_sha256: "a".repeat(64),
        reason_code: "LOUDNESS_OUT_OF_SPEC",
      }),
    });
    expect(purgeRes.status).toBe(200);
    ActionAckResponseSchema.parse(await purgeRes.json());

    // 3. Rate Cards (GET & POST), Static Sample Posts, Behavior Insights, A/B Experiments
    const upsertRcRes = await app.request("/admin/v1/operations/rate-cards", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["OPERATIONS"], idempotencyKey: "idem_upsert_rc_001" }),
      body: JSON.stringify({
        provider_kind: "TTS",
        provider_name: "aliyun-cosyvoice-v2",
        currency_code: "USD",
        input_per_1k_tokens_cost: 0,
        output_per_1k_tokens_cost: 0,
        synth_per_10k_chars_cost: 0.19,
      }),
    });
    expect(upsertRcRes.status).toBe(200);
    ProviderRateCardSchema.parse(await upsertRcRes.json());

    const listRcRes = await app.request("/admin/v1/operations/rate-cards", {
      headers: makeAuthHeaders({ roles: ["PM"] }),
    });
    expect(listRcRes.status).toBe(200);
    const rcList = (await listRcRes.json()) as { rate_cards: unknown[] };
    expect(rcList.rate_cards.length).toBeGreaterThan(0);
    for (const rc of rcList.rate_cards) ProviderRateCardSchema.parse(rc);

    const samplesRes = await app.request("/admin/v1/operations/sample-posts", {
      headers: makeAuthHeaders({ roles: ["PM"] }),
    });
    expect(samplesRes.status).toBe(200);
    const sampleList = (await samplesRes.json()) as { samples: unknown[] };
    for (const smp of sampleList.samples) StaticSamplePostItemSchema.parse(smp);

    const insightsRes = await app.request(
      "/admin/v1/product/behavior-insights?start_date=2026-11-14&end_date=2026-11-20",
      { headers: makeAuthHeaders({ roles: ["PM"] }) },
    );
    expect(insightsRes.status).toBe(200);
    ProductBehaviorInsightsResponseSchema.parse(await insightsRes.json());

    const expListRes = await app.request("/admin/v1/product/ab-experiments", {
      headers: makeAuthHeaders({ roles: ["PM"] }),
    });
    expect(expListRes.status).toBe(200);
    const expList = (await expListRes.json()) as { experiments: unknown[] };
    for (const exp of expList.experiments) AbExperimentItemSchema.parse(exp);

    // 4. Change Request Listing & Reject + Erasure Jobs SLA_BREACH_RISK ordering & Idempotent Retry
    const crListRes = await app.request(
      "/admin/v1/governance/change-requests?approval_status=PENDING_APPROVAL",
      { headers: makeAuthHeaders({ roles: ["APPROVER"] }) },
    );
    expect(crListRes.status).toBe(200);
    const crList = (await crListRes.json()) as { requests: unknown[] };
    const firstPending = ChangeRequestItemSchema.parse(crList.requests[0]);

    const rejectRes = await app.request(
      `/admin/v1/governance/change-requests/${firstPending.request_id}/reject`,
      {
        method: "POST",
        headers: makeAuthHeaders({
          adminId: "adm_independent_reviewer_88",
          roles: ["APPROVER"],
          idempotencyKey: "idem_reject_cr_0001",
        }),
        body: JSON.stringify({ review_comment: "Rejected to hold release freeze window" }),
      },
    );
    expect(rejectRes.status).toBe(200);
    expect(ChangeRequestItemSchema.parse(await rejectRes.json()).approval_status).toBe("REJECTED");

    const jobsRes = await app.request("/admin/v1/compliance/erasure-jobs", {
      headers: makeAuthHeaders({ roles: ["DEVOPS"] }),
    });
    expect(jobsRes.status).toBe(200);
    const jobsPayload = (await jobsRes.json()) as { jobs: unknown[] };
    const parsedJobs = jobsPayload.jobs.map((j) => ErasureTrackingJobItemSchema.parse(j));
    expect(parsedJobs[0]?.job_status).toBe("SLA_BREACH_RISK");

    const retryJobId = parsedJobs[0]?.job_id ?? "ers_cn_risk_03";
    const retryRes = await app.request(`/admin/v1/compliance/erasure-jobs/${retryJobId}/retry`, {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["DEVOPS"], idempotencyKey: "idem_erasure_retry_01" }),
    });
    expect(retryRes.status).toBe(200);
    expect(ErasureTrackingJobItemSchema.parse(await retryRes.json()).job_status).toBe(
      "RETRYING_SUBSTEP",
    );
  });

  it("strictly rejects undeclared extra fields and free-text prompt injection fields with 422", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    const extraBodyRes = await app.request("/admin/v1/ops/public-cache/purge", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["DEVOPS"], idempotencyKey: "idem_strict_extra_01" }),
      body: JSON.stringify({
        content_sha256: "b".repeat(64),
        reason_code: "CORRUPTED_FRAME",
        undeclared_extra_field: "forbidden",
      }),
    });
    expect(extraBodyRes.status).toBe(422);

    const extraQueryRes = await app.request(
      "/admin/v1/observability/slo-summary?window_min=60&unexpected_flag=true",
      { headers: makeAuthHeaders({ roles: ["DEVOPS"] }) },
    );
    expect(extraQueryRes.status).toBe(422);
  });

  it("enforces X-Idempotency-Key presence and prevents duplicate audit entries on replay", async () => {
    const { app, store } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });

    // Missing X-Idempotency-Key on mutating endpoint returns 422
    const noIdemRes = await app.request("/admin/v1/ops/public-cache/purge", {
      method: "POST",
      headers: makeAuthHeaders({ roles: ["DEVOPS"] }),
      body: JSON.stringify({
        content_sha256: "c".repeat(64),
        reason_code: "CORRUPTED_FRAME",
      }),
    });
    expect(noIdemRes.status).toBe(422);

    // First valid call appends 1 audit log; replay with same key returns identical audit_id without duplicate write
    const idemHeaders = makeAuthHeaders({
      adminId: "adm_idem_tester_01",
      roles: ["DEVOPS"],
      idempotencyKey: "idem_replay_dedup_key_0001",
    });
    const payload = JSON.stringify({
      content_sha256: "d".repeat(64),
      reason_code: "COMPLIANCE_TAKEDOWN",
    });

    const firstRes = await app.request("/admin/v1/ops/public-cache/purge", {
      method: "POST",
      headers: idemHeaders,
      body: payload,
    });
    const firstAck = ActionAckResponseSchema.parse(await firstRes.json());

    const secondRes = await app.request("/admin/v1/ops/public-cache/purge", {
      method: "POST",
      headers: idemHeaders,
      body: payload,
    });
    const secondAck = ActionAckResponseSchema.parse(await secondRes.json());
    expect(secondAck.audit_id).toBe(firstAck.audit_id);

    const matchingAudits = store
      .listAuditLogs("CN-Region", 50)
      .filter((entry) => entry.target_resource_id === "d".repeat(64));
    expect(matchingAudits.length).toBe(1);
  });

  it("enforces cumulative 100% running traffic ceiling per A/B layer_key", async () => {
    const { app } = createAdminServerBundle({
      config: { abTrafficMaxPct: 50 },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
    });

    // Seed has 20% running on 'reranker_weights'. Add 45% + approve => 65% running.
    const sub1 = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_pm_exp_01",
        roles: ["PM"],
        idempotencyKey: "idem_layer_cap_sub_01",
      }),
      body: JSON.stringify({
        request_kind: "AB_EXPERIMENT",
        after_payload: {
          experiment_name: "Layer Expansion 45pct",
          layer_key: "reranker_weights",
          traffic_allocation_pct: 45,
          treatment_params: BASE_RUNTIME_PARAMS,
        },
      }),
    });
    expect(sub1.status).toBe(201);
    const created1 = ChangeRequestItemSchema.parse(await sub1.json());

    const app1 = await app.request(
      `/admin/v1/governance/change-requests/${created1.request_id}/approve`,
      {
        method: "POST",
        headers: makeAuthHeaders({
          adminId: "adm_approver_exp_02",
          roles: ["APPROVER"],
          idempotencyKey: "idem_layer_cap_app_01",
        }),
        body: JSON.stringify({ review_comment: "Approved 45% experiment" }),
      },
    );
    expect(app1.status).toBe(200);

    // Next 40% proposal on 'reranker_weights' (65% + 40% = 105% > 100%) must fail with 422 SCHEMA_INVARIANT_VIOLATION
    const subOverflow = await app.request("/admin/v1/governance/change-requests", {
      method: "POST",
      headers: makeAuthHeaders({
        adminId: "adm_pm_exp_01",
        roles: ["PM"],
        idempotencyKey: "idem_layer_cap_sub_02",
      }),
      body: JSON.stringify({
        request_kind: "AB_EXPERIMENT",
        after_payload: {
          experiment_name: "Layer Overflow 40pct",
          layer_key: "reranker_weights",
          traffic_allocation_pct: 40,
          treatment_params: BASE_RUNTIME_PARAMS,
        },
      }),
    });
    expect(subOverflow.status).toBe(422);
    expect(AdminErrorPayloadSchema.parse(await subOverflow.json()).error_code).toBe(
      "SCHEMA_INVARIANT_VIOLATION",
    );
  });

  it("rejects unsigned Base64 JSON tokens, tampered HS256 signatures, and expired JWT exp with 401", async () => {
    const { app } = createAdminServerBundle({ clockEpochMs: () => FIXED_NOW_EPOCH_MS });
    const claims: AdminBearerClaims = {
      admin_id: "adm_forged_01",
      display_name: "Forged Operator",
      bound_region: "CN-Region",
      roles: ["APPROVER"],
      mfa_verified: true,
      last_active_epoch_ms: FIXED_NOW_EPOCH_MS - 10_000,
    };

    // 1. Unsigned 1-part Base64URL JSON token rejected
    const unsignedToken = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
    const unsignedRes = await app.request("/admin/v1/session/me", {
      headers: {
        Authorization: `Bearer ${unsignedToken}`,
        "X-Admin-Region": "CN-Region",
      },
    });
    expect(unsignedRes.status).toBe(401);
    expect(AdminErrorPayloadSchema.parse(await unsignedRes.json()).error_code).toBe(
      "ADMIN_UNAUTHENTICATED",
    );

    // 2. Wrong secret / tampered signature rejected
    const wrongSecretToken = encodeAdminBearerToken(claims, { secret: "wrong_secret_key_123456" });
    const tamperedRes = await app.request("/admin/v1/session/me", {
      headers: {
        Authorization: `Bearer ${wrongSecretToken}`,
        "X-Admin-Region": "CN-Region",
      },
    });
    expect(tamperedRes.status).toBe(401);

    // 3. Expired exp rejected
    const expiredJwt = encodeAdminBearerToken(claims, {
      issuedAtEpochMs: FIXED_NOW_EPOCH_MS - 10_000,
      expiresInSec: 5,
    });
    const expiredRes = await app.request("/admin/v1/session/me", {
      headers: {
        Authorization: `Bearer ${expiredJwt}`,
        "X-Admin-Region": "CN-Region",
      },
    });
    expect(expiredRes.status).toBe(401);
  });

  it("enforces login/logout audit logging, CSRF protection on session mutations, and token revocation on logout", async () => {
    const { app, store } = createAdminServerBundle({
      config: { serverRegion: "Global-Region" },
      clockEpochMs: () => FIXED_NOW_EPOCH_MS,
      jwtSigningSecret: "unit_test_unique_hs256_secret_key_32bytes_min",
    });

    // Rejects invalid MFA code 000000
    const badMfaRes = await app.request("/admin/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Region": "Global-Region" },
      body: JSON.stringify({
        admin_id: "adm_ops_chen",
        password: DEFAULT_LOCAL_OPERATOR_PASSWORD,
        mfa_code: "000000",
      }),
    });
    expect(badMfaRes.status).toBe(401);

    // Valid least-privilege login
    const loginRes = await app.request("/admin/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Region": "Global-Region" },
      body: JSON.stringify({
        admin_id: "adm_ops_chen",
        password: DEFAULT_LOCAL_OPERATOR_PASSWORD,
        mfa_code: "654321",
      }),
    });
    expect(loginRes.status).toBe(200);
    const session = AdminLoginResponseSchema.parse(await loginRes.json());
    expect(session.profile.roles).toEqual(["OPERATIONS"]);

    // Missing X-Admin-CSRF on session-authenticated mutation returns 403
    const noCsrfRes = await app.request("/admin/v1/operations/rate-cards", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "X-Admin-Region": "Global-Region",
        "X-Idempotency-Key": "idem_csrf_missing_001",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        provider_kind: "TTS",
        provider_name: "azure-neural-hd",
        currency_code: "USD",
        input_per_1k_tokens_cost: 0,
        output_per_1k_tokens_cost: 0,
        synth_per_10k_chars_cost: 0.3,
      }),
    });
    expect(noCsrfRes.status).toBe(403);

    // Valid X-Admin-CSRF succeeds and preserves historical rate card versions (append-only)
    const beforeCount = store.listRateCards("Global-Region").length;
    const withCsrfRes = await app.request("/admin/v1/operations/rate-cards", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "X-Admin-Region": "Global-Region",
        "X-Admin-CSRF": session.csrf_token,
        "X-Idempotency-Key": "idem_csrf_valid_002",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        provider_kind: "TTS",
        provider_name: "azure-neural-hd",
        currency_code: "USD",
        input_per_1k_tokens_cost: 0,
        output_per_1k_tokens_cost: 0,
        synth_per_10k_chars_cost: 0.3,
      }),
    });
    expect(withCsrfRes.status).toBe(200);
    expect(store.listRateCards("Global-Region").length).toBe(beforeCount + 1);

    // Logout revokes jti and records ADMIN_LOGOUT audit entry
    const logoutRes = await app.request("/admin/v1/auth/logout", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "X-Admin-Region": "Global-Region",
        "X-Admin-CSRF": session.csrf_token,
      },
    });
    expect(logoutRes.status).toBe(200);

    // Reusing revoked JWT fails with 401
    const afterLogoutRes = await app.request("/admin/v1/session/me", {
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "X-Admin-Region": "Global-Region",
      },
    });
    expect(afterLogoutRes.status).toBe(401);

    const audits = store.listAuditLogs("Global-Region", 20);
    expect(audits.some((entry) => entry.action_kind === "ADMIN_LOGIN")).toBe(true);
    expect(audits.some((entry) => entry.action_kind === "ADMIN_LOGOUT")).toBe(true);
  });

  it("slides 30-minute idle timeout forward while operator stays active and expires only after true inactivity", async () => {
    let clockMs = FIXED_NOW_EPOCH_MS;
    const { app } = createAdminServerBundle({
      config: { serverRegion: "Global-Region", idleTimeoutMin: 30 },
      clockEpochMs: () => clockMs,
      jwtSigningSecret: "unit_test_sliding_idle_secret_32_bytes!",
    });

    const loginRes = await app.request("/admin/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Admin-Region": "Global-Region",
      },
      body: JSON.stringify({
        admin_id: "adm_ops_chen",
        password: DEFAULT_LOCAL_OPERATOR_PASSWORD,
        mfa_code: "654321",
      }),
    });
    expect(loginRes.status).toBe(200);
    const session = (await loginRes.json()) as { access_token: string; csrf_token: string };

    // 20 minutes after login: active request succeeds and resets idle timer
    clockMs += 20 * 60_000;
    const activeAt20 = await app.request("/admin/v1/session/me", {
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "X-Admin-Region": "Global-Region",
      },
    });
    expect(activeAt20.status).toBe(200);

    // 45 minutes after login (25 minutes since last request): still active!
    clockMs += 25 * 60_000;
    const activeAt45 = await app.request("/admin/v1/session/me", {
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "X-Admin-Region": "Global-Region",
      },
    });
    expect(activeAt45.status).toBe(200);

    // 31 minutes of complete inactivity -> rejected with 401 ADMIN_SESSION_IDLE_EXPIRED
    clockMs += 31 * 60_000;
    const expiredAt76 = await app.request("/admin/v1/session/me", {
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "X-Admin-Region": "Global-Region",
      },
    });
    expect(expiredAt76.status).toBe(401);
    expect(AdminErrorPayloadSchema.parse(await expiredAt76.json()).error_code).toBe(
      "ADMIN_SESSION_IDLE_EXPIRED",
    );
  });
});
