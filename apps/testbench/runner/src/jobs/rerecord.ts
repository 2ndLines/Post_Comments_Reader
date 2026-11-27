import crypto from "node:crypto";
import type { CurrencyCode, RecordingRecord, RegionCode } from "@pcr/contracts";
import type { BudgetGuard } from "../budget-guard.ts";
import { T_REC_MAX_HOURS, T_REC_MAX_MS } from "../replay/freshness.ts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export interface RerecordArtifactSample {
  readonly recordingId: string;
  readonly vendorId: string;
  readonly modelOrVoiceVersion: string;
  readonly adapterVersion: string;
  readonly fixtureId: string;
  readonly durationMs: number;
  readonly outputSha256: string;
  readonly costMicros: number;
}

export type LiveRecordingProbe = (input: {
  readonly regionCode: RegionCode;
  readonly fixtureId: string;
  readonly vendorId: string;
  readonly previous: RecordingRecord | null;
}) => Promise<RerecordArtifactSample>;

export interface MonthlyRerecordInput {
  readonly store: TestbenchStorePorts;
  readonly regionCode: RegionCode;
  readonly fixtureIds: readonly string[];
  readonly vendorId: string;
  readonly budgetGuard?: BudgetGuard;
  readonly probe?: LiveRecordingProbe;
  readonly nowMs?: () => number;
}

export interface RerecordDiffEntry {
  readonly recordingId: string;
  readonly fixtureId: string;
  readonly previousRecordingId: string | null;
  readonly previousVersion: string | null;
  readonly currentVersion: string;
  readonly adapterChanged: boolean;
  readonly ageReset: boolean;
  readonly costMicros: number;
  readonly summary: string;
}

export interface MonthlyRerecordReport {
  readonly jobId: string;
  readonly regionCode: RegionCode;
  readonly executedAtEpochMs: number;
  readonly totalCostMicros: number;
  readonly updatedRecordings: readonly RecordingRecord[];
  readonly diffs: readonly RerecordDiffEntry[];
}

export class RerecordMissingKeysError extends Error {
  readonly statusCode = 400 as const;
  readonly errorCode = "LIVE_VENDOR_KEYS_MISSING" as const;

  constructor(message = "未配置真实厂商密钥") {
    super(message);
    this.name = "RerecordMissingKeysError";
  }
}

function buildDiffSummary(
  previous: RecordingRecord | null,
  current: RerecordArtifactSample,
): { readonly adapterChanged: boolean; readonly summary: string } {
  if (previous === null) {
    return {
      adapterChanged: false,
      summary: `首次录制: vendor=${current.vendorId}, model=${current.modelOrVoiceVersion}, adapter=${current.adapterVersion}, sha=${current.outputSha256.slice(0, 12)}`,
    };
  }
  const adapterChanged =
    previous.adapter_version !== current.adapterVersion ||
    previous.model_or_voice_version !== current.modelOrVoiceVersion;
  return {
    adapterChanged,
    summary: `重录对比: prev=${previous.model_or_voice_version}@${previous.adapter_version} -> next=${current.modelOrVoiceVersion}@${current.adapterVersion}, sha=${current.outputSha256.slice(0, 12)}, duration_ms=${current.durationMs}`,
  };
}

function resolveCurrency(regionCode: RegionCode): CurrencyCode {
  return regionCode === "CN-Region" ? "CNY" : "USD";
}

export async function runMonthlyRerecordJob(
  input: MonthlyRerecordInput,
): Promise<MonthlyRerecordReport> {
  if (input.probe === undefined) {
    throw new RerecordMissingKeysError("未配置真实厂商密钥");
  }
  const nowFn = input.nowMs ?? Date.now;
  const executedAtEpochMs = nowFn();
  const jobId = `rerec_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  const existingList = await input.store.recordings.list(input.regionCode);

  const updatedRecordings: RecordingRecord[] = [];
  const diffs: RerecordDiffEntry[] = [];
  let totalCostMicros = 0;

  for (const fixtureId of input.fixtureIds) {
    const previous =
      existingList.find((r) => r.fixture_id === fixtureId && r.vendor_id === input.vendorId) ??
      null;
    const sample = await input.probe({
      regionCode: input.regionCode,
      fixtureId,
      vendorId: input.vendorId,
      previous,
    });
    if (!Number.isSafeInteger(sample.costMicros) || sample.costMicros < 0) {
      throw new RangeError("costMicros must be a non-negative safe integer");
    }
    if (input.budgetGuard !== undefined) {
      input.budgetGuard.reserveOrReject(sample.costMicros, {
        runId: jobId,
        suiteId: "monthly_rerecord",
      });
    }
    totalCostMicros += sample.costMicros;

    const diffInfo = buildDiffSummary(previous, sample);
    const rec: RecordingRecord = {
      recording_id: sample.recordingId,
      vendor_id: sample.vendorId,
      model_or_voice_version: sample.modelOrVoiceVersion,
      adapter_version: sample.adapterVersion,
      fixture_id: fixtureId,
      region_code: input.regionCode,
      freshness_status: "fresh",
      max_age_hours: T_REC_MAX_HOURS,
      recorded_at_epoch_ms: executedAtEpochMs,
      expires_at_epoch_ms: executedAtEpochMs + T_REC_MAX_MS,
      diff_summary: diffInfo.summary,
    };
    await input.store.recordings.upsert(rec);
    await input.store.budget_ledger.append({
      ledger_id: `bgl_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      region_code: input.regionCode,
      suite_run_id: null,
      run_id: jobId,
      vendor_id: sample.vendorId,
      model_category: "tts_neural",
      cost_micros: sample.costMicros,
      debit_mc: 0,
      currency: resolveCurrency(input.regionCode),
      recorded_at_epoch_ms: executedAtEpochMs,
    });

    updatedRecordings.push(rec);
    diffs.push({
      recordingId: rec.recording_id,
      fixtureId,
      previousRecordingId: previous?.recording_id ?? null,
      previousVersion: previous
        ? `${previous.model_or_voice_version}@${previous.adapter_version}`
        : null,
      currentVersion: `${rec.model_or_voice_version}@${rec.adapter_version}`,
      adapterChanged: diffInfo.adapterChanged,
      ageReset: true,
      costMicros: sample.costMicros,
      summary: diffInfo.summary,
    });
  }

  return {
    jobId,
    regionCode: input.regionCode,
    executedAtEpochMs,
    totalCostMicros,
    updatedRecordings,
    diffs,
  };
}
