import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { RunArtifactKind } from "@pcr/contracts";
import { z } from "zod";

const DEFAULT_ARTIFACTS_DIR_NAME = ".testbench-artifacts";
const DEFAULT_SIGNED_URL_TTL_SEC = 300;
const MIN_SIGNED_URL_TTL_SEC = 1;
const MAX_SIGNED_URL_TTL_SEC = 3600;

export type ArtifactStorageErrorCode =
  | "INVALID_ARTIFACT_PATH"
  | "ARTIFACT_TOKEN_REQUIRED"
  | "ARTIFACT_TOKEN_INVALID"
  | "ARTIFACT_TOKEN_EXPIRED";

export class ArtifactStorageError extends Error {
  readonly statusCode: 400 | 403;
  readonly errorCode: ArtifactStorageErrorCode;

  constructor(statusCode: 400 | 403, errorCode: ArtifactStorageErrorCode, message: string) {
    super(message);
    this.name = "ArtifactStorageError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface LocalArtifactStoreOptions {
  readonly rootDir?: string;
  readonly signingSecret?: string;
  readonly defaultTtlSec?: number;
  readonly nowMs?: () => number;
}

export interface PutArtifactObjectResult {
  readonly objectKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface SignedArtifactDownloadToken {
  readonly token: string;
  readonly expiresAtEpochMs: number;
}

export interface SignedArtifactDownloadUrl extends SignedArtifactDownloadToken {
  readonly url: string;
}

export type VerifyArtifactTokenResult =
  | {
      readonly valid: true;
      readonly objectKey: string;
      readonly runId?: string;
      readonly artifactKey: string;
      readonly expiresAtEpochMs: number;
    }
  | {
      readonly valid: false;
      readonly errorCode: "ARTIFACT_TOKEN_INVALID" | "ARTIFACT_TOKEN_EXPIRED";
      readonly reason: string;
    };

const ArtifactTokenPayloadSchema = z
  .object({
    v: z.literal(1),
    run_id: z.string().min(1).max(128).optional(),
    artifact_key: z.string().min(1).max(128),
    object_key: z.string().min(1).max(256),
    exp_ms: z.number().int().min(0),
  })
  .strict();

function assertValidEpochMs(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ArtifactStorageError(
      400,
      "INVALID_ARTIFACT_PATH",
      "Clock timestamp must be a non-negative safe integer",
    );
  }
  return value;
}

function assertValidTtlSec(ttlSec: number): number {
  if (
    !Number.isSafeInteger(ttlSec) ||
    ttlSec < MIN_SIGNED_URL_TTL_SEC ||
    ttlSec > MAX_SIGNED_URL_TTL_SEC
  ) {
    throw new ArtifactStorageError(
      400,
      "INVALID_ARTIFACT_PATH",
      `Signed artifact TTL must be an integer between ${MIN_SIGNED_URL_TTL_SEC} and ${MAX_SIGNED_URL_TTL_SEC} seconds`,
    );
  }
  return ttlSec;
}

function normalizeObjectKey(rawKey: string): string {
  const trimmed = rawKey.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed.includes("\0") || path.posix.isAbsolute(trimmed)) {
    throw new ArtifactStorageError(
      400,
      "INVALID_ARTIFACT_PATH",
      "Artifact object_key must be a non-empty relative path",
    );
  }
  const segments = trimmed.split("/").filter((s) => s.length > 0);
  if (segments.length === 0 || segments.some((s) => s === "." || s === "..")) {
    throw new ArtifactStorageError(
      400,
      "INVALID_ARTIFACT_PATH",
      "Artifact object_key cannot contain path traversal segments",
    );
  }
  return segments.join("/");
}

function assertNoSymlinkSegments(rootDir: string, normalizedKey: string): void {
  const segments = normalizedKey.split("/");
  let cursor = rootDir;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    if (!fs.existsSync(cursor)) {
      break;
    }
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) {
      throw new ArtifactStorageError(
        400,
        "INVALID_ARTIFACT_PATH",
        "Artifact object path must not traverse or target a symbolic link",
      );
    }
  }
}

