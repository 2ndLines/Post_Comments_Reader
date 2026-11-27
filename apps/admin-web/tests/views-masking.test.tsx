import type { AdminRole } from "@pcr/contracts";
import { FINANCIAL_MASK_TEXT } from "@pcr/ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { App, evaluateRoleSwitchGuard } from "../src/App.tsx";
import { AdminApiClientError, createAdminApiClient } from "../src/lib/admin-api-client.ts";
import {
  SAMPLE_ACCOUNTS,
  SAMPLE_ALERTS,
  SAMPLE_AUDIT_LOGS,
  SAMPLE_CACHE_DENYLIST,
  SAMPLE_COMPLIANCE_COMPLAINTS,
  SAMPLE_COMPLIANCE_INTERCEPTIONS,
  SAMPLE_COMPUTE_COST_BY_REGION,
  SAMPLE_CONFIG_RELEASE_BY_REGION,
  SAMPLE_INCIDENTS,
  SAMPLE_QUOTA_LEDGER,
  SAMPLE_RECOMMENDED_FEED,
  SAMPLE_RUNTIME_FLAGS,
} from "../src/lib/sample-admin-state.ts";
import { AccountsView, validateSupportLookupInput } from "../src/views/accounts/AccountsView.tsx";
import { AlertsView } from "../src/views/alerts/AlertsView.tsx";
import { AuditLogsView } from "../src/views/audit/AuditLogsView.tsx";
import { CacheDenylistView } from "../src/views/cache-denylist/CacheDenylistView.tsx";
import { ComplianceView } from "../src/views/compliance/ComplianceView.tsx";
import {
  ConfigReleasesView,
  validateConfigCanaryInput,
} from "../src/views/config-releases/ConfigReleasesView.tsx";
import { DashboardView } from "../src/views/dashboard/DashboardView.tsx";
import { RuntimeFlagsView, validateRuntimeFlagTtl } from "../src/views/flags/RuntimeFlagsView.tsx";
import { IncidentsView } from "../src/views/incidents/IncidentsView.tsx";
import { QuotaView, validateQuotaCompensationInput } from "../src/views/quota/QuotaView.tsx";
import { RecommendedFeedView } from "../src/views/recommended-feed/RecommendedFeedView.tsx";

const FORBIDDEN_VANITY_AND_FLOOR_TERMS: readonly string[] = [
  "\u70b9\u8d5e\u6570",
  "\u6536\u85cf\u6570",
  "\u6d4f\u89c8\u91cf",
  "\u4e00\u697c",
  "\u4e8c\u697c",
  "\u5c42\u4e3b",
  "\u70ed\u5ea6",
  "\u6392\u540d",
  "\u70ed\u699c",
  "\u63a8\u8350\u5e7f\u573a",
  "\u53d1\u73b0\u70ed\u699c",
];

const NOW_MS = 1_760_000_000_000;

describe("Admin Web financial masking across RBAC roles", () => {
  const nonOwnerRoles: readonly AdminRole[] = ["viewer", "ops", "compliance"];

  it("hides all currency amounts in DashboardView and QuotaView for viewer, ops, and compliance", () => {
    const costReport = SAMPLE_COMPUTE_COST_BY_REGION["CN-Region"];
    for (const role of nonOwnerRoles) {
      const dashHtml = renderToStaticMarkup(
        createElement(DashboardView, {
          activeRole: role,
          regionCode: "CN-Region",
          costReport,
        }),
      );
      expect(dashHtml).toContain(FINANCIAL_MASK_TEXT);
      expect(dashHtml).not.toContain("¥");
      expect(dashHtml).not.toContain("2.485");

      const quotaHtml = renderToStaticMarkup(
        createElement(QuotaView, {
          activeRole: role,
          regionCode: "CN-Region",
          entries: SAMPLE_QUOTA_LEDGER,
          compMaxMc: 50_000,
          reauthValidUntilEpochMs: NOW_MS + 120_000,
          nowMs: NOW_MS,
          onSubmitCompensation: () => undefined,
        }),
      );
      expect(quotaHtml).toContain(FINANCIAL_MASK_TEXT);
      expect(quotaHtml).not.toContain("¥0.12");
      expect(quotaHtml).toContain('data-owner-comp-locked="true"');
    }
  });

  it("displays exact lossless currency amounts and batch compensation controls for owner", () => {
    const costReport = SAMPLE_COMPUTE_COST_BY_REGION["CN-Region"];
    const dashHtml = renderToStaticMarkup(
      createElement(DashboardView, {
        activeRole: "owner",
        regionCode: "CN-Region",
        costReport,
      }),
    );
    expect(dashHtml).toContain("¥2.485");
    expect(dashHtml).not.toContain(FINANCIAL_MASK_TEXT);

    const quotaHtml = renderToStaticMarkup(
      createElement(QuotaView, {
        activeRole: "owner",
        regionCode: "CN-Region",
        entries: SAMPLE_QUOTA_LEDGER,
        compMaxMc: 50_000,
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onSubmitCompensation: () => undefined,
      }),
    );
    expect(quotaHtml).toContain("¥0.12");
    expect(quotaHtml).toContain('data-owner-comp-locked="false"');
    expect(quotaHtml).toContain('data-maker-checker="required"');
  });
});

