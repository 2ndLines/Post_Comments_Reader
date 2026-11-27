import { describe, expect, it } from "vitest";
import { registerStoreAuthenticator } from "../src/auth/index.ts";
import { createTestbenchRunnerApp } from "../src/main.ts";
import { createInMemoryTestbenchStore } from "../src/store/memory.ts";

describe("Testbench store ports, in-memory repository, and v1 API registry", () => {
  it("supports retention cleanup using injectable clock and blocks non-waivable gate waivers", async () => {
    let fakeNow = 1_764_100_000_000;
    const store = createInMemoryTestbenchStore({ nowMs: () => fakeNow });

    await store.runs.create({
      run_id: "run_exp_01",
      run_kind: "inspect",
      env_mode: "local",
      region_code: "CN-Region",
      evidence_mode: "MOCK",
      suite_run_id: null,
      fixture_id: null,
      stop_at_step: null,
      git_sha: "abcdef1",
      config_version: "cfg-1",
      status: "completed",
      ephemeral_task_id: "tsk_exp_01",
      started_at_epoch_ms: fakeNow,
      finished_at_epoch_ms: fakeNow + 100,
      duration_ms: 100,
      cost_micros: 0,
      retention_expires_at_epoch_ms: fakeNow + 1_000,
    });
    await store.tb_audit.append({
      audit_id: "aud_keep_01",
      actor_id: "dev_01",
      actor_role: "tb-dev",
      action: "waiver_request",
      region_code: "CN-Region",
      target_id: "wv_1",
      reason: "Keep 365 days",
      detail_redacted: {},
      retention_hours: 8760,
      created_at_epoch_ms: fakeNow,
      retention_expires_at_epoch_ms: fakeNow + 365 * 24 * 3600 * 1000,
    });

    fakeNow += 2_000;
    const cleanup = await store.purgeExpired();
    expect(cleanup.purgedRunsCount).toBe(1);
    expect(cleanup.purgedAuditEntriesCount).toBe(0);
    expect(await store.runs.getById("run_exp_01")).toBeNull();
    expect(await store.tb_audit.list()).toHaveLength(1);

    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      store,
      nowMs: () => fakeNow,
    });

    // Default local role is tb-viewer, which gets 403 on write operations
    const viewerWriteRes = await app.request("/api/v1/waivers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        gate_id: "G8",
        subject_version: "2026.11.27-1",
        region_code: "CN-Region",
        reason: "Viewer should not be able to request waiver",
        impact_assessment: "Low",
        remediation_plan: "None",
        ttl_hours: 24,
        requested_by: "viewer_01",
      }),
    });
    expect(viewerWriteRes.status).toBe(403);

    // Rejects waiver for non-waivable gate G1 with WAIVER_FORBIDDEN_GATE
    const badWaiver = await app.request("/api/v1/waivers", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        gate_id: "G1",
        subject_version: "2026.11.27-1",
        region_code: "CN-Region",
        reason: "Trying to waive non-waivable integrity gate",
        impact_assessment: "High",
        remediation_plan: "None",
        ttl_hours: 24,
        requested_by: "dev_01",
      }),
    });
    expect(badWaiver.status).toBe(400);
    const badWaiverBody = (await badWaiver.json()) as { error_code: string };
    expect(badWaiverBody.error_code).toBe("WAIVER_FORBIDDEN_GATE");

    // Accepts waiver for waivable gate G8 and writes audit
    const okWaiver = await app.request("/api/v1/waivers", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        gate_id: "G8",
        subject_version: "2026.11.27-1",
        region_code: "CN-Region",
        reason: "Upstream cold-start spike",
        impact_assessment: "Latency +120ms",
        remediation_plan: "Retest after switch",
        ttl_hours: 48,
        requested_by: "dev_01",
      }),
    });
    expect(okWaiver.status).toBe(201);
    expect((await store.waivers.list()).length).toBe(1);

    // Gate status fail-closed when no attestation exists
    const gateStatusRes = await app.request("/api/v1/gate-status");
    expect(gateStatusRes.status).toBe(200);
    const gateStatus = (await gateStatusRes.json()) as {
      overall_conclusion: string;
      release_allowed: boolean;
    };
    expect(gateStatus.overall_conclusion).toBe("incomplete");
    expect(gateStatus.release_allowed).toBe(false);
  });

  it("enforces fail-closed 401 in staging without authenticator and serves 200 once verified", async () => {
    const store = createInMemoryTestbenchStore();
    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "Global-Region",
      store,
    });

    for (const routePath of [
      "/api/v1/runs",
      "/api/v1/suites",
      "/api/v1/fixtures",
      "/api/v1/gates/dashboard",
      "/api/v1/attestations",
      "/api/v1/client-results",
    ]) {
      const res = await app.request(routePath);
      expect(res.status, `Expected 200 on GET ${routePath}`).toBe(200);
    }

    const opsRoutes = [
      "/api/v1/failures",
      "/api/v1/waivers",
      "/api/v1/baselines",
      "/api/v1/recordings",
      "/api/v1/reviews",
      "/api/v1/audit",
      "/api/v1/sample-packs",
      "/api/v1/qual",
      "/api/v1/budget/ledger",
      "/api/v1/budget/overrides",
      "/api/v1/cost/breakdown",
      "/api/v1/reconciliation",
      "/api/v1/thresholds",
    ];

    for (const routePath of opsRoutes) {
      const unauthRes = await app.request(routePath, {
        headers: { "x-tb-role": "tb-approver" },
      });
      expect(unauthRes.status, `Expected 401 Fail-Closed on ${routePath}`).toBe(401);
    }

    registerStoreAuthenticator(store, (headers) => {
      if (headers.get("x-tb-verified-user") !== "stg_viewer_01") {
        return null;
      }
      return {
        actorId: "stg_viewer_01",
        role: "tb-viewer",
        authMethod: "staging_authenticator",
      };
    });

    for (const routePath of opsRoutes) {
      const authedRes = await app.request(routePath, {
        headers: { "x-tb-verified-user": "stg_viewer_01" },
      });
      expect(authedRes.status, `Expected 200 with verified identity on ${routePath}`).toBe(200);
    }
  });
});
