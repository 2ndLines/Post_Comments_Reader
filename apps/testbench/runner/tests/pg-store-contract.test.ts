import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TestbenchRunArtifactRecord, TestbenchRunRecord } from "@pcr/contracts";
import { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { createTestbenchRunnerApp, startTestbenchRunnerServer } from "../src/main.ts";
import {
  ArtifactStorageError,
  createInMemoryTestbenchStore,
  createLocalArtifactStore,
  createPgTestbenchStore,
  createTestbenchStoreFromEnv,
  GATE_AUDIT_RETENTION_MS,
  RECORDING_MAX_RETENTION_MS,
  REPRO_MAX_RETENTION_MS,
  RUN_RETENTION_MS,
  readEnabledRegionsFromEnv,
  runRetentionCleanup,
  TestbenchDatabaseRequiredError,
  TestbenchEnabledRegionsError,
} from "../src/store/index.ts";
import type { TestbenchStorePorts } from "../src/store/ports.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function withClearedTestbenchDbUrl<T>(fn: () => T | Promise<T>): Promise<T> {
  const prevDbUrl = process.env.PCR_TESTBENCH_DATABASE_URL;
  try {
    Reflect.deleteProperty(process.env, "PCR_TESTBENCH_DATABASE_URL");
    return await fn();
  } finally {
    if (prevDbUrl !== undefined) {
      process.env.PCR_TESTBENCH_DATABASE_URL = prevDbUrl;
    }
  }
}

const PG_CONTRACT_TABLE_PKS: ReadonlyArray<readonly [table: string, pkCol: string]> = [
  ["review_scores", "score_id"],
  ["review_tasks", "task_id"],
  ["run_steps", "step_id"],
  ["run_artifacts", "artifact_id"],
  ["vendor_calls", "call_id"],
  ["budget_ledger", "ledger_id"],
  ["gate_results", "gate_result_id"],
  ["failures", "failure_id"],
  ["runs", "run_id"],
  ["suite_runs", "suite_run_id"],
  ["waivers", "waiver_id"],
  ["baselines", "baseline_id"],
  ["recordings", "recording_id"],
  ["thresholds", "threshold_id"],
  ["tb_audit", "audit_id"],
  ["client_results", "import_id"],
  ["attestations", "attestation_id"],
  ["budget_overrides", "override_id"],
  ["sample_packs", "pack_id"],
  ["reconciliations", "recon_id"],
  ["qual_efficiency", "eval_id"],
];

async function cleanupPgContractRows(connectionString: string): Promise<void> {
  const pool = new Pool({ connectionString });
  try {
    for (const [table, pkCol] of PG_CONTRACT_TABLE_PKS) {
      await pool.query(`DELETE FROM testbench.${table} WHERE ${pkCol} LIKE 'pg_%'`);
    }
  } finally {
    await pool.end();
  }
}

function makeRunRecord(
  runId: string,
  nowMs: number,
  retentionMs: number = RUN_RETENTION_MS,
): TestbenchRunRecord {
  return {
    run_id: runId,
    run_kind: "inspect",
    env_mode: "local",
    region_code: "CN-Region",
    evidence_mode: "MOCK",
    suite_run_id: "sr_01",
    fixture_id: "fix_01",
    stop_at_step: null,
    git_sha: "a1b2c3d4",
    config_version: "2026.11.27-1",
    status: "completed",
    ephemeral_task_id: `tsk_${runId}`,
    started_at_epoch_ms: nowMs,
    finished_at_epoch_ms: nowMs + 120,
    duration_ms: 120,
    cost_micros: 2500,
    retention_expires_at_epoch_ms: nowMs + retentionMs,
  };
}

