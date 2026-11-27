import crypto from "node:crypto";
import path from "node:path";
import { type VoicesConfig, VoicesConfigSchema } from "@pcr/config-schema";
import type { RegionCode } from "@pcr/contracts";
import { loadYamlConfigFile, resolveDefaultConfigDir } from "@pcr/server";
import { dump as dumpYaml } from "js-yaml";

export const DEFAULT_TARGET_LOUDNESS_LUFS = -16.0;
export const DEFAULT_MAX_PEAK_LIMIT_DBTP = -1.0;
export const SAFE_MIN_GAIN_DB = -12.0;
export const SAFE_MAX_GAIN_DB = 12.0;
const HARD_MAX_PEAK_LIMIT_DBTP = -1.0;
const HARD_MIN_PEAK_LIMIT_DBTP = -6.0;
const DIFF_CONTEXT_LINES = 3;

export interface VoiceLoudnessSample {
  readonly voiceId: string;
  readonly resolvedVoiceId: string;
  readonly providerId?: string;
  readonly measuredLufs: number;
  readonly measuredTruePeakDbtp: number;
}

export interface LoudnessCalibrationInput {
  readonly baseConfig: VoicesConfig;
  readonly samples: readonly VoiceLoudnessSample[];
  readonly targetLoudnessLufs?: number;
  readonly maxPeakLimitDbtp?: number;
  readonly minGainDb?: number;
  readonly maxGainDb?: number;
}

export interface VoiceCalibrationRecommendation {
  readonly voiceId: string;
  readonly providerId: string;
  readonly resolvedVoiceId: string;
  readonly targetLang: string;
  readonly previousGainDb: number;
  readonly measuredLufs: number;
  readonly measuredTruePeakDbtp: number;
  readonly rawGainDb: number;
  readonly recommendedGainDb: number;
  readonly clamped: boolean;
  readonly peakLimitDbtp: number;
  readonly projectedTruePeakDbtp: number;
  readonly truePeakOvershoot: boolean;
  readonly limiterEngaged: boolean;
}

export interface LoudnessCalibrationResult {
  readonly regionCode: RegionCode;
  readonly exportRelativePath: string;
  readonly targetLoudnessLufs: number;
  readonly maxPeakLimitDbtp: number;
  readonly recommendations: readonly VoiceCalibrationRecommendation[];
  readonly unmatchedSamples: readonly VoiceLoudnessSample[];
  readonly updatedConfig: VoicesConfig;
  readonly updatedYaml: string;
  readonly diffPatch: string;
  readonly updatedYamlSha256: string;
}

export interface PrimaryBackupComparisonRow {
  readonly voiceId: string;
  readonly targetLang: string;
  readonly primaryProviderId: string;
  readonly primaryResolvedVoiceId: string;
  readonly primaryMeasuredLufs: number;
  readonly primaryRecommendedGainDb: number;
  readonly primaryTruePeakDbtp: number;
  readonly backupProviderId: string;
  readonly backupResolvedVoiceId: string;
  readonly backupMeasuredLufs: number;
  readonly backupRecommendedGainDb: number;
  readonly backupTruePeakDbtp: number;
  readonly loudnessDeltaLufs: number;
  readonly gainDeltaDb: number;
  readonly peakDeltaDbtp: number;
}

export interface PrimaryBackupLoudnessComparisonResult {
  readonly calibration: LoudnessCalibrationResult;
  readonly comparisons: readonly PrimaryBackupComparisonRow[];
  readonly comparisonDiffSummary: string;
}

