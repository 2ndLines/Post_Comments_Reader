export type SniffedAudioMimeType =
  | "audio/wav"
  | "audio/mpeg"
  | "audio/ogg"
  | "application/octet-stream";

function hasAsciiPrefixAt(bytes: Uint8Array, offsetBytes: number, asciiTag: string): boolean {
  if (offsetBytes + asciiTag.length > bytes.byteLength) {
    return false;
  }
  for (let i = 0; i < asciiTag.length; i += 1) {
    if (bytes[offsetBytes + i] !== asciiTag.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function isMp3Header(bytes: Uint8Array): boolean {
  if (hasAsciiPrefixAt(bytes, 0, "ID3")) {
    return true;
  }
  if (bytes.byteLength < 2) {
    return false;
  }
  const firstByte = bytes[0] ?? 0;
  const secondByte = bytes[1] ?? 0;
  return firstByte === 0xff && (secondByte & 0xe0) === 0xe0;
}

export function sniffAudioMimeType(audioBytes: Uint8Array): SniffedAudioMimeType {
  if (hasAsciiPrefixAt(audioBytes, 0, "RIFF") && hasAsciiPrefixAt(audioBytes, 8, "WAVE")) {
    return "audio/wav";
  }
  if (isMp3Header(audioBytes)) {
    return "audio/mpeg";
  }
  if (hasAsciiPrefixAt(audioBytes, 0, "OggS")) {
    return "audio/ogg";
  }
  return "application/octet-stream";
}

function fnv1aHash32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function writeAscii4(out: Uint8Array, offsetBytes: number, tag: string): void {
  for (let i = 0; i < 4; i += 1) {
    out[offsetBytes + i] = tag.charCodeAt(i);
  }
}

function writeWavPcm16MonoHeader(
  out: Uint8Array,
  view: DataView,
  sampleRateHz: number,
  dataBytes: number,
): void {
  const byteRateBytesPerSec = sampleRateHz * 2;
  writeAscii4(out, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii4(out, 8, "WAVE");
  writeAscii4(out, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRateHz, true);
  view.setUint32(28, byteRateBytesPerSec, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii4(out, 36, "data");
  view.setUint32(40, dataBytes, true);
}

export function synthesizeSilentPcmWav(params: {
  readonly durationMs: number;
  readonly sampleRateHz?: number;
}): Uint8Array {
  const clampedDurationMs = Math.min(45_000, Math.max(100, Math.round(params.durationMs)));
  const sampleRateHz = params.sampleRateHz ?? 16_000;
  const sampleCount = Math.max(160, Math.round((clampedDurationMs / 1000) * sampleRateHz));
  const dataBytes = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const out = new Uint8Array(buffer);
  const view = new DataView(buffer);
  writeWavPcm16MonoHeader(out, view, sampleRateHz, dataBytes);
  return out;
}

export function synthesizeDeterministicPcmWav(params: {
  readonly seedText: string;
  readonly durationMs: number;
  readonly sampleRateHz?: number;
}): Uint8Array {
  const clampedDurationMs = Math.min(45_000, Math.max(250, Math.round(params.durationMs)));
  const sampleRateHz = params.sampleRateHz ?? 16_000;
  const sampleCount = Math.max(160, Math.round((clampedDurationMs / 1000) * sampleRateHz));
  const dataBytes = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const out = new Uint8Array(buffer);
  const view = new DataView(buffer);

  writeWavPcm16MonoHeader(out, view, sampleRateHz, dataBytes);

  const seed = fnv1aHash32(params.seedText);
  const baseFreqHz = 165 + (seed % 95);
  const cadenceHz = 3.5 + ((seed >>> 8) % 25) * 0.1;
  const twoPiOverSr = (2 * Math.PI) / sampleRateHz;

  for (let i = 0; i < sampleCount; i += 1) {
    const envelope = 0.55 + 0.45 * Math.sin(i * twoPiOverSr * cadenceHz);
    const fundamental = Math.sin(i * twoPiOverSr * baseFreqHz);
    const overtone = 0.35 * Math.sin(i * twoPiOverSr * baseFreqHz * 2);
    const sampleVal = Math.round((fundamental + overtone) * envelope * 4800);
    view.setInt16(44 + i * 2, sampleVal, true);
  }

  return out;
}