async function runStoreParityContract(
  store: TestbenchStorePorts,
  prefix: string,
  baseNow: number,
): Promise<void> {
  const runId = `${prefix}_run_1`;
  const runId2 = `${prefix}_run_2`;
  const suiteRunId = `${prefix}_sr_1`;

  await store.runs.create(makeRunRecord(runId, baseNow, RUN_RETENTION_MS));
  await store.runs.create(makeRunRecord(runId2, baseNow + 10, RUN_RETENTION_MS * 2));
  const fetchedRun = await store.runs.getById(runId);
  expect(fetchedRun?.run_id).toBe(runId);
  const listedRuns = await store.runs.list({ regionCode: "CN-Region" });
  expect(listedRuns[0]?.run_id).toBe(runId2);

  await store.run_steps.append({
    step_id: `${prefix}_stp_1`,
    run_id: runId,
    step_name: "clean",
    seq: 1,
    status: "completed",
    provider_id: null,
    model_id: null,
    duration_ms: 12,
    cost_micros: 0,
    input_summary: { unit_count: 2 },
    output_summary: { ok: true },
    error_code: null,
    error_message: null,
  });
  expect(await store.run_steps.getByRunAndStep(runId, "clean")).not.toBeNull();
  expect(await store.run_steps.listByRunId(runId)).toHaveLength(1);

  const artifactRecord: TestbenchRunArtifactRecord = {
    artifact_id: `${prefix}_art_1`,
    run_id: runId,
    artifact_key: "full_mix.wav",
    kind: "audio",
    object_key: `${prefix}/full_mix.wav`,
    size_bytes: 128,
    sha256: crypto.createHash("sha256").update("wav").digest("hex"),
    signed_url_ttl_sec: 300,
    meta: { channels: 1 },
    created_at_epoch_ms: baseNow,
    expires_at_epoch_ms: baseNow + RUN_RETENTION_MS,
  };
  await store.run_artifacts.put(artifactRecord);
  expect((await store.run_artifacts.getByRunAndKey(runId, "full_mix.wav"))?.object_key).toBe(
    `${prefix}/full_mix.wav`,
  );

  await store.suite_runs.create({
    suite_run_id: suiteRunId,
    suite_name: "smoke",
    region_code: "CN-Region",
    env_mode: "local",
    evidence_mode: "MOCK",
    git_sha: "a1b2c3d",
    config_version: "cfg-1",
    status: "running",
    passed_count: 0,
    failed_count: 0,
    incomplete_count: 0,
    cost_micros: 0,
    duration_ms: 0,
    report_sha256: "a".repeat(64),
    started_at_epoch_ms: baseNow,
    finished_at_epoch_ms: null,
    retention_expires_at_epoch_ms: baseNow + RUN_RETENTION_MS,
  });
  const updatedSuite = await store.suite_runs.update(suiteRunId, {
    status: "completed",
    passed_count: 16,
    finished_at_epoch_ms: baseNow + 500,
  });
  expect(updatedSuite?.status).toBe("completed");
  expect(updatedSuite?.passed_count).toBe(16);

  await store.gate_results.appendMany([
    {
      gate_result_id: `${prefix}_gr_1`,
      suite_run_id: suiteRunId,
      gate_id: "G1",
      region_code: "CN-Region",
      metric_name: "cer_p95",
      metric_value: 0.01,
      threshold_value: 0.05,
      conclusion: "pass",
      passed: true,
      evidence_mode: "MOCK",
      detail: "ok",
      failed_fixture_ids: [],
      evaluated_at_epoch_ms: baseNow,
      retention_expires_at_epoch_ms: baseNow + GATE_AUDIT_RETENTION_MS,
    },
  ]);
  expect(await store.gate_results.listBySuiteRunId(suiteRunId)).toHaveLength(1);

  await store.vendor_calls.append({
    call_id: `${prefix}_vc_1`,
    run_id: runId,
    vendor_id: "mock_llm",
    model_id: "mock-v1",
    task_kind: "translate",
    duration_ms: 40,
    cost_micros: 1000,
    recorded_at_epoch_ms: baseNow,
  });
  expect(await store.vendor_calls.listByRunId(runId)).toHaveLength(1);

  await store.failures.create({
    failure_id: `${prefix}_fail_1`,
    gate_id: "G8",
    suite_run_id: suiteRunId,
    suite_name: "smoke",
    region_code: "CN-Region",
    status: "open",
    assignee_actor_id: null,
    category: null,
    fix_commit_sha: null,
    retest_run_id: null,
    consecutive_vendor_failures: 1,
    suggest_runtime_flag_check: false,
    created_at_epoch_ms: baseNow,
    triage_due_epoch_ms: baseNow + 3600_000,
    triaged_at_epoch_ms: null,
    closed_at_epoch_ms: null,
  });
  const claimed = await store.failures.update(`${prefix}_fail_1`, {
    status: "claimed",
    assignee_actor_id: "dev_1",
  });
  expect(claimed?.status).toBe("claimed");

  await store.waivers.create({
    waiver_id: `${prefix}_wv_1`,
    gate_id: "G8",
    subject_version: "cfg-1",
    region_code: "CN-Region",
    status: "pending",
    reason: "Cold start test",
    impact_assessment: "Low",
    remediation_plan: "Warm pool",
    requested_by: "dev_1",
    approved_by: null,
    retest_run_id: null,
    retest_passed: null,
    created_at_epoch_ms: baseNow,
    expires_at_epoch_ms: baseNow + 86_400_000,
  });
  expect((await store.waivers.update(`${prefix}_wv_1`, { status: "approved" }))?.status).toBe(
    "approved",
  );

  await store.baselines.upsert({
    baseline_id: `${prefix}_bl_1`,
    region_code: "CN-Region",
    git_sha: "1111111",
    config_version: "cfg-1",
    active: true,
    ttfa_p95_ms: 900,
    cost_per_min_micros: 12_000,
    activated_at_epoch_ms: baseNow,
  });
  await store.baselines.upsert({
    baseline_id: `${prefix}_bl_2`,
    region_code: "CN-Region",
    git_sha: "2222222",
    config_version: "cfg-2",
    active: true,
    ttfa_p95_ms: 850,
    cost_per_min_micros: 11_000,
    activated_at_epoch_ms: baseNow + 50,
  });
  expect((await store.baselines.getActiveByRegion("CN-Region"))?.baseline_id).toBe(
    `${prefix}_bl_2`,
  );
  expect((await store.baselines.list("CN-Region")).filter((b) => b.active)).toHaveLength(1);

  await store.recordings.upsert({
    recording_id: `${prefix}_rec_1`,
    vendor_id: "mock_tts",
    model_or_voice_version: "v1",
    adapter_version: "1.0.0",
    fixture_id: "fix_01",
    region_code: "CN-Region",
    freshness_status: "fresh",
    max_age_hours: 720,
    recorded_at_epoch_ms: baseNow,
    expires_at_epoch_ms: baseNow + RECORDING_MAX_RETENTION_MS,
    diff_summary: null,
  });
  expect(await store.recordings.getById(`${prefix}_rec_1`)).not.toBeNull();

  await store.review_tasks.create({
    task_id: `${prefix}_rev_1`,
    kind: "naturalness_g6",
    region_code: "CN-Region",
    fixture_ids: ["fix_01"],
    required_reviewers_count: 2,
    assigned_reviewers: [],
    blind_pair_seed: "abcd1234",
    status: "open",
    created_by: "dev_1",
    created_at_epoch_ms: baseNow,
    deadline_epoch_ms: baseNow + 86_400_000,
  });
  await store.review_scores.append({
    score_id: `${prefix}_rsc_1`,
    task_id: `${prefix}_rev_1`,
    fixture_id: "fix_01",
    reviewer_id: "rev_a",
    blind_slot: "A",
    score: 5,
    rubric_version: "v1",
    submitted_at_epoch_ms: baseNow,
  });
  expect(await store.review_scores.listByTaskId(`${prefix}_rev_1`)).toHaveLength(1);

  await store.thresholds.upsert({
    threshold_id: `${prefix}_thr_1`,
    gate_id: "G1",
    region_code: "CN-Region",
    metric_name: "cer_p95",
    value: 0.05,
    unit_label: "比率",
    status: "active",
    calibration_report_ref: "cal-1",
    effective_at_epoch_ms: baseNow,
    approved_by: "approver_1",
    previous_value: null,
  });
  expect((await store.thresholds.getById(`${prefix}_thr_1`))?.value).toBe(0.05);

  await store.tb_audit.append({
    audit_id: `${prefix}_aud_1`,
    actor_id: "dev_1",
    actor_role: "tb-dev",
    action: "waiver_request",
    region_code: "CN-Region",
    target_id: `${prefix}_wv_1`,
    reason: "Keep 365 days",
    detail_redacted: {},
    retention_hours: 8760,
    created_at_epoch_ms: baseNow,
    retention_expires_at_epoch_ms: baseNow + GATE_AUDIT_RETENTION_MS,
  });
  expect(await store.tb_audit.list({ regionCode: "CN-Region" })).toHaveLength(1);

  await store.client_results.append({
    import_id: `${prefix}_cres_1`,
    source: "local_xcuitest",
    region_code: "CN-Region",
    app_build_number: "101",
    client_bundle_version: "1.0.0",
    git_sha: "a1b2c3d",
    executed_at_epoch_ms: baseNow,
    freshness_ttl_hours: 168,
    expires_at_epoch_ms: baseNow + 168 * 3600_000,
    imported_at_epoch_ms: baseNow,
    gate_results: [
      {
        gate_id: "G16",
        test_case_name: "testBgRam",
        passed: true,
        metric_value: 20,
        threshold_value: 50,
        duration_ms: 150,
        detail: "ok",
      },
    ],
  });
  expect((await store.client_results.getLatestByRegion("CN-Region"))?.import_id).toBe(
    `${prefix}_cres_1`,
  );

  await store.attestations.save({
    attestation_id: `${prefix}_att_1`,
    jws_compact: "aaa.bbb.ccc",
    payload: {
      v: 1,
      subject: { kind: "config", version: "cfg-1", commit: "a1b2c3d", build_number: "101" },
      region_code: "CN-Region",
      suite_name: "smoke",
      evidence_mode: "MOCK",
      result: "pass",
      gates: {
        G1: "pass",
        G2: "pass",
        G3: "pass",
        G4: "pass",
        G5: "pass",
        G6: "pass",
        G7: "pass",
        G8: "pass",
        G9: "pass",
        G10: "pass",
        G11: "pass",
        G12: "pass",
        G13: "pass",
        G14: "pass",
        G15: "skipped",
        G16: "pass",
      },
      waivers: [],
      report_sha256: "b".repeat(64),
      must_fail_caught_count: 4,
      must_fail_total_count: 4,
      issued_at_epoch_ms: baseNow,
      expires_at_epoch_ms: baseNow + 86_400_000,
    },
    retention_expires_at_epoch_ms: baseNow + GATE_AUDIT_RETENTION_MS,
  });
  expect(await store.attestations.query({ commit: "a1b2c3d", build: "101" })).toHaveLength(1);

  await store.budget_ledger.append({
    ledger_id: `${prefix}_blg_1`,
    region_code: "CN-Region",
    suite_run_id: suiteRunId,
    run_id: runId,
    vendor_id: "mock_llm",
    model_category: "text_gen",
    cost_micros: 1500,
    debit_mc: 10,
    currency: "CNY",
    recorded_at_epoch_ms: baseNow,
  });
  expect(await store.budget_ledger.list("CN-Region")).toHaveLength(1);

  await store.budget_overrides.create({
    override_id: `${prefix}_bov_1`,
    region_code: "CN-Region",
    run_max_micros: 10_000,
    suite_max_micros: 50_000,
    day_max_micros: 100_000,
    currency: "CNY",
    status: "active",
    reason: "Release test",
    requested_by: "dev_1",
    approved_by: "approver_1",
    created_at_epoch_ms: baseNow,
    expires_at_epoch_ms: baseNow + 3600_000,
  });
  expect(await store.budget_overrides.listActive("CN-Region", baseNow + 1000)).toHaveLength(1);
  expect(await store.budget_overrides.listActive("CN-Region", baseNow + 4000_000)).toHaveLength(0);

  await store.sample_packs.save({
    pack_id: `${prefix}_smp_1`,
    fixture_id: "fix_01",
    region_code: "CN-Region",
    target_lang: "zh-CN",
    status: "ready",
    moderation_passed: true,
    g10_label_passed: true,
    g11_loudness_passed: true,
    integrated_lufs: -16,
    true_peak_dbtp: -1.5,
    signature_jws: "aaa.bbb.ccc",
    pack_sha256: "c".repeat(64),
    size_bytes: 2048,
    git_sha: "a1b2c3d",
    config_version: "cfg-1",
    created_at_epoch_ms: baseNow,
  });
  expect((await store.sample_packs.getById(`${prefix}_smp_1`))?.status).toBe("ready");

  await store.reconciliations.append({
    recon_id: `${prefix}_recn_1`,
    region_code: "CN-Region",
    period_month: "2026-11",
    modeled_cost_micros: 10_000,
    actual_vendor_bill_micros: 10_500,
    cost_delta_ratio: 0.05,
    testbench_ttfa_p95_ms: 900,
    prod_ttfa_p95_ms: 920,
    latency_delta_ratio: 0.02,
    drift_alert_triggered: false,
    recompute_suggested: false,
    created_at_epoch_ms: baseNow,
  });
  expect(await store.reconciliations.list("CN-Region")).toHaveLength(1);

  await store.qual_efficiency.append({
    eval_id: `${prefix}_qef_1`,
    fixture_id: "fix_01",
    region_code: "CN-Region",
    key_points_total: 5,
    key_points_covered: 4,
    program_duration_sec: 45,
    baseline_linear_duration_sec: 120,
    info_gain_ratio: 2.1,
    non_gating: true,
    evaluated_at_epoch_ms: baseNow,
  });
  expect(await store.qual_efficiency.list("CN-Region")).toHaveLength(1);

  // Day 31: 30-day run/steps/artifacts/vendor_calls/budget_ledger/suite_runs/recordings purged; 365-day retained
  const day31 = baseNow + RUN_RETENTION_MS + 1000;
  const r31 = await store.purgeExpired(day31);
  expect(r31.purgedRunsCount).toBe(1);
  expect(r31.purgedArtifactsCount).toBe(1);
  expect(r31.purgedSuiteRunsCount).toBe(1);
  expect(r31.purgedRecordingsCount).toBe(1);
  expect(r31.purgedGateResultsCount).toBe(0);
  expect(r31.purgedAttestationsCount).toBe(0);
  expect(r31.purgedAuditEntriesCount).toBe(0);
  expect(await store.runs.getById(runId)).toBeNull();
  expect(await store.runs.getById(runId2)).not.toBeNull();
  expect(await store.run_steps.listByRunId(runId)).toHaveLength(0);
  expect(await store.vendor_calls.listByRunId(runId)).toHaveLength(0);
  expect(await store.budget_ledger.list("CN-Region")).toHaveLength(0);

  // Day 366: 365-day gate_results, attestations, tb_audit purged
  const day366 = baseNow + GATE_AUDIT_RETENTION_MS + 1000;
  const r366 = await store.purgeExpired(day366);
  expect(r366.purgedGateResultsCount).toBe(1);
  expect(r366.purgedAttestationsCount).toBe(1);
  expect(r366.purgedAuditEntriesCount).toBe(1);
}

