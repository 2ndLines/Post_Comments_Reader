import { computeUnitHashV2 } from "@pcr/canonical-spec";

const ZERO_WIDTH_AND_BIDI_REGEX = /[\u200B-\u200F\uFEFF\u202A-\u202E\u2066-\u2069]/g;
const RAW_XML_TAG_REGEX = /<[^>]+>/g;
const STRAY_ANGLE_BRACKET_REGEX = /[<>]/g;
const REPEATED_CHAR_REGEX = /(.)\1{4,}/gu;
const WHITESPACE_RUN_REGEX = /\s+/g;

// Strip Emoji sequences only at TTS synthesis time so displayText / H_unit remain verbatim.
// Explicitly avoids bare `\p{Emoji}` which would wrongly strip ASCII digits `0-9`, `#`, and `*`.
const EMOJI_KEYCAP_REGEX = /[0-9#*]\uFE0F?\u20E3/gu;
const EMOJI_FLAG_REGEX = /\p{Regional_Indicator}{2}/gu;
const EMOJI_PICTOGRAPHIC_REGEX =
  /\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier}|(?:\u200D\p{Extended_Pictographic})|[\u{E0020}-\u{E007F}])*/gu;
const LONE_VARIATION_SELECTOR_REGEX = /\uFE0F/g;

const WAV_HEADER_MIN_BYTES = 44;
const STREAMING_CHUNK_OVERFLOW = 0xffffffff;

export interface TtsSynthesisUnitInput {
  readonly unitId: string;
  readonly authorId: string;
  readonly displayText: string;
  readonly rawTtsText?: string;
  readonly maxAllowedChars?: number;
}

export interface PreparedTtsSynthesisInput {
  readonly unitId: string;
  readonly authorId: string;
  readonly displayText: string;
  readonly sanitizedTtsText: string;
  readonly serverTextSha256: string;
  readonly billedChars: number;
  readonly sanitizedModified: boolean;
}

function stripControlScalars(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) {
      continue;
    }
    const isDisallowedC0 = cp <= 0x001f && cp !== 0x0009 && cp !== 0x000a && cp !== 0x000d;
    const isDisallowedC1 = cp === 0x007f || (cp >= 0x0080 && cp <= 0x009f);
    if (!isDisallowedC0 && !isDisallowedC1) {
      out += ch;
    }
  }
  return out;
}

export function stripEmojiForTts(text: string): string {
  return text
    .replace(EMOJI_KEYCAP_REGEX, " ")
    .replace(EMOJI_FLAG_REGEX, " ")
    .replace(EMOJI_PICTOGRAPHIC_REGEX, " ")
    .replace(LONE_VARIATION_SELECTOR_REGEX, "");
}

function stripEscapedXmlTags(text: string): string {
  let out = "";
  let cursor = 0;
  while (cursor < text.length) {
    const openIdx = text.indexOf("&lt;", cursor);
    if (openIdx === -1) {
      out += text.slice(cursor);
      break;
    }
    const closeIdx = text.indexOf("&gt;", openIdx + 4);
    if (closeIdx === -1) {
      out += text.slice(cursor);
      break;
    }
    out += `${text.slice(cursor, openIdx)} `;
    cursor = closeIdx + 4;
  }
  return out;
}

export function sanitizeTtsInputText(rawText: string, maxAllowedChars = 1200): string {
  const withoutTags = stripEscapedXmlTags(rawText.replace(RAW_XML_TAG_REGEX, " "))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, " ")
    .replace(/&gt;/g, " ")
    .replace(STRAY_ANGLE_BRACKET_REGEX, " ");

  const withoutEmojiAndControls = stripControlScalars(stripEmojiForTts(withoutTags)).replace(
    ZERO_WIDTH_AND_BIDI_REGEX,
    "",
  );

  const normalized = withoutEmojiAndControls
    .replace(REPEATED_CHAR_REGEX, "$1$1$1")
    .replace(WHITESPACE_RUN_REGEX, " ")
    .trim();

  if (normalized.length === 0) {
    return "";
  }
  return Array.from(normalized).slice(0, maxAllowedChars).join("");
}

