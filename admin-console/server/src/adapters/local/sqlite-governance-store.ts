import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SqliteRow } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  type AbExperimentItem,
  type AdminAuditLogEntry,
  AdminRoleSchema,
  ApprovalStatusSchema,
  AuditActionKindSchema,
  type ChangeRequestItem,
  ChangeRequestKindSchema,
  type ErasureJobStatus,
  ErasureJobStatusSchema,
  type ErasureTrackingJobItem,
  ExperimentStatusSchema,
  LlmPipelineStageSchema,
  type ProviderRateCard,
  type RegionCode,
  RegionCodeSchema,
  type RuntimeParamSnapshotMeta,
  type RuntimeParams,
  RuntimeParamsSchema,
  type StaticSamplePostItem,
  SubscriptionTierSchema,
  type UpsertRateCardRequest,
} from "../../domain/contracts.ts";
import type {
  ActiveRuntimeParamsView,
  AppendAuditLogInput,
  CreateChangeRequestInput,
  DailyComputeRollupRow,
  DailyGrowthRollupRow,
  GovernanceStorePort,
  ReviewChangeRequestInput,
} from "../../ports/index.ts";
import { computeSha256Hex, seedAdminGovernanceDatabase } from "./seed-data.ts";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, "../../../../..");
const ADMIN_DDL_SQL_PATH = path.join(REPO_ROOT, "contracts/admin/admin_db_schema.sql");
const DEFAULT_RUNTIME_PARAMS_PATH = path.join(REPO_ROOT, "contracts/runtime_params.default.json");

function readStringCol(row: SqliteRow, col: string): string {
  const val = row[col];
  return typeof val === "string" ? val : String(val ?? "");
}

function readNullableStringCol(row: SqliteRow, col: string): string | null {
  const val = row[col];
  return typeof val === "string" ? val : null;
}

function readNumberCol(row: SqliteRow, col: string): number {
  const val = row[col];
  if (typeof val === "number") {
    return val;
  }
  if (typeof val === "bigint") {
    return Number(val);
  }
  return 0;
}

function readNullableNumberCol(row: SqliteRow, col: string): number | null {
  const val = row[col];
  if (typeof val === "number") {
    return val;
  }
  if (typeof val === "bigint") {
    return Number(val);
  }
  return null;
}

const JsonRecordSchema = z.record(z.string(), z.unknown());

function readPayloadString(
  payload: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  const val = payload[key];
  return typeof val === "string" ? val : fallback;
}

function readPayloadNumber(
  payload: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const val = payload[key];
  return typeof val === "number" ? val : fallback;
}

function parseJsonRecord(rawJson: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(rawJson);
  const verified = JsonRecordSchema.safeParse(parsed);
  return verified.success ? verified.data : {};
}

function mapChangeRequestRow(row: SqliteRow): ChangeRequestItem {
  return {
    request_id: readStringCol(row, "request_id"),
    region_code: RegionCodeSchema.parse(readStringCol(row, "region_code")),
    request_kind: ChangeRequestKindSchema.parse(readStringCol(row, "request_kind")),
    approval_status: ApprovalStatusSchema.parse(readStringCol(row, "approval_status")),
    proposed_by_admin_id: readStringCol(row, "proposed_by_admin_id"),
    proposed_by_role: AdminRoleSchema.parse(readStringCol(row, "proposed_by_role")),
    before_payload: parseJsonRecord(readStringCol(row, "before_payload_json")),
    after_payload: parseJsonRecord(readStringCol(row, "after_payload_json")),
    schema_check_passed: readNumberCol(row, "schema_check_passed") === 1,
    golden_gate_passed: readNumberCol(row, "golden_gate_passed") === 1,
    ticket_ref_id: readNullableStringCol(row, "ticket_ref_id"),
    approved_by_admin_id: readNullableStringCol(row, "approved_by_admin_id"),
    review_comment: readNullableStringCol(row, "review_comment"),
    created_at_epoch_ms: readNumberCol(row, "created_at_epoch_ms"),
    reviewed_at_epoch_ms: readNullableNumberCol(row, "reviewed_at_epoch_ms"),
  };
}