describe("Testbench store env resolver, artifact signed URLs, retention job, and PG contract", () => {
  it("falls back to memory in local mode and fails closed with TESTBENCH_DATABASE_REQUIRED in staging", async () => {
    const localResolved = createTestbenchStoreFromEnv({ appEnv: "local", databaseUrl: "" });
    expect(localResolved.store_mode).toBe("memory");
    expect(localResolved.storeMode).toBe("memory");
    await localResolved.close();

    expect(() => createTestbenchStoreFromEnv({ appEnv: "staging", databaseUrl: "" })).toThrowError(
      TestbenchDatabaseRequiredError,
    );
    expect(() => createTestbenchStoreFromEnv({ appEnv: "staging", databaseUrl: "" })).toThrow(
      /TESTBENCH_DATABASE_REQUIRED/,
    );

    await withClearedTestbenchDbUrl(() => {
      expect(() =>
        createTestbenchRunnerApp({ appEnv: "staging", failClosedOnMissingDatabase: true }),
      ).toThrow(/TESTBENCH_DATABASE_REQUIRED/);
      expect(() =>
        startTestbenchRunnerServer({ appEnv: "staging", host: "127.0.0.1", port: 0 }),
      ).toThrow(/TESTBENCH_DATABASE_REQUIRED/);
    });

    const pgResolved = createTestbenchStoreFromEnv({
      appEnv: "staging",
      databaseUrl: "postgres://pcr:pcr_local_dev_only@127.0.0.1:55432/pcr_global",
    });
    expect(pgResolved.store_mode).toBe("pg");
    expect(pgResolved.storeMode).toBe("pg");
    await pgResolved.close();
  });

  it("parses PCR_TESTBENCH_ENABLED_REGIONS with default both regions and rejects invalid values", async () => {
    expect(readEnabledRegionsFromEnv(undefined)).toEqual(["CN-Region", "Global-Region"]);
    expect(readEnabledRegionsFromEnv("   ")).toEqual(["CN-Region", "Global-Region"]);
    expect(readEnabledRegionsFromEnv("CN-Region")).toEqual(["CN-Region"]);
    expect(readEnabledRegionsFromEnv("Global-Region, CN-Region, Global-Region")).toEqual([
      "Global-Region",
      "CN-Region",
    ]);
    expect(() => readEnabledRegionsFromEnv("EU-Region")).toThrowError(TestbenchEnabledRegionsError);

    await withClearedTestbenchDbUrl(async () => {
      const app = createTestbenchRunnerApp({
        appEnv: "local",
        regionCode: "CN-Region",
        enabledRegions: ["CN-Region"],
      });
      const healthRes = await app.request("/healthz");
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        store: string;
        enabled_regions: string[];
      };
      expect(health.store).toBe("memory");
      expect(health.enabled_regions).toEqual(["CN-Region"]);
    });
  });

  it("serves local artifacts only via valid non-expired HMAC signed tokens and blocks path traversal", async () => {
    let fakeNow = 1_764_100_000_000;
    const artifactsDir = await makeTempDir("tb-artifacts-");
    const artifactStore = createLocalArtifactStore({
      rootDir: artifactsDir,
      signingSecret: "testbench-local-signing-secret",
      defaultTtlSec: 60,
      nowMs: () => fakeNow,
    });

    await expect(artifactStore.putObject("../escape.wav", new Uint8Array([1, 2]))).rejects.toThrow(
      ArtifactStorageError,
    );

    const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00]);
    const stored = await artifactStore.putObject("run_art_1/slice_0.wav", wavBytes);
    expect(stored.sizeBytes).toBe(wavBytes.byteLength);

    const store = createInMemoryTestbenchStore({ nowMs: () => fakeNow });
    await store.run_artifacts.put({
      artifact_id: "art_01",
      run_id: "run_art_1",
      artifact_key: "slice_0.wav",
      kind: "audio",
      object_key: stored.objectKey,
      size_bytes: stored.sizeBytes,
      sha256: stored.sha256,
      signed_url_ttl_sec: 30,
      meta: {},
      created_at_epoch_ms: fakeNow,
      expires_at_epoch_ms: fakeNow + RUN_RETENTION_MS,
    });

    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      store,
      artifactStore,
      nowMs: () => fakeNow,
    });

    // Missing token on /api/artifacts/:key is rejected (403)
    const unauthRes = await app.request("/api/artifacts/slice_0.wav");
    expect(unauthRes.status).toBe(403);

    // Requesting /api/runs/:id/artifacts/:key without token returns signed URL
    const signRes = await app.request("/api/runs/run_art_1/artifacts/slice_0.wav");
    expect(signRes.status).toBe(200);
    const signBody = (await signRes.json()) as { signed_url: string; expires_at_epoch_ms: number };
    expect(signBody.expires_at_epoch_ms).toBe(fakeNow + 30_000);
    expect(signBody.signed_url).toContain("/api/runs/run_art_1/artifacts/slice_0.wav?token=");

    // Valid token downloads exact bytes via /api/runs/:id/artifacts/:key?token=...
    const dlRes = await app.request(signBody.signed_url);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-type")).toBe("audio/wav");
    expect(new Uint8Array(await dlRes.arrayBuffer())).toEqual(wavBytes);

    // Valid token also works on /api/artifacts/:key?token=...
    const tokenParam = new URL(signBody.signed_url, "http://127.0.0.1").searchParams.get("token");
    const directRes = await app.request(`/api/artifacts/slice_0.wav?token=${tokenParam ?? ""}`);
    expect(directRes.status).toBe(200);

    // Tampered token fails (403)
    const tamperedRes = await app.request("/api/artifacts/slice_0.wav?token=bad.sig");
    expect(tamperedRes.status).toBe(403);

    // Expired token fails (403 ARTIFACT_TOKEN_EXPIRED)
    fakeNow += 31_000;
    const expiredRes = await app.request(signBody.signed_url);
    expect(expiredRes.status).toBe(403);
    const expiredBody = (await expiredRes.json()) as { error_code: string };
    expect(expiredBody.error_code).toBe("ARTIFACT_TOKEN_EXPIRED");
  });

  it("purges expired artifact files, store rows, and expired repro fixtures with finite clock guards", async () => {
    const baseNow = 1_764_100_000_000;
    const artifactsDir = await makeTempDir("tb-ret-art-");
    const reproDir = await makeTempDir("tb-ret-repro-");
    const artifactStore = createLocalArtifactStore({ rootDir: artifactsDir, nowMs: () => baseNow });
    const store = createInMemoryTestbenchStore({ nowMs: () => baseNow });

    const obj = await artifactStore.putObject("run_ret_1/audio.wav", new Uint8Array([1, 2, 3, 4]));
    await store.runs.create(makeRunRecord("run_ret_1", baseNow, RUN_RETENTION_MS));
    await store.run_artifacts.put({
      artifact_id: "art_ret_1",
      run_id: "run_ret_1",
      artifact_key: "audio.wav",
      kind: "audio",
      object_key: obj.objectKey,
      size_bytes: obj.sizeBytes,
      sha256: obj.sha256,
      signed_url_ttl_sec: 120,
      meta: {},
      created_at_epoch_ms: baseNow,
      expires_at_epoch_ms: baseNow + RUN_RETENTION_MS,
    });

    await fs.writeFile(
      path.join(reproDir, "expired.json"),
      JSON.stringify({ fixture_id: "repro_old", expires_at_epoch_ms: baseNow + 1000 }),
    );
    await fs.writeFile(
      path.join(reproDir, "fresh.json"),
      JSON.stringify({ fixture_id: "repro_new", created_at_epoch_ms: baseNow + RUN_RETENTION_MS }),
    );

    await expect(runRetentionCleanup({ store, nowEpochMs: Number.NaN })).rejects.toThrow(
      RangeError,
    );
    await expect(
      runRetentionCleanup({ store, nowEpochMs: Number.POSITIVE_INFINITY }),
    ).rejects.toThrow(RangeError);

    const report = await runRetentionCleanup({
      store,
      artifactStore,
      reproFixturesDir: reproDir,
      nowEpochMs: baseNow + RUN_RETENTION_MS + 1000,
    });
    expect(report.purgedRunsCount).toBe(1);
    expect(report.purgedArtifactsCount).toBe(1);
    expect(report.purgedArtifactFilesCount).toBe(1);
    expect(report.purgedReproFixturesCount).toBe(1);
    expect(await artifactStore.getObject(obj.objectKey)).toBeNull();
    expect(await fs.stat(path.join(reproDir, "fresh.json"))).toBeDefined();
    expect(REPRO_MAX_RETENTION_MS).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it("satisfies full TestbenchStorePorts parity contract on in-memory store", async () => {
    const store = createInMemoryTestbenchStore();
    await runStoreParityContract(store, "mem", 1_764_100_000_000);
  });

  it("satisfies full TestbenchStorePorts parity contract on PostgreSQL when PCR_TESTBENCH_DATABASE_URL is set", async () => {
    const pgUrl = process.env.PCR_TESTBENCH_DATABASE_URL?.trim();
    if (!pgUrl) {
      expect(pgUrl).toBeUndefined();
      return;
    }
    await cleanupPgContractRows(pgUrl);
    const pgStore = createPgTestbenchStore({ connectionString: pgUrl });
    const suffix = `pg_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
    try {
      await runStoreParityContract(pgStore, suffix, 1_764_100_000_000);
    } finally {
      await pgStore.close();
      await cleanupPgContractRows(pgUrl);
    }
  });
});
