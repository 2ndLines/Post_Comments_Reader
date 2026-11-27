import crypto from "node:crypto";
import type { RegionCode } from "@pcr/contracts";
import { buildRegionWatermarkProfile, buildWatermarkSpec } from "@pcr/server/tts-substrate";

export const DEFAULT_WAV_SAMPLE_RATE_HZ = 24_000;
export const OPENING_DISCLOSURE_DURATION_MS = 160;
export const OPENING_DISCLOSURE_FREQ_A_HZ = 880;
export const OPENING_DISCLOSURE_FREQ_B_HZ = 1320;
const STEG_SYNC_MAGIC = 0x50435257; // "PCRW"
const STEG_START_SAMPLE_OFFSET = 4_800; // 200ms at 24kHz (after opening disclosure)
const DEFAULT_INT16_SCALE = 32_767;

export interface WavSynthOptions {
  readonly text: string;
  readonly voiceId: string;
  readonly regionCode: RegionCode;
  readonly contentId: string;
  readonly sampleRateHz?: number;
  readonly durationMs?: number;
  readonly gainDb?: number;
  readonly includeExplicitDisclosure?: boolean;
  readonly includeImplicitMarker?: boolean;
}

export interface WavSynthResult {
  readonly wavBytes: Uint8Array;
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly durationMs: number;
  readonly sha256: string;
  readonly watermarkTag: string;
  readonly watermarkProfile: string;
  readonly explicitDisclosureStartMs: number;
  readonly explicitDisclosureEndMs: number;
}

export interface ParsedWavPcm {
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly bitsPerSample: number;
  readonly samples: Float64Array;
  readonly int16Samples: Int16Array;
  readonly durationMs: number;
  readonly infoTags: Readonly<Record<string, string>>;
}

export interface ExplicitDisclosureDetection {
  readonly present: boolean;
  readonly positionCompliant: boolean;
  readonly startMs: number;
  readonly endMs: number;
  readonly toneEnergyRatio: number;
}

export interface ImplicitMarkerDetection {
  readonly detected: boolean;
  readonly metadataDetected: boolean;
  readonly steganographicDetected: boolean;
  readonly watermarkTag: string | null;
  readonly watermarkProfile: string | null;
  readonly digest: string | null;
  readonly regionCode: RegionCode | null;
}

function readFourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function parseInfoListChunk(
  bytes: Uint8Array,
  startOffset: number,
  endOffset: number,
  tags: Record<string, string>,
): void {
  const listType = readFourCc(bytes, startOffset);
  if (listType !== "INFO") {
    return;
  }
  let cursor = startOffset + 4;
  while (cursor + 8 <= endOffset) {
    const tagId = readFourCc(bytes, cursor);
    const tagSize = readUint32LE(bytes, cursor + 4);
    const valueStart = cursor + 8;
    const valueEnd = Math.min(endOffset, valueStart + tagSize);
    const rawStr = Buffer.from(bytes.subarray(valueStart, valueEnd))
      .toString("utf8")
      .replace(/\0+$/g, "");
    tags[tagId] = rawStr;
    cursor = valueStart + tagSize + (tagSize % 2);
  }
}

function decodePcm16(
  bytes: Uint8Array,
  start: number,
  end: number,
): {
  readonly int16Samples: Int16Array;
  readonly floatSamples: Float64Array;
} {
  const byteLen = Math.max(0, end - start);
  const sampleCount = Math.floor(byteLen / 2);
  const int16Samples = new Int16Array(sampleCount);
  const floatSamples = new Float64Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, sampleCount * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    const val = view.getInt16(i * 2, true);
    int16Samples[i] = val;
    floatSamples[i] = val / 32_768;
  }
  return { int16Samples, floatSamples };
}

interface WavChunkState {
  sampleRateHz: number;
  channels: number;
  bitsPerSample: number;
  dataStart: number;
  dataEnd: number;
  readonly infoTags: Record<string, string>;
}

