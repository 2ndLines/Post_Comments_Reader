import crypto from "node:crypto";
import type { RegionCode } from "@pcr/contracts";

export interface WatermarkSpec {
  readonly regionCode: RegionCode;
  readonly contentId: string;
  readonly regionWatermarkProfile: string;
  readonly metadataCommentTag: string;
  readonly metadataDescriptionTag: string;
  readonly markerFrequencyHz: number;
  readonly markerAmplitudeLinear: number;
}

export interface PostLimiterFilterGraphOptions {
  readonly gainDb: number;
  readonly peakLimitDbtp: number;
  readonly sampleRateHz: number;
  readonly watermark: WatermarkSpec;
}

/**
 * Headroom below peakLimitDbtp before 4x-oversampled limiting + AAC encoding so
 * EBU R128 true peak remains strictly <= peakLimitDbtp (-1.0 dBTP) even on +10 dB clipped inputs.
 */
const AAC_TRUE_PEAK_HEADROOM_DB = 2.2;
const ALIMITER_MIN_LINEAR = 0.0625;
const ALIMITER_MAX_LINEAR = 1.0;
const TRUE_PEAK_OVERSAMPLE_FACTOR = 4;

export function buildRegionWatermarkProfile(regionCode: RegionCode): string {
  return regionCode === "CN-Region" ? "CN-Region:deep_synthesis_v1" : "Global-Region:disclosure_v1";
}

function sanitizeMetadataComponent(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._:-]/g, "_").slice(0, 128);
}

export function buildWatermarkSpec(regionCode: RegionCode, contentId: string): WatermarkSpec {
  const safeContentId = sanitizeMetadataComponent(contentId) || "unknown";
  const profile = buildRegionWatermarkProfile(regionCode);
  const metadataCommentTag = `pcr_synthetic_v1:${regionCode}:${safeContentId}`;
  const digestHex = crypto
    .createHash("sha256")
    .update(`${profile}|${metadataCommentTag}`)
    .digest("hex");
  const freqSeed = Number.parseInt(digestHex.slice(0, 4), 16);
  const baseFreqHz = regionCode === "CN-Region" ? 10_200 : 10_600;
  const markerFrequencyHz = baseFreqHz + (freqSeed % 600);
  const markerAmplitudeLinear = regionCode === "CN-Region" ? 0.0004 : 0.0003;
  const metadataDescriptionTag = `ai_generated=true;profile=${profile};digest=${digestHex.slice(0, 16)}`;

  return {
    regionCode,
    contentId: safeContentId,
    regionWatermarkProfile: profile,
    metadataCommentTag,
    metadataDescriptionTag,
    markerFrequencyHz,
    markerAmplitudeLinear,
  };
}

export function computePreAacLimiterLinearThreshold(peakLimitDbtp: number): number {
  const normalizedPeak = Number.isFinite(peakLimitDbtp) ? peakLimitDbtp : -1.0;
  const safePeakDbtp = Math.min(-1.0, normalizedPeak);
  const targetDb = safePeakDbtp - AAC_TRUE_PEAK_HEADROOM_DB;
  const linear = 10 ** (targetDb / 20);
  return Math.min(ALIMITER_MAX_LINEAR, Math.max(ALIMITER_MIN_LINEAR, linear));
}

/**
 * Builds a single-pass FFmpeg filter_complex graph:
 * 1) Applies offline calibrated fixed gain `volume=<gainDb>dB`
 * 2) Applies single-pass true-peak limiter (`alimiter=...:level=false:latency=true`)
 * 3) Mixes deterministic subtle high-band watermark AFTER limiting so watermark is never clipped.
 */
export function buildPostLimiterFilterGraph(opts: PostLimiterFilterGraphOptions): string {
  const safeGainDb = Number.isFinite(opts.gainDb) ? Number(opts.gainDb.toFixed(3)) : 0;
  const linearLimit = computePreAacLimiterLinearThreshold(opts.peakLimitDbtp).toFixed(4);
  const amp = opts.watermark.markerAmplitudeLinear.toFixed(5);
  const freq = opts.watermark.markerFrequencyHz;
  const sr = opts.sampleRateHz;
  const oversampledSr = sr * TRUE_PEAK_OVERSAMPLE_FACTOR;

  return [
    `[0:a]aformat=sample_fmts=fltp:channel_layouts=mono,volume=${safeGainDb}dB,aresample=${oversampledSr},alimiter=limit=${linearLimit}:attack=0.1:release=50:level=false:latency=true,aresample=${sr}[lim]`,
    `aevalsrc=${amp}*sin(2*PI*${freq}*t):s=${sr}:c=mono[wm]`,
    "[lim][wm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[out]",
  ].join(";");
}