function computeEffectiveErasureJobStatus(
  storedStatus: ErasureJobStatus,
  slaDeadlineEpochMs: number,
  nowEpochMs: number,
  warnWindowMin: number,
): ErasureJobStatus {
  if (storedStatus === "COMPLETED" || storedStatus === "RETRYING_SUBSTEP") {
    return storedStatus;
  }
  const remainingMin = (slaDeadlineEpochMs - nowEpochMs) / 60_000;
  if (storedStatus === "SLA_BREACH_RISK" || remainingMin <= warnWindowMin) {
    return "SLA_BREACH_RISK";
  }
  return storedStatus;
}

function mapErasureJobRow(
  row: SqliteRow,
  nowEpochMs: number,
  warnWindowMin: number,
): ErasureTrackingJobItem {
  const requestedAtEpochMs = readNumberCol(row, "requested_at_epoch_ms");
  const slaDeadlineEpochMs = readNumberCol(row, "sla_deadline_epoch_ms");
  const completedAtEpochMs = readNullableNumberCol(row, "completed_at_epoch_ms");
  const storedStatus = ErasureJobStatusSchema.parse(readStringCol(row, "job_status"));
  const endReferenceMs = completedAtEpochMs ?? nowEpochMs;
  const elapsedMin = Math.max(0, Math.floor((endReferenceMs - requestedAtEpochMs) / 60_000));

  return {
    job_id: readStringCol(row, "job_id"),
    masked_account_ref: readStringCol(row, "masked_account_ref"),
    job_status: computeEffectiveErasureJobStatus(
      storedStatus,
      slaDeadlineEpochMs,
      nowEpochMs,
      warnWindowMin,
    ),
    ledger_erased: readNumberCol(row, "ledger_erased") === 1,
    sessions_erased: readNumberCol(row, "sessions_erased") === 1,
    private_keys_shredded: readNumberCol(row, "private_keys_shredded") === 1,
    client_wipe_dispatched: readNumberCol(row, "client_wipe_dispatched") === 1,
    requested_at_epoch_ms: requestedAtEpochMs,
    sla_deadline_epoch_ms: slaDeadlineEpochMs,
    elapsed_min: elapsedMin,
    completed_at_epoch_ms: completedAtEpochMs,
  };
}

export interface InitialRateCardSeed extends UpsertRateCardRequest {
  readonly regionCode: RegionCode;
}

export interface SqliteGovernanceStoreOptions {
  seedAnchorEpochMs?: number | undefined;
  dbPath?: string | undefined;
  seedDemoData?: boolean | undefined;
  initialRuntimeParams?: RuntimeParams | undefined;
  initialRateCards?: readonly InitialRateCardSeed[] | undefined;
}