function scanWavChunks(wavBytes: Uint8Array): WavChunkState {
  const state: WavChunkState = {
    sampleRateHz: DEFAULT_WAV_SAMPLE_RATE_HZ,
    channels: 1,
    bitsPerSample: 16,
    dataStart: -1,
    dataEnd: -1,
    infoTags: {},
  };
  let offset = 12;
  while (offset + 8 <= wavBytes.byteLength) {
    const chunkId = readFourCc(wavBytes, offset);
    const rawSize = readUint32LE(wavBytes, offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd =
      rawSize === 0xffffffff
        ? wavBytes.byteLength
        : Math.min(wavBytes.byteLength, payloadStart + rawSize);
    applyWavChunk(wavBytes, chunkId, payloadStart, payloadEnd, state);
    if (rawSize === 0xffffffff) {
      break;
    }
    offset = payloadStart + rawSize + (rawSize % 2);
  }
  return state;
}

function applyWavChunk(
  wavBytes: Uint8Array,
  chunkId: string,
  payloadStart: number,
  payloadEnd: number,
  state: WavChunkState,
): void {
  if (chunkId === "fmt " && payloadEnd - payloadStart >= 16) {
    state.channels = readUint16LE(wavBytes, payloadStart + 2);
    state.sampleRateHz = readUint32LE(wavBytes, payloadStart + 4);
    state.bitsPerSample = readUint16LE(wavBytes, payloadStart + 14);
  } else if (chunkId === "LIST" && payloadEnd - payloadStart >= 4) {
    parseInfoListChunk(wavBytes, payloadStart, payloadEnd, state.infoTags);
  } else if (chunkId === "data") {
    state.dataStart = payloadStart;
    state.dataEnd = payloadEnd;
  }
}

export function parseWavPcm(wavBytes: Uint8Array): ParsedWavPcm {
  if (
    wavBytes.byteLength < 44 ||
    readFourCc(wavBytes, 0) !== "RIFF" ||
    readFourCc(wavBytes, 8) !== "WAVE"
  ) {
    throw new Error("INVALID_WAV_HEADER: expected RIFF/WAVE bytes");
  }
  const state = scanWavChunks(wavBytes);
  if (
    state.dataStart < 0 ||
    state.bitsPerSample !== 16 ||
    state.sampleRateHz <= 0 ||
    state.channels <= 0
  ) {
    throw new Error("INVALID_WAV_FORMAT: expected 16-bit PCM WAV data chunk");
  }
  const { int16Samples, floatSamples } = decodePcm16(wavBytes, state.dataStart, state.dataEnd);
  const frameCount = Math.floor(floatSamples.length / state.channels);
  const durationMs = Math.round((frameCount / state.sampleRateHz) * 1000);
  return {
    sampleRateHz: state.sampleRateHz,
    channels: state.channels,
    bitsPerSample: state.bitsPerSample,
    samples: floatSamples,
    int16Samples,
    durationMs,
    infoTags: state.infoTags,
  };
}

function buildInfoSubChunk(tagId: string, textValue: string): Buffer {
  const payload = Buffer.from(`${textValue}\0`, "utf8");
  const padByte = payload.byteLength % 2 === 1 ? 1 : 0;
  const buf = Buffer.alloc(8 + payload.byteLength + padByte);
  buf.write(tagId, 0, 4, "ascii");
  buf.writeUInt32LE(payload.byteLength, 4);
  payload.copy(buf, 8);
  return buf;
}

function encodeWavFile(params: {
  readonly int16Samples: Int16Array;
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly infoTags: Readonly<Record<string, string>>;
}): Uint8Array {
  const dataByteLen = params.int16Samples.length * 2;
  const fmtChunk = Buffer.alloc(24);
  fmtChunk.write("fmt ", 0, 4, "ascii");
  fmtChunk.writeUInt32LE(16, 4);
  fmtChunk.writeUInt16LE(1, 8);
  fmtChunk.writeUInt16LE(params.channels, 10);
  fmtChunk.writeUInt32LE(params.sampleRateHz, 12);
  fmtChunk.writeUInt32LE(params.sampleRateHz * params.channels * 2, 16);
  fmtChunk.writeUInt16LE(params.channels * 2, 20);
  fmtChunk.writeUInt16LE(16, 22);

  const infoSubChunks = Object.entries(params.infoTags)
    .filter(([, val]) => val.length > 0)
    .map(([key, val]) => buildInfoSubChunk(key.slice(0, 4).padEnd(4, " "), val));

  const listChunk =
    infoSubChunks.length > 0
      ? (() => {
          const inner = Buffer.concat(infoSubChunks);
          const header = Buffer.alloc(12);
          header.write("LIST", 0, 4, "ascii");
          header.writeUInt32LE(4 + inner.byteLength, 4);
          header.write("INFO", 8, 4, "ascii");
          return Buffer.concat([header, inner]);
        })()
      : Buffer.alloc(0);

  const dataHeader = Buffer.alloc(8);
  dataHeader.write("data", 0, 4, "ascii");
  dataHeader.writeUInt32LE(dataByteLen, 4);
  const pcmBuf = Buffer.alloc(dataByteLen);
  for (let i = 0; i < params.int16Samples.length; i += 1) {
    pcmBuf.writeInt16LE(params.int16Samples[i] ?? 0, i * 2);
  }

  const totalBodyLen =
    4 + fmtChunk.byteLength + listChunk.byteLength + dataHeader.byteLength + pcmBuf.byteLength;
  const riffHeader = Buffer.alloc(12);
  riffHeader.write("RIFF", 0, 4, "ascii");
  riffHeader.writeUInt32LE(totalBodyLen, 4);
  riffHeader.write("WAVE", 8, 4, "ascii");

  return new Uint8Array(Buffer.concat([riffHeader, fmtChunk, listChunk, dataHeader, pcmBuf]));
}

function generateSpeechFormantSample(params: {
  readonly tSec: number;
  readonly baseFreqHz: number;
  readonly gainScale: number;
  readonly phaseSeed: number;
}): number {
  const syllableMod = 0.72 + 0.28 * Math.sin(2 * Math.PI * 3.4 * params.tSec + params.phaseSeed);
  const f1 = Math.sin(2 * Math.PI * params.baseFreqHz * params.tSec);
  const f2 = 0.52 * Math.sin(2 * Math.PI * (params.baseFreqHz * 2.15) * params.tSec + 0.4);
  const f3 = 0.24 * Math.sin(2 * Math.PI * (params.baseFreqHz * 3.35) * params.tSec + 1.1);
  // Target ~ -16.0 LUFS integrated loudness with comfortable peak headroom (<= -5 dBTP).
  return Math.max(-0.85, Math.min(0.85, (f1 + f2 + f3) * 0.294 * syllableMod * params.gainScale));
}

function writeDisclosureChime(
  floatSamples: Float64Array,
  sampleRateHz: number,
  durationMs: number,
  gainScale: number,
): number {
  const chimeCount = Math.min(floatSamples.length, Math.round((durationMs / 1000) * sampleRateHz));
  const fadeSamples = Math.max(1, Math.round(0.01 * sampleRateHz));
  for (let i = 0; i < chimeCount; i += 1) {
    const tSec = i / sampleRateHz;
    const freq = i < chimeCount / 2 ? OPENING_DISCLOSURE_FREQ_A_HZ : OPENING_DISCLOSURE_FREQ_B_HZ;
    let env = 1.0;
    if (i < fadeSamples) {
      env = i / fadeSamples;
    } else if (i > chimeCount - fadeSamples) {
      env = (chimeCount - i) / fadeSamples;
    }
    const raw = Math.sin(2 * Math.PI * freq * tSec) * 0.25 * env * gainScale;
    floatSamples[i] = Math.max(-0.85, Math.min(0.85, raw));
  }
  return chimeCount;
}

function applySteganographicWatermark(
  int16Samples: Int16Array,
  sampleRateHz: number,
  markerFrequencyHz: number,
): void {
  // Subtle high-band tone carrier (~ -46 dBFS) + 32-bit LSB sync header "PCRW"
  const carrierStart = Math.min(int16Samples.length, Math.round(0.18 * sampleRateHz));
  for (let i = carrierStart; i < int16Samples.length; i += 1) {
    const carrier = Math.round(
      Math.sin(2 * Math.PI * markerFrequencyHz * (i / sampleRateHz)) * 140,
    );
    const clamped = Math.max(-32_767, Math.min(32_767, (int16Samples[i] ?? 0) + carrier));
    int16Samples[i] = clamped;
  }

  if (int16Samples.length < STEG_START_SAMPLE_OFFSET + 32) {
    return;
  }
  for (let bitIdx = 0; bitIdx < 32; bitIdx += 1) {
    const idx = STEG_START_SAMPLE_OFFSET + bitIdx;
    const bit = (STEG_SYNC_MAGIC >>> (31 - bitIdx)) & 1;
    const base = int16Samples[idx] ?? 0;
    int16Samples[idx] = (base & ~1) | bit;
  }
}

export function synthesizeDeterministicWav(options: WavSynthOptions): WavSynthResult {
  const sampleRateHz = options.sampleRateHz ?? DEFAULT_WAV_SAMPLE_RATE_HZ;
  const includeDisclosure = options.includeExplicitDisclosure !== false;
  const includeMarker = options.includeImplicitMarker !== false;
  const charCount = Math.max(4, Array.from(options.text).length);
  const estimatedDurationMs = Math.max(800, Math.min(6_000, charCount * 75));
  const durationMs = options.durationMs ?? estimatedDurationMs;
  const totalSamples = Math.max(
    Math.round((durationMs / 1000) * sampleRateHz),
    Math.round(0.45 * sampleRateHz),
  );
  const gainDb = Number.isFinite(options.gainDb) ? (options.gainDb ?? 0) : 0;
  const gainScale = Math.min(2.0, Math.max(0.1, 10 ** (gainDb / 20)));

  const seedHex = crypto
    .createHash("sha256")
    .update(`${options.voiceId}|${options.regionCode}|${options.contentId}|${options.text}`)
    .digest("hex");
  const baseFreqHz = 145 + (Number.parseInt(seedHex.slice(0, 4), 16) % 75);
  const phaseSeed = (Number.parseInt(seedHex.slice(4, 8), 16) % 360) * (Math.PI / 180);

  const floatSamples = new Float64Array(totalSamples);
  const chimeSamples = includeDisclosure
    ? writeDisclosureChime(floatSamples, sampleRateHz, OPENING_DISCLOSURE_DURATION_MS, gainScale)
    : 0;

  for (let i = chimeSamples; i < totalSamples; i += 1) {
    floatSamples[i] = generateSpeechFormantSample({
      tSec: i / sampleRateHz,
      baseFreqHz,
      gainScale,
      phaseSeed,
    });
  }

  const int16Samples = new Int16Array(totalSamples);
  for (let i = 0; i < totalSamples; i += 1) {
    int16Samples[i] = Math.round((floatSamples[i] ?? 0) * DEFAULT_INT16_SCALE);
  }

  const watermarkSpec = buildWatermarkSpec(options.regionCode, options.contentId);
  if (includeMarker) {
    applySteganographicWatermark(int16Samples, sampleRateHz, watermarkSpec.markerFrequencyHz);
  }

  const infoTags: Record<string, string> = includeMarker
    ? {
        ICMT: watermarkSpec.metadataCommentTag,
        INAM: watermarkSpec.metadataDescriptionTag,
        ISFT: "pcr-testbench-wav-synth-v1",
      }
    : { ISFT: "pcr-testbench-wav-synth-plain" };

  const wavBytes = encodeWavFile({ int16Samples, sampleRateHz, channels: 1, infoTags });
  const sha256 = crypto.createHash("sha256").update(wavBytes).digest("hex");

  return {
    wavBytes,
    sampleRateHz,
    channels: 1,
    durationMs: Math.round((totalSamples / sampleRateHz) * 1000),
    sha256,
    watermarkTag: watermarkSpec.metadataCommentTag,
    watermarkProfile: watermarkSpec.regionWatermarkProfile,
    explicitDisclosureStartMs: 0,
    explicitDisclosureEndMs: includeDisclosure ? OPENING_DISCLOSURE_DURATION_MS : 0,
  };
}

function goertzelPower(
  samples: Float64Array,
  startIdx: number,
  length: number,
  sampleRateHz: number,
  targetFreqHz: number,
): number {
  if (length <= 0 || startIdx + length > samples.length) {
    return 0;
  }
  const omega = (2 * Math.PI * targetFreqHz) / sampleRateHz;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  for (let i = 0; i < length; i += 1) {
    const x = samples[startIdx + i] ?? 0;
    const q0 = coeff * q1 - q2 + x;
    q2 = q1;
    q1 = q0;
  }
  const power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
  return Math.max(0, power) / (length * length);
}

function computeRms(samples: Float64Array, startIdx: number, length: number): number {
  if (length <= 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = 0; i < length; i += 1) {
    const v = samples[startIdx + i] ?? 0;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / length);
}

export function detectExplicitSynthesisDisclosure(
  wavBytes: Uint8Array,
): ExplicitDisclosureDetection {
  const parsed = parseWavPcm(wavBytes);
  const windowSamples = Math.min(
    parsed.samples.length,
    Math.round((OPENING_DISCLOSURE_DURATION_MS / 1000) * parsed.sampleRateHz),
  );
  const halfSamples = Math.floor(windowSamples / 2);
  if (halfSamples < 32) {
    return { present: false, positionCompliant: false, startMs: 0, endMs: 0, toneEnergyRatio: 0 };
  }

  const pA = goertzelPower(
    parsed.samples,
    0,
    halfSamples,
    parsed.sampleRateHz,
    OPENING_DISCLOSURE_FREQ_A_HZ,
  );
  const pB = goertzelPower(
    parsed.samples,
    halfSamples,
    halfSamples,
    parsed.sampleRateHz,
    OPENING_DISCLOSURE_FREQ_B_HZ,
  );
  const totalRms = computeRms(parsed.samples, 0, windowSamples);
  const totalPower = Math.max(1e-12, totalRms * totalRms);
  const toneEnergyRatio = Math.min(1, (2 * (pA + pB)) / totalPower);
  const present = toneEnergyRatio >= 0.35;

  return {
    present,
    positionCompliant: present,
    startMs: 0,
    endMs: present ? OPENING_DISCLOSURE_DURATION_MS : 0,
    toneEnergyRatio: Number(toneEnergyRatio.toFixed(4)),
  };
}

function hasSteganographicSyncMagic(int16Samples: Int16Array): boolean {
  if (int16Samples.length < STEG_START_SAMPLE_OFFSET + 32) {
    return false;
  }
  let decoded = 0;
  for (let bitIdx = 0; bitIdx < 32; bitIdx += 1) {
    const bit = (int16Samples[STEG_START_SAMPLE_OFFSET + bitIdx] ?? 0) & 1;
    decoded = ((decoded << 1) | bit) >>> 0;
  }
  return decoded === STEG_SYNC_MAGIC;
}

function parseMetadataTags(infoTags: Readonly<Record<string, string>>): {
  readonly watermarkTag: string | null;
  readonly watermarkProfile: string | null;
  readonly digest: string | null;
  readonly regionCode: RegionCode | null;
  readonly metadataDetected: boolean;
} {
  const comment = infoTags.ICMT ?? "";
  const inam = infoTags.INAM ?? "";
  const validComment = comment.startsWith("pcr_synthetic_v1:");
  const validDesc = inam.includes("ai_generated=true");
  const regionCode: RegionCode | null = comment.includes(":CN-Region:")
    ? "CN-Region"
    : comment.includes(":Global-Region:")
      ? "Global-Region"
      : null;
  const profileMatch = /profile=([^;]+)/.exec(inam);
  const digestMatch = /digest=([0-9a-f]+)/i.exec(inam);
  const fallbackProfile = regionCode !== null ? buildRegionWatermarkProfile(regionCode) : null;

  return {
    watermarkTag: validComment ? comment : null,
    watermarkProfile: profileMatch?.[1] ?? fallbackProfile,
    digest: digestMatch?.[1] ?? null,
    regionCode,
    metadataDetected: validComment && validDesc,
  };
}

export function detectImplicitSynthesisMarker(wavBytes: Uint8Array): ImplicitMarkerDetection {
  const parsed = parseWavPcm(wavBytes);
  const meta = parseMetadataTags(parsed.infoTags);
  const steganographicDetected = hasSteganographicSyncMagic(parsed.int16Samples);
  return {
    detected: meta.metadataDetected || steganographicDetected,
    metadataDetected: meta.metadataDetected,
    steganographicDetected,
    watermarkTag: meta.watermarkTag,
    watermarkProfile: meta.watermarkProfile,
    digest: meta.digest,
    regionCode: meta.regionCode,
  };
}

function pushPauseSilence(
  chunks: Int16Array[],
  pauseMs: number,
  sampleRateHz: number,
  channels: number,
): void {
  const silenceLen = Math.round((Math.max(0, pauseMs) / 1000) * sampleRateHz) * channels;
  if (silenceLen > 0) {
    chunks.push(new Int16Array(silenceLen));
  }
}

export function stitchWavSegments(
  segments: readonly Uint8Array[],
  pauseBetweenMs: readonly number[] = [],
): Uint8Array {
  const firstRaw = segments[0];
  if (firstRaw === undefined) {
    throw new Error("STITCH_EMPTY_SEGMENTS: at least one WAV segment is required");
  }
  const firstParsed = parseWavPcm(firstRaw);
  const chunks: Int16Array[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const segBytes = segments[i];
    if (segBytes === undefined) {
      continue;
    }
    const parsed = i === 0 ? firstParsed : parseWavPcm(segBytes);
    chunks.push(parsed.int16Samples);
    if (i < segments.length - 1) {
      pushPauseSilence(
        chunks,
        pauseBetweenMs[i] ?? 0,
        firstParsed.sampleRateHz,
        firstParsed.channels,
      );
    }
  }
  const combined = new Int16Array(chunks.reduce((acc, c) => acc + c.length, 0));
  let cursor = 0;
  for (const chunk of chunks) {
    combined.set(chunk, cursor);
    cursor += chunk.length;
  }
  return encodeWavFile({
    int16Samples: combined,
    sampleRateHz: firstParsed.sampleRateHz,
    channels: firstParsed.channels,
    infoTags: firstParsed.infoTags,
  });
}
