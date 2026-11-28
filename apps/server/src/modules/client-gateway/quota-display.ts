import type { QuotaReferenceRateItem, TierCode } from "@pcr/contracts";

/**
 * Compute clamped integer remaining quota percentage in [0, 100].
 * Negative or zero remaining millicredits always map to 0%.
 */
export function computeRemainingQuotaPct(remainingMc: number, grantedMc: number): number {
  if (!Number.isFinite(remainingMc) || !Number.isFinite(grantedMc) || grantedMc <= 0) {
    return 0;
  }
  if (remainingMc <= 0) {
    return 0;
  }
  const rawPct = Math.round((remainingMc / grantedMc) * 100);
  return Math.max(0, Math.min(100, rawPct));
}

/**
 * Compute the next UTC natural-month reset timestamp in epoch milliseconds.
 */
export function computeNextQuotaResetEpochMs(nowEpochMs: number): number {
  const safeNow = Number.isFinite(nowEpochMs) && nowEpochMs >= 0 ? nowEpochMs : Date.now();
  const date = new Date(safeNow);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 0, 0, 0, 0);
}

/**
 * Build tier-calibrated reference consumption rates displayed in the client Quota Guide.
 */
export function buildQuotaReferenceRatesForTier(tier: TierCode): QuotaReferenceRateItem[] {
  const ttsRate = tier === "PRO" ? 1.5 : 1.0;
  const textRate = tier === "PRO" ? 0.3 : 0.2;
  const translationRate = 0.4;
  return [
    { category: "TTS", points_per_unit: ttsRate, unit_key: "PER_AUDIO_MIN" },
    { category: "TRANSLATION", points_per_unit: translationRate, unit_key: "PER_1K_CHARS" },
    { category: "TEXT_GENERATION", points_per_unit: textRate, unit_key: "PER_POST" },
  ];
}
