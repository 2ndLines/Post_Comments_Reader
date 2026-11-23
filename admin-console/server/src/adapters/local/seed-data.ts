import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { LlmPipelineStage, RegionCode, RuntimeParams } from "../../domain/contracts.ts";

export function computeSha256Hex(rawText: string): string {
  return crypto.createHash("sha256").update(rawText, "utf8").digest("hex");
}

const REGIONS: readonly RegionCode[] = ["CN-Region", "Global-Region"];
const STAGES: readonly LlmPipelineStage[] = [
  "POST_SUMMARY",
  "COMMENT_SELECTION_AND_TRANSITION",
  "CROSS_LANG_TRANSLATION",
  "SANITY_POLARITY_CHECK",
];

function seedRuntimeSnapshotsAndRequests(
  db: DatabaseSync,
  defaultParams: RuntimeParams,
  anchorEpochMs: number,
): void {
  const v1Params: RuntimeParams = {
    ...defaultParams,
    synthesis: { ...defaultParams.synthesis, t_hedge_ms: 700 },
  };
  const v1Json = JSON.stringify(v1Params);
  const v2Json = JSON.stringify(defaultParams);

  const insertSnapshot = db.prepare(`
    INSERT INTO admin_runtime_param_snapshots (
      snapshot_id, region_code, version_seq, params_json, params_sha256,
      golden_eval_passed, source_request_id, activated_at_epoch_ms
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const insertRequest = db.prepare(`
    INSERT INTO admin_change_requests (
      request_id, region_code, request_kind, approval_status,
      proposed_by_admin_id, proposed_by_role, before_payload_json, after_payload_json,
      schema_check_passed, golden_gate_passed, ticket_ref_id,
      approved_by_admin_id, review_comment, created_at_epoch_ms, reviewed_at_epoch_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
  `);

  for (const region of REGIONS) {
    const suffix = region === "CN-Region" ? "cn" : "gl";
    const approvedReqId = `cr_${suffix}_approved_001`;
    const expApprovedReqId = `cr_${suffix}_exp_approved_002`;
    const pendingParamReqId = `cr_${suffix}_pending_003`;
    const pendingCompReqId = `cr_${suffix}_pending_004`;

    insertSnapshot.run(
      `snap_${suffix}_v1`,
      region,
      1,
      v1Json,
      computeSha256Hex(v1Json),
      "bootstrap_seed",
      anchorEpochMs - 7 * 86_400_000,
    );
    insertSnapshot.run(
      `snap_${suffix}_v2`,
      region,
      2,
      v2Json,
      computeSha256Hex(v2Json),
      approvedReqId,
      anchorEpochMs - 2 * 86_400_000,
    );

    insertRequest.run(
      approvedReqId,
      region,
      "RUNTIME_PARAMS",
      "APPROVED",
      `adm_pm_${suffix}_01`,
      "PM",
      v1Json,
      v2Json,
      1,
      null,
      `adm_approver_${suffix}_01`,
      "Approved hedge latency tuning after Golden Suite verification",
      anchorEpochMs - 2 * 86_400_000 - 3_600_000,
      anchorEpochMs - 2 * 86_400_000,
    );

    const treatmentParams: RuntimeParams = {
      ...defaultParams,
      reranker: { ...defaultParams.reranker, w_d: 0.4, w_u: 0.3 },
    };
    const expAfterJson = JSON.stringify({
      experiment_name: "Reranker Information Density Boost v1",
      layer_key: "reranker_weights",
      traffic_allocation_pct: 20,
      control_params: defaultParams,
      treatment_params: treatmentParams,
    });

    insertRequest.run(
      expApprovedReqId,
      region,
      "AB_EXPERIMENT",
      "APPROVED",
      `adm_pm_${suffix}_01`,
      "PM",
      JSON.stringify({}),
      expAfterJson,
      1,
      null,
      `adm_approver_${suffix}_01`,
      "Approved 20% reranker experiment allocation",
      anchorEpochMs - 3 * 86_400_000,
      anchorEpochMs - 3 * 86_400_000 + 1_800_000,
    );

    const pendingParams: RuntimeParams = {
      ...defaultParams,
      selection: { ...defaultParams.selection, n_brief: 4 },
    };
    insertRequest.run(
      pendingParamReqId,
      region,
      "RUNTIME_PARAMS",
      "PENDING_APPROVAL",
      `adm_pm_${suffix}_01`,
      "PM",
      v2Json,
      JSON.stringify(pendingParams),
      1,
      null,
      null,
      null,
      anchorEpochMs - 7_200_000,
      null,
    );

    const targetAcc = region === "CN-Region" ? "acc_cn_masked_8801" : "acc_gl_masked_7701";
    insertRequest.run(
      pendingCompReqId,
      region,
      "QUOTA_COMPENSATION",
      "PENDING_APPROVAL",
      `adm_support_${suffix}_01`,
      "SUPPORT",
      JSON.stringify({ masked_account_id: targetAcc }),
      JSON.stringify({
        masked_account_id: targetAcc,
        compensation_standard_sec: 600,
        reason: "SYSTEM_FAULT_DEDUCTION",
      }),
      0,
      `TCK-${suffix.toUpperCase()}-2048`,
      null,
      null,
      anchorEpochMs - 3_600_000,
      null,
    );

    db.prepare(`
      INSERT INTO admin_ab_experiments (
        experiment_id, region_code, experiment_name, experiment_status,
        layer_key, traffic_allocation_pct, control_params_json, treatment_params_json,
        source_request_id, started_at_epoch_ms, ended_at_epoch_ms
      ) VALUES (?, ?, ?, 'RUNNING', 'reranker_weights', 20.0, ?, ?, ?, ?, NULL)
    `).run(
      `exp_${suffix}_rerank_01`,
      region,
      "Reranker Information Density Boost v1",
      v2Json,
      JSON.stringify(treatmentParams),
      expApprovedReqId,
      anchorEpochMs - 3 * 86_400_000 + 1_800_000,
    );
  }
}

function seedRateCardsAndSamples(db: DatabaseSync, anchorEpochMs: number): void {
  const insertRateCard = db.prepare(`
    INSERT INTO admin_provider_rate_cards (
      rate_card_id, region_code, provider_kind, provider_name, currency_code,
      input_per_1k_tokens_cost, output_per_1k_tokens_cost, synth_per_10k_chars_cost,
      effective_from_epoch_ms, updated_by_admin_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const effectiveEpochMs = Date.parse("2026-01-01T00:00:00.000Z");
  insertRateCard.run(
    "rc_cn_llm_qwen",
    "CN-Region",
    "LLM",
    "qwen-plus-structured",
    "USD",
    0.0012,
    0.0036,
    0,
    effectiveEpochMs,
    "adm_ops_cn_01",
  );
  insertRateCard.run(
    "rc_cn_tts_primary",
    "CN-Region",
    "TTS",
    "aliyun-cosyvoice-v2",
    "USD",
    0,
    0,
    0.18,
    effectiveEpochMs,
    "adm_ops_cn_01",
  );
  insertRateCard.run(
    "rc_cn_tts_backup",
    "CN-Region",
    "TTS",
    "volcengine-tts-pro",
    "USD",
    0,
    0,
    0.21,
    effectiveEpochMs,
    "adm_ops_cn_01",
  );

  insertRateCard.run(
    "rc_gl_llm_gemini",
    "Global-Region",
    "LLM",
    "gemini-2.5-flash",
    "USD",
    0.0015,
    0.0045,
    0,
    effectiveEpochMs,
    "adm_ops_gl_01",
  );
  insertRateCard.run(
    "rc_gl_tts_primary",
    "Global-Region",
    "TTS",
    "azure-neural-hd",
    "USD",
    0,
    0,
    0.24,
    effectiveEpochMs,
    "adm_ops_gl_01",
  );
  insertRateCard.run(
    "rc_gl_tts_backup",
    "Global-Region",
    "TTS",
    "elevenlabs-turbo-v2_5",
    "USD",
    0,
    0,
    0.32,
    effectiveEpochMs,
    "adm_ops_gl_01",
  );

  const insertSample = db.prepare(`
    INSERT INTO admin_static_sample_posts (
      sample_id, region_code, title, language_code, manifest_url,
      package_sha256, package_size_bytes, is_published,
      play_starts_total, play_completions_total, attributed_signups_total, updated_at_epoch_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `);

  insertSample.run(
    "smp_cn_espresso_01",
    "CN-Region",
    "半自动意式咖啡机七年维护指南与避坑讨论",
    "zh-CN",
    "https://static-cn.reader.internal/samples/smp_cn_espresso_01/manifest.json",
    computeSha256Hex("smp_cn_espresso_01_pkg"),
    2_458_624,
    4200,
    3150,
    680,
    anchorEpochMs - 86_400_000,
  );
  insertSample.run(
    "smp_gl_sqlite_wal_01",
    "Global-Region",
    "Single-Process SQLite WAL Architecture Deep Dive",
    "en-US",
    "https://static-gl.reader.internal/samples/smp_gl_sqlite_wal_01/manifest.json",
    computeSha256Hex("smp_gl_sqlite_wal_01_pkg"),
    2_891_776,
    5100,
    3825,
    890,
    anchorEpochMs - 86_400_000,
  );
}

function buildSeedDateWindow(anchorEpochMs: number): string[] {
  const dateSet = new Set<string>([
    "2026-11-14",
    "2026-11-15",
    "2026-11-16",
    "2026-11-17",
    "2026-11-18",
    "2026-11-19",
    "2026-11-20",
  ]);
  for (let offsetDays = 0; offsetDays < 14; offsetDays += 1) {
    const dayIso = new Date(anchorEpochMs - offsetDays * 86_400_000).toISOString().slice(0, 10);
    dateSet.add(dayIso);
  }
  return [...dateSet].sort();
}

function insertStageComputeRows(
  db: DatabaseSync,
  statDate: string,
  region: RegionCode,
  primaryTts: string,
  dayIdx: number,
): void {
  const insertCompute = db.prepare(`
    INSERT INTO admin_daily_compute_rollups (
      stat_date, region_code, subscription_tier, llm_stage, tts_provider_name,
      input_tokens_total, output_tokens_total, tts_primary_chars_total,
      tts_hedged_extra_chars_total, synthesized_standard_sec_total, public_cache_saved_sec_total
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const stage of STAGES) {
    const isHeavyStage = stage === "COMMENT_SELECTION_AND_TRANSITION";
    insertCompute.run(
      statDate,
      region,
      "PLUS",
      stage,
      primaryTts,
      180_000 + dayIdx * 10_000,
      42_000 + dayIdx * 2_000,
      isHeavyStage ? 320_000 : 80_000,
      isHeavyStage ? 16_000 : 4_000,
      isHeavyStage ? 64_000 : 16_000,
      isHeavyStage ? 48_000 : 12_000,
    );
  }
}

function seedDailyRollupsForRegion(db: DatabaseSync, region: RegionCode, dates: string[]): void {
  const insertGrowth = db.prepare(`
    INSERT INTO admin_daily_growth_rollups (
      stat_date, region_code, new_registered_accounts, dau_devices,
      active_free_accounts, active_plus_accounts, active_pro_accounts,
      free_to_paid_conversions, quota_402_blocks, quota_handover_events,
      post_exhaustion_upgrades_24h, net_subscription_revenue
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const primaryTts = region === "CN-Region" ? "aliyun-cosyvoice-v2" : "azure-neural-hd";
  const regionBase = region === "CN-Region" ? 100 : 120;

  dates.forEach((statDate, dayIdx) => {
    const baseScale = regionBase + dayIdx * 6;
    insertGrowth.run(
      statDate,
      region,
      baseScale * 3,
      baseScale * 28,
      baseScale * 20,
      baseScale * 6,
      baseScale * 2,
      Math.round(baseScale * 0.45),
      Math.round(baseScale * 0.9),
      Math.round(baseScale * 0.6),
      Math.round(baseScale * 0.25),
      Number((baseScale * 14.5).toFixed(2)),
    );
    insertStageComputeRows(db, statDate, region, primaryTts, dayIdx);
  });
}

function seedDailyRollups(db: DatabaseSync, anchorEpochMs: number): void {
  const dates = buildSeedDateWindow(anchorEpochMs);
  for (const region of REGIONS) {
    seedDailyRollupsForRegion(db, region, dates);
  }
}

function seedErasureJobsAndAudit(db: DatabaseSync, anchorEpochMs: number): void {
  const insertJob = db.prepare(`
    INSERT INTO admin_erasure_tracking_jobs (
      job_id, region_code, masked_account_ref, job_status,
      ledger_erased, sessions_erased, private_keys_shredded, client_wipe_dispatched,
      requested_at_epoch_ms, sla_deadline_epoch_ms, completed_at_epoch_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const twentyFourHoursMs = 24 * 3_600_000;
  for (const region of REGIONS) {
    const suffix = region === "CN-Region" ? "cn" : "gl";
    const completedReqMs = anchorEpochMs - 10 * 3_600_000;
    insertJob.run(
      `ers_${suffix}_done_01`,
      region,
      `acc_${suffix}_erased_101`,
      "COMPLETED",
      1,
      1,
      1,
      1,
      completedReqMs,
      completedReqMs + twentyFourHoursMs,
      completedReqMs + 2_400_000,
    );

    const activeReqMs = anchorEpochMs - 2 * 3_600_000;
    insertJob.run(
      `ers_${suffix}_prog_02`,
      region,
      `acc_${suffix}_erasing_202`,
      "IN_PROGRESS",
      1,
      1,
      0,
      0,
      activeReqMs,
      activeReqMs + twentyFourHoursMs,
      null,
    );

    const breachRiskReqMs = anchorEpochMs - 23 * 3_600_000;
    insertJob.run(
      `ers_${suffix}_risk_03`,
      region,
      `acc_${suffix}_sla_risk_303`,
      "SLA_BREACH_RISK",
      1,
      1,
      0,
      0,
      breachRiskReqMs,
      breachRiskReqMs + twentyFourHoursMs,
      null,
    );

    db.prepare(`
      INSERT INTO admin_audit_logs (
        audit_id, region_code, occurred_at_epoch_ms, actor_admin_id, actor_role,
        source_ip_masked, action_kind, target_resource_id,
        approver_admin_id, before_snapshot_json, after_snapshot_json
      ) VALUES (?, ?, ?, ?, 'APPROVER', '10.24.0.x', 'CHANGE_REQUEST_APPROVE', ?, ?, '{}', '{}')
    `).run(
      `aud_${suffix}_seed_001`,
      region,
      anchorEpochMs - 2 * 86_400_000,
      `adm_approver_${suffix}_01`,
      `cr_${suffix}_approved_001`,
      `adm_approver_${suffix}_01`,
    );
  }
}

export function seedAdminGovernanceDatabase(
  db: DatabaseSync,
  defaultParams: RuntimeParams,
  anchorEpochMs: number,
): void {
  seedRuntimeSnapshotsAndRequests(db, defaultParams, anchorEpochMs);
  seedRateCardsAndSamples(db, anchorEpochMs);
  seedDailyRollups(db, anchorEpochMs);
  seedErasureJobsAndAudit(db, anchorEpochMs);
}