interface LineDiffOp {
  readonly kind: "context" | "delete" | "insert";
  readonly line: string;
  readonly oldLineNo: number;
  readonly newLineNo: number;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clampWithFlag(
  value: number,
  min: number,
  max: number,
): { readonly value: number; readonly clamped: boolean } {
  if (value < min) {
    return { value: min, clamped: true };
  }
  if (value > max) {
    return { value: max, clamped: true };
  }
  return { value, clamped: false };
}

function assertFiniteSample(sample: VoiceLoudnessSample): void {
  if (!Number.isFinite(sample.measuredLufs) || !Number.isFinite(sample.measuredTruePeakDbtp)) {
    throw new RangeError(
      `Invalid loudness sample for ${sample.voiceId}/${sample.resolvedVoiceId}: values must be finite`,
    );
  }
}

function findMatchingSample(
  voice: VoicesConfig["voices"][number],
  samples: readonly VoiceLoudnessSample[],
  matchedIndices: Set<number>,
): VoiceLoudnessSample | null {
  for (let idx = 0; idx < samples.length; idx += 1) {
    const sample = samples[idx];
    if (sample === undefined) {
      continue;
    }
    const providerOk = sample.providerId === undefined || sample.providerId === voice.provider_id;
    if (
      sample.voiceId === voice.voice_id &&
      sample.resolvedVoiceId === voice.resolved_voice_id &&
      providerOk
    ) {
      matchedIndices.add(idx);
      return sample;
    }
  }
  return null;
}

function cellAt(dp: Int32Array, idx: number): number {
  return dp[idx] ?? 0;
}

function computeLcsValue(
  dp: Int32Array,
  cols: number,
  i: number,
  j: number,
  sameLine: boolean,
): number {
  if (sameLine) {
    return cellAt(dp, (i + 1) * cols + (j + 1)) + 1;
  }
  const down = cellAt(dp, (i + 1) * cols + j);
  const right = cellAt(dp, i * cols + (j + 1));
  return down >= right ? down : right;
}

function buildLcsMatrix(oldLines: readonly string[], newLines: readonly string[]): Int32Array {
  const m = oldLines.length;
  const n = newLines.length;
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i * cols + j] = computeLcsValue(dp, cols, i, j, oldLines[i] === newLines[j]);
    }
  }
  return dp;
}

function pickDiffStep(
  dp: Int32Array,
  cols: number,
  oldLines: readonly string[],
  newLines: readonly string[],
  i: number,
  j: number,
): { readonly op: LineDiffOp; readonly nextI: number; readonly nextJ: number } {
  const oldLine = oldLines[i] ?? "";
  const newLine = newLines[j] ?? "";
  if (oldLine === newLine) {
    return {
      op: { kind: "context", line: oldLine, oldLineNo: i + 1, newLineNo: j + 1 },
      nextI: i + 1,
      nextJ: j + 1,
    };
  }
  if (cellAt(dp, (i + 1) * cols + j) >= cellAt(dp, i * cols + (j + 1))) {
    return {
      op: { kind: "delete", line: oldLine, oldLineNo: i + 1, newLineNo: j + 1 },
      nextI: i + 1,
      nextJ: j,
    };
  }
  return {
    op: { kind: "insert", line: newLine, oldLineNo: i + 1, newLineNo: j + 1 },
    nextI: i,
    nextJ: j + 1,
  };
}

function appendTailOps(
  ops: LineDiffOp[],
  lines: readonly string[],
  startIdx: number,
  kind: "delete" | "insert",
  oldBase: number,
  newBase: number,
): void {
  for (let idx = startIdx; idx < lines.length; idx += 1) {
    const oldLineNo = kind === "delete" ? idx + 1 : oldBase + 1;
    const newLineNo = kind === "insert" ? idx + 1 : newBase + 1;
    ops.push({ kind, line: lines[idx] ?? "", oldLineNo, newLineNo });
  }
}

function computeLineDiffOps(
  oldLines: readonly string[],
  newLines: readonly string[],
): LineDiffOp[] {
  const dp = buildLcsMatrix(oldLines, newLines);
  const cols = newLines.length + 1;
  const ops: LineDiffOp[] = [];
  let i = 0;
  let j = 0;

  while (i < oldLines.length && j < newLines.length) {
    const step = pickDiffStep(dp, cols, oldLines, newLines, i, j);
    ops.push(step.op);
    i = step.nextI;
    j = step.nextJ;
  }
  appendTailOps(ops, oldLines, i, "delete", i, j);
  appendTailOps(ops, newLines, j, "insert", i, j);
  return ops;
}

function collectHunkRanges(ops: readonly LineDiffOp[]): Array<readonly [number, number]> {
  const ranges: Array<[number, number]> = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]?.kind === "context") {
      continue;
    }
    const start = Math.max(0, idx - DIFF_CONTEXT_LINES);
    const end = Math.min(ops.length - 1, idx + DIFF_CONTEXT_LINES);
    const last = ranges[ranges.length - 1];
    if (last !== undefined && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      ranges.push([start, end]);
    }
  }
  return ranges;
}

