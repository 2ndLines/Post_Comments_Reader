const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

const MAX_ENTITY_LOOKAHEAD_CHARS = 12;
const HEX_ENTITY_PATTERN = /^[0-9a-fA-F]{1,6}$/;
const DEC_ENTITY_PATTERN = /^[0-9]{1,7}$/;

function isValidUnicodeScalar(codePoint: number): boolean {
  if (codePoint < 0 || codePoint > 0x10ffff) {
    return false;
  }
  return codePoint < 0xd800 || codePoint > 0xdfff;
}

function decodeNumericEntity(body: string): string | null {
  const isHex = body.startsWith("#x") || body.startsWith("#X");
  const digits = isHex ? body.slice(2) : body.slice(1);
  const pattern = isHex ? HEX_ENTITY_PATTERN : DEC_ENTITY_PATTERN;
  if (!pattern.test(digits)) {
    return null;
  }
  const codePoint = Number.parseInt(digits, isHex ? 16 : 10);
  if (!isValidUnicodeScalar(codePoint)) {
    return null;
  }
  return String.fromCodePoint(codePoint);
}

function decodeEntityBody(body: string): string | null {
  if (body.startsWith("#")) {
    return decodeNumericEntity(body);
  }
  if (Object.hasOwn(NAMED_ENTITIES, body)) {
    return NAMED_ENTITIES[body] ?? null;
  }
  return null;
}

function findEntityEndIndex(text: string, ampIndex: number): number {
  const limit = Math.min(text.length, ampIndex + MAX_ENTITY_LOOKAHEAD_CHARS + 1);
  for (let i = ampIndex + 1; i < limit; i += 1) {
    const ch = text[i];
    if (ch === ";") {
      return i;
    }
    if (ch === "&" || ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      return -1;
    }
  }
  return -1;
}

function decodeHtmlEntitiesSinglePass(rawText: string): string {
  if (!rawText.includes("&")) {
    return rawText;
  }
  let output = "";
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] === "&") {
      const semiIndex = findEntityEndIndex(rawText, index);
      const decoded =
        semiIndex > index + 1 ? decodeEntityBody(rawText.slice(index + 1, semiIndex)) : null;
      if (decoded !== null) {
        output += decoded;
        index = semiIndex + 1;
        continue;
      }
    }
    output += rawText[index] ?? "";
    index += 1;
  }
  return output;
}

function normalizeLineEndings(text: string): string {
  return text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

function isControlScalar(cp: number): boolean {
  if (cp <= 0x001f) {
    return cp !== 0x0009 && cp !== 0x000a;
  }
  return cp === 0x007f || (cp >= 0x0080 && cp <= 0x009f);
}

function isZeroWidthOrBidiScalar(cp: number): boolean {
  const isStrayZeroWidth =
    cp === 0x200b || cp === 0x200e || cp === 0x200f || cp === 0x2060 || cp === 0xfeff;
  const isBidiControl = (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
  return isStrayZeroWidth || isBidiControl;
}

function stripDisallowedScalars(text: string): string {
  let output = "";
  for (const symbol of text) {
    const cp = symbol.codePointAt(0);
    if (cp === undefined || isControlScalar(cp) || isZeroWidthOrBidiScalar(cp)) {
      continue;
    }
    output += symbol;
  }
  return output;
}

function collapseExcessiveNewlines(text: string): string {
  return text.replace(/\n{3,}/g, "\n\n");
}

function isTrimmableWhitespace(cp: number): boolean {
  return cp === 0x0020 || cp === 0x0009 || cp === 0x000a || cp === 0x00a0 || cp === 0x3000;
}

function trimOuterWhitespace(text: string): string {
  const symbols = Array.from(text);
  let start = 0;
  let end = symbols.length;
  while (start < end) {
    const cp = symbols[start]?.codePointAt(0);
    if (cp === undefined || !isTrimmableWhitespace(cp)) {
      break;
    }
    start += 1;
  }
  while (end > start) {
    const cp = symbols[end - 1]?.codePointAt(0);
    if (cp === undefined || !isTrimmableWhitespace(cp)) {
      break;
    }
    end -= 1;
  }
  return symbols.slice(start, end).join("");
}

export function cleanCanonicalText(rawText: string): string {
  const decoded = decodeHtmlEntitiesSinglePass(rawText);
  const unixLines = normalizeLineEndings(decoded);
  const nfc = unixLines.normalize("NFC");
  const stripped = stripDisallowedScalars(nfc);
  const collapsed = collapseExcessiveNewlines(stripped);
  return trimOuterWhitespace(collapsed);
}
