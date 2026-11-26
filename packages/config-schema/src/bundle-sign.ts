import crypto from "node:crypto";
import { Sha256HexSchema } from "@pcr/contracts";
import { z } from "zod";
import { type ConfigBundlePayload, ConfigBundlePayloadSchema } from "./schemas.ts";

export type ConfigBundleVerificationErrorCode =
  | "INVALID_ENVELOPE"
  | "UNKNOWN_KEY_ID"
  | "PAYLOAD_HASH_MISMATCH"
  | "INVALID_SIGNATURE";

export class ConfigBundleVerificationError extends Error {
  public readonly code: ConfigBundleVerificationErrorCode;

  public constructor(code: ConfigBundleVerificationErrorCode, message: string) {
    super(message);
    this.name = "ConfigBundleVerificationError";
    this.code = code;
  }
}

export const SignedConfigBundleSchema = z
  .object({
    algorithm: z.literal("Ed25519"),
    key_id: z.string().min(1).max(128),
    payload_sha256: Sha256HexSchema,
    signature_b64: z.string().min(1).max(256),
    payload: ConfigBundlePayloadSchema,
  })
  .strict();
export type SignedConfigBundle = z.infer<typeof SignedConfigBundleSchema>;

const ED25519_SIGNATURE_BYTES = 64;

function canonicalizePrimitive(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Non-finite numbers are prohibited in canonical JSON");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  throw new TypeError(`Unsupported value type in canonical JSON: ${typeof value}`);
}

function canonicalizeObject(record: Record<string, unknown>): string {
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const propValue = record[key];
    if (propValue === undefined) {
      continue;
    }
    entries.push(`${JSON.stringify(key)}:${canonicalizeJson(propValue)}`);
  }
  return `{${entries.join(",")}}`;
}

export function canonicalizeJson(value: unknown): string {
  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalizeJson(item === undefined ? null : item));
    return `[${items.join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    return canonicalizeObject(value as Record<string, unknown>);
  }
  return canonicalizePrimitive(value);
}

function computeCanonicalPayloadBytes(payload: ConfigBundlePayload): {
  readonly bytes: Buffer;
  readonly sha256Hex: string;
} {
  const bytes = Buffer.from(canonicalizeJson(payload), "utf8");
  const sha256Hex = crypto.createHash("sha256").update(bytes).digest("hex");
  return { bytes, sha256Hex };
}

function constantTimeHexEquals(leftHex: string, rightHex: string): boolean {
  const leftBuf = Buffer.from(leftHex, "utf8");
  const rightBuf = Buffer.from(rightHex, "utf8");
  if (leftBuf.byteLength !== rightBuf.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuf, rightBuf);
}

function decodeEd25519Signature(signatureB64: string): Buffer {
  const decoded = Buffer.from(signatureB64, "base64");
  if (decoded.byteLength !== ED25519_SIGNATURE_BYTES) {
    throw new ConfigBundleVerificationError(
      "INVALID_SIGNATURE",
      "Ed25519 signature must decode to exactly 64 bytes",
    );
  }
  if (decoded.toString("base64") !== signatureB64) {
    throw new ConfigBundleVerificationError(
      "INVALID_SIGNATURE",
      "Ed25519 signature is not canonical base64",
    );
  }
  return decoded;
}

export function signConfigBundle(
  payload: ConfigBundlePayload,
  privateKeyPem: string,
  keyId: string,
): SignedConfigBundle {
  if (keyId.trim().length === 0) {
    throw new Error("keyId must be a non-empty string");
  }
  const validatedPayload = ConfigBundlePayloadSchema.parse(payload);
  const { bytes, sha256Hex } = computeCanonicalPayloadBytes(validatedPayload);
  const signature = crypto.sign(null, bytes, privateKeyPem);
  return {
    algorithm: "Ed25519",
    key_id: keyId,
    payload_sha256: sha256Hex,
    signature_b64: signature.toString("base64"),
    payload: validatedPayload,
  };
}

export function verifyConfigBundle(
  bundle: unknown,
  publicKeysById: Readonly<Record<string, string>>,
): ConfigBundlePayload {
  const parsed = SignedConfigBundleSchema.safeParse(bundle);
  if (!parsed.success) {
    throw new ConfigBundleVerificationError(
      "INVALID_ENVELOPE",
      `Signed config bundle schema invalid: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  const signed = parsed.data;
  if (!Object.hasOwn(publicKeysById, signed.key_id)) {
    throw new ConfigBundleVerificationError(
      "UNKNOWN_KEY_ID",
      `No trusted public key registered for key_id: ${signed.key_id}`,
    );
  }
  const publicKeyPem = publicKeysById[signed.key_id];
  if (!publicKeyPem) {
    throw new ConfigBundleVerificationError(
      "UNKNOWN_KEY_ID",
      `Empty public key PEM registered for key_id: ${signed.key_id}`,
    );
  }
  const { bytes, sha256Hex } = computeCanonicalPayloadBytes(signed.payload);
  if (!constantTimeHexEquals(sha256Hex, signed.payload_sha256)) {
    throw new ConfigBundleVerificationError(
      "PAYLOAD_HASH_MISMATCH",
      "Canonical payload SHA-256 does not match signed payload_sha256",
    );
  }
  const signatureBytes = decodeEd25519Signature(signed.signature_b64);
  let verified = false;
  try {
    verified = crypto.verify(null, bytes, publicKeyPem, signatureBytes);
  } catch {
    verified = false;
  }
  if (!verified) {
    throw new ConfigBundleVerificationError(
      "INVALID_SIGNATURE",
      "Ed25519 signature verification failed for config bundle",
    );
  }
  return signed.payload;
}