describe("Admin Web strict ComplianceView role & region separation", () => {
  it("blocks owner, ops, and viewer in CN-Region with ROLE_SEPARATION_VIOLATION", () => {
    const blockedRoles: readonly AdminRole[] = ["owner", "ops", "viewer"];
    for (const role of blockedRoles) {
      const html = renderToStaticMarkup(
        createElement(ComplianceView, {
          activeRole: role,
          regionCode: "CN-Region",
          interceptions: SAMPLE_COMPLIANCE_INTERCEPTIONS,
          complaints: SAMPLE_COMPLIANCE_COMPLAINTS,
        }),
      );
      expect(html).toContain("ROLE_SEPARATION_VIOLATION");
      expect(html).toContain('data-compliance-lock="ROLE_SEPARATION_VIOLATION"');
      expect(html).not.toContain(SAMPLE_COMPLIANCE_INTERCEPTIONS[0]?.record_id ?? "NEVER");
    }
  });

  it("blocks compliance role in Global-Region with ADMIN_REGION_MISMATCH", () => {
    const html = renderToStaticMarkup(
      createElement(ComplianceView, {
        activeRole: "compliance",
        regionCode: "Global-Region",
        interceptions: SAMPLE_COMPLIANCE_INTERCEPTIONS,
        complaints: SAMPLE_COMPLIANCE_COMPLAINTS,
      }),
    );
    expect(html).toContain('data-compliance-lock="ADMIN_REGION_MISMATCH"');
    expect(html).not.toContain(SAMPLE_COMPLIANCE_INTERCEPTIONS[0]?.record_id ?? "NEVER");
  });

  it("unlocks interception and complaint tables strictly for compliance role in CN-Region", () => {
    const html = renderToStaticMarkup(
      createElement(ComplianceView, {
        activeRole: "compliance",
        regionCode: "CN-Region",
        interceptions: SAMPLE_COMPLIANCE_INTERCEPTIONS,
        complaints: SAMPLE_COMPLIANCE_COMPLAINTS,
      }),
    );
    expect(html).toContain('data-compliance-unlocked="true"');
    expect(html).not.toContain("ROLE_SEPARATION_VIOLATION");
    expect(html).toContain(SAMPLE_COMPLIANCE_INTERCEPTIONS[0]?.record_id ?? "");
    expect(html).toContain(SAMPLE_COMPLIANCE_COMPLAINTS[0]?.record_id ?? "");
  });
});

describe("Admin Web RecommendedFeedView public curation & zero-vanity redline", () => {
  it("renders public curation and audio warmup controls with zero forbidden vanity or floor terms", () => {
    const html = renderToStaticMarkup(
      createElement(RecommendedFeedView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        items: SAMPLE_RECOMMENDED_FEED,
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onCurate: () => undefined,
      }),
    );
    expect(html).toContain("PUBLIC");
    expect(html).toContain("音频预热");
    for (const term of FORBIDDEN_VANITY_AND_FLOOR_TERMS) {
      expect(html).not.toContain(term);
    }
  });
});

