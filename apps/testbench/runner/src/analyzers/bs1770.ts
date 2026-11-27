import { parseWavPcm } from "./wav-synth.ts";

export const BS1770_DEFAULT_TARGET_LUFS = -16.0;
export const BS1770_DEFAULT_TOLERANCE_LUFS = 1.0;
export const BS1770_MAX_TRUE_PEAK_DBTP = -1.0;
const ABSOLUTE_GATE_LUFS = -70.0;
const RELATIVE_GATE_OFFSET_LU = -10.0;
const SILENCE_FLOOR_LUFS = -70.0;
const SILENCE_FLOOR_DBTP = -120.0;
const TRUE_PEAK_OVERSAMPLE = 4;
const SINC_HALF_TAPS = 6;

interface BiquadCoeffs {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

export interface Bs1770AnalysisOptions {
  readonly targetLoudnessLufs?: number;
  readonly toleranceLufs?: number;
  readonly maxTruePeakDbtp?: number;
}

export interface Bs1770LoudnessResult {
  readonly integratedLufs: number;
  readonly truePeakDbtp: number;
  readonly gatedBlockCount: number;
  readonly durationMs: number;
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly targetLoudnessLufs: number;
  readonly toleranceLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly withinLufsTolerance: boolean;
  readonly truePeakOk: boolean;
  readonly passed: boolean;
}

function buildPreFilterCoeffs(sampleRateHz: number): BiquadCoeffs {
  const dbGain = 3.999843853973347;
  const f0 = 1681.974450955533;
  const q = 0.7071752369554196;
  const k = Math.tan((Math.PI * f0) / sampleRateHz);
  const vh = 10 ** (dbGain / 20);
  const vb = vh ** 0.4996667741545416;
  const denom = 1 + k / q + k * k;
  return {
    b0: (vh + (vb * k) / q + k * k) / denom,
    b1: (2 * (k * k - vh)) / denom,
    b2: (vh - (vb * k) / q + k * k) / denom,
    a1: (2 * (k * k - 1)) / denom,
    a2: (1 - k / q + k * k) / denom,
  };
}

function buildRlbHighPassCoeffs(sampleRateHz: number): BiquadCoeffs {
  const f0 = 38.13547087602444;
  const q = 0.5003270373238773;
  const k = Math.tan((Math.PI * f0) / sampleRateHz);
  const denom = 1 + k / q + k * k;
  return {
    b0: 1 / denom,
    b1: -2 / denom,
    b2: 1 / denom,
    a1: (2 * (k * k - 1)) / denom,
    a2: (1 - k / q + k * k) / denom,
  };
}

function applyBiquad(input: Float64Array, c: BiquadCoeffs): Float64Array {
  const out = new Float64Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i += 1) {
    const x0 = input[i] ?? 0;
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function applyKWeighting(samples: Float64Array, sampleRateHz: number): Float64Array {
  const stage1 = applyBiquad(samples, buildPreFilterCoeffs(sampleRateHz));
  return applyBiquad(stage1, buildRlbHighPassCoeffs(sampleRateHz));
}

function computeShortSignalEnergy(
  kWeightedChannels: readonly Float64Array[],
  frameCount: number,
): number[] {
  let totalEnergy = 0;
  for (const ch of kWeightedChannels) {
    let sumSq = 0;
    for (let i = 0; i < frameCount; i += 1) {
      const s = ch[i] ?? 0;
      sumSq += s * s;
    }
    totalEnergy += sumSq / Math.max(1, frameCount);
  }
  return totalEnergy > 0 ? [totalEnergy] : [];
}

function computeSingleBlockEnergy(
  kWeightedChannels: readonly Float64Array[],
  start: number,
  blockLen: number,
): number {
  let blockSum = 0;
  for (const ch of kWeightedChannels) {
    let sumSq = 0;
    for (let i = start; i < start + blockLen; i += 1) {
      const s = ch[i] ?? 0;
      sumSq += s * s;
    }
    blockSum += sumSq / blockLen;
  }
  return blockSum;
}

function computeChannelBlockMeanSquares(
  kWeightedChannels: readonly Float64Array[],
  sampleRateHz: number,
): number[] {
  const frameCount = kWeightedChannels[0]?.length ?? 0;
  const blockLen = Math.max(1, Math.round(0.4 * sampleRateHz));
  const hopLen = Math.max(1, Math.round(0.1 * sampleRateHz));
  if (frameCount < blockLen) {
    return computeShortSignalEnergy(kWeightedChannels, frameCount);
  }
  const blockEnergies: number[] = [];
  for (let start = 0; start + blockLen <= frameCount; start += hopLen) {
    blockEnergies.push(computeSingleBlockEnergy(kWeightedChannels, start, blockLen));
  }
  return blockEnergies;
}

function energyToLufs(energy: number): number {
  if (!Number.isFinite(energy) || energy <= 1e-12) {
    return SILENCE_FLOOR_LUFS;
  }
  return -0.691 + 10 * Math.log10(energy);
}

function computeGatedLoudness(blockEnergies: readonly number[]): {
  readonly integratedLufs: number;
  readonly gatedBlockCount: number;
} {
  const absThresholdEnergy = 10 ** ((ABSOLUTE_GATE_LUFS + 0.691) / 10);
  const absGated = blockEnergies.filter((z) => z >= absThresholdEnergy);
  if (absGated.length === 0) {
    return { integratedLufs: SILENCE_FLOOR_LUFS, gatedBlockCount: 0 };
  }

  const absMean = absGated.reduce((acc, z) => acc + z, 0) / absGated.length;
  const relThresholdLufs = energyToLufs(absMean) + RELATIVE_GATE_OFFSET_LU;
  const relThresholdEnergy = 10 ** ((relThresholdLufs + 0.691) / 10);
  const relGated = absGated.filter((z) => z >= relThresholdEnergy);
  if (relGated.length === 0) {
    return { integratedLufs: SILENCE_FLOOR_LUFS, gatedBlockCount: 0 };
  }

  const finalMean = relGated.reduce((acc, z) => acc + z, 0) / relGated.length;
  return {
    integratedLufs: Number(energyToLufs(finalMean).toFixed(3)),
    gatedBlockCount: relGated.length,
  };
}

function buildPhaseKernel(phaseIndex: number): Float64Array {
  const tapCount = SINC_HALF_TAPS * 2;
  const kernel = new Float64Array(tapCount);
  const phaseOffset = phaseIndex / TRUE_PEAK_OVERSAMPLE;
  let sum = 0;
  for (let n = 0; n < tapCount; n += 1) {
    const x = n - (SINC_HALF_TAPS - 1) - phaseOffset;
    const sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const windowPos = (n + 0.5) / tapCount;
    const hann = 0.5 * (1 - Math.cos(2 * Math.PI * windowPos));
    const coeff = sinc * hann;
    kernel[n] = coeff;
    sum += coeff;
  }
  if (Math.abs(sum) > 1e-9) {
    for (let n = 0; n < tapCount; n += 1) {
      kernel[n] = (kernel[n] ?? 0) / sum;
    }
  }
  return kernel;
}

const POLYPHASE_KERNELS: readonly Float64Array[] = [
  buildPhaseKernel(0),
  buildPhaseKernel(1),
  buildPhaseKernel(2),
  buildPhaseKernel(3),
];

function evalPolyphaseSample(samples: Float64Array, index: number, kernel: Float64Array): number {
  let interp = 0;
  for (let tap = 0; tap < kernel.length; tap += 1) {
    const srcIdx = index - (SINC_HALF_TAPS - 1) + tap;
    const s = srcIdx >= 0 && srcIdx < samples.length ? (samples[srcIdx] ?? 0) : 0;
    interp += s * (kernel[tap] ?? 0);
  }
  return Math.abs(interp);
}

function measureChannelTruePeakLinear(samples: Float64Array): number {
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i += 1) {
    maxAbs = Math.max(maxAbs, Math.abs(samples[i] ?? 0));
    for (let p = 1; p < TRUE_PEAK_OVERSAMPLE; p += 1) {
      const kernel = POLYPHASE_KERNELS[p];
      if (kernel !== undefined) {
        maxAbs = Math.max(maxAbs, evalPolyphaseSample(samples, i, kernel));
      }
    }
  }
  return maxAbs;
}

function deinterleaveChannels(samples: Float64Array, channels: number): Float64Array[] {
  if (channels <= 1) {
    return [samples];
  }
  const frames = Math.floor(samples.length / channels);
  const result = Array.from({ length: channels }, () => new Float64Array(frames));
  for (let f = 0; f < frames; f += 1) {
    for (let c = 0; c < channels; c += 1) {
      const chArr = result[c];
      if (chArr !== undefined) {
        chArr[f] = samples[f * channels + c] ?? 0;
      }
    }
  }
  return result;
}

function assertFiniteBs1770Bounds(options: Bs1770AnalysisOptions): {
  readonly targetLoudnessLufs: number;
  readonly toleranceLufs: number;
  readonly maxTruePeakDbtp: number;
} {
  const targetLoudnessLufs = options.targetLoudnessLufs ?? BS1770_DEFAULT_TARGET_LUFS;
  const toleranceLufs = options.toleranceLufs ?? BS1770_DEFAULT_TOLERANCE_LUFS;
  const maxTruePeakDbtp = options.maxTruePeakDbtp ?? BS1770_MAX_TRUE_PEAK_DBTP;
  if (
    !Number.isFinite(targetLoudnessLufs) ||
    !Number.isFinite(toleranceLufs) ||
    toleranceLufs < 0 ||
    !Number.isFinite(maxTruePeakDbtp)
  ) {
    throw new RangeError("BS.1770 loudness options must be finite numbers");
  }
  return { targetLoudnessLufs, toleranceLufs, maxTruePeakDbtp };
}

export function measurePcmLoudness(params: {
  readonly samples: Float64Array;
  readonly sampleRateHz: number;
  readonly channels?: number;
  readonly options?: Bs1770AnalysisOptions;
}): Bs1770LoudnessResult {
  if (!Number.isSafeInteger(params.sampleRateHz) || params.sampleRateHz <= 0) {
    throw new RangeError("sampleRateHz must be a positive safe integer");
  }
  const channels = params.channels ?? 1;
  if (!Number.isSafeInteger(channels) || channels <= 0) {
    throw new RangeError("channels must be a positive safe integer");
  }
  const bounds = assertFiniteBs1770Bounds(params.options ?? {});
  const channelBuffers = deinterleaveChannels(params.samples, channels);
  const kWeighted = channelBuffers.map((ch) => applyKWeighting(ch, params.sampleRateHz));
  const blockEnergies = computeChannelBlockMeanSquares(kWeighted, params.sampleRateHz);
  const gated = computeGatedLoudness(blockEnergies);

  let maxLinear = 0;
  for (const ch of channelBuffers) {
    const chPeak = measureChannelTruePeakLinear(ch);
    if (chPeak > maxLinear) {
      maxLinear = chPeak;
    }
  }
  const truePeakDbtp =
    maxLinear > 1e-12 ? Number((20 * Math.log10(maxLinear)).toFixed(3)) : SILENCE_FLOOR_DBTP;
  const frameCount = channelBuffers[0]?.length ?? 0;
  const durationMs = Math.round((frameCount / params.sampleRateHz) * 1000);
  const withinLufsTolerance =
    Math.abs(gated.integratedLufs - bounds.targetLoudnessLufs) <= bounds.toleranceLufs;
  const truePeakOk = truePeakDbtp <= bounds.maxTruePeakDbtp;

  return {
    integratedLufs: gated.integratedLufs,
    truePeakDbtp,
    gatedBlockCount: gated.gatedBlockCount,
    durationMs,
    sampleRateHz: params.sampleRateHz,
    channels,
    targetLoudnessLufs: bounds.targetLoudnessLufs,
    toleranceLufs: bounds.toleranceLufs,
    maxTruePeakDbtp: bounds.maxTruePeakDbtp,
    withinLufsTolerance,
    truePeakOk,
    passed: withinLufsTolerance && truePeakOk,
  };
}

export function analyzeWavLoudness(
  wavBytes: Uint8Array,
  options: Bs1770AnalysisOptions = {},
): Bs1770LoudnessResult {
  const parsed = parseWavPcm(wavBytes);
  return measurePcmLoudness({
    samples: parsed.samples,
    sampleRateHz: parsed.sampleRateHz,
    channels: parsed.channels,
    options,
  });
}
