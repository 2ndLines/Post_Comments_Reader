import type { BadgeVariant } from "@/components/ui/badge.tsx";
import { EVIDENCE_MODE_LABELS } from "@pcr/ui";
import type {
  AsrDiffHunkDto,
  EvidenceLevel,
  PipelineStage,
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
  const safeUsed = Math.max(0, Math.trunc(usedMicros));
  const safeCap = Math.max(0, Math.trunc(capMicros));
  const remaining = Math.max(0, safeCap - safeUsed);
  const percent = safeCap > 0 ? Math.min(100, Math.round((safeUsed / safeCap) * 100)) : 100;
  return {
    percent,
    usedLabel: formatMicrosAsUsdZh(safeUsed),
    capLabel: formatMicrosAsUsdZh(safeCap),
    remainingLabel: formatMicrosAsUsdZh(remaining),
  };
}
