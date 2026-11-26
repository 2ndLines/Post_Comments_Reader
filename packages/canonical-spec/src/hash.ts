import crypto from "node:crypto";

export interface UnitHashV2Input {
  readonly unitId: string;
  readonly authorId: string;
  readonly cleanText: string;
}

const UINT32_MAX = 0xffffffff;

function encodeLengthPrefixedUtf8(value: string): Buffer {
  const utf8Bytes = Buffer.from(value, "utf8");
  if (utf8Bytes.byteLength > UINT32_MAX) {
    throw new RangeError("UTF-8 field byte length exceeds uint32 maximum");
  }
  const lengthPrefix = Buffer.allocUnsafe(4);
  lengthPrefix.writeUInt32BE(utf8Bytes.byteLength, 0);
  return Buffer.concat([lengthPrefix, utf8Bytes]);
}

export function computeUnitHashV2(input: UnitHashV2Input): string {
  const payload = Buffer.concat([
    encodeLengthPrefixedUtf8(input.unitId),
    encodeLengthPrefixedUtf8(input.authorId),
    encodeLengthPrefixedUtf8(input.cleanText),
  ]);
  return crypto.createHash("sha256").update(payload).digest("hex");
}
