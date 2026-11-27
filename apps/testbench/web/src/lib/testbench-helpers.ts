import type { BadgeVariant } from "@/components/ui/badge.tsx";
import { EVIDENCE_MODE_LABELS } from "@pcr/ui";
import type { TestbenchFixtureSummary } from "./api/run.ts";
import type {
  AsrDiffHunkDto,
  EvidenceLevel,
  PipelineStage,
  RegionCode,
  StageTraceItem,
} from "./testbench-types.ts";

export interface EvidenceBadgeMeta {
  readonly level: EvidenceLevel;
  readonly rank: number;
  readonly label: string;
  readonly description: string;
  readonly variant: BadgeVariant;
}

const EVIDENCE_META_MAP: Readonly<Record<EvidenceLevel, EvidenceBadgeMeta>> = {
  MOCK: {
    level: "MOCK",
    rank: 1,
    label: EVIDENCE_MODE_LABELS.MOCK,
    description: "离线确定性模拟适配，不发起外部厂商网络调用",
    variant: "secondary",
  },
  REPLAY: {
    level: "REPLAY",
    rank: 2,
    label: EVIDENCE_MODE_LABELS.REPLAY,
    description: "使用已录制厂商响应回放校验完整流水线",
    variant: "cool",
  },
  LIVE: {
    level: "LIVE",
    rank: 3,
    label: EVIDENCE_MODE_LABELS.LIVE,
    description: "在三级预算保护下调用预发真实厂商接口",
    variant: "warn",
  },
  DEVICE: {
    level: "DEVICE",
    rank: 4,
    label: EVIDENCE_MODE_LABELS.DEVICE,
    description: "端到端苹果移动端真机与模拟器声学回放校验",
    variant: "ok",
  },
};

export function getEvidenceBadgeMeta(level: EvidenceLevel): EvidenceBadgeMeta {
  return EVIDENCE_META_MAP[level];
}

export const TTFA_TARGET_MARKERS_MS = {
  cachedMs: 300,
  sameLangMs: 1500,
  crossLangMs: 2800,
} as const;

export const DEFAULT_RUN_BUDGET_CAP_MICROS = 1_000_000;
export const DEFAULT_CER_MAX = 0.05;
export const TARGET_LUFS = -16.0;
export const LUFS_TOLERANCE = 1.0;
export const MAX_TRUE_PEAK_DBTP = -1.0;
export const BLOB_DOWNLOAD_REVOKE_DELAY_MS = 1500;

export interface TimelineBarItem {
  readonly stage: PipelineStage;
  readonly status: StageTraceItem["status"];
  readonly durationMs: number;
  readonly offsetMs: number;
  readonly leftPercent: number;
  readonly widthPercent: number;
  readonly isBlocked: boolean;
  readonly isStoppedHook: boolean;
  readonly blockedReason: string | null;
}

export interface TimelineGeometry {
  readonly totalDurationMs: number;
  readonly bars: readonly TimelineBarItem[];
}

export function computeTimelineBars(
  traces: readonly StageTraceItem[],
  stoppedAt: PipelineStage | null = null,
): TimelineGeometry {
  const sumMs = traces.reduce((acc, item) => acc + Math.max(0, item.duration_ms), 0);
  const scaleMs = Math.max(1, sumMs);
  let cursorMs = 0;

  const bars: TimelineBarItem[] = traces.map((trace) => {
    const durationMs = Math.max(0, trace.duration_ms);
    const offsetMs = cursorMs;
    cursorMs += durationMs;
    const rawWidth = (durationMs / scaleMs) * 100;
    const widthPercent = durationMs > 0 ? Math.max(2, Math.min(100, rawWidth)) : 1.5;
    const leftPercent = Math.min(100 - widthPercent, (offsetMs / scaleMs) * 100);

    return {
      stage: trace.stage,
      status: trace.status,
      durationMs,
      offsetMs,
      leftPercent,
      widthPercent,
      isBlocked: trace.status === "BLOCKED" || trace.status === "FAILED",
      isStoppedHook: stoppedAt !== null && trace.stage === stoppedAt,
      blockedReason: trace.blocked_reason,
    };
  });

  return { totalDurationMs: sumMs, bars };
}

