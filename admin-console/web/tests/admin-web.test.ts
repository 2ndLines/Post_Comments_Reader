import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AdminApiClient,
  type AdminApiError,
  createDemoAdminPersonas,
  decodeAdminBearerToken,
  encodeAdminBearerToken,
} from "../src/protocols/api-client";
import {
  COLLECT_ALL_COPY_STRINGS,
  formatBytes,
  formatDays,
  formatDbtp,
  formatHours,
  formatLufs,
  formatMin,
  formatMs,
  formatSec,
  interpolateCopy,
} from "../src/protocols/copy-dict";
import { DEFAULT_ADMIN_JWT_TEST_SECRET } from "../src/protocols/hs256-jwt";
import {
  DEFAULT_RUNTIME_PARAMS,
  computeRuntimeParamsDiff,
  evaluateGoldenEvalPreview,
  validateDomainNameSanitized,
  validateRuntimeParams,
} from "../src/protocols/invariants";
import {
  canAccessRoute,
  canApproveChangeRequest,
  canEditRuntimeParamField,
  canViewFinancialMetrics,
  filterNavGroupsForRoles,
  getVisibleRoutePaths,
} from "../src/protocols/rbac-nav";
import type { AdminBearerTokenPayload, RuntimeParams } from "../src/protocols/types";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(TEST_DIR, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");

function cloneParams(base: RuntimeParams = DEFAULT_RUNTIME_PARAMS): RuntimeParams {
  return {
    selection: { ...base.selection },
    ingestion: { ...base.ingestion },
    reranker: { ...base.reranker },
    synthesis: { ...base.synthesis },
    client_limits: { ...base.client_limits },
    commercial: { ...base.commercial },
  };
}

describe("RBAC Navigation & Permission Matrix (MASTER.md Section 3.2)", () => {
  it("filters visible routes for all 5 AdminRole values matching MASTER.md 100%", () => {
    expect(getVisibleRoutePaths(["DEVOPS"])).toEqual([
      "/ops/slo-gates",
      "/ops/ai-sanity",
      "/ops/providers-cache",
      "/ops/domain-health",
      "/ops/sanitized-logs",
      "/business/accounts-subscriptions",
      "/business/compute-margin",
      "/product/listening-behavior",
      "/product/runtime-params",
      "/product/ab-experiments",
      "/governance/erasure-tracking",
      "/governance/approvals",
    ]);

    expect(getVisibleRoutePaths(["PM"])).toEqual([
      "/ops/slo-gates",
      "/ops/ai-sanity",
      "/ops/domain-health",
      "/business/accounts-subscriptions",
      "/business/compute-margin",
      "/business/quota-analytics",
      "/business/preset-demos",
      "/product/listening-behavior",
      "/product/runtime-params",
      "/product/ab-experiments",
      "/governance/approvals",
    ]);

    expect(getVisibleRoutePaths(["OPERATIONS"])).toEqual([
      "/business/accounts-subscriptions",
      "/business/compute-margin",
      "/business/quota-analytics",
      "/business/preset-demos",
      "/product/listening-behavior",
      "/product/runtime-params",
      "/governance/approvals",
    ]);

    expect(getVisibleRoutePaths(["SUPPORT"])).toEqual([
      "/governance/account-lookup",
      "/governance/erasure-tracking",
      "/governance/approvals",
    ]);

    expect(getVisibleRoutePaths(["APPROVER"])).toEqual([
      "/ops/slo-gates",
      "/ops/ai-sanity",
      "/ops/providers-cache",
      "/ops/domain-health",
      "/ops/sanitized-logs",
      "/business/accounts-subscriptions",
      "/business/compute-margin",
      "/business/quota-analytics",
      "/business/preset-demos",
      "/product/listening-behavior",
      "/product/runtime-params",
      "/product/ab-experiments",
      "/governance/account-lookup",
      "/governance/erasure-tracking",
      "/governance/approvals",
      "/governance/audit-logs",
    ]);
  });

  it("physically omits empty sidebar groups when role has zero items in group", () => {
    const supportGroups = filterNavGroupsForRoles(["SUPPORT"]);
    expect(supportGroups).toHaveLength(1);
    expect(supportGroups[0]?.groupKey).toBe("nav.group.governance");
    expect(canAccessRoute(["SUPPORT"], "/ops/slo-gates")).toBe(false);
    expect(canAccessRoute(["DEVOPS"], "/governance/audit-logs")).toBe(false);
    expect(canAccessRoute(["APPROVER"], "/governance/audit-logs")).toBe(true);
  });

  it("enforces runtime_params group & field edit boundaries per role", () => {
    expect(canEditRuntimeParamField(["PM"], "selection", "n_brief")).toBe(true);
    expect(canEditRuntimeParamField(["PM"], "reranker", "w_u")).toBe(true);
    expect(canEditRuntimeParamField(["PM"], "synthesis", "pause_turn_ms")).toBe(true);
    expect(canEditRuntimeParamField(["PM"], "synthesis", "k_voice")).toBe(false);
    expect(canEditRuntimeParamField(["DEVOPS"], "synthesis", "k_voice")).toBe(true);
    expect(canEditRuntimeParamField(["DEVOPS"], "commercial", "p_plus_usd")).toBe(false);
    expect(canEditRuntimeParamField(["OPERATIONS"], "commercial", "p_plus_usd")).toBe(true);
    expect(canEditRuntimeParamField(["APPROVER"], "selection", "n_brief")).toBe(false);
  });
});

describe("Maker-Checker Separation of Duties & DEVOPS Financial Masking", () => {
  it("blocks self-approval even when proposer holds APPROVER role", () => {
    const selfAttempt = canApproveChangeRequest({
      approverAdminId: "adm_sec_zhao",
      approverRoles: ["APPROVER"],
      proposedByAdminId: "adm_sec_zhao",
      approvalStatus: "PENDING_APPROVAL",
    });
    expect(selfAttempt.allowed).toBe(false);
    expect(selfAttempt.reason).toBe("SELF_APPROVAL_BLOCKED");

    const nonApprover = canApproveChangeRequest({
      approverAdminId: "adm_devops_lin",
      approverRoles: ["DEVOPS"],
      proposedByAdminId: "adm_pm_zhou",
      approvalStatus: "PENDING_APPROVAL",
    });
    expect(nonApprover.allowed).toBe(false);
    expect(nonApprover.reason).toBe("MISSING_APPROVER_ROLE");

    const validPeerReview = canApproveChangeRequest({
      approverAdminId: "adm_sec_zhao",
      approverRoles: ["APPROVER"],
      proposedByAdminId: "adm_pm_zhou",
      approvalStatus: "PENDING_APPROVAL",
    });
    expect(validPeerReview.allowed).toBe(true);
    expect(validPeerReview.reason).toBe("ALLOWED");
  });

  it("hides financial and margin fields for DEVOPS-only sessions", () => {
    expect(canViewFinancialMetrics(["DEVOPS"])).toBe(false);
    expect(canViewFinancialMetrics(["SUPPORT"])).toBe(false);
    expect(canViewFinancialMetrics(["PM"])).toBe(true);
    expect(canViewFinancialMetrics(["OPERATIONS"])).toBe(true);
    expect(canViewFinancialMetrics(["APPROVER"])).toBe(true);
    expect(canViewFinancialMetrics(["DEVOPS", "APPROVER"])).toBe(true);
  });
});

describe("Runtime Parameters Mathematical Invariants & Field-Level Diff", () => {
  it("accepts authoritative default runtime parameters from contracts", () => {
    const rawDefaults = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "contracts/runtime_params.default.json"), "utf8"),
    ) as RuntimeParams;
    const result = validateRuntimeParams(rawDefaults);
    expect(result.valid).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it("detects all cross-field mathematical invariant violations", () => {
    const badSelection = cloneParams();
    badSelection.selection.n_brief = 8;
    badSelection.selection.n_min = 8;
    expect(validateRuntimeParams(badSelection).valid).toBe(false);

    const badTheta = cloneParams();
    badTheta.reranker.theta_junk = 0.5;
    badTheta.reranker.theta_brief = 0.45;
    expect(validateRuntimeParams(badTheta).valid).toBe(false);

    const badWeights = cloneParams();
    badWeights.reranker.w_u = 0;
    badWeights.reranker.w_d = 0;
    badWeights.reranker.w_s = 0;
    expect(validateRuntimeParams(badWeights).valid).toBe(false);

    const badVoices = cloneParams();
    badVoices.synthesis.k_voice = 3;
    expect(validateRuntimeParams(badVoices).valid).toBe(false);

    const badHedge = cloneParams();
    badHedge.synthesis.t_hedge_ms = 1000;
    badHedge.synthesis.t_tts_timeout_ms = 1000;
    expect(validateRuntimeParams(badHedge).valid).toBe(false);

    const badDisk = cloneParams();
    badDisk.client_limits.audio_lru_max_bytes = 104857600;
    badDisk.client_limits.db_hwm_bytes = 350000000;
    badDisk.client_limits.disk_total_max_bytes = 419430400;
    expect(validateRuntimeParams(badDisk).valid).toBe(false);
  });

  it("computes deterministic field-level diffs with explicit physical units", () => {
    const next = cloneParams();
    next.synthesis.t_hedge_ms = 580;
    next.commercial.q_plus_standard_sec = 43200;

    const diffs = computeRuntimeParamsDiff(DEFAULT_RUNTIME_PARAMS, next);
    expect(diffs).toHaveLength(2);
    expect(diffs[0]).toMatchObject({
      path: "synthesis.t_hedge_ms",
      beforeValue: 650,
      afterValue: 580,
      deltaValue: -70,
      unit: "ms",
    });
    expect(diffs[1]).toMatchObject({
      path: "commercial.q_plus_standard_sec",
      beforeValue: 36000,
      afterValue: 43200,
      deltaValue: 7200,
      unit: "sec",
    });
  });

  it("enforces root-domain-only sanitization check", () => {
    expect(validateDomainNameSanitized("news.ycombinator.com")).toBe(true);
    expect(validateDomainNameSanitized("reddit.com")).toBe(true);
    expect(validateDomainNameSanitized("https://reddit.com/r/swift")).toBe(false);
    expect(validateDomainNameSanitized("reddit.com/post?id=1")).toBe(false);
    expect(validateDomainNameSanitized("example.com#section")).toBe(false);
  });
});