describe("Admin Web AuditLogsView immutability & redaction", () => {
  it("renders HMAC subject_ref, redacts sensitive fields via JsonViewer, and exposes zero edit/delete actions", () => {
    const html = renderToStaticMarkup(
      createElement(AuditLogsView, {
        logs: [
          ...SAMPLE_AUDIT_LOGS,
          {
            audit_id: "aud_test_leak_check",
            admin_id: "adm_ops_01",
            active_role: "ops",
            action: "admin.config.canary_publish",
            target_type: "config_release",
            subject_ref: "sub_9f8e7d6c5b4a3210",
            reason: "verify sensitive field scrubbing",
            before_summary: {
              api_key: "sk-must-not-render-audit",
              email_enc: "enc-email-must-not-render",
              canary_percent: 5,
            },
            after_summary: {
              canary_percent: 25,
              session_key_enc: "enc-session-must-not-render",
            },
            trace_id: "trc_audit_redaction_check",
            created_at_epoch_ms: NOW_MS,
          },
        ],
      }),
    );
    expect(html).toContain("sub_");
    expect(html).toContain("[REDACTED]");
    expect(html).not.toContain("sk-must-not-render-audit");
    expect(html).not.toContain("enc-email-must-not-render");
    expect(html).not.toContain("enc-session-must-not-render");
    expect(html).not.toMatch(/<button[^>]*>(?:[^<]*(?:删除|编辑|Delete|Edit)[^<]*)<\/button>/i);
  });
});

describe("Admin Web converged App shell & remaining domain views", () => {
  it("renders non-hideable RegionBadge, RoleSwitcher, minmax(0,1fr) layout, and zero forbidden terms across all views", () => {
    const appHtml = renderToStaticMarkup(createElement(App));
    expect(appHtml).toContain('data-slot="region-badge"');
    expect(appHtml).toContain('data-non-hideable="true"');
    expect(appHtml).toContain('data-slot="role-switcher"');
    expect(appHtml).toContain("minmax(0,1fr)");
    expect(appHtml).toContain("min-w-0");

    const accountsHtml = renderToStaticMarkup(
      createElement(AccountsView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        accounts: SAMPLE_ACCOUNTS,
        onLookup: () => undefined,
      }),
    );
    expect(accountsHtml).not.toContain("email_enc");
    expect(accountsHtml).not.toContain("session_key_enc");

    const releasesHtml = renderToStaticMarkup(
      createElement(ConfigReleasesView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        release: SAMPLE_CONFIG_RELEASE_BY_REGION["CN-Region"],
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onPublishCanary: () => undefined,
        onRollback: () => undefined,
      }),
    );
    expect(releasesHtml).toContain("Ed25519");
    expect(releasesHtml).toContain('data-diff-line="add"');

    const flagsHtml = renderToStaticMarkup(
      createElement(RuntimeFlagsView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        flags: SAMPLE_RUNTIME_FLAGS,
        flagMaxHours: 24,
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onUpdateFlag: () => undefined,
      }),
    );
    expect(flagsHtml).toContain("disable_hedged_tts");

    const alertsHtml = renderToStaticMarkup(
      createElement(AlertsView, { regionCode: "CN-Region", alerts: SAMPLE_ALERTS }),
    );
    const incidentsHtml = renderToStaticMarkup(
      createElement(IncidentsView, { regionCode: "CN-Region", incidents: SAMPLE_INCIDENTS }),
    );
    const denylistHtml = renderToStaticMarkup(
      createElement(CacheDenylistView, {
        activeRole: "ops",
        regionCode: "CN-Region",
        entries: SAMPLE_CACHE_DENYLIST,
        reauthValidUntilEpochMs: NOW_MS + 120_000,
        nowMs: NOW_MS,
        onAddDenylist: () => undefined,
      }),
    );

    const combined = [
      appHtml,
      accountsHtml,
      releasesHtml,
      flagsHtml,
      alertsHtml,
      incidentsHtml,
      denylistHtml,
    ].join("\n");
    for (const term of FORBIDDEN_VANITY_AND_FLOOR_TERMS) {
      expect(combined).not.toContain(term);
    }
  });
});