export interface AsrDiffSummary {
  readonly equalChars: number;
  readonly insertChars: number;
  readonly deleteChars: number;
  readonly substituteChars: number;
}

export function summarizeAsrDiffHunks(hunks: readonly AsrDiffHunkDto[]): AsrDiffSummary {
  let equalChars = 0;
  let insertChars = 0;
  let deleteChars = 0;
  let substituteChars = 0;

  for (const hunk of hunks) {
    if (hunk.op === "equal") {
      equalChars += Array.from(hunk.expected).length;
    } else if (hunk.op === "insert") {
      insertChars += Array.from(hunk.actual).length;
    } else if (hunk.op === "delete") {
      deleteChars += Array.from(hunk.expected).length;
    } else {
      substituteChars += Array.from(hunk.expected).length;
    }
  }

  return { equalChars, insertChars, deleteChars, substituteChars };
}

export function formatCerPercent(cer: number): string {
  const clamped = Number.isFinite(cer) ? Math.max(0, cer) : 0;
  return `${(clamped * 100).toFixed(2)}%`;
}

export function formatMicrosAsUsdZh(amountMicros: number): string {
  if (!Number.isFinite(amountMicros)) {
    return "--";
  }
  const truncated = Math.trunc(amountMicros);
  const sign = truncated < 0 ? "-" : "";
  const abs = Math.abs(truncated);
  const usd = abs / 1_000_000;
  return `${sign}$${usd.toFixed(4)} 美元`;
}

export interface MicrosBudgetDisplay {
  readonly percent: number;
  readonly usedLabel: string;
  readonly capLabel: string;
  readonly remainingLabel: string;
}

export function formatMicrosRatio(usedMicros: number, capMicros: number): MicrosBudgetDisplay {
  const safeUsed = Number.isFinite(usedMicros) ? Math.max(0, Math.trunc(usedMicros)) : 0;
  const safeCap = Number.isFinite(capMicros) ? Math.max(0, Math.trunc(capMicros)) : 0;
  const remaining = Math.max(0, safeCap - safeUsed);
  const percent = safeCap > 0 ? Math.min(100, Math.round((safeUsed / safeCap) * 100)) : 100;
  return {
    percent,
    usedLabel: formatMicrosAsUsdZh(safeUsed),
    capLabel: formatMicrosAsUsdZh(safeCap),
    remainingLabel: formatMicrosAsUsdZh(remaining),
  };
}

export function requiresBudgetConfirmation(estimatedMicros: number, capMicros: number): boolean {
  if (!Number.isFinite(estimatedMicros) || !Number.isFinite(capMicros)) {
    return true;
  }
  return estimatedMicros > capMicros;
}

export interface LoudnessThresholdEvaluation {
  readonly lufsOk: boolean;
  readonly truePeakOk: boolean;
  readonly overallOk: boolean;
}

export function evaluateLoudnessThresholds(
  lufs: number,
  truePeakDbtp: number,
): LoudnessThresholdEvaluation {
  const lufsOk = Number.isFinite(lufs) && Math.abs(lufs - TARGET_LUFS) <= LUFS_TOLERANCE;
  const truePeakOk = Number.isFinite(truePeakDbtp) && truePeakDbtp <= MAX_TRUE_PEAK_DBTP;
  return {
    lufsOk,
    truePeakOk,
    overallOk: lufsOk && truePeakOk,
  };
}

export interface VoiceSequenceEntry {
  readonly seq: number;
  readonly authorId: string;
  readonly voiceSlot: string;
}

export interface VoiceAdjacencyCollision {
  readonly previousSeq: number;
  readonly currentSeq: number;
  readonly voiceSlot: string;
}

