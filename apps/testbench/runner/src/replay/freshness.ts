import fs from "node:fs";
import path from "node:path";
import {
  type RecordingFreshnessStatus,
  type RecordingRecord,
  RecordingRecordSchema,
  type RegionCode,
  type TestbenchSuiteName,
} from "@pcr/contracts";
import { load as parseYaml } from "js-yaml";

export const T_REC_MAX_DAYS = 30;
export const T_REC_MAX_HOURS = T_REC_MAX_DAYS * 24;
export const T_REC_MAX_MS = T_REC_MAX_HOURS * 3600 * 1000;
export const RECORDING_EXPIRED_LABEL = "录制过期" as const;
export const RECORDING_VALID_LABEL = "有效" as const;

export interface ActiveVendorVersionMap {
  readonly adapterVersionByVendor?: Readonly<Record<string, string>>;
  readonly modelVersionByVendor?: Readonly<Record<string, string>>;
}

export interface RecordingFreshnessEvaluation {
  readonly recordingId: string;
  readonly vendorId: string;
  readonly fixtureId: string;
  readonly regionCode: RegionCode;
  readonly freshnessStatus: RecordingFreshnessStatus;
  readonly label: typeof RECORDING_VALID_LABEL | typeof RECORDING_EXPIRED_LABEL;
  readonly usableForGating: boolean;
  readonly smokeAllowed: boolean;
  readonly ageHours: number;
  readonly reason: string;
}

function assertFiniteEpochMs(label: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
  return value;
}

export function evaluateRecordingFreshness(params: {
  readonly recording: RecordingRecord;
  readonly activeVersions?: ActiveVendorVersionMap;
  readonly nowMs?: () => number;
}): RecordingFreshnessEvaluation {
  const nowEpochMs = assertFiniteEpochMs("nowEpochMs", (params.nowMs ?? Date.now)());
  const rec = params.recording;
  const recordedAt = assertFiniteEpochMs("recorded_at_epoch_ms", rec.recorded_at_epoch_ms);
  const maxAgeHours =
    Number.isSafeInteger(rec.max_age_hours) && rec.max_age_hours > 0
      ? rec.max_age_hours
      : T_REC_MAX_HOURS;
  const maxAgeMs = maxAgeHours * 3600 * 1000;
  const ageMs = Math.max(0, nowEpochMs - recordedAt);
  const ageHours = Math.floor(ageMs / (3600 * 1000));

  const expectedAdapter = params.activeVersions?.adapterVersionByVendor?.[rec.vendor_id];
  const expectedModel = params.activeVersions?.modelVersionByVendor?.[rec.vendor_id];
  const adapterChanged =
    (expectedAdapter !== undefined && expectedAdapter !== rec.adapter_version) ||
    (expectedModel !== undefined && expectedModel !== rec.model_or_voice_version);

  if (adapterChanged) {
    return {
      recordingId: rec.recording_id,
      vendorId: rec.vendor_id,
      fixtureId: rec.fixture_id,
      regionCode: rec.region_code,
      freshnessStatus: "adapter_changed",
      label: RECORDING_EXPIRED_LABEL,
      usableForGating: false,
      smokeAllowed: true,
      ageHours,
      reason: `${RECORDING_EXPIRED_LABEL}: 厂商适配器或模型版本已变更`,
    };
  }

  const expiredByAge = ageMs > maxAgeMs || nowEpochMs > rec.expires_at_epoch_ms;
  if (expiredByAge) {
    return {
      recordingId: rec.recording_id,
      vendorId: rec.vendor_id,
      fixtureId: rec.fixture_id,
      regionCode: rec.region_code,
      freshnessStatus: "expired",
      label: RECORDING_EXPIRED_LABEL,
      usableForGating: false,
      smokeAllowed: true,
      ageHours,
      reason: `${RECORDING_EXPIRED_LABEL}: 录制已超过 ${T_REC_MAX_DAYS} 天有效期`,
    };
  }

  return {
    recordingId: rec.recording_id,
    vendorId: rec.vendor_id,
    fixtureId: rec.fixture_id,
    regionCode: rec.region_code,
    freshnessStatus: "fresh",
    label: RECORDING_VALID_LABEL,
    usableForGating: true,
    smokeAllowed: true,
    ageHours,
    reason: RECORDING_VALID_LABEL,
  };
}

export function canUseReplayForGateSuite(params: {
  readonly suiteName: TestbenchSuiteName;
  readonly evaluations: readonly RecordingFreshnessEvaluation[];
}): {
  readonly allowed: boolean;
  readonly statusLabel: "有效" | "录制过期";
  readonly expiredRecordingIds: readonly string[];
} {
  const expiredIds = params.evaluations
    .filter((item) => !item.usableForGating)
    .map((item) => item.recordingId);
  if (expiredIds.length === 0) {
    return { allowed: true, statusLabel: RECORDING_VALID_LABEL, expiredRecordingIds: [] };
  }
  return {
    allowed: params.suiteName === "smoke",
    statusLabel: RECORDING_EXPIRED_LABEL,
    expiredRecordingIds: expiredIds,
  };
}

function tryParseRecordingFile(fullPath: string, fileName: string): RecordingRecord | null {
  const isJson = fileName.endsWith(".json");
  const isYaml = fileName.endsWith(".yaml") || fileName.endsWith(".yml");
  if (!isJson && !isYaml) {
    return null;
  }
  const raw = fs.readFileSync(fullPath, "utf8");
  const data = isJson ? JSON.parse(raw) : parseYaml(raw);
  const parsed = RecordingRecordSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export function loadRecordingStoreFromDir(recordingsDir: string): RecordingRecord[] {
  if (!fs.existsSync(recordingsDir)) {
    return [];
  }
  const entries = fs.readdirSync(recordingsDir, { withFileTypes: true });
  const loaded: RecordingRecord[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const rec = tryParseRecordingFile(path.join(recordingsDir, entry.name), entry.name);
    if (rec !== null) {
      loaded.push(rec);
    }
  }
  return loaded;
}