function formatHunk(ops: readonly LineDiffOp[], start: number, end: number): string[] {
  const slice = ops.slice(start, end + 1);
  const first = slice[0];
  const oldStart = first?.oldLineNo ?? 1;
  const newStart = first?.newLineNo ?? 1;
  const oldCount = slice.filter((o) => o.kind !== "insert").length;
  const newCount = slice.filter((o) => o.kind !== "delete").length;
  const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
  const body = slice.map((op) => {
    const prefix = op.kind === "delete" ? "-" : op.kind === "insert" ? "+" : " ";
    return `${prefix}${op.line}`;
  });
  return [header, ...body];
}

export function buildUnifiedDiff(relPath: string, beforeText: string, afterText: string): string {
  const oldLines = beforeText.replace(/\r\n/g, "\n").split("\n");
  const newLines = afterText.replace(/\r\n/g, "\n").split("\n");
  const ops = computeLineDiffOps(oldLines, newLines);
  const ranges = collectHunkRanges(ops);
  if (ranges.length === 0) {
    return "";
  }
  const lines = [`--- a/${relPath}`, `+++ b/${relPath}`];
  for (const [start, end] of ranges) {
    lines.push(...formatHunk(ops, start, end));
  }
  return `${lines.join("\n")}\n`;
}

export function getVoicesRelativePath(regionCode: RegionCode): string {
  return regionCode === "CN-Region" ? "voices/cn.yaml" : "voices/intl.yaml";
}

export function loadVoicesConfigForRegion(
  regionCode: RegionCode,
  configDir = resolveDefaultConfigDir(),
): VoicesConfig {
  const relPath = getVoicesRelativePath(regionCode);
  return loadYamlConfigFile(path.join(configDir, relPath), VoicesConfigSchema);
}