function initializeCleanGovernanceBaseline(
  db: DatabaseSync,
  baseParams: RuntimeParams,
  anchorEpochMs: number,
  initialRateCards: readonly InitialRateCardSeed[],
): void {
  const paramsJson = JSON.stringify(baseParams);
  const paramsSha256 = computeSha256Hex(paramsJson);
  const regions: readonly RegionCode[] = ["CN-Region", "Global-Region"];

  const countSnapStmt = db.prepare(
    "SELECT COUNT(1) AS cnt FROM admin_runtime_param_snapshots WHERE region_code = ?",
  );
  const insertSnapStmt = db.prepare(`
    INSERT INTO admin_runtime_param_snapshots (
      snapshot_id, region_code, version_seq, params_json, params_sha256,
      golden_eval_passed, source_request_id, activated_at_epoch_ms
    ) VALUES (?, ?, 1, ?, ?, 1, 'cr_live_bootstrap_v1', ?)
  `);

  for (const region of regions) {
    const existingRow = countSnapStmt.get(region);
    const existingCnt = existingRow ? readNumberCol(existingRow, "cnt") : 0;
    if (existingCnt === 0) {
      const suffix = region === "CN-Region" ? "cn" : "gl";
      insertSnapStmt.run(
        `snap_${suffix}_live_bootstrap_v1`,
        region,
        paramsJson,
        paramsSha256,
        anchorEpochMs,
      );
    }
  }

  const countCardStmt = db.prepare(
    `SELECT COUNT(1) AS cnt FROM admin_provider_rate_cards
     WHERE region_code = ? AND provider_kind = ? AND provider_name = ?`,
  );
  const insertCardStmt = db.prepare(`
    INSERT INTO admin_provider_rate_cards (
      rate_card_id, region_code, provider_kind, provider_name, currency_code,
      input_per_1k_tokens_cost, output_per_1k_tokens_cost, synth_per_10k_chars_cost,
      effective_from_epoch_ms, updated_by_admin_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'system_runtime_sync')
  `);

  for (const card of initialRateCards) {
    const existingCard = countCardStmt.get(card.regionCode, card.provider_kind, card.provider_name);
    const existingCnt = existingCard ? readNumberCol(existingCard, "cnt") : 0;
    if (existingCnt === 0) {
      const cardId = `rc_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      insertCardStmt.run(
        cardId,
        card.regionCode,
        card.provider_kind,
        card.provider_name,
        card.currency_code,
        card.input_per_1k_tokens_cost,
        card.output_per_1k_tokens_cost,
        card.synth_per_10k_chars_cost,
        anchorEpochMs,
      );
    }
  }
}

export class SqliteGovernanceStore implements GovernanceStorePort {
  private readonly db: DatabaseSync;

  public constructor(options?: SqliteGovernanceStoreOptions) {
    const dbPath = options?.dbPath ?? ":memory:";
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    const ddlSql = fs.readFileSync(ADMIN_DDL_SQL_PATH, "utf8");
    const rawDefaultParams: unknown = JSON.parse(
      fs.readFileSync(DEFAULT_RUNTIME_PARAMS_PATH, "utf8"),
    );
    const defaultParams = RuntimeParamsSchema.parse(rawDefaultParams);
    const baseParams = options?.initialRuntimeParams
      ? RuntimeParamsSchema.parse(options.initialRuntimeParams)
      : defaultParams;
    this.db.exec(ddlSql);
    const anchorEpochMs = options?.seedAnchorEpochMs ?? Date.now();
    const shouldSeedDemo = options?.seedDemoData ?? dbPath === ":memory:";
    if (shouldSeedDemo) {
      seedAdminGovernanceDatabase(this.db, baseParams, anchorEpochMs);
    } else {
      initializeCleanGovernanceBaseline(
        this.db,
        baseParams,
        anchorEpochMs,
        options?.initialRateCards ?? [],
      );
    }
  }

  public getRawDatabase(): DatabaseSync {
    return this.db;
  }

  public close(): void {
    this.db.close();
  }

  public getActiveRuntimeParamsView(regionCode: RegionCode): ActiveRuntimeParamsView {
    const rows = this.db
      .prepare(
        `SELECT snapshot_id, version_seq, params_json, params_sha256, source_request_id, activated_at_epoch_ms
         FROM admin_runtime_param_snapshots
         WHERE region_code = ?
         ORDER BY version_seq DESC`,
      )
      .all(regionCode);

    const latestRow = rows[0];
    if (latestRow === undefined) {
      throw new Error(`Missing active runtime parameter snapshot for ${regionCode}`);
    }

    const activeParams = RuntimeParamsSchema.parse(
      JSON.parse(readStringCol(latestRow, "params_json")),
    );
    const history: RuntimeParamSnapshotMeta[] = rows.map((row) => ({
      snapshot_id: readStringCol(row, "snapshot_id"),
      version_seq: readNumberCol(row, "version_seq"),
      params_sha256: readStringCol(row, "params_sha256"),
      source_request_id: readStringCol(row, "source_request_id"),
      activated_at_epoch_ms: readNumberCol(row, "activated_at_epoch_ms"),
    }));

    return {
      activeVersionSeq: readNumberCol(latestRow, "version_seq"),
      activeParams,
      history,
    };
  }

  public listAbExperiments(regionCode: RegionCode): AbExperimentItem[] {
    const rows = this.db
      .prepare(
        `SELECT experiment_id, experiment_name, experiment_status, layer_key, traffic_allocation_pct
         FROM admin_ab_experiments
         WHERE region_code = ?
         ORDER BY started_at_epoch_ms DESC`,
      )
      .all(regionCode);

    return rows.map((row) => ({
      experiment_id: readStringCol(row, "experiment_id"),
      experiment_name: readStringCol(row, "experiment_name"),
      experiment_status: ExperimentStatusSchema.parse(readStringCol(row, "experiment_status")),
      layer_key: readStringCol(row, "layer_key"),
      traffic_allocation_pct: readNumberCol(row, "traffic_allocation_pct"),
      control_completion_rate_pct: 67.8,
      treatment_completion_rate_pct: 71.4,
      control_ttfa_p95_ms: 1190,
      treatment_ttfa_p95_ms: 1175,
    }));
  }

  public getRunningLayerTrafficPct(regionCode: RegionCode, layerKey: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(traffic_allocation_pct), 0.0) AS total_pct
         FROM admin_ab_experiments
         WHERE region_code = ? AND layer_key = ? AND experiment_status = 'RUNNING'`,
      )
      .get(regionCode, layerKey);
    return row ? readNumberCol(row, "total_pct") : 0;
  }

  public listChangeRequests(
    regionCode: RegionCode,
    approvalStatus?: ReturnType<typeof ApprovalStatusSchema.parse> | undefined,
  ): ChangeRequestItem[] {
    const rows =
      approvalStatus !== undefined
        ? this.db
            .prepare(
              `SELECT * FROM admin_change_requests
               WHERE region_code = ? AND approval_status = ?
               ORDER BY created_at_epoch_ms DESC`,
            )
            .all(regionCode, approvalStatus)
        : this.db
            .prepare(
              `SELECT * FROM admin_change_requests
               WHERE region_code = ?
               ORDER BY created_at_epoch_ms DESC`,
            )
            .all(regionCode);

    return rows.map(mapChangeRequestRow);
  }

  public getChangeRequestById(regionCode: RegionCode, requestId: string): ChangeRequestItem | null {
    const row = this.db
      .prepare("SELECT * FROM admin_change_requests WHERE region_code = ? AND request_id = ?")
      .get(regionCode, requestId);
    return row ? mapChangeRequestRow(row) : null;
  }

  public createChangeRequest(input: CreateChangeRequestInput): ChangeRequestItem {
    const requestId = `cr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const beforeJson = JSON.stringify(input.beforePayload);
    const afterJson = JSON.stringify(input.afterPayload);

    this.db
      .prepare(
        `INSERT INTO admin_change_requests (
          request_id, region_code, request_kind, approval_status,
          proposed_by_admin_id, proposed_by_role, before_payload_json, after_payload_json,
          schema_check_passed, golden_gate_passed, ticket_ref_id,
          approved_by_admin_id, review_comment, created_at_epoch_ms, reviewed_at_epoch_ms
        ) VALUES (?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)`,
      )
      .run(
        requestId,
        input.regionCode,
        input.requestKind,
        input.proposedByAdminId,
        input.proposedByRole,
        beforeJson,
        afterJson,
        input.schemaCheckPassed ? 1 : 0,
        input.goldenGatePassed ? 1 : 0,
        input.ticketRefId,
        input.createdAtEpochMs,
      );

    const created = this.getChangeRequestById(input.regionCode, requestId);
    if (created === null) {
      throw new Error("Failed to load newly inserted change request");
    }
    return created;
  }

  private insertRuntimeSnapshotFromApproval(
    existing: ChangeRequestItem,
    reviewedAtEpochMs: number,
  ): void {
    const currentActive = this.getActiveRuntimeParamsView(existing.region_code);
    const nextVersionSeq = currentActive.activeVersionSeq + 1;
    const paramsJson = JSON.stringify(existing.after_payload);
    const snapshotId = `snap_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}_v${nextVersionSeq}`;
    this.db
      .prepare(
        `INSERT INTO admin_runtime_param_snapshots (
          snapshot_id, region_code, version_seq, params_json, params_sha256,
          golden_eval_passed, source_request_id, activated_at_epoch_ms
        ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        snapshotId,
        existing.region_code,
        nextVersionSeq,
        paramsJson,
        computeSha256Hex(paramsJson),
        existing.request_id,
        reviewedAtEpochMs,
      );
  }

  private insertExperimentFromApproval(
    existing: ChangeRequestItem,
    reviewedAtEpochMs: number,
  ): void {
    const after = existing.after_payload;
    const expId = `exp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    this.db
      .prepare(
        `INSERT INTO admin_ab_experiments (
          experiment_id, region_code, experiment_name, experiment_status,
          layer_key, traffic_allocation_pct, control_params_json, treatment_params_json,
          source_request_id, started_at_epoch_ms, ended_at_epoch_ms
        ) VALUES (?, ?, ?, 'RUNNING', ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        expId,
        existing.region_code,
        readPayloadString(after, "experiment_name", "Unnamed Experiment"),
        readPayloadString(after, "layer_key", "default_layer"),
        readPayloadNumber(after, "traffic_allocation_pct", 10),
        JSON.stringify(after.control_params ?? {}),
        JSON.stringify(after.treatment_params ?? {}),
        existing.request_id,
        reviewedAtEpochMs,
      );
  }

  private upsertStaticSampleFromApproval(
    existing: ChangeRequestItem,
    reviewedAtEpochMs: number,
  ): void {
    const after = existing.after_payload;
    const defaultId = `smp_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const sampleId = readPayloadString(after, "sample_id", defaultId);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO admin_static_sample_posts (
          sample_id, region_code, title, language_code, manifest_url,
          package_sha256, package_size_bytes, is_published,
          play_starts_total, play_completions_total, attributed_signups_total, updated_at_epoch_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`,
      )
      .run(
        sampleId,
        existing.region_code,
        readPayloadString(after, "title", "Static Sample"),
        readPayloadString(after, "language_code", "en-US"),
        readPayloadString(after, "manifest_url", "https://static.reader.internal/manifest.json"),
        readPayloadString(after, "package_sha256", computeSha256Hex(sampleId)),
        readPayloadNumber(after, "package_size_bytes", 1024),
        after.is_published === true ? 1 : 0,
        reviewedAtEpochMs,
      );
  }

  private applyApprovedSideEffects(existing: ChangeRequestItem, reviewedAtEpochMs: number): void {
    if (existing.request_kind === "RUNTIME_PARAMS") {
      this.insertRuntimeSnapshotFromApproval(existing, reviewedAtEpochMs);
    } else if (existing.request_kind === "AB_EXPERIMENT") {
      this.insertExperimentFromApproval(existing, reviewedAtEpochMs);
    } else if (existing.request_kind === "STATIC_SAMPLE_POST") {
      this.upsertStaticSampleFromApproval(existing, reviewedAtEpochMs);
    }
  }

  public approveChangeRequest(input: ReviewChangeRequestInput): ChangeRequestItem {
    const existing = this.getChangeRequestById(input.regionCode, input.requestId);
    if (existing === null) {
      throw new Error("RESOURCE_NOT_FOUND");
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `UPDATE admin_change_requests
           SET approval_status = 'APPROVED',
               approved_by_admin_id = ?,
               review_comment = ?,
               reviewed_at_epoch_ms = ?
           WHERE region_code = ? AND request_id = ?`,
        )
        .run(
          input.approverAdminId,
          input.reviewComment,
          input.reviewedAtEpochMs,
          input.regionCode,
          input.requestId,
        );

      this.applyApprovedSideEffects(existing, input.reviewedAtEpochMs);

      this.appendAuditLog({
        regionCode: input.regionCode,
        occurredAtEpochMs: input.reviewedAtEpochMs,
        actorAdminId: input.approverAdminId,
        actorRole: input.approverRole,
        sourceIpMasked: input.sourceIpMasked,
        actionKind: "CHANGE_REQUEST_APPROVE",
        targetResourceId: input.requestId,
        approverAdminId: input.approverAdminId,
        beforeSnapshotJson: JSON.stringify(existing.before_payload),
        afterSnapshotJson: JSON.stringify(existing.after_payload),
      });

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    const updated = this.getChangeRequestById(input.regionCode, input.requestId);
    if (updated === null) {
      throw new Error("Failed to load approved change request");
    }
    return updated;
  }

  public rejectChangeRequest(input: ReviewChangeRequestInput): ChangeRequestItem {
    const existing = this.getChangeRequestById(input.regionCode, input.requestId);
    if (existing === null) {
      throw new Error("RESOURCE_NOT_FOUND");
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `UPDATE admin_change_requests
           SET approval_status = 'REJECTED',
               approved_by_admin_id = ?,
               review_comment = ?,
               reviewed_at_epoch_ms = ?
           WHERE region_code = ? AND request_id = ?`,
        )
        .run(
          input.approverAdminId,
          input.reviewComment,
          input.reviewedAtEpochMs,
          input.regionCode,
          input.requestId,
        );

      this.appendAuditLog({
        regionCode: input.regionCode,
        occurredAtEpochMs: input.reviewedAtEpochMs,
        actorAdminId: input.approverAdminId,
        actorRole: input.approverRole,
        sourceIpMasked: input.sourceIpMasked,
        actionKind: "CHANGE_REQUEST_REJECT",
        targetResourceId: input.requestId,
        approverAdminId: input.approverAdminId,
        beforeSnapshotJson: JSON.stringify(existing.before_payload),
        afterSnapshotJson: JSON.stringify(existing.after_payload),
      });

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    const updated = this.getChangeRequestById(input.regionCode, input.requestId);
    if (updated === null) {
      throw new Error("Failed to load rejected change request");
    }
    return updated;
  }

  public listRateCards(regionCode: RegionCode): ProviderRateCard[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM admin_provider_rate_cards
         WHERE region_code = ?
         ORDER BY effective_from_epoch_ms DESC, rate_card_id ASC`,
      )
      .all(regionCode);

    return rows.map((row) => ({
      rate_card_id: readStringCol(row, "rate_card_id"),
      provider_kind: readStringCol(row, "provider_kind") === "LLM" ? "LLM" : "TTS",
      provider_name: readStringCol(row, "provider_name"),
      currency_code: readStringCol(row, "currency_code"),
      input_per_1k_tokens_cost: readNumberCol(row, "input_per_1k_tokens_cost"),
      output_per_1k_tokens_cost: readNumberCol(row, "output_per_1k_tokens_cost"),
      synth_per_10k_chars_cost: readNumberCol(row, "synth_per_10k_chars_cost"),
      effective_from_epoch_ms: readNumberCol(row, "effective_from_epoch_ms"),
    }));
  }

  public upsertRateCard(
    regionCode: RegionCode,
    payload: UpsertRateCardRequest,
    updatedByAdminId: string,
    effectiveFromEpochMs: number,
  ): ProviderRateCard {
    const existingRow = this.db
      .prepare(
        `SELECT rate_card_id FROM admin_provider_rate_cards
         WHERE region_code = ? AND provider_kind = ? AND provider_name = ?`,
      )
      .get(regionCode, payload.provider_kind, payload.provider_name);

    const rateCardId = existingRow
      ? readStringCol(existingRow, "rate_card_id")
      : `rc_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

    this.db
      .prepare(
        `INSERT OR REPLACE INTO admin_provider_rate_cards (
          rate_card_id, region_code, provider_kind, provider_name, currency_code,
          input_per_1k_tokens_cost, output_per_1k_tokens_cost, synth_per_10k_chars_cost,
          effective_from_epoch_ms, updated_by_admin_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rateCardId,
        regionCode,
        payload.provider_kind,
        payload.provider_name,
        payload.currency_code,
        payload.input_per_1k_tokens_cost,
        payload.output_per_1k_tokens_cost,
        payload.synth_per_10k_chars_cost,
        effectiveFromEpochMs,
        updatedByAdminId,
      );

    return {
      rate_card_id: rateCardId,
      provider_kind: payload.provider_kind,
      provider_name: payload.provider_name,
      currency_code: payload.currency_code,
      input_per_1k_tokens_cost: payload.input_per_1k_tokens_cost,
      output_per_1k_tokens_cost: payload.output_per_1k_tokens_cost,
      synth_per_10k_chars_cost: payload.synth_per_10k_chars_cost,
      effective_from_epoch_ms: effectiveFromEpochMs,
    };
  }

  public listComputeRollups(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
  ): DailyComputeRollupRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM admin_daily_compute_rollups
         WHERE region_code = ? AND stat_date >= ? AND stat_date <= ?
         ORDER BY stat_date ASC`,
      )
      .all(regionCode, startDate, endDate);

    return rows.map((row) => ({
      stat_date: readStringCol(row, "stat_date"),
      region_code: RegionCodeSchema.parse(readStringCol(row, "region_code")),
      subscription_tier: SubscriptionTierSchema.parse(readStringCol(row, "subscription_tier")),
      llm_stage: LlmPipelineStageSchema.parse(readStringCol(row, "llm_stage")),
      tts_provider_name: readStringCol(row, "tts_provider_name"),
      input_tokens_total: readNumberCol(row, "input_tokens_total"),
      output_tokens_total: readNumberCol(row, "output_tokens_total"),
      tts_primary_chars_total: readNumberCol(row, "tts_primary_chars_total"),
      tts_hedged_extra_chars_total: readNumberCol(row, "tts_hedged_extra_chars_total"),
      synthesized_standard_sec_total: readNumberCol(row, "synthesized_standard_sec_total"),
      public_cache_saved_sec_total: readNumberCol(row, "public_cache_saved_sec_total"),
    }));
  }

  public listGrowthRollups(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
  ): DailyGrowthRollupRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM admin_daily_growth_rollups
         WHERE region_code = ? AND stat_date >= ? AND stat_date <= ?
         ORDER BY stat_date ASC`,
      )
      .all(regionCode, startDate, endDate);

    return rows.map((row) => ({
      stat_date: readStringCol(row, "stat_date"),
      region_code: RegionCodeSchema.parse(readStringCol(row, "region_code")),
      new_registered_accounts: readNumberCol(row, "new_registered_accounts"),
      dau_devices: readNumberCol(row, "dau_devices"),
      active_free_accounts: readNumberCol(row, "active_free_accounts"),
      active_plus_accounts: readNumberCol(row, "active_plus_accounts"),
      active_pro_accounts: readNumberCol(row, "active_pro_accounts"),
      free_to_paid_conversions: readNumberCol(row, "free_to_paid_conversions"),
      quota_402_blocks: readNumberCol(row, "quota_402_blocks"),
      quota_handover_events: readNumberCol(row, "quota_handover_events"),
      post_exhaustion_upgrades_24h: readNumberCol(row, "post_exhaustion_upgrades_24h"),
      net_subscription_revenue: readNumberCol(row, "net_subscription_revenue"),
    }));
  }

  public listStaticSamplePosts(regionCode: RegionCode): StaticSamplePostItem[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM admin_static_sample_posts
         WHERE region_code = ?
         ORDER BY updated_at_epoch_ms DESC`,
      )
      .all(regionCode);

    return rows.map((row) => {
      const starts = Math.max(1, readNumberCol(row, "play_starts_total"));
      const completions = readNumberCol(row, "play_completions_total");
      const signups = readNumberCol(row, "attributed_signups_total");
      return {
        sample_id: readStringCol(row, "sample_id"),
        title: readStringCol(row, "title"),
        language_code: readStringCol(row, "language_code"),
        manifest_url: readStringCol(row, "manifest_url"),
        package_sha256: readStringCol(row, "package_sha256"),
        package_size_bytes: readNumberCol(row, "package_size_bytes"),
        is_published: readNumberCol(row, "is_published") === 1,
        completion_rate_pct: Math.round((completions / starts) * 10_000) / 100,
        signup_conversion_pct: Math.round((signups / starts) * 10_000) / 100,
      };
    });
  }

  public listErasureJobs(
    regionCode: RegionCode,
    nowEpochMs: number,
    warnWindowMin: number,
    jobStatusFilter?: ErasureJobStatus | undefined,
  ): ErasureTrackingJobItem[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM admin_erasure_tracking_jobs
         WHERE region_code = ?
         ORDER BY requested_at_epoch_ms DESC`,
      )
      .all(regionCode);

    const mapped = rows.map((row) => mapErasureJobRow(row, nowEpochMs, warnWindowMin));
    const filtered =
      jobStatusFilter !== undefined
        ? mapped.filter((item) => item.job_status === jobStatusFilter)
        : mapped;

    return filtered.sort((left, right) => {
      const leftRisk = left.job_status === "SLA_BREACH_RISK" ? 0 : 1;
      const rightRisk = right.job_status === "SLA_BREACH_RISK" ? 0 : 1;
      if (leftRisk !== rightRisk) {
        return leftRisk - rightRisk;
      }
      return right.requested_at_epoch_ms - left.requested_at_epoch_ms;
    });
  }

  public retryErasureJob(
    regionCode: RegionCode,
    jobId: string,
    nowEpochMs: number,
    warnWindowMin: number,
  ): ErasureTrackingJobItem | null {
    const existing = this.db
      .prepare("SELECT * FROM admin_erasure_tracking_jobs WHERE region_code = ? AND job_id = ?")
      .get(regionCode, jobId);
    if (existing === undefined) {
      return null;
    }

    if (readStringCol(existing, "job_status") !== "COMPLETED") {
      this.db
        .prepare(
          `UPDATE admin_erasure_tracking_jobs
           SET job_status = 'RETRYING_SUBSTEP'
           WHERE region_code = ? AND job_id = ?`,
        )
        .run(regionCode, jobId);
    }

    const updated = this.db
      .prepare("SELECT * FROM admin_erasure_tracking_jobs WHERE region_code = ? AND job_id = ?")
      .get(regionCode, jobId);
    if (updated === undefined) {
      return null;
    }
    return mapErasureJobRow(updated, nowEpochMs, warnWindowMin);
  }

  public appendAuditLog(input: AppendAuditLogInput): AdminAuditLogEntry {
    const auditId = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const approverAdminId = input.approverAdminId ?? null;
    const beforeSnapshotJson = input.beforeSnapshotJson ?? null;
    const afterSnapshotJson = input.afterSnapshotJson ?? null;

    this.db
      .prepare(
        `INSERT INTO admin_audit_logs (
          audit_id, region_code, occurred_at_epoch_ms, actor_admin_id, actor_role,
          source_ip_masked, action_kind, target_resource_id,
          approver_admin_id, before_snapshot_json, after_snapshot_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        auditId,
        input.regionCode,
        input.occurredAtEpochMs,
        input.actorAdminId,
        input.actorRole,
        input.sourceIpMasked,
        input.actionKind,
        input.targetResourceId,
        approverAdminId,
        beforeSnapshotJson,
        afterSnapshotJson,
      );

    return {
      audit_id: auditId,
      region_code: input.regionCode,
      occurred_at_epoch_ms: input.occurredAtEpochMs,
      actor_admin_id: input.actorAdminId,
      actor_role: input.actorRole,
      source_ip_masked: input.sourceIpMasked,
      action_kind: input.actionKind,
      target_resource_id: input.targetResourceId,
      approver_admin_id: approverAdminId,
    };
  }

  public listAuditLogs(regionCode: RegionCode, limit: number): AdminAuditLogEntry[] {
    const rows = this.db
      .prepare(
        `SELECT audit_id, region_code, occurred_at_epoch_ms, actor_admin_id, actor_role,
                source_ip_masked, action_kind, target_resource_id, approver_admin_id
         FROM admin_audit_logs
         WHERE region_code = ?
         ORDER BY occurred_at_epoch_ms DESC, rowid DESC
         LIMIT ?`,
      )
      .all(regionCode, limit);

    return rows.map((row) => ({
      audit_id: readStringCol(row, "audit_id"),
      region_code: RegionCodeSchema.parse(readStringCol(row, "region_code")),
      occurred_at_epoch_ms: readNumberCol(row, "occurred_at_epoch_ms"),
      actor_admin_id: readStringCol(row, "actor_admin_id"),
      actor_role: AdminRoleSchema.parse(readStringCol(row, "actor_role")),
      source_ip_masked: readStringCol(row, "source_ip_masked"),
      action_kind: AuditActionKindSchema.parse(readStringCol(row, "action_kind")),
      target_resource_id: readStringCol(row, "target_resource_id"),
      approver_admin_id: readNullableStringCol(row, "approver_admin_id"),
    }));
  }
}