function resolveContainedObjectPath(rootDir: string, objectKey: string): string {
  const normalizedKey = normalizeObjectKey(objectKey);
  const resolvedRoot = path.resolve(rootDir);
  const targetPath = path.resolve(resolvedRoot, normalizedKey);
  const relative = path.relative(resolvedRoot, targetPath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new ArtifactStorageError(
      400,
      "INVALID_ARTIFACT_PATH",
      "Artifact object path escapes configured artifacts root",
    );
  }
  assertNoSymlinkSegments(resolvedRoot, normalizedKey);
  return targetPath;
}

function resolveArtifactRootDir(explicitRootDir?: string): string {
  const configured = explicitRootDir?.trim() || process.env.PCR_TESTBENCH_ARTIFACTS_DIR?.trim();
  if (configured && configured.length > 0) {
    return path.resolve(configured);
  }
  return path.resolve(process.cwd(), DEFAULT_ARTIFACTS_DIR_NAME);
}

function resolveSigningSecret(explicitSecret?: string): Buffer {
  const candidate =
    explicitSecret?.trim() || process.env.PCR_TESTBENCH_ARTIFACT_SIGNING_SECRET?.trim();
  if (candidate && candidate.length > 0) {
    return Buffer.from(candidate, "utf8");
  }
  return crypto.randomBytes(32);
}

function signPayloadEncoded(payloadB64: string, secretKey: Buffer): string {
  return crypto.createHmac("sha256", secretKey).update(payloadB64).digest("base64url");
}

function verifyHmacSignature(payloadB64: string, sigB64: string, secretKey: Buffer): boolean {
  const expectedSig = signPayloadEncoded(payloadB64, secretKey);
  const actualBuf = Buffer.from(sigB64, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function resolveArtifactContentType(kind: RunArtifactKind, objectKey: string): string {
  if (kind === "audio" || objectKey.endsWith(".wav")) {
    return "audio/wav";
  }
  if (kind === "report" || objectKey.endsWith(".json")) {
    return "application/json; charset=utf-8";
  }
  if (
    kind === "log" ||
    kind === "diff" ||
    objectKey.endsWith(".txt") ||
    objectKey.endsWith(".md")
  ) {
    return "text/plain; charset=utf-8";
  }
  return "application/octet-stream";
}

export interface LocalArtifactStore {
  readonly rootDir: string;
  putObject(objectKey: string, bytes: Uint8Array): Promise<PutArtifactObjectResult>;
  getObject(objectKey: string): Promise<Uint8Array | null>;
  deleteObject(objectKey: string): Promise<boolean>;
  createSignedDownloadToken(params: {
    readonly runId?: string;
    readonly artifactKey: string;
    readonly objectKey: string;
    readonly ttlSec?: number;
  }): SignedArtifactDownloadToken;
  createSignedDownloadUrl(params: {
    readonly routePath: string;
    readonly runId?: string;
    readonly artifactKey: string;
    readonly objectKey: string;
    readonly ttlSec?: number;
  }): SignedArtifactDownloadUrl;
  verifySignedDownloadToken(
    token: string,
    expected: { readonly runId?: string; readonly artifactKey: string },
  ): VerifyArtifactTokenResult;
}

export function createLocalArtifactStore(
  options: LocalArtifactStoreOptions = {},
): LocalArtifactStore {
  const rootDir = resolveArtifactRootDir(options.rootDir);
  const secretKey = resolveSigningSecret(options.signingSecret);
  const defaultTtlSec = assertValidTtlSec(options.defaultTtlSec ?? DEFAULT_SIGNED_URL_TTL_SEC);
  const nowFn = options.nowMs ?? Date.now;

  return {
    rootDir,

    async putObject(objectKey, bytes) {
      const normalizedKey = normalizeObjectKey(objectKey);
      const targetPath = resolveContainedObjectPath(rootDir, normalizedKey);
      await fsp.mkdir(path.dirname(targetPath), { recursive: true });
      const buf = Buffer.from(bytes);
      const tmpPath = path.join(
        path.dirname(targetPath),
        `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomUUID()}`,
      );
      try {
        await fsp.writeFile(tmpPath, buf, { mode: 0o644, flag: "wx" });
        await fsp.rename(tmpPath, targetPath);
      } catch (err) {
        await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
        throw err;
      }
      const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
      return { objectKey: normalizedKey, sizeBytes: buf.byteLength, sha256 };
    },

    async getObject(objectKey) {
      const targetPath = resolveContainedObjectPath(rootDir, objectKey);
      try {
        const data = await fsp.readFile(targetPath);
        return new Uint8Array(data);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return null;
        }
        throw err;
      }
    },

    async deleteObject(objectKey) {
      const targetPath = resolveContainedObjectPath(rootDir, objectKey);
      try {
        await fsp.unlink(targetPath);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return false;
        }
        throw err;
      }
    },

    createSignedDownloadToken(params) {
      const nowEpochMs = assertValidEpochMs(nowFn());
      const ttlSec = assertValidTtlSec(params.ttlSec ?? defaultTtlSec);
      const normalizedObjectKey = normalizeObjectKey(params.objectKey);
      const expiresAtEpochMs = nowEpochMs + ttlSec * 1000;
      const payload = {
        v: 1 as const,
        ...(params.runId !== undefined ? { run_id: params.runId } : {}),
        artifact_key: params.artifactKey,
        object_key: normalizedObjectKey,
        exp_ms: expiresAtEpochMs,
      };
      const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
      const signature = signPayloadEncoded(payloadB64, secretKey);
      return { token: `${payloadB64}.${signature}`, expiresAtEpochMs };
    },

    createSignedDownloadUrl(params) {
      const signed = this.createSignedDownloadToken({
        ...(params.runId !== undefined ? { runId: params.runId } : {}),
        artifactKey: params.artifactKey,
        objectKey: params.objectKey,
        ...(params.ttlSec !== undefined ? { ttlSec: params.ttlSec } : {}),
      });
      const sep = params.routePath.includes("?") ? "&" : "?";
      return {
        ...signed,
        url: `${params.routePath}${sep}token=${encodeURIComponent(signed.token)}`,
      };
    },

    verifySignedDownloadToken(token, expected) {
      const parts = token.trim().split(".");
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return {
          valid: false,
          errorCode: "ARTIFACT_TOKEN_INVALID",
          reason: "Malformed artifact token",
        };
      }
      const [payloadB64, sigB64] = parts;
      if (!verifyHmacSignature(payloadB64, sigB64, secretKey)) {
        return {
          valid: false,
          errorCode: "ARTIFACT_TOKEN_INVALID",
          reason: "Invalid artifact token signature",
        };
      }
      const parsed = parseTokenPayload(payloadB64);
      if (parsed === null) {
        return {
          valid: false,
          errorCode: "ARTIFACT_TOKEN_INVALID",
          reason: "Corrupt artifact token payload",
        };
      }
      return validateTokenClaims(parsed, expected, assertValidEpochMs(nowFn()));
    },
  };
}

