import { WorkbenchApiError } from "@/lib/api-client";
import type { CurrencyCode, TtsAuditionResponse } from "@/types/workbench";

export function resolveAuditionPlayableUrl(res: TtsAuditionResponse): string {
  if (res.audio_base64 && res.audio_base64.length > 0) {
    return `data:${res.mime_type || "audio/wav"};base64,${res.audio_base64}`;
  }
  return res.audio_url;
}

export function formatClientError(err: unknown, fallback = "请求执行失败"): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : fallback;
}

export function formatQuotaMs(quotaMs: number): string {
  if (quotaMs <= 0) {
    return "0 ms (已耗尽)";
  }
  if (quotaMs < 60_000) {
    return `${quotaMs.toLocaleString()} ms (${(quotaMs / 1000).toFixed(1)} s)`;
  }
  const minutes = quotaMs / 60_000;
  if (minutes < 120) {
    return `${quotaMs.toLocaleString()} ms (${minutes.toFixed(1)} min)`;
  }
  const hours = quotaMs / 3_600_000;
  return `${quotaMs.toLocaleString()} ms (${hours.toFixed(1)} h)`;
}

export function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) {
    return `${Math.round(durationMs)} ms`;
  }
  return `${(durationMs / 1000).toFixed(2)} s (${Math.round(durationMs)} ms)`;
}

export function formatReadableDurationShort(durationMs: number, zeroLabel = "0 秒"): string {
  if (durationMs <= 0) {
    return zeroLabel;
  }
  if (durationMs >= 3_600_000) {
    return `${(durationMs / 3_600_000).toFixed(1)} 小时`;
  }
  if (durationMs >= 60_000) {
    return `${(durationMs / 60_000).toFixed(1)} 分钟`;
  }
  return `${(durationMs / 1000).toFixed(1)} 秒`;
}

export function formatBytes(sizeBytes: number): string {
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }
  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDualCurrencyFromCny(
  amountCny: number,
  usdToCnyRate = 7.2,
  primaryCurrency: CurrencyCode = "CNY",
): string {
  const safeRate = usdToCnyRate > 0 ? usdToCnyRate : 7.2;
  const amountUsd = amountCny / safeRate;
  if (primaryCurrency === "USD") {
    return `$${amountUsd.toFixed(5)} (¥${amountCny.toFixed(4)})`;
  }
  return `¥${amountCny.toFixed(4)} ($${amountUsd.toFixed(5)})`;
}

export function computePercentileMs(
  sortedLatenciesMs: readonly number[],
  percentile: number,
): number {
  if (sortedLatenciesMs.length === 0) {
    return 0;
  }
  const clamped = Math.min(100, Math.max(0, percentile));
  const idx = Math.min(
    sortedLatenciesMs.length - 1,
    Math.max(0, Math.ceil((clamped / 100) * sortedLatenciesMs.length) - 1),
  );
  return sortedLatenciesMs[idx] ?? 0;
}
