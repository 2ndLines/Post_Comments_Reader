import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WAIVABLE_GATE_IDS } from "@pcr/contracts";
import { describe, expect, it } from "vitest";
import {
  TESTBENCH_AUDIT_RETENTION_DAYS,
  createHmacStagingAuthenticator,
  createSignedStagingToken,
  registerStoreAuthenticator,
  scrubAuditRecord,
} from "../src/auth/index.ts";
import { BudgetExceededError, BudgetGuard } from "../src/budget-guard.ts";
import { createTestbenchRunnerApp } from "../src/main.ts";
import { listOverdueTriageReminders } from "../src/ops/failures.ts";
import { verifySamplePackSignature } from "../src/samples/package.ts";
import { createInMemoryTestbenchStore } from "../src/store/memory.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const CONFIG_DIR = path.join(REPO_ROOT, "config");

function generateEd25519PemPair(): {
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
} {
  const pair = crypto.generateKeyPairSync("ed25519");
  return {
    privateKeyPem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

describe("Testbench v1.3 Ops: Auth, Audit, Failures, Waivers, Baselines, Reviews, Thresholds, Budget/Cost, Samples & Qual", () => {
  it("enforces 4-role RBAC in local, 401 fail-closed in staging, HMAC token verification, and 365-day scrubbed audit", async () => {
    let fakeNow = 1_764_200_000_000;
    const store = createInMemoryTestbenchStore({ nowMs: () => fakeNow });
    const stagingApp = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "Global-Region",
      configDir: CONFIG_DIR,
      store,
      nowMs: () => fakeNow,
    });

    // Unauthenticated or spoofed x-tb-role in staging MUST return 401 Fail-Closed
    const unauthRes = await stagingApp.request("/api/v1/waivers", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-approver" },
      body: JSON.stringify({}),
    });
    expect(unauthRes.status).toBe(401);

    // Register HMAC authenticator and test signed token + expiry + role separation
    const authSecret = "staging-passkey-gateway-hmac-secret-01";
    registerStoreAuthenticator(store, createHmacStagingAuthenticator(authSecret));

    const devToken = createSignedStagingToken({
      actorId: "stg_dev_1",
      role: "tb-dev",
      secret: authSecret,
      issuedAtEpochMs: fakeNow,
      expiresAtEpochMs: fakeNow + 60_000,
    });
    const viewerToken = createSignedStagingToken({
      actorId: "stg_viewer_1",
      role: "tb-viewer",
      secret: authSecret,
      issuedAtEpochMs: fakeNow,
      expiresAtEpochMs: fakeNow + 60_000,
    });

    const viewerRead = await stagingApp.request("/api/v1/failures", {
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    expect(viewerRead.status).toBe(200);

    const viewerWrite = await stagingApp.request("/api/v1/waivers", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify({}),
    });
    expect(viewerWrite.status).toBe(403);

    // Expired token rejected with 401
    fakeNow += 120_000;
    const expiredRes = await stagingApp.request("/api/v1/failures", {
      headers: { authorization: `Bearer ${devToken}` },
    });
    expect(expiredRes.status).toBe(401);

    // Secret & sensitive key scrubbing on audit records
    const scrubbed = scrubAuditRecord(
      {
        DEKB64: "secret-dek",
        token_enc: "cipher-1",
        myKeyEnc: "cipher-2",
        clean_text: "plaintext user post must not appear",
        note: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig sk-live-secret123456 email=a@b.com https://example.com/private",
      },
      ["customSecret99"],
    );
    expect(scrubbed.DEKB64).toBe("[REDACTED]");
    expect(scrubbed.token_enc).toBe("[REDACTED]");
    expect(scrubbed.myKeyEnc).toBe("[REDACTED]");
    expect(scrubbed.clean_text).toBe("[REDACTED]");
    expect(String(scrubbed.note)).not.toContain("sk-live-secret");
    expect(String(scrubbed.note)).not.toContain("a@b.com");
    expect(String(scrubbed.note)).not.toContain("https://example.com");
    expect(TESTBENCH_AUDIT_RETENTION_DAYS).toBe(365);
  });

  it("manages failure ingest, sanitized duty alerts, 1-business-day overdue reminders, 3-consecutive vendor_fault hint, and approver-only close for sample_issue/gate_broken", async () => {
    // Friday 2026-11-27T10:00:00Z -> +1 business day should skip weekend to Monday 2026-11-30
    let fakeNow = Date.UTC(2026, 10, 27, 10, 0, 0);
    const store = createInMemoryTestbenchStore({ nowMs: () => fakeNow });
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      configDir: CONFIG_DIR,
      store,
      nowMs: () => fakeNow,
    });

    // PR failure does not create failure records or duty alerts
    const prIngest = await app.request("/api/v1/failures/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        suite_run_id: "suite_pr_1",
        suite_name: "pr",
        region_code: "CN-Region",
        subject_version: "cfg-pr-1",
        gate_results: [
          {
            gate_result_id: "gr_pr_01",
            gate_id: "G8",
            suite_run_id: "suite_pr_1",
            region_code: "CN-Region",
            metric_name: "ttfa_p95_ms",
            metric_value: 2100,
            threshold_value: 1500,
            conclusion: "fail",
            passed: false,
            evidence_mode: "LIVE",
            detail: "ttfa high",
            failed_fixture_ids: ["fix_1"],
            evaluated_at_epoch_ms: fakeNow,
            retention_expires_at_epoch_ms: fakeNow + 86_400_000,
          },
        ],
      }),
    });
    expect(prIngest.status).toBe(201);
    const prData = (await prIngest.json()) as { created_failures: unknown[] };
    expect(prData.created_failures).toHaveLength(0);

    // 3 consecutive nightly failures on G8 triaged as vendor_fault/vendor_outage
    const failureIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      fakeNow += i * 60_000;
      const ingestRes = await app.request("/api/v1/failures/ingest", {
        method: "POST",
        headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
        body: JSON.stringify({
          suite_run_id: `suite_nightly_${i}`,
          suite_name: "nightly",
          region_code: "CN-Region",
          subject_version: `cfg-${i}`,
          gate_results: [
            {
              gate_result_id: `gr_nightly_${i}`,
              gate_id: "G8",
              suite_run_id: `suite_nightly_${i}`,
              region_code: "CN-Region",
              metric_name: "ttfa_p95_ms",
              metric_value: 2500,
              threshold_value: 1500,
              conclusion: "fail",
              passed: false,
              evidence_mode: "LIVE",
              detail: "vendor spike",
              failed_fixture_ids: ["fix_1"],
              evaluated_at_epoch_ms: fakeNow,
              retention_expires_at_epoch_ms: fakeNow + 86_400_000,
            },
          ],
        }),
      });
      expect(ingestRes.status).toBe(201);
      const body = (await ingestRes.json()) as {
        created_failures: Array<{ failure_id: string }>;
        duty_alerts: Array<Record<string, unknown>>;
      };
      expect(body.created_failures).toHaveLength(1);
      expect(Object.keys(body.duty_alerts[0] ?? {})).not.toContain("clean_text");
      expect(body.duty_alerts[0]?.report_link).toBe(`/suites/suite_nightly_${i}#gate-G8`);
      const fid = body.created_failures[0]?.failure_id ?? "";
      failureIds.push(fid);

      const claimRes = await app.request(`/api/v1/failures/${fid}/claim`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
        body: JSON.stringify({ actor_id: "dev_01" }),
      });
      expect(claimRes.status).toBe(200);

      const triageRes = await app.request(`/api/v1/failures/${fid}/triage`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
        body: JSON.stringify({
          actor_id: "dev_01",
          category: "vendor_fault",
          note: "Vendor latency degraded",
        }),
      });
      expect(triageRes.status).toBe(200);
      const triageData = (await triageRes.json()) as {
        failure: { consecutive_vendor_failures: number; suggest_runtime_flag_check: boolean };
        runtime_flag_hint: string | null;
      };
      if (i === 3) {
        expect(triageData.failure.consecutive_vendor_failures).toBe(3);
        expect(triageData.failure.suggest_runtime_flag_check).toBe(true);
        expect(triageData.runtime_flag_hint).toContain("3");
      }
    }

    // Create a sample_issue failure and test overdue + approver close guard
    const releaseIngest = await app.request("/api/v1/failures/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        suite_run_id: "suite_rel_1",
        suite_name: "release",
        region_code: "CN-Region",
        subject_version: "cfg-rel-1",
        gate_results: [
          {
            gate_result_id: "gr_rel_01",
            gate_id: "G2",
            suite_run_id: "suite_rel_1",
            region_code: "CN-Region",
            metric_name: "mismatch_rate",
            metric_value: 0.1,
            threshold_value: 0,
            conclusion: "fail",
            passed: false,
            evidence_mode: "LIVE",
            detail: "fixture expectation error",
            failed_fixture_ids: ["fix_2"],
            evaluated_at_epoch_ms: fakeNow,
            retention_expires_at_epoch_ms: fakeNow + 86_400_000,
          },
        ],
      }),
    });
    const relBody = (await releaseIngest.json()) as {
      created_failures: Array<{ failure_id: string }>;
    };
    const sampleFailureId = relBody.created_failures[0]?.failure_id ?? "";

    // Before business-day due -> no overdue reminders
    expect(
      await listOverdueTriageReminders({ store, nowMs: () => fakeNow, regionCode: "CN-Region" }),
    ).toHaveLength(0);

    // Advance 4 days past weekend -> overdue reminder generated for tb-approver
    fakeNow += 4 * 24 * 3600 * 1000;
    const overdue = await listOverdueTriageReminders({
      store,
      nowMs: () => fakeNow,
      regionCode: "CN-Region",
    });
    expect(overdue).toHaveLength(1);
    expect(overdue[0]?.target_role).toBe("tb-approver");

    await app.request(`/api/v1/failures/${sampleFailureId}/triage`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        actor_id: "dev_01",
        category: "sample_issue",
        note: "Fixture expectation needs update",
      }),
    });

    // tb-dev CANNOT close sample_issue/fixture_issue without tb-approver
    const devClose = await app.request(`/api/v1/failures/${sampleFailureId}/close`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        actor_id: "dev_01",
        fix_commit_sha: "abcdef1234",
        retest_run_id: "rerun_pass_01",
      }),
    });
    expect(devClose.status).toBe(403);

    // tb-approver CAN close
    const approverClose = await app.request(`/api/v1/failures/${sampleFailureId}/close`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-approver" },
      body: JSON.stringify({
        actor_id: "app_01",
        fix_commit_sha: "abcdef1234",
        retest_run_id: "rerun_pass_01",
      }),
    });
    expect(approverClose.status).toBe(200);
  });

  it("enforces strict waiver allowlist (G6/G8/G11/G15 only), approver-only decision, <=7d expiry, and expired_unverified release block", async () => {
    let fakeNow = 1_764_200_000_000;
    const store = createInMemoryTestbenchStore({ nowMs: () => fakeNow });
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "Global-Region",
      configDir: CONFIG_DIR,
      store,
      nowMs: () => fakeNow,
    });

    const forbiddenGates = [
      "G1",
      "G2",
      "G3",
      "G4",
      "G5",
      "G7",
      "G9",
      "G10",
      "G12",
      "G13",
      "G14",
      "G16",
    ];
    for (const gateId of forbiddenGates) {
      const res = await app.request("/api/v1/waivers", {
        method: "POST",
        headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
        body: JSON.stringify({
          gate_id: gateId,
          subject_version: "cfg-1",
          region_code: "Global-Region",
          reason: "Should be blocked",
          impact_assessment: "High",
          remediation_plan: "None",
          ttl_hours: 24,
          requested_by: "dev_01",
        }),
      });
      expect(res.status, `Gate ${gateId} must be rejected`).toBe(400);
      const errBody = (await res.json()) as { error_code: string };
      expect(errBody.error_code).toBe("WAIVER_FORBIDDEN_GATE");
    }

    // Create waiver on waivable gate G6
    expect(WAIVABLE_GATE_IDS).toEqual(["G6", "G8", "G11", "G15"]);
    const createRes = await app.request("/api/v1/waivers", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        gate_id: "G6",
        subject_version: "cfg-waive-1",
        region_code: "Global-Region",
        reason: "Waiting for 3rd human reviewer",
        impact_assessment: "Minor naturalness variance",
        remediation_plan: "Complete tiebreaker within 48h",
        ttl_hours: 48,
        requested_by: "dev_01",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { waiver: { waiver_id: string } };

    // Non-approver CANNOT approve waiver
    const devApprove = await app.request(`/api/v1/waivers/${created.waiver.waiver_id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({ decision: "approve", approver_id: "dev_01", comment: "self approve" }),
    });
    expect(devApprove.status).toBe(403);

    // Approver approves waiver
    const okApprove = await app.request(`/api/v1/waivers/${created.waiver.waiver_id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-approver" },
      body: JSON.stringify({
        decision: "approve",
        approver_id: "approver_01",
        comment: "Approved for 48h",
      }),
    });
    expect(okApprove.status).toBe(200);

    // Advance clock past 48h without retest -> expired_unverified blocks new releases
    fakeNow += 49 * 3600 * 1000;
    const listExpired = await app.request("/api/v1/waivers?subject_version=cfg-waive-1", {
      headers: { "x-tb-role": "tb-viewer" },
    });
    expect(listExpired.status).toBe(200);
    const listBody = (await listExpired.json()) as {
      items: Array<{ effective_status: string; blocks_new_release: boolean }>;
      release_status: { release_blocked: boolean };
    };
    expect(listBody.items[0]?.effective_status).toBe("expired_unverified");
    expect(listBody.items[0]?.blocks_new_release).toBe(true);
    expect(listBody.release_status.release_blocked).toBe(true);

    // Retest passed unblocks release
    const retestRes = await app.request(`/api/v1/waivers/${created.waiver.waiver_id}/retest`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({ retest_run_id: "suite_retest_01", retest_passed: true }),
    });
    expect(retestRes.status).toBe(200);
    const afterRetest = (await (await app.request("/api/v1/waivers")).json()) as {
      release_status: { release_blocked: boolean };
    };
    expect(afterRetest.release_status.release_blocked).toBe(false);
  });

  it("tracks regional baselines, detects Delta_regress (>15% TTFA, >20% cost/min, or any gate metric degradation), and enforces blind review + 3rd reviewer dispatch", async () => {
    const fakeNow = 1_764_200_000_000;
    const store = createInMemoryTestbenchStore({ nowMs: () => fakeNow });
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "Global-Region",
      configDir: CONFIG_DIR,
      store,
      nowMs: () => fakeNow,
    });

    // Baseline switch
    const bslRes = await app.request("/api/v1/baselines", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        git_sha: "abcdef1234",
        config_version: "cfg-base-1",
        ttfa_p95_ms: 1000,
        cost_per_min_micros: 10_000,
      }),
    });
    expect(bslRes.status).toBe(201);

    // Nightly regression check: TTFA +18% (>15%), cost +25% (>20%), G1 CER degraded (0.01 -> 0.02, still passing 0.05)
    const regRes = await app.request("/api/v1/baselines/regression-check", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        suite_run_id: "nightly_01",
        current_ttfa_p95_ms: 1180,
        current_cost_per_min_micros: 12_500,
        gate_metrics: [
          {
            gate_id: "G1",
            metric_name: "asr_cer_p95",
            direction: "lower_is_better",
            baseline_value: 0.01,
            current_value: 0.02,
          },
        ],
      }),
    });
    expect(regRes.status).toBe(200);
    const regBody = (await regRes.json()) as {
      regressed: boolean;
      alerts: Array<{ metric_name: string }>;
    };
    expect(regBody.regressed).toBe(true);
    expect(regBody.alerts.map((a) => a.metric_name)).toEqual([
      "ttfa_p95_ms",
      "cost_per_min_micros",
      "G1:asr_cer_p95",
    ]);

    // Human Blind Review: hides vendor & version, >1 level variance dispatches 3rd reviewer, incomplete until done
    const revCreate = await app.request("/api/v1/reviews", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        kind: "naturalness_g6",
        region_code: "Global-Region",
        fixture_ids: ["pub_01"],
        required_reviewers_count: 2,
        deadline_epoch_ms: fakeNow + 86_400_000,
        created_by: "dev_01",
      }),
    });
    expect(revCreate.status).toBe(201);
    const revCreated = (await revCreate.json()) as {
      task: { task_id: string; items: Array<Record<string, unknown>> };
    };
    expect(revCreated.task.items[0]?.vendor_hidden).toBe(true);
    expect(revCreated.task.items[0]?.version_hidden).toBe(true);

    // Readiness must be incomplete initially
    const initialList = (await (await app.request("/api/v1/reviews")).json()) as {
      readiness: { gate_conclusion: string; ready: boolean };
    };
    expect(initialList.readiness.gate_conclusion).toBe("incomplete");
    expect(initialList.readiness.ready).toBe(false);

    // tb-dev cannot submit review scores
    const devScoreAttempt = await app.request(`/api/v1/reviews/${revCreated.task.task_id}/scores`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        fixture_id: "pub_01",
        reviewer_id: "dev_01",
        blind_slot: "A",
        score: 5,
        rubric_version: "v1",
      }),
    });
    expect(devScoreAttempt.status).toBe(403);

    // Reviewer 1 scores 5, Reviewer 2 scores 2 (variance = 3 > 1 -> auto-dispatches 3rd reviewer)
    const s1 = await app.request(`/api/v1/reviews/${revCreated.task.task_id}/scores`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-reviewer" },
      body: JSON.stringify({
        fixture_id: "pub_01",
        reviewer_id: "rev_1",
        blind_slot: "A",
        score: 5,
        rubric_version: "v1",
      }),
    });
    expect(s1.status).toBe(201);

    const s2 = await app.request(`/api/v1/reviews/${revCreated.task.task_id}/scores`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-reviewer" },
      body: JSON.stringify({
        fixture_id: "pub_01",
        reviewer_id: "rev_2",
        blind_slot: "A",
        score: 2,
        rubric_version: "v1",
      }),
    });
    expect(s2.status).toBe(201);
    const s2Body = (await s2.json()) as {
      tiebreaker_dispatched: boolean;
      task: { status: string; required_reviewers_count: number };
    };
    expect(s2Body.tiebreaker_dispatched).toBe(true);
    expect(s2Body.task.status).toBe("tiebreaker_required");
    expect(s2Body.task.required_reviewers_count).toBe(3);

    // Still incomplete until 3rd reviewer scores
    const midReadiness = (await (await app.request("/api/v1/reviews")).json()) as {
      readiness: { gate_conclusion: string };
    };
    expect(midReadiness.readiness.gate_conclusion).toBe("incomplete");

    // 3rd reviewer scores 5 -> completed
    const s3 = await app.request(`/api/v1/reviews/${revCreated.task.task_id}/scores`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-reviewer" },
      body: JSON.stringify({
        fixture_id: "pub_01",
        reviewer_id: "rev_3",
        blind_slot: "A",
        score: 5,
        rubric_version: "v1",
      }),
    });
    expect(s3.status).toBe(201);
    const s3Body = (await s3.json()) as { task: { status: string } };
    expect(s3Body.task.status).toBe("completed");
  });

  it("handles threshold calibration & approver-only approval, budget temporary override auto-revert, cost reporting with pricing version, reconciliation >20% drift, sample pack pre-checks & Ed25519 signing, and non-gating qual gain", async () => {
    let fakeNow = 1_764_200_000_000;
    const store = createInMemoryTestbenchStore({ nowMs: () => fakeNow });
    const guard = new BudgetGuard({
      runCapMicros: 1_000,
      suiteCapMicros: 5_000,
      dayCapMicros: 10_000,
      nowDateKey: () => "2026-11-27",
      nowMs: () => fakeNow,
    });
    const keys = generateEd25519PemPair();
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      configDir: CONFIG_DIR,
      budgetGuard: guard,
      gateAttestationSigningKeyPem: keys.privateKeyPem,
      store,
      nowMs: () => fakeNow,
    });

    // 1. Threshold calibration & approver-only approval
    const calRes = await app.request("/api/v1/thresholds/calibrate", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        threshold_id: "thr_cer_cn",
        gate_id: "G1",
        metric_name: "asr_cer_p95",
        unit_label: "ratio",
        samples: [0.01, 0.02, 0.03, 0.04, 0.05],
        calibration_report_ref: "https://tb.local/reports/cal-01",
      }),
    });
    expect(calRes.status).toBe(201);
    const calBody = (await calRes.json()) as {
      distribution: { p50: number; p95: number; p99: number };
    };
    expect(calBody.distribution.p50).toBe(0.03);
    expect(calBody.distribution.p95).toBe(0.05);

    const devApproveThr = await app.request("/api/v1/thresholds/thr_cer_cn/approve", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        proposed_value: 0.045,
        calibration_report_ref: "https://tb.local/reports/cal-01",
        approver_id: "dev_01",
      }),
    });
    expect(devApproveThr.status).toBe(403);

    const okApproveThr = await app.request("/api/v1/thresholds/thr_cer_cn/approve", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-approver" },
      body: JSON.stringify({
        proposed_value: 0.045,
        calibration_report_ref: "https://tb.local/reports/cal-01",
        approver_id: "approver_01",
      }),
    });
    expect(okApproveThr.status).toBe(200);

    // 2. Budget override: non-approver rejected, approver succeeds, expires & auto-reverts
    const devBudgetRes = await app.request("/api/v1/budget/overrides", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        region_code: "CN-Region",
        run_max_micros: 4_000,
        suite_max_micros: 12_000,
        day_max_micros: 30_000,
        currency: "CNY",
        ttl_hours: 2,
        reason: "Temporary burst capacity",
        requested_by: "dev_01",
        approved_by: "dev_01",
      }),
    });
    expect(devBudgetRes.status).toBe(403);

    const okBudgetRes = await app.request("/api/v1/budget/overrides", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-approver" },
      body: JSON.stringify({
        region_code: "CN-Region",
        run_max_micros: 4_000,
        suite_max_micros: 12_000,
        day_max_micros: 30_000,
        currency: "CNY",
        ttl_hours: 2,
        reason: "Temporary burst capacity",
        requested_by: "dev_01",
        approved_by: "approver_01",
      }),
    });
    expect(okBudgetRes.status).toBe(201);
    const burst = guard.reserveOrReject(2_500, { runId: "r_burst", suiteId: "s_burst" });
    expect(burst.snapshot.run.capMicros).toBe(4_000);

    // Advance past 2 hours -> guard reverts automatically to 1_000 run cap
    fakeNow += 3 * 3600 * 1000;
    expect(guard.caps.runCapMicros).toBe(1_000);
    expect(() => guard.reserveOrReject(1_500, { runId: "r_after" })).toThrowError(
      BudgetExceededError,
    );

    // 3. Cost breakdown & reconciliation (>20% drift alert)
    await store.budget_ledger.append({
      ledger_id: "led_01",
      region_code: "CN-Region",
      suite_run_id: null,
      run_id: "run_cost_01",
      vendor_id: "deepseek",
      model_category: "text_gen",
      cost_micros: 100_000,
      debit_mc: 500,
      currency: "CNY",
      recorded_at_epoch_ms: fakeNow,
    });
    const costRes = await app.request("/api/v1/cost/breakdown", {
      headers: { "x-tb-role": "tb-viewer" },
    });
    expect(costRes.status).toBe(200);
    const costBody = (await costRes.json()) as {
      pricing_config_version: string;
      total_cost_micros: number;
      cost_to_debit_ratio: number;
      by_vendor: Record<string, { cost_micros: number }>;
    };
    expect(costBody.pricing_config_version).toContain("v1-cr");
    expect(costBody.total_cost_micros).toBe(100_000);
    expect(costBody.cost_to_debit_ratio).toBe(200);
    expect(costBody.by_vendor.deepseek?.cost_micros).toBe(100_000);

    const reconRes = await app.request("/api/v1/reconciliation", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        region_code: "CN-Region",
        period_month: "2026-11",
        actual_vendor_bill_micros: 140_000,
        prod_ttfa_p95_ms: 1500,
        testbench_ttfa_p95_ms: 1000,
        actor_id: "dev_01",
      }),
    });
    expect(reconRes.status).toBe(201);
    const reconBody = (await reconRes.json()) as {
      reconciliation: { drift_alert_triggered: boolean; recompute_suggested: boolean };
    };
    expect(reconBody.reconciliation.drift_alert_triggered).toBe(true);
    expect(reconBody.reconciliation.recompute_suggested).toBe(true);

    // 4. Sample packs: fail when G10/G11 fails, succeed & verify Ed25519 signature when passing
    const failSampleRes = await app.request("/api/v1/sample-packs", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        fixture_id: "smp_outdoor_01",
        region_code: "CN-Region",
        target_lang: "zh-CN",
        git_sha: "abcdef1234",
        config_version: "cfg-1",
        actor_id: "dev_01",
        g10_explicit_marked: false,
        integrated_lufs: -12.0,
      }),
    });
    expect(failSampleRes.status).toBe(400);

    const passSampleRes = await app.request("/api/v1/sample-packs", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        fixture_id: "smp_outdoor_01",
        region_code: "CN-Region",
        target_lang: "zh-CN",
        git_sha: "abcdef1234",
        config_version: "cfg-1",
        actor_id: "dev_01",
        source_declaration: "owned",
        g10_explicit_marked: true,
        g10_implicit_marked: true,
        integrated_lufs: -16.1,
        true_peak_dbtp: -1.4,
      }),
    });
    expect(passSampleRes.status).toBe(201);
    const sampleBody = (await passSampleRes.json()) as {
      sample_pack: { pack_id: string; status: string; signature_jws: string };
    };
    expect(sampleBody.sample_pack.status).toBe("ready");
    const verifiedClaims = verifySamplePackSignature(
      sampleBody.sample_pack.signature_jws,
      keys.publicKeyPem,
    );
    expect(verifiedClaims.pack_id).toBe(sampleBody.sample_pack.pack_id);

    // Tampered signature and unlicensed source rejected
    const tamperedSig = `${sampleBody.sample_pack.signature_jws.slice(0, -4)}AAAA`;
    expect(() => verifySamplePackSignature(tamperedSig, keys.publicKeyPem)).toThrow();

    const unlicensedSampleRes = await app.request("/api/v1/sample-packs", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        fixture_id: "repro_user_01",
        region_code: "CN-Region",
        target_lang: "zh-CN",
        git_sha: "abcdef1234",
        config_version: "cfg-1",
        actor_id: "dev_01",
        source_declaration: "user_repro",
      }),
    });
    expect(unlicensedSampleRes.status).toBe(400);

    const downloadRes = await app.request(
      `/api/v1/sample-packs/${sampleBody.sample_pack.pack_id}/download`,
      { headers: { "x-tb-role": "tb-viewer" } },
    );
    expect(downloadRes.status).toBe(200);

    // Budget override > 7 days (169h) rejected
    const tooLongBudgetRes = await app.request("/api/v1/budget/overrides", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-approver" },
      body: JSON.stringify({
        region_code: "CN-Region",
        run_max_micros: 4_000,
        suite_max_micros: 12_000,
        day_max_micros: 30_000,
        currency: "CNY",
        ttl_hours: 169,
        reason: "Over 7 day limit",
        requested_by: "dev_01",
        approved_by: "approver_01",
      }),
    });
    expect(tooLongBudgetRes.status).toBe(400);

    // 5. Qual efficiency proxy (non-gating)
    const qualRes = await app.request("/api/v1/qual", {
      method: "POST",
      headers: { "content-type": "application/json", "x-tb-role": "tb-dev" },
      body: JSON.stringify({
        fixture_id: "pub_01",
        key_points_total: 6,
        key_points_covered: 6,
        program_duration_sec: 40,
        baseline_linear_duration_sec: 120,
      }),
    });
    expect(qualRes.status).toBe(201);
    const qualBody = (await qualRes.json()) as {
      record: { info_gain_ratio: number; non_gating: boolean };
      meets_reference_target: boolean;
    };
    expect(qualBody.record.info_gain_ratio).toBe(3);
    expect(qualBody.record.non_gating).toBe(true);
    expect(qualBody.meets_reference_target).toBe(true);

    // Audit records exist for all write operations
    const auditRes = await app.request("/api/v1/audit", {
      headers: { "x-tb-role": "tb-viewer" },
    });
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { items: Array<{ action: string }> };
    const actions = new Set(auditBody.items.map((a) => a.action));
    expect(actions.has("threshold_approve")).toBe(true);
    expect(actions.has("budget_override")).toBe(true);
    expect(actions.has("reconciliation_import")).toBe(true);
    expect(actions.has("sample_pack_sign")).toBe(true);
  });
});