export function detectVoiceSlotAdjacencyCollisions(
  sequence: readonly VoiceSequenceEntry[],
): readonly VoiceAdjacencyCollision[] {
  const collisions: VoiceAdjacencyCollision[] = [];
  for (let i = 1; i < sequence.length; i += 1) {
    const prev = sequence[i - 1];
    const curr = sequence[i];
    if (!prev || !curr) {
      continue;
    }
    if (prev.authorId !== curr.authorId && prev.voiceSlot === curr.voiceSlot) {
      collisions.push({
        previousSeq: prev.seq,
        currentSeq: curr.seq,
        voiceSlot: curr.voiceSlot,
      });
    }
  }
  return collisions;
}

export function filterVisibleFixturesByRegion(
  fixtures: readonly TestbenchFixtureSummary[],
  regionCode: RegionCode,
): readonly TestbenchFixtureSummary[] {
  if (regionCode === "Global-Region") {
    return fixtures.filter((fix) => fix.category !== "cn_violation");
  }
  return fixtures;
}

function encodeLengthPrefixedUtf8Bytes(text: string): Uint8Array {
  const encoder = new TextEncoder();
  const utf8 = encoder.encode(text);
  const out = new Uint8Array(4 + utf8.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, utf8.byteLength, false);
  out.set(utf8, 4);
  return out;
}

function toHexLower(bytes: ArrayBuffer): string {
  const arr = new Uint8Array(bytes);
  let hex = "";
  for (const b of arr) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function computeUnitHashV2Browser(input: {
  readonly unitId: string;
  readonly authorId: string;
  readonly cleanText: string;
}): Promise<string> {
  const part1 = encodeLengthPrefixedUtf8Bytes(input.unitId);
  const part2 = encodeLengthPrefixedUtf8Bytes(input.authorId);
  const part3 = encodeLengthPrefixedUtf8Bytes(input.cleanText);
  const total = new Uint8Array(part1.byteLength + part2.byteLength + part3.byteLength);
  total.set(part1, 0);
  total.set(part2, part1.byteLength);
  total.set(part3, part1.byteLength + part2.byteLength);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", total);
  return toHexLower(digest);
}

export function computeWaveformBarsFromBytes(
  audioBytes: Uint8Array,
  bucketCount = 32,
): readonly number[] {
  const safeCount = Math.max(8, Math.min(64, Math.trunc(bucketCount)));
  if (audioBytes.byteLength === 0) {
    return Array.from({ length: safeCount }, () => 15);
  }
  const step = Math.max(1, Math.floor(audioBytes.byteLength / safeCount));
  const bars: number[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const sample = audioBytes[(i * step) % audioBytes.byteLength] ?? 0;
    const normalized = Math.max(
      12,
      Math.min(100, Math.round((Math.abs(sample - 128) / 128) * 100)),
    );
    bars.push(normalized);
  }
  return bars;
}

export function buildMarkdownCompareReport(result: {
  readonly compare_id: string;
  readonly kind: string;
  readonly baseline_id: string;
  readonly candidate_id: string;
  readonly latency_p50_delta_ms: number;
  readonly latency_p95_delta_ms: number;
  readonly cost_delta_micros: number;
  readonly utterance_diff_count: number;
  readonly markdown_report?: string;
}): string {
  if (result.markdown_report && result.markdown_report.trim().length > 0) {
    return result.markdown_report;
  }
  return [
    `# 对比报告 (${result.compare_id})`,
    "",
    `- 对比类型: ${result.kind}`,
    `- 对照基线: ${result.baseline_id}`,
    `- 候选目标: ${result.candidate_id}`,
    `- 50 分位延迟变化: ${result.latency_p50_delta_ms} 毫秒`,
    `- 95 分位延迟变化: ${result.latency_p95_delta_ms} 毫秒`,
    `- 美元换算花费变化: ${formatMicrosAsUsdZh(result.cost_delta_micros)}`,
    `- 成句输出差异数: ${result.utterance_diff_count}`,
  ].join("\n");
}

export function triggerBlobTextDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  globalThis.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, BLOB_DOWNLOAD_REVOKE_DELAY_MS);
}
