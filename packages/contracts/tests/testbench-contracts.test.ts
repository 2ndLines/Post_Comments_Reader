import { describe, expect, it } from "vitest";
import {
  BudgetOverrideRequestSchema,
  ClientResultsImportRequestSchema,
  CostBreakdownReportSchema,
  FailureRecordSchema,
  GateAttestationV1PayloadSchema,
  QualEfficiencyRecordSchema,
  ReconciliationReportSchema,
  ReviewTaskCreateRequestSchema,
  SamplePackRecordSchema,
  TestbenchAuditEntrySchema,
  TestbenchCompareRequestSchema,
  TestbenchGateIdSchema,
  TestbenchRoleSchema,
  TestbenchRunArtifactRecordSchema,
  TestbenchRunRecordSchema,
  WAIVABLE_GATE_IDS,
  WaiverCreateRequestSchema,
} from "../src/index.ts";

const SHA256_A = "a".repeat(64);

describe("@pcr/contracts v1.3 Testbench schemas", () => {
  it("validates all 4 Testbench roles, G1-G16 gates, and waivable gate restriction", () => {
    for (const role of ["tb-viewer", "tb-dev", "tb-reviewer", "tb-approver"]) {
      expect(TestbenchRoleSchema.safeParse(role).success).toBe(true);
    }
    expect(TestbenchRoleSchema.safeParse("owner").success).toBe(false);

    for (let i = 1; i <= 16; i += 1) {
      expect(TestbenchGateIdSchema.safeParse(`G${i}`).success).toBe(true);
    }
    expect(TestbenchGateIdSchema.safeParse("G17").success).toBe(false);
    expect(WAIVABLE_GATE_IDS).toEqual(["G6", "G8", "G11", "G15"]);

    expect(
      WaiverCreateRequestSchema.safeParse({
        gate_id: "G8",
        subject_version: "2026.11.27-rc1",
        region_code: "Global-Region",
        reason: "Upstream TTS cold start spike during provider failover maintenance",
        impact_assessment: "P95 latency elevated by 180ms temporarily",
        remediation_plan: "Switch primary TTS route and retest within 48h",
        ttl_hours: 72,
        requested_by: "dev_01",
      }).success,
    ).toBe(true);

    // Non-waivable gate (G1, G3, G5, G13, etc.) must fail schema validation
    for (const nonWaivable of ["G1", "G3", "G5", "G10", "G13", "G14"]) {
      expect(
        WaiverCreateRequestSchema.safeParse({
          gate_id: nonWaivable,
          subject_version: "2026.11.27-rc1",
          region_code: "CN-Region",
          reason: "Attempting unauthorized waiver",
          impact_assessment: "High risk",
          remediation_plan: "None",
          ttl_hours: 24,
          requested_by: "dev_01",
        }).success,
      ).toBe(false);
    }
  });

  it("validates runs, artifacts, compare (no free-text prompts), attestations v1, and client results", () => {
    expect(
      TestbenchRunRecordSchema.safeParse({
        run_id: "run_01",
        run_kind: "inspect",
        env_mode: "local",
        region_code: "CN-Region",
        evidence_mode: "MOCK",
        suite_run_id: null,
        fixture_id: "fix_pub_01",
        stop_at_step: "moderation",
        git_sha: "abcdef1234567",
        config_version: "2026.11.27-1",
        status: "stopped_at_step",
        ephemeral_task_id: "tsk_01",
        started_at_epoch_ms: 1_764_100_000_000,
        finished_at_epoch_ms: 1_764_100_000_250,
        duration_ms: 250,
        cost_micros: 0,
        retention_expires_at_epoch_ms: 1_766_692_000_000,
      }).success,
    ).toBe(true);

    expect(
      TestbenchRunArtifactRecordSchema.safeParse({
        artifact_id: "art_01",
        run_id: "run_01",
        artifact_key: "seg_01.m4a",
        kind: "audio",
        object_key: "testbench-artifacts/run_01/seg_01.m4a",
        size_bytes: 32_768,
        sha256: SHA256_A,
        signed_url_ttl_sec: 300,
        meta: { lufs: -16 },
        created_at_epoch_ms: 1_764_100_000_000,
        expires_at_epoch_ms: 1_766_692_000_000,
      }).success,
    ).toBe(true);

    // Rejects unknown free-text prompt fields on compare schema
    expect(
      TestbenchCompareRequestSchema.safeParse({
        kind: "run",
        baseline_id: "run_a",
        candidate_id: "run_b",
        export_format: "markdown",
      }).success,
    ).toBe(true);
    expect(
      TestbenchCompareRequestSchema.safeParse({
        kind: "run",
        baseline_id: "run_a",
        candidate_id: "run_b",
        system_prompt: "forbidden free text",
      }).success,
    ).toBe(false);

    expect(
      GateAttestationV1PayloadSchema.safeParse({
        v: 1,
        subject: { kind: "config", version: "2026.11.27-1", commit: "abcdef1234567" },
        region_code: "CN-Region",
        suite_name: "release",
        evidence_mode: "LIVE",
        result: "pass",
        gates: { G1: "pass", G6: "waived", G8: "pass" },
        waivers: [{ waiver_id: "w_01", gate_id: "G6", expires_at_epoch_ms: 1_764_704_800_000 }],
        report_sha256: SHA256_A,
        must_fail_caught_count: 4,
        must_fail_total_count: 4,
        issued_at_epoch_ms: 1_764_100_000_000,
        expires_at_epoch_ms: 1_764_186_400_000,
      }).success,
    ).toBe(true);

    expect(
      ClientResultsImportRequestSchema.safeParse({
        source: "xcode_cloud",
        region_code: "Global-Region",
        app_build_number: "20261127.1",
        client_bundle_version: "1.3.0",
        git_sha: "abcdef1234567",
        executed_at_epoch_ms: 1_764_100_000_000,
        gate_results: [
          {
            gate_id: "G9",
            test_case_name: "[G9] Reddit snapshot parity",
            passed: true,
            metric_value: 1,
            threshold_value: 1,
            duration_ms: 420,
            detail: "All site snapshots matched",
          },
        ],
      }).success,
    ).toBe(true);
  });

  it("validates failures, reviews, reconciliation, budget overrides, cost breakdown, sample packs, qual, and audit", () => {
    expect(
      FailureRecordSchema.safeParse({
        failure_id: "fail_01",
        gate_id: "G8",
        suite_run_id: "suite_01",
        suite_name: "nightly",
        region_code: "Global-Region",
        status: "triaged",
        assignee_actor_id: "dev_01",
        category: "vendor_outage",
        fix_commit_sha: null,
        retest_run_id: null,
        consecutive_vendor_failures: 3,
        suggest_runtime_flag_check: true,
        created_at_epoch_ms: 1_764_100_000_000,
        triage_due_epoch_ms: 1_764_186_400_000,
        triaged_at_epoch_ms: 1_764_103_600_000,
        closed_at_epoch_ms: null,
      }).success,
    ).toBe(true);

    expect(
      ReviewTaskCreateRequestSchema.safeParse({
        kind: "naturalness_g6",
        region_code: "CN-Region",
        fixture_ids: ["fix_01", "fix_02"],
        required_reviewers_count: 2,
        deadline_epoch_ms: 1_764_200_000_000,
        created_by: "dev_01",
      }).success,
    ).toBe(true);

    expect(
      ReconciliationReportSchema.safeParse({
        recon_id: "rec_01",
        region_code: "Global-Region",
        period_month: "2026-11",
        modeled_cost_micros: 1_000_000,
        actual_vendor_bill_micros: 1_250_000,
        cost_delta_ratio: 0.25,
        testbench_ttfa_p95_ms: 1_200,
        prod_ttfa_p95_ms: 1_300,
        latency_delta_ratio: 0.083,
        drift_alert_triggered: true,
        recompute_suggested: true,
        created_at_epoch_ms: 1_764_100_000_000,
      }).success,
    ).toBe(true);

    expect(
      BudgetOverrideRequestSchema.safeParse({
        region_code: "CN-Region",
        run_max_micros: 2_000_000,
        suite_max_micros: 80_000_000,
        day_max_micros: 150_000_000,
        currency: "USD",
        ttl_hours: 72,
        reason: "Temporary release surge validation",
        requested_by: "dev_01",
        approved_by: "approver_01",
      }).success,
    ).toBe(true);

    expect(
      CostBreakdownReportSchema.safeParse({
        region_code: "CN-Region",
        pricing_config_version: "price-2026-11",
        currency: "USD",
        total_cost_micros: 500_000,
        cost_per_audio_min_micros: 25_000,
        cost_per_post_micros: 50_000,
        avg_debit_mc_per_post: 100,
        cost_to_debit_ratio: 0.5,
        buckets: [
          {
            model_category: "tts_neural",
            tier_code: "PRO",
            cost_micros: 500_000,
            debit_mc: 1000,
            audio_duration_sec: 1200,
            post_count: 10,
          },
        ],
      }).success,
    ).toBe(true);

    expect(
      SamplePackRecordSchema.safeParse({
        pack_id: "smp_01",
        fixture_id: "fix_smp_01",
        region_code: "CN-Region",
        target_lang: "zh-CN",
        status: "ready",
        moderation_passed: true,
        g10_label_passed: true,
        g11_loudness_passed: true,
        integrated_lufs: -16.0,
        true_peak_dbtp: -1.5,
        signature_jws: "hdr.pay.sig",
        pack_sha256: SHA256_A,
        size_bytes: 512_000,
        git_sha: "abcdef1234567",
        config_version: "2026.11.27-1",
        created_at_epoch_ms: 1_764_100_000_000,
      }).success,
    ).toBe(true);

    expect(
      QualEfficiencyRecordSchema.safeParse({
        eval_id: "qual_01",
        fixture_id: "fix_pub_01",
        region_code: "Global-Region",
        key_points_total: 6,
        key_points_covered: 5,
        program_duration_sec: 90,
        baseline_linear_duration_sec: 270,
        info_gain_ratio: 2.5,
        non_gating: true,
        evaluated_at_epoch_ms: 1_764_100_000_000,
      }).success,
    ).toBe(true);

    expect(
      TestbenchAuditEntrySchema.safeParse({
        audit_id: "tba_01",
        actor_id: "approver_01",
        actor_role: "tb-approver",
        action: "waiver_decision",
        region_code: "CN-Region",
        target_id: "w_01",
        reason: "Approved temporary G8 waiver",
        detail_redacted: { decision: "approve" },
        retention_hours: 8760,
        created_at_epoch_ms: 1_764_100_000_000,
        retention_expires_at_epoch_ms: 1_795_636_000_000,
      }).success,
    ).toBe(true);
  });
});