describe("UI Microcopy Spec & Redline Hygiene Scan (copy-dict.ts)", () => {
  it("contains zero Emoji, zero em-dashes or double-hyphens, and zero banned platform jargon", () => {
    const copyDictRaw = fs.readFileSync(path.join(WEB_ROOT, "src/protocols/copy-dict.ts"), "utf8");
    const gatesRaw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "contracts/slo_gates_config.json"), "utf8"),
    ) as {
      architecture_forbidden_patterns: { banned_ui_platform_jargon: string[] };
    };
    const bannedJargon = gatesRaw.architecture_forbidden_patterns.banned_ui_platform_jargon;

    const emojiRegex = /\p{Extended_Pictographic}/u;
    expect(emojiRegex.test(copyDictRaw)).toBe(false);
    expect(copyDictRaw.includes("—")).toBe(false);
    expect(copyDictRaw.includes("——")).toBe(false);
    expect(copyDictRaw.includes("--")).toBe(false);

    const allStrings = COLLECT_ALL_COPY_STRINGS();
    expect(allStrings.length).toBeGreaterThan(80);
    for (const text of allStrings) {
      expect(emojiRegex.test(text)).toBe(false);
      expect(text.includes("—")).toBe(false);
      expect(text.includes("--")).toBe(false);
      for (const word of bannedJargon) {
        expect(text.includes(word)).toBe(false);
      }
    }
  });

  it("formats explicit physical units and interpolates governance symbols accurately", () => {
    expect(formatMs(1500)).toBe("1,500 ms");
    expect(formatSec(3600)).toBe("3,600 sec");
    expect(formatMin(30)).toBe("30 min");
    expect(formatHours(24)).toBe("24 hours");
    expect(formatDays(180)).toBe("180 days");
    expect(formatBytes(5242880)).toBe("5,242,880 Bytes");
    expect(formatLufs(-16)).toBe("-16.0 LUFS");
    expect(formatDbtp(-1)).toBe("-1.0 dBTP");
    expect(
      interpolateCopy("连续无操作满 {t_admin_idle_min} min 自动锁定会话", {
        t_admin_idle_min: 15,
      }),
    ).toBe("连续无操作满 15 min 自动锁定会话");
  });
});