function assertFiniteRange(label: string, value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${label} must be finite and within [${min}, ${max}]`);
  }
  return value;
}

function resolveEffectiveBounds(input: LoudnessCalibrationInput): {
  readonly targetLoudnessLufs: number;
  readonly maxPeakLimitDbtp: number;
  readonly minGainDb: number;
  readonly maxGainDb: number;
} {
  const targetLoudnessLufs = round2(
    assertFiniteRange(
      "targetLoudnessLufs",
      input.targetLoudnessLufs ?? DEFAULT_TARGET_LOUDNESS_LUFS,
      -24,
      -10,
    ),
  );
  const maxPeakLimitDbtp = round2(
    assertFiniteRange(
      "maxPeakLimitDbtp",
      input.maxPeakLimitDbtp ?? DEFAULT_MAX_PEAK_LIMIT_DBTP,
      HARD_MIN_PEAK_LIMIT_DBTP,
      HARD_MAX_PEAK_LIMIT_DBTP,
    ),
  );
  const minGainDb = assertFiniteRange("minGainDb", input.minGainDb ?? SAFE_MIN_GAIN_DB, -24, 24);
  const maxGainDb = assertFiniteRange("maxGainDb", input.maxGainDb ?? SAFE_MAX_GAIN_DB, -24, 24);
  if (minGainDb > maxGainDb) {
    throw new RangeError("minGainDb cannot exceed maxGainDb");
  }
  return { targetLoudnessLufs, maxPeakLimitDbtp, minGainDb, maxGainDb };
}

export function calibrateVoicesConfig(input: LoudnessCalibrationInput): LoudnessCalibrationResult {
  const validatedBase = VoicesConfigSchema.parse(input.baseConfig);
  const bounds = resolveEffectiveBounds(input);
  for (const sample of input.samples) {
    assertFiniteSample(sample);
  }

  const matchedIndices = new Set<number>();
  const recommendations: VoiceCalibrationRecommendation[] = [];

  const updatedVoices = validatedBase.voices.map((voice) => {
    const sample = findMatchingSample(voice, input.samples, matchedIndices);
    const safePeakLimitDbtp = round2(
      Math.max(HARD_MIN_PEAK_LIMIT_DBTP, Math.min(voice.peak_limit_dbtp, bounds.maxPeakLimitDbtp)),
    );
    if (sample === null) {
      return { ...voice, peak_limit_dbtp: safePeakLimitDbtp };
    }

    const rawGainDb = round2(bounds.targetLoudnessLufs - sample.measuredLufs);
    const clampedResult = clampWithFlag(rawGainDb, bounds.minGainDb, bounds.maxGainDb);
    const recommendedGainDb = round2(clampedResult.value);
    const projectedTruePeakDbtp = round2(sample.measuredTruePeakDbtp + recommendedGainDb);

    recommendations.push({
      voiceId: voice.voice_id,
      providerId: voice.provider_id,
      resolvedVoiceId: voice.resolved_voice_id,
      targetLang: voice.target_lang,
      previousGainDb: voice.gain_db,
      measuredLufs: round2(sample.measuredLufs),
      measuredTruePeakDbtp: round2(sample.measuredTruePeakDbtp),
      rawGainDb,
      recommendedGainDb,
      clamped: clampedResult.clamped,
      peakLimitDbtp: safePeakLimitDbtp,
      projectedTruePeakDbtp,
      truePeakOvershoot: sample.measuredTruePeakDbtp > bounds.maxPeakLimitDbtp,
      limiterEngaged: projectedTruePeakDbtp > safePeakLimitDbtp,
    });

    return {
      ...voice,
      gain_db: recommendedGainDb,
      peak_limit_dbtp: safePeakLimitDbtp,
    };
  });

  const updatedConfig = VoicesConfigSchema.parse({
    ...validatedBase,
    target_loudness_lufs: bounds.targetLoudnessLufs,
    voices: updatedVoices,
  });

  const exportRelativePath = getVoicesRelativePath(updatedConfig.region_code);
  const baseYaml = dumpYaml(validatedBase, { lineWidth: 100, noRefs: true });
  const updatedYaml = dumpYaml(updatedConfig, { lineWidth: 100, noRefs: true });
  const diffPatch = buildUnifiedDiff(exportRelativePath, baseYaml, updatedYaml);
  const updatedYamlSha256 = crypto.createHash("sha256").update(updatedYaml, "utf8").digest("hex");
  const unmatchedSamples = input.samples.filter((_s, idx) => !matchedIndices.has(idx));

  return {
    regionCode: updatedConfig.region_code,
    exportRelativePath,
    targetLoudnessLufs: bounds.targetLoudnessLufs,
    maxPeakLimitDbtp: bounds.maxPeakLimitDbtp,
    recommendations,
    unmatchedSamples,
    updatedConfig,
    updatedYaml,
    diffPatch,
    updatedYamlSha256,
  };
}

function buildComparisonRow(
  primary: VoiceCalibrationRecommendation,
  backup: VoiceCalibrationRecommendation,
): PrimaryBackupComparisonRow {
  return {
    voiceId: primary.voiceId,
    targetLang: primary.targetLang,
    primaryProviderId: primary.providerId,
    primaryResolvedVoiceId: primary.resolvedVoiceId,
    primaryMeasuredLufs: primary.measuredLufs,
    primaryRecommendedGainDb: primary.recommendedGainDb,
    primaryTruePeakDbtp: primary.measuredTruePeakDbtp,
    backupProviderId: backup.providerId,
    backupResolvedVoiceId: backup.resolvedVoiceId,
    backupMeasuredLufs: backup.measuredLufs,
    backupRecommendedGainDb: backup.recommendedGainDb,
    backupTruePeakDbtp: backup.measuredTruePeakDbtp,
    loudnessDeltaLufs: round2(primary.measuredLufs - backup.measuredLufs),
    gainDeltaDb: round2(primary.recommendedGainDb - backup.recommendedGainDb),
    peakDeltaDbtp: round2(primary.measuredTruePeakDbtp - backup.measuredTruePeakDbtp),
  };
}

export function comparePrimaryBackupLoudness(
  input: LoudnessCalibrationInput,
): PrimaryBackupLoudnessComparisonResult {
  const calibration = calibrateVoicesConfig(input);
  const bySlot = new Map<string, VoiceCalibrationRecommendation[]>();
  for (const rec of calibration.recommendations) {
    const key = `${rec.voiceId}::${rec.targetLang}`;
    const list = bySlot.get(key) ?? [];
    list.push(rec);
    bySlot.set(key, list);
  }

  const comparisons: PrimaryBackupComparisonRow[] = [];
  for (const list of bySlot.values()) {
    const primary = list[0];
    const backup = list[1];
    if (primary !== undefined && backup !== undefined) {
      comparisons.push(buildComparisonRow(primary, backup));
    }
  }

  const comparisonLines = comparisons.map(
    (c) =>
      `${c.voiceId} (${c.targetLang}): ${c.primaryProviderId}=${c.primaryMeasuredLufs} LUFS vs ${c.backupProviderId}=${c.backupMeasuredLufs} LUFS (delta=${c.loudnessDeltaLufs} LU, gain_delta=${c.gainDeltaDb} dB)`,
  );

  return {
    calibration,
    comparisons,
    comparisonDiffSummary: comparisonLines.join("\n"),
  };
}
