import {
  type ClientGateTagResult,
  type ClientResultsRecord,
  type RecordingRecord,
  type RegionCode,
  type TestbenchGateId,
  TestbenchGateIdSchema,
} from "@pcr/contracts";
import type { ClientGateTagLookup } from "./types.ts";

export const DEFAULT_CLIENT_FRESH_DAYS = 7;
export const DEFAULT_REC_MAX_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface RecordingFreshnessSummary {
  readonly totalCount: number;
  readonly freshCount: number;
  readonly expiredCount: number;
  readonly expiredIds: readonly string[];
  readonly reasons: readonly string[];
}

function isRecordingStale(
  rec: RecordingRecord,
  nowEpochMs: number,
  maxAgeMs: number,
  expectedAdapterVersion?: string,
  expectedModelVersion?: string,
): string | null {
  if (rec.freshness_status !== "fresh") {
    return `录制过期(${rec.recording_id}): status=${rec.freshness_status}`;
  }
  if (
    !Number.isSafeInteger(rec.recorded_at_epoch_ms) ||
    !Number.isSafeInteger(rec.expires_at_epoch_ms)
  ) {
    return `录制过期(${rec.recording_id}): invalid timestamps`;
  }
  if (rec.expires_at_epoch_ms <= nowEpochMs || nowEpochMs - rec.recorded_at_epoch_ms > maxAgeMs) {
    return `录制过期(${rec.recording_id}): exceeded T_rec_max`;
  }
  if (expectedAdapterVersion !== undefined && rec.adapter_version !== expectedAdapterVersion) {
    return `录制过期(${rec.recording_id}): adapter changed (${rec.adapter_version} != ${expectedAdapterVersion})`;
  }
  if (expectedModelVersion !== undefined && rec.model_or_voice_version !== expectedModelVersion) {
    return `录制过期(${rec.recording_id}): model changed (${rec.model_or_voice_version} != ${expectedModelVersion})`;
  }
  return null;
}

export function checkRecordingsFreshness(params: {
  readonly recordings: readonly RecordingRecord[];
  readonly regionCode: RegionCode;
  readonly nowEpochMs: number;
  readonly maxDays?: number;
  readonly expectedAdapterVersion?: string;
  readonly expectedModelVersion?: string;
}): RecordingFreshnessSummary {
  if (!Number.isSafeInteger(params.nowEpochMs) || params.nowEpochMs < 0) {
    throw new RangeError("nowEpochMs must be a non-negative safe integer");
  }
  const maxDays = params.maxDays ?? DEFAULT_REC_MAX_DAYS;
  const maxAgeMs = maxDays * MS_PER_DAY;
  const scoped = params.recordings.filter((r) => r.region_code === params.regionCode);
  const expiredIds: string[] = [];
  const reasons: string[] = [];

  for (const rec of scoped) {
    const reason = isRecordingStale(
      rec,
      params.nowEpochMs,
      maxAgeMs,
      params.expectedAdapterVersion,
      params.expectedModelVersion,
    );
    if (reason !== null) {
      expiredIds.push(rec.recording_id);
      reasons.push(reason);
    }
  }

  return {
    totalCount: scoped.length,
    freshCount: scoped.length - expiredIds.length,
    expiredCount: expiredIds.length,
    expiredIds,
    reasons,
  };
}