describe("Bearer Token UTF-8 Base64URL & Dual-Mode Adaptive API Client", () => {
  it("encodes and decodes UTF-8 Base64URL admin identity claims symmetrically", () => {
    const claims: AdminBearerTokenPayload = {
      admin_id: "adm_devops_lin",
      display_name: "林值班",
      bound_region: "CN-Region",
      roles: ["DEVOPS"],
      mfa_verified: true,
      last_active_epoch_ms: 1763653169000,
    };
    const token = encodeAdminBearerToken(claims);
    expect(token).not.toContain("+");
    expect(token).not.toContain("/");
    expect(token).not.toContain("=");
    expect(decodeAdminBearerToken(token)).toEqual(claims);
  });

  it("falls back to local isomorphic memory store on network failure and enforces RBAC, Maker-Checker, and Region isolation", async () => {
    const offlineFetch: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };

    const client = new AdminApiClient({
      deploymentRegion: "CN-Region",
      fetchImpl: offlineFetch,
    });

    client.setActivePersona({
      admin_id: "adm_devops_lin",
      display_name: "林值班",
      bound_region: "CN-Region",
      roles: ["DEVOPS"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });

    // DEVOPS sees masked financials
    const devopsCosts = await client.getComputeCosts("2026-11-01", "2026-11-20");
    expect(devopsCosts.financial_fields_visible).toBe(false);
    expect(devopsCosts.estimated_total_cost).toBeNull();
    expect(client.getConnectionMode()).toBe("LOCAL_DEMO_FALLBACK");

    // Submit a runtime_params change request as DEVOPS
    const updatedParams = cloneParams();
    updatedParams.synthesis.t_hedge_ms = 600;
    const submitted = await client.submitChangeRequest({
      request_kind: "RUNTIME_PARAMS",
      ticket_ref_id: "OPS-2026-108",
      after_payload: updatedParams,
    });
    expect(submitted.approval_status).toBe("PENDING_APPROVAL");

    // If same admin ID tries to approve even with APPROVER role -> MAKER_CHECKER_VIOLATION
    client.setActivePersona({
      admin_id: "adm_devops_lin",
      display_name: "林值班",
      bound_region: "CN-Region",
      roles: ["DEVOPS", "APPROVER"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    await expect(
      client.approveChangeRequest(submitted.request_id, "尝试本人审批"),
    ).rejects.toMatchObject({
      errorCode: "MAKER_CHECKER_VIOLATION",
    } satisfies Partial<AdminApiError>);

    // Switch to independent APPROVER -> approves and updates active_params
    client.setActivePersona({
      admin_id: "adm_sec_zhao",
      display_name: "赵安全官",
      bound_region: "CN-Region",
      roles: ["APPROVER"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    const approved = await client.approveChangeRequest(
      submitted.request_id,
      "核验对冲提前量参数合规，予以批准",
    );
    expect(approved.approval_status).toBe("APPROVED");

    const runtimeAfter = await client.getRuntimeParams();
    expect(runtimeAfter.active_params.synthesis.t_hedge_ms).toBe(600);
    expect(runtimeAfter.active_version_seq).toBeGreaterThan(1);

    // Cross-region token mismatch is strictly rejected with ADMIN_REGION_MISMATCH
    client.setActivePersona({
      admin_id: "adm_gl_ops",
      display_name: "Global Admin",
      bound_region: "Global-Region",
      roles: ["APPROVER"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    await expect(client.getSessionMe()).rejects.toMatchObject({
      errorCode: "ADMIN_REGION_MISMATCH",
    } satisfies Partial<AdminApiError>);
  });

  it("supports single-account lookup, compensation cap gate, emergency circuit break, and sanitized log export", async () => {
    const offlineFetch: typeof fetch = async () => {
      throw new TypeError("Network offline");
    };
    const client = new AdminApiClient({
      deploymentRegion: "CN-Region",
      fetchImpl: offlineFetch,
    });

    client.setActivePersona({
      admin_id: "adm_sup_wang",
      display_name: "王客服",
      bound_region: "CN-Region",
      roles: ["SUPPORT"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });

    await expect(client.lookupAccount({ ticket_ref_id: "CS-2026-01" })).rejects.toMatchObject({
      errorCode: "EXACT_CREDENTIAL_REQUIRED",
    } satisfies Partial<AdminApiError>);

    const acctBefore = await client.lookupAccount({
      ticket_ref_id: "CS-2026-88412",
      exact_masked_account_id: "acc_cn_masked_8801",
    });
    expect(acctBefore.home_region).toBe("CN-Region");

    await expect(
      client.submitChangeRequest({
        request_kind: "QUOTA_COMPENSATION",
        ticket_ref_id: "CS-2026-88412",
        after_payload: {
          masked_account_id: "acc_cn_masked_8801",
          reason: "SYSTEM_FAULT_DEDUCTION",
          compensation_standard_sec: 99999,
        },
      }),
    ).rejects.toMatchObject({
      errorCode: "COMPENSATION_CAP_EXCEEDED",
    } satisfies Partial<AdminApiError>);

    const compReq = await client.submitChangeRequest({
      request_kind: "QUOTA_COMPENSATION",
      ticket_ref_id: "CS-2026-88412",
      after_payload: {
        masked_account_id: "acc_cn_masked_8801",
        reason: "SYSTEM_FAULT_DEDUCTION",
        compensation_standard_sec: 600,
      },
    });
    expect(compReq.schema_check_passed).toBe(true);
    expect(compReq.golden_gate_passed).toBe(false);

    client.setActivePersona({
      admin_id: "adm_sec_zhao",
      display_name: "赵安全官",
      bound_region: "CN-Region",
      roles: ["APPROVER"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    await client.approveChangeRequest(compReq.request_id, "核实系统误扣，批准补偿 600 sec");

    const acctAfter = await client.lookupAccount({
      ticket_ref_id: "CS-2026-88412",
      exact_masked_account_id: "acc_cn_masked_8801",
    });
    expect(acctAfter.remaining_monthly_standard_sec).toBe(
      acctBefore.remaining_monthly_standard_sec + 600,
    );

    client.setActivePersona({
      admin_id: "adm_devops_lin",
      display_name: "林值班",
      bound_region: "CN-Region",
      roles: ["DEVOPS"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    const ack = await client.triggerEmergencyCircuitBreak({
      action_target: "PRIMARY_TTS_CIRCUIT_OPEN",
      enable_flag: true,
      incident_reason: "INC-2026-TTS-504",
    });
    expect(ack.acknowledged).toBe(true);

    const exported = await client.exportSanitizedLogs({
      start_epoch_ms: Date.now() - 24 * 3_600_000,
      end_epoch_ms: Date.now() + 60_000,
    });
    expect(exported.region_code).toBe("CN-Region");
    expect(exported.record_count).toBeGreaterThan(0);
  });

  it("never swallows HTTP 4xx/5xx responses into local fallback and honors disableLocalFallback", async () => {
    const clientWith422 = new AdminApiClient({
      deploymentRegion: "CN-Region",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error_code: "SCHEMA_INVARIANT_VIOLATION",
            message: "Strict Zod payload rejected",
            trace_id: "trc_422_live",
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        ),
    });
    await expect(clientWith422.getSessionMe()).rejects.toMatchObject({
      statusCode: 422,
      errorCode: "SCHEMA_INVARIANT_VIOLATION",
    } satisfies Partial<AdminApiError>);

    const clientWith502Text = new AdminApiClient({
      deploymentRegion: "CN-Region",
      disableLocalFallback: true,
      fetchImpl: async () =>
        new Response("Bad Gateway upstream error", {
          status: 502,
          headers: { "content-type": "text/plain" },
        }),
    });
    await expect(clientWith502Text.getSloSummary(60)).rejects.toMatchObject({
      statusCode: 502,
      errorCode: "SCHEMA_INVARIANT_VIOLATION",
    } satisfies Partial<AdminApiError>);

    const clientNoFallbackNetErr = new AdminApiClient({
      deploymentRegion: "CN-Region",
      disableLocalFallback: true,
      fetchImpl: async () => {
        throw new TypeError("ECONNREFUSED 127.0.0.1:8791");
      },
    });
    await expect(clientNoFallbackNetErr.getSessionMe()).rejects.toThrow("ECONNREFUSED");
  });

  it("preserves last_active_epoch_ms without auto-refreshing, sends X-Admin-Region=deploymentRegion, and enforces 401 ADMIN_SESSION_IDLE_EXPIRED", async () => {
    const expiredMs = Date.now() - 45 * 60_000;
    let capturedAuth = "";
    let capturedRegionHeader = "";

    const inspectClient = new AdminApiClient({
      deploymentRegion: "CN-Region",
      disableLocalFallback: true,
      initialPersona: {
        admin_id: "adm_gl_test",
        display_name: "Global Tester",
        bound_region: "Global-Region",
        roles: ["DEVOPS"],
        mfa_verified: true,
        last_active_epoch_ms: expiredMs,
      },
      fetchImpl: async (_input, init) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        capturedAuth = hdrs.Authorization ?? "";
        capturedRegionHeader = hdrs["X-Admin-Region"] ?? "";
        return new Response(
          JSON.stringify({
            error_code: "ADMIN_SESSION_IDLE_EXPIRED",
            message: "Idle expired",
            trace_id: "trc_idle",
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      },
    });

    await expect(inspectClient.getSessionMe()).rejects.toMatchObject({
      statusCode: 401,
      errorCode: "ADMIN_SESSION_IDLE_EXPIRED",
    } satisfies Partial<AdminApiError>);

    expect(capturedRegionHeader).toBe("CN-Region");
    const decoded = decodeAdminBearerToken(capturedAuth.replace(/^Bearer\s+/i, ""));
    expect(decoded.last_active_epoch_ms).toBe(expiredMs);

    // Also verify local isomorphic store enforces 401 ADMIN_SESSION_IDLE_EXPIRED until touchActivity()
    const offlineClient = new AdminApiClient({
      deploymentRegion: "CN-Region",
      initialPersona: {
        admin_id: "adm_devops_lin",
        display_name: "林值班",
        bound_region: "CN-Region",
        roles: ["DEVOPS"],
        mfa_verified: true,
        last_active_epoch_ms: expiredMs,
      },
      fetchImpl: async () => {
        throw new TypeError("Offline");
      },
    });
    await expect(offlineClient.getSessionMe()).rejects.toMatchObject({
      statusCode: 401,
      errorCode: "ADMIN_SESSION_IDLE_EXPIRED",
    } satisfies Partial<AdminApiError>);

    offlineClient.touchActivity();
    const me = await offlineClient.getSessionMe();
    expect(me.idle_timeout_min).toBe(30);
  });

  it("enforces strict server Zod schemas across all 4 governance proposal kinds and Golden Gate rules", async () => {
    const client = new AdminApiClient({
      deploymentRegion: "CN-Region",
      fetchImpl: async () => {
        throw new TypeError("Offline");
      },
    });

    // 1. PROVIDER_ROUTING: strict { primary_provider_name, backup_provider_name, primary_weight_pct }
    client.setActivePersona({
      admin_id: "adm_devops_lin",
      display_name: "林值班",
      bound_region: "CN-Region",
      roles: ["DEVOPS"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    await expect(
      client.submitChangeRequest({
        request_kind: "PROVIDER_ROUTING",
        after_payload: { primary_weight_pct: 75, backup_weight_pct: 25 },
      }),
    ).rejects.toMatchObject({ errorCode: "SCHEMA_INVARIANT_VIOLATION" });

    const routingReq = await client.submitChangeRequest({
      request_kind: "PROVIDER_ROUTING",
      after_payload: {
        primary_provider_name: "aliyun-cosyvoice-v2",
        backup_provider_name: "volcengine-tts-pro",
        primary_weight_pct: 75,
      },
    });
    expect(routingReq.schema_check_passed).toBe(true);
    expect(routingReq.golden_gate_passed).toBe(false);

    // 2. STATIC_SAMPLE_POST: strict 7-field schema
    client.setActivePersona({
      admin_id: "adm_ops_chen",
      display_name: "陈运营",
      bound_region: "CN-Region",
      roles: ["OPERATIONS"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    await expect(
      client.submitChangeRequest({
        request_kind: "STATIC_SAMPLE_POST",
        after_payload: {
          action: "PUBLISH",
          sample_id: "smp_bad",
          title: "Bad extra key",
        },
      }),
    ).rejects.toMatchObject({ errorCode: "SCHEMA_INVARIANT_VIOLATION" });

    const sampleReq = await client.submitChangeRequest({
      request_kind: "STATIC_SAMPLE_POST",
      after_payload: {
        sample_id: "smp_cn_new_02",
        title: "公开技术讨论静态样帖",
        language_code: "zh-CN",
        manifest_url: "https://static-cn.reader.internal/samples/smp_cn_new_02/manifest.json",
        package_sha256: "b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1",
        package_size_bytes: 1966080,
        is_published: true,
      },
    });
    expect(sampleReq.schema_check_passed).toBe(true);

    // 3. AB_EXPERIMENT: strict { experiment_name, layer_key, traffic_allocation_pct, control_params, treatment_params }
    client.setActivePersona({
      admin_id: "adm_pm_zhou",
      display_name: "周产品",
      bound_region: "CN-Region",
      roles: ["PM"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    const treatParams = cloneParams();
    treatParams.reranker.theta_brief = 0.48;

    const expReq = await client.submitChangeRequest({
      request_kind: "AB_EXPERIMENT",
      after_payload: {
        experiment_name: "BRIEF 准入阈值对照实验",
        layer_key: "reranker_weights",
        traffic_allocation_pct: 15,
        control_params: cloneParams(),
        treatment_params: treatParams,
      },
    });
    expect(expReq.golden_gate_passed).toBe(true);

    // 4. Golden Gate preview & 0..1 _rate telemetry scale check
    const badTimeoutParams = cloneParams();
    badTimeoutParams.synthesis.t_tts_timeout_ms = 2600;
    expect(evaluateGoldenEvalPreview(badTimeoutParams).passed).toBe(false);

    const aiMetrics = await client.getAiGuardMetrics(60);
    expect(aiMetrics.tier_3_original_audio_block_rate).toBeLessThanOrEqual(1);
    const domainMetrics = await client.getIngestionHealth(60);
    expect(domainMetrics.domains[0]?.grab_success_rate).toBeLessThanOrEqual(1);
  });

  it("enforces zero Emoji and zero banned jargon across all non-test source files in src/", () => {
    const emojiRegex = /\p{Extended_Pictographic}/u;
    const gatesRaw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "contracts/slo_gates_config.json"), "utf8"),
    ) as {
      architecture_forbidden_patterns: { banned_ui_platform_jargon: string[] };
    };
    const bannedWords = gatesRaw.architecture_forbidden_patterns.banned_ui_platform_jargon;

    const walkSrc = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...walkSrc(full));
        } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
          files.push(full);
        }
      }
      return files;
    };

    const srcFiles = walkSrc(path.join(WEB_ROOT, "src"));
    expect(srcFiles.length).toBeGreaterThanOrEqual(12);
    for (const filePath of srcFiles) {
      const raw = fs.readFileSync(filePath, "utf8");
      expect(emojiRegex.test(raw)).toBe(false);
      expect(raw.includes("@ts-ignore")).toBe(false);
      expect(raw.includes("as unknown as")).toBe(false);
      for (const word of bannedWords) {
        expect(raw.includes(word)).toBe(false);
      }
    }
  });

  it("omits super admin across all personas, emits valid HS256 JWT signatures, and aligns local-store RBAC initiators", async () => {
    const personas = createDemoAdminPersonas("Global-Region");
    expect(personas).toHaveLength(6);
    expect(personas.some((p) => p.admin_id === "adm_super_admin")).toBe(false);
    for (const persona of personas) {
      expect(persona.roles).toHaveLength(1);
    }

    // Verify pure-TS HS256 JWT signature matches Node crypto HMAC-SHA256 byte-for-byte
    const sampleClaims: AdminBearerTokenPayload = {
      admin_id: "adm_ops_chen",
      display_name: "陈运营",
      bound_region: "Global-Region",
      roles: ["OPERATIONS"],
      mfa_verified: true,
      last_active_epoch_ms: 1_763_653_169_000,
    };
    const jwt = encodeAdminBearerToken(sampleClaims);
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
    const expectedSig = crypto
      .createHmac("sha256", DEFAULT_ADMIN_JWT_TEST_SECRET)
      .update(`${parts[0]}.${parts[1]}`)
      .digest("base64url");
    expect(parts[2]).toBe(expectedSig);
    expect(decodeAdminBearerToken(jwt)).toEqual(sampleClaims);

    // Local fallback store aligns STATIC_SAMPLE_POST (OPERATIONS-only) & AB_EXPERIMENT (PM-only)
    const offlineClient = new AdminApiClient({
      deploymentRegion: "CN-Region",
      fetchImpl: async () => {
        throw new TypeError("Offline");
      },
    });
    offlineClient.setActivePersona({
      admin_id: "adm_pm_zhou",
      display_name: "周产品",
      bound_region: "CN-Region",
      roles: ["PM"],
      mfa_verified: true,
      last_active_epoch_ms: Date.now(),
    });
    await expect(
      offlineClient.submitChangeRequest({
        request_kind: "STATIC_SAMPLE_POST",
        after_payload: {
          sample_id: "smp_pm_forbidden",
          title: "PM Forbidden Sample",
          language_code: "zh-CN",
          manifest_url: "https://static-cn.reader.internal/samples/smp_pm_forbidden/manifest.json",
          package_sha256: "a".repeat(64),
          package_size_bytes: 1024,
          is_published: true,
        },
      }),
    ).rejects.toMatchObject({ errorCode: "ADMIN_RBAC_FORBIDDEN" });
  });
});