function parseTokenPayload(payloadB64: string): z.infer<typeof ArtifactTokenPayloadSchema> | null {
  try {
    const raw = Buffer.from(payloadB64, "base64url").toString("utf8");
    const validated = ArtifactTokenPayloadSchema.safeParse(JSON.parse(raw));
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

function validateTokenClaims(
  claims: z.infer<typeof ArtifactTokenPayloadSchema>,
  expected: { readonly runId?: string; readonly artifactKey: string },
  nowEpochMs: number,
): VerifyArtifactTokenResult {
  if (claims.exp_ms <= nowEpochMs) {
    return {
      valid: false,
      errorCode: "ARTIFACT_TOKEN_EXPIRED",
      reason: "Artifact signed download token has expired",
    };
  }
  if (claims.artifact_key !== expected.artifactKey) {
    return {
      valid: false,
      errorCode: "ARTIFACT_TOKEN_INVALID",
      reason: "Artifact token key mismatch",
    };
  }
  if (expected.runId !== undefined && claims.run_id !== expected.runId) {
    return {
      valid: false,
      errorCode: "ARTIFACT_TOKEN_INVALID",
      reason: "Artifact token run_id mismatch",
    };
  }
  return {
    valid: true,
    objectKey: normalizeObjectKey(claims.object_key),
    ...(claims.run_id !== undefined ? { runId: claims.run_id } : {}),
    artifactKey: claims.artifact_key,
    expiresAtEpochMs: claims.exp_ms,
  };
}