export function checkClientResultsFreshness(params: {
  readonly records: readonly ClientResultsRecord[];
  readonly regionCode: RegionCode;
  readonly nowEpochMs: number;
  readonly maxFreshDays?: number;
  readonly expectedBuildNumber?: string;
}): ClientGateTagLookup {
  if (!Number.isSafeInteger(params.nowEpochMs) || params.nowEpochMs < 0) {
    throw new RangeError("nowEpochMs must be a non-negative safe integer");
  }
  const maxFreshDays = params.maxFreshDays ?? DEFAULT_CLIENT_FRESH_DAYS;
  const maxFreshMs = maxFreshDays * MS_PER_DAY;

  const regional = params.records
    .filter((r) => {
      if (r.region_code !== params.regionCode) {
        return false;
      }
      if (
        params.expectedBuildNumber !== undefined &&
        r.app_build_number !== params.expectedBuildNumber
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.executed_at_epoch_ms - a.executed_at_epoch_ms);

  const latest = regional[0] ?? null;
  if (latest === null) {
    return {
      fresh: false,
      stale: false,
      missing: true,
      latestRecord: null,
      byGate: new Map(),
    };
  }

  const expired =
    !Number.isSafeInteger(latest.executed_at_epoch_ms) ||
    latest.executed_at_epoch_ms > params.nowEpochMs ||
    params.nowEpochMs - latest.executed_at_epoch_ms > maxFreshMs ||
    latest.expires_at_epoch_ms <= params.nowEpochMs;

  const byGate = new Map<TestbenchGateId, ClientGateTagResult[]>();
  for (const gateRes of latest.gate_results) {
    const existing = byGate.get(gateRes.gate_id) ?? [];
    existing.push(gateRes);
    byGate.set(gateRes.gate_id, existing);
  }

  return {
    fresh: !expired,
    stale: expired,
    missing: false,
    latestRecord: latest,
    byGate,
  };
}

const TESTCASE_TAG_RE = /<testcase\b([^>]*)(?:\/>|>([\s\S]*?)<\/testcase>)/gi;
const ATTR_NAME_RE = /\bname\s*=\s*"([^"]*)"/i;
const ATTR_TIME_RE = /\btime\s*=\s*"([^"]*)"/i;
const ATTR_METRIC_RE = /\bmetric\s*=\s*"([^"]*)"/i;
const ATTR_THRESHOLD_RE = /\bthreshold\s*=\s*"([^"]*)"/i;
const GATE_BRACKET_RE = /\[(G(?:1[0-6]|[1-9]))\]/i;
const FAILURE_OR_ERROR_RE = /<(?:failure|error)\b([^>]*)>/i;

function parseOptionalFiniteNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined) {
    return fallback;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : fallback;
}

function buildParsedTestcase(attrs: string, body: string): ClientGateTagResult | null {
  const nameMatch = ATTR_NAME_RE.exec(attrs);
  const testName = nameMatch?.[1]?.trim() ?? "";
  if (!testName) {
    return null;
  }
  const gateMatch = GATE_BRACKET_RE.exec(testName);
  if (gateMatch === null || gateMatch[1] === undefined) {
    return null;
  }
  const gateParsed = TestbenchGateIdSchema.safeParse(gateMatch[1].toUpperCase());
  if (!gateParsed.success) {
    return null;
  }

  const timeSec = parseOptionalFiniteNumber(ATTR_TIME_RE.exec(attrs)?.[1], 0);
  const failureMatch = FAILURE_OR_ERROR_RE.exec(body);
  const passed = failureMatch === null;
  const metricValue = parseOptionalFiniteNumber(ATTR_METRIC_RE.exec(attrs)?.[1], passed ? 1 : 0);
  const thresholdValue = parseOptionalFiniteNumber(ATTR_THRESHOLD_RE.exec(attrs)?.[1], 1);
  const detail = passed
    ? `JUnit passed: ${testName}`
    : `JUnit failed: ${testName} (${failureMatch[1]?.trim() ?? "failure"})`;

  return {
    gate_id: gateParsed.data,
    test_case_name: testName.slice(0, 200),
    passed,
    metric_value: metricValue,
    threshold_value: thresholdValue,
    duration_ms: Math.max(0, Math.round(timeSec * 1000)),
    detail: detail.slice(0, 500),
  };
}

export function parseJunitClientResultsXml(xmlContent: string): ClientGateTagResult[] {
  const trimmed = xmlContent.trim();
  if (!trimmed.startsWith("<")) {
    throw new Error("Invalid JUnit XML: content must start with '<'");
  }
  const results: ClientGateTagResult[] = [];
  TESTCASE_TAG_RE.lastIndex = 0;
  let match = TESTCASE_TAG_RE.exec(trimmed);
  while (match !== null) {
    const item = buildParsedTestcase(match[1] ?? "", match[2] ?? "");
    if (item !== null) {
      results.push(item);
    }
    match = TESTCASE_TAG_RE.exec(trimmed);
  }
  if (results.length === 0) {
    throw new Error("Invalid JUnit XML: no <testcase> entries with [G1]-[G16] gate tags found");
  }
  return results;
}