describe("Admin Web role elevation Passkey reauth guard & write-view validators", () => {
  const assignedRoles: readonly AdminRole[] = ["viewer", "ops", "compliance", "owner"];

  it("blocks un-reauthed or expired role elevation and allows valid reauth or demotion to viewer", () => {
    const blockedNoReauth = evaluateRoleSwitchGuard({
      currentRole: "viewer",
      targetRole: "owner",
      assignedRoles,
      reauthValidUntilEpochMs: null,
      nowMs: NOW_MS,
    });
    expect(blockedNoReauth.allowed).toBe(false);
    if (!blockedNoReauth.allowed) {
      expect(blockedNoReauth.errorCode).toBe("ADMIN_REAUTH_REQUIRED");
      expect(blockedNoReauth.message).toContain("ADMIN_REAUTH_REQUIRED");
    }

    const blockedExpired = evaluateRoleSwitchGuard({
      currentRole: "viewer",
      targetRole: "ops",
      assignedRoles,
      reauthValidUntilEpochMs: NOW_MS,
      nowMs: NOW_MS,
    });
    expect(blockedExpired.allowed).toBe(false);

    const blockedInfinity = evaluateRoleSwitchGuard({
      currentRole: "viewer",
      targetRole: "compliance",
      assignedRoles,
      reauthValidUntilEpochMs: Number.POSITIVE_INFINITY,
      nowMs: NOW_MS,
    });
    expect(blockedInfinity.allowed).toBe(false);

    const blockedUnassigned = evaluateRoleSwitchGuard({
      currentRole: "viewer",
      targetRole: "owner",
      assignedRoles: ["viewer", "ops"],
      reauthValidUntilEpochMs: NOW_MS + 60_000,
      nowMs: NOW_MS,
    });
    expect(blockedUnassigned.allowed).toBe(false);
    if (!blockedUnassigned.allowed) {
      expect(blockedUnassigned.errorCode).toBe("ADMIN_RBAC_FORBIDDEN");
    }

    const allowedElevation = evaluateRoleSwitchGuard({
      currentRole: "viewer",
      targetRole: "owner",
      assignedRoles,
      reauthValidUntilEpochMs: NOW_MS + 60_000,
      nowMs: NOW_MS,
    });
    expect(allowedElevation.allowed).toBe(true);

    const allowedDemotion = evaluateRoleSwitchGuard({
      currentRole: "owner",
      targetRole: "viewer",
      assignedRoles,
      reauthValidUntilEpochMs: null,
      nowMs: NOW_MS,
    });
    expect(allowedDemotion.allowed).toBe(true);
  });

  it("validates Quota, RuntimeFlags, Accounts, and ConfigReleases write inputs strictly", () => {
    expect(
      validateQuotaCompensationInput({
        incidentId: "INC-2026-0412",
        perAccountMc: Number.NaN,
        targetAccountCount: 1,
        compMaxMc: 50_000,
      }).valid,
    ).toBe(false);
    expect(
      validateQuotaCompensationInput({
        incidentId: "INC-2026-0412",
        perAccountMc: 50_001,
        targetAccountCount: 1,
        compMaxMc: 50_000,
      }).valid,
    ).toBe(false);
    expect(
      validateQuotaCompensationInput({
        incidentId: "INC-2026-0412",
        perAccountMc: 10_000,
        targetAccountCount: 1001,
        compMaxMc: 50_000,
      }).valid,
    ).toBe(false);
    expect(
      validateQuotaCompensationInput({
        incidentId: "INC",
        perAccountMc: 10_000,
        targetAccountCount: 1,
        compMaxMc: 50_000,
      }).valid,
    ).toBe(false);
    expect(
      validateQuotaCompensationInput({
        incidentId: "INC-2026-0412",
        perAccountMc: 10_000,
        targetAccountCount: 5,
        compMaxMc: 50_000,
      }).valid,
    ).toBe(true);

    expect(validateRuntimeFlagTtl(Number.NaN, 24).valid).toBe(false);
    expect(validateRuntimeFlagTtl(0, 24).valid).toBe(false);
    expect(validateRuntimeFlagTtl(25, 24).valid).toBe(false);
    expect(validateRuntimeFlagTtl(2.5, 24).valid).toBe(false);
    expect(validateRuntimeFlagTtl(4, 24).valid).toBe(true);

    const lookupBlockedRole = validateSupportLookupInput({
      canLookup: false,
      regionCode: "CN-Region",
      ticketRefId: "TKT-2026-0001",
      supportCode: "SUP-CN-904218",
      maskedAccountId: "",
    });
    expect(lookupBlockedRole.valid).toBe(false);

    for (const wildcardVal of ["SUP-CN-*", "SUP%1234", "SUP?1234"]) {
      const res = validateSupportLookupInput({
        canLookup: true,
        regionCode: "CN-Region",
        ticketRefId: "TKT-2026-0001",
        supportCode: wildcardVal,
        maskedAccountId: "",
      });
      expect(res.valid).toBe(false);
      if (!res.valid) {
        expect(res.message).toContain("EXACT_CREDENTIAL_REQUIRED");
      }
    }

    const validLookup = validateSupportLookupInput({
      canLookup: true,
      regionCode: "CN-Region",
      ticketRefId: "TKT-2026-0001",
      supportCode: "SUP-CN-904218",
      maskedAccountId: "",
    });
    expect(validLookup.valid).toBe(true);

    expect(
      validateConfigCanaryInput({
        canaryPercent: 10,
        minObservationSec: 59,
        ed25519Verified: true,
        gateAttestationVerified: true,
      }).valid,
    ).toBe(false);
    expect(
      validateConfigCanaryInput({
        canaryPercent: 10,
        minObservationSec: Number.NaN,
        ed25519Verified: true,
        gateAttestationVerified: true,
      }).valid,
    ).toBe(false);
    expect(
      validateConfigCanaryInput({
        canaryPercent: 10,
        minObservationSec: 600,
        ed25519Verified: false,
        gateAttestationVerified: true,
      }).valid,
    ).toBe(false);
    expect(
      validateConfigCanaryInput({
        canaryPercent: 25,
        minObservationSec: 600,
        ed25519Verified: true,
        gateAttestationVerified: true,
      }).valid,
    ).toBe(true);
  });

  it("ensures sample cache_hit ledger entry has zero vendor_cost_micros and speech debit delta_mc", () => {
    const cacheHitEntry = SAMPLE_QUOTA_LEDGER.find((entry) => entry.ledger_id === "ldg_003");
    expect(cacheHitEntry).toBeDefined();
    expect(cacheHitEntry?.stage).toBe("cache_hit");
    expect(cacheHitEntry?.vendor_cost_micros).toBe(0);
    expect(cacheHitEntry?.delta_mc).toBe(-1_200);
  });
});