export function prepareTtsSynthesisInput(unit: TtsSynthesisUnitInput): PreparedTtsSynthesisInput {
  const sourceForTts = unit.rawTtsText ?? unit.displayText;
  const maxAllowedChars = unit.maxAllowedChars ?? 1200;
  const sanitizedTtsText = sanitizeTtsInputText(sourceForTts, maxAllowedChars);
  const serverTextSha256 = computeUnitHashV2({
    unitId: unit.unitId,
    authorId: unit.authorId,
    cleanText: sanitizedTtsText,
  });

  return {
    unitId: unit.unitId,
    authorId: unit.authorId,
    displayText: unit.displayText,
    sanitizedTtsText,
    serverTextSha256,
    billedChars: Array.from(sanitizedTtsText).length,
    sanitizedModified: sanitizedTtsText !== sourceForTts,
  };
}

function readAscii4(bytes: Uint8Array, offsetBytes: number): string {
  if (offsetBytes + 4 > bytes.byteLength) {
    return "";
  }
  return String.fromCharCode(
    bytes[offsetBytes] ?? 0,
    bytes[offsetBytes + 1] ?? 0,
    bytes[offsetBytes + 2] ?? 0,
    bytes[offsetBytes + 3] ?? 0,
  );
}

export function isWavBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= WAV_HEADER_MIN_BYTES &&
    readAscii4(bytes, 0) === "RIFF" &&
    readAscii4(bytes, 8) === "WAVE"
  );
}

function isInvalidChunkSize(chunkSize: number, maxRemainingBytes: number): boolean {
  return chunkSize === 0 || chunkSize === STREAMING_CHUNK_OVERFLOW || chunkSize > maxRemainingBytes;
}

/**
 * Fixes streaming RIFF/WAV headers where RIFF or data chunk sizes are 0, 0xFFFFFFFF,
 * or exceed actual remaining payload bytes (prevents WAV_STREAM_HEADER_OVERFLOW).
 */
export function normalizeStreamingWavHeader(wavBytes: Uint8Array): Uint8Array {
  if (!isWavBytes(wavBytes)) {
    return Uint8Array.from(wavBytes);
  }

  const out = Uint8Array.from(wavBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const expectedRiffSize = out.byteLength - 8;
  const declaredRiffSize = view.getUint32(4, true);
  if (isInvalidChunkSize(declaredRiffSize, expectedRiffSize)) {
    view.setUint32(4, expectedRiffSize, true);
  }

  let offsetBytes = 12;
  while (offsetBytes + 8 <= out.byteLength) {
    const chunkId = readAscii4(out, offsetBytes);
    const chunkSize = view.getUint32(offsetBytes + 4, true);
    const remainingDataBytes = out.byteLength - (offsetBytes + 8);
    if (chunkId === "data") {
      if (isInvalidChunkSize(chunkSize, remainingDataBytes)) {
        view.setUint32(offsetBytes + 4, remainingDataBytes, true);
      }
      break;
    }
    if (chunkSize === STREAMING_CHUNK_OVERFLOW || chunkSize > remainingDataBytes) {
      break;
    }
    offsetBytes += 8 + chunkSize + (chunkSize % 2);
  }

  return out;
}

export function parseWavDurationMs(wavBytes: Uint8Array): number | null {
  if (!isWavBytes(wavBytes)) {
    return null;
  }
  const normalized = normalizeStreamingWavHeader(wavBytes);
  const view = new DataView(normalized.buffer, normalized.byteOffset, normalized.byteLength);

  let byteRateBytesPerSec = 0;
  let dataBytes = 0;
  let offsetBytes = 12;
  while (offsetBytes + 8 <= normalized.byteLength) {
    const chunkId = readAscii4(normalized, offsetBytes);
    const chunkSize = view.getUint32(offsetBytes + 4, true);
    if (chunkId === "fmt " && chunkSize >= 16 && offsetBytes + 8 + 12 <= normalized.byteLength) {
      byteRateBytesPerSec = view.getUint32(offsetBytes + 8 + 8, true);
    } else if (chunkId === "data") {
      dataBytes = chunkSize;
      break;
    }
    offsetBytes += 8 + chunkSize + (chunkSize % 2);
  }

  if (byteRateBytesPerSec <= 0 || dataBytes <= 0) {
    return null;
  }
  return Math.max(1, Math.round((dataBytes / byteRateBytesPerSec) * 1000));
}