describe("Admin Web typed API client (createAdminApiClient)", () => {
  it("sends regional/auth headers, validates windowHours, enforces Zod schemas, and parses ApiError", async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const client = createAdminApiClient({
      adminApiBaseUrl: "https://admin.example.test/",
      regionCode: "CN-Region",
      sessionToken: "sess_tok_test_123",
      fetchImpl: mockFetch,
    });

    for (const badWindow of [0, -1, 721, 1.5, Number.NaN]) {
      await expect(async () => client.getComputeCostReport(badWindow)).rejects.toThrow(RangeError);
    }
    expect(mockFetch).not.toHaveBeenCalled();

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify(SAMPLE_COMPUTE_COST_BY_REGION["CN-Region"]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const report = await client.getComputeCostReport(24);
    expect(report.region_code).toBe("CN-Region");
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const firstCall = mockFetch.mock.calls[0];
    expect(firstCall?.[0]).toBe(
      "https://admin.example.test/v3/admin/metrics/compute-cost?window_hours=24",
    );
    const headers = firstCall?.[1]?.headers as Record<string, string> | undefined;
    expect(headers?.["X-Admin-Region"]).toBe("CN-Region");
    expect(headers?.Authorization).toBe("Bearer sess_tok_test_123");

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ invalid_field: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await expect(client.getComputeCostReport(24)).rejects.toThrow();

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error_code: "ADMIN_REAUTH_REQUIRED",
          message: "Passkey reauth required",
          trace_id: "trc_err_001",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );
    await expect(client.getComputeCostReport(24)).rejects.toMatchObject({
      name: "AdminApiClientError",
      statusCode: 403,
      errorCode: "ADMIN_REAUTH_REQUIRED",
      traceId: "trc_err_001",
    });

    mockFetch.mockResolvedValueOnce(new Response("Gateway Down", { status: 502 }));
    await expect(client.getComputeCostReport(24)).rejects.toBeInstanceOf(AdminApiClientError);
  });
});
