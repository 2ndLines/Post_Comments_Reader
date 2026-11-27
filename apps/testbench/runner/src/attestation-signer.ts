import crypto from "node:crypto";
import { type RegionCode, RegionCodeSchema, Sha256HexSchema } from "@pcr/contracts";
import { z } from "zod";

export const EVIDENCE_LEVELS = ["MOCK", "REPLAY", "LIVE", "DEVICE"] as const;
export const EvidenceLevelSchema = z.enum(EVIDENCE_LEVELS);
export type EvidenceLevel = z.infer<typeof EvidenceLevelSchema>;

export interface GateCheckResult {
  readonly gateId: string;
  readonly required: boolean;
  readonly passed: boolean;
  readonly metricValue: number;
  readonly threshold: number;
  readonly detail: string;
}

export interface MustFailCanaryResult {
  readonly fixtureId: string;
  readonly expectedGate: string;
  readonly expectedErrorCode: string;
  readonly observedErrorCode: string | null;
  readonly caught: boolean;
  readonly detail: string;
}

export interface SuiteRunResult {
  readonly runId: string;
  readonly suiteId: string;
  readonly region: RegionCode;
  readonly gitSha: string;
  readonly configVersion: string;
  readonly evidenceLevel: EvidenceLevel;
  readonly reportSha256: string;
  readonly allRequiredGatesPassed: boolean;
  readonly mustFailCanaryCount: number;
  readonly mustFailCaughtCount: number;
  readonly mustFailCatchRate: number;
  readonly budgetExceeded: boolean;
  readonly costMicros: number;
  readonly durationMs: number;
  readonly gates: readonly GateCheckResult[];
  readonly canaries: readonly MustFailCanaryResult[];
}

export interface IssueGateAttestationOptions {
  readonly keyId?: string;
  readonly ttlSec?: number;
  readonly nowSec?: number;
}

export interface VerifyGateAttestationOptions {
  readonly nowSec?: number;
}

export class GateAttestationDeniedError extends Error {
  readonly statusCode = 403 as const;
  readonly errorCode = "GATE_ATTESTATION_DENIED" as const;
  readonly reasons: readonly string[];

  constructor(reasons: readonly string[]) {
    super(`GATE_ATTESTATION_DENIED: ${reasons.join("; ")}`);
    this.name = "GateAttestationDeniedError";
    this.reasons = [...reasons];
  }
}

export type GateAttestationVerificationErrorCode =
  | "INVALID_JWS_FORMAT"
  | "UNSUPPORTED_ALG"
  | "INVALID_SIGNATURE"
  | "EXPIRED_ATTESTATION"
  | "INVALID_CLAIMS"
  | "ATTESTATION_NOT_PASSED";

export class GateAttestationVerificationError extends Error {
  readonly code: GateAttestationVerificationErrorCode;

  constructor(code: GateAttestationVerificationErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "GateAttestationVerificationError";
    this.code = code;
  }
}

const ED25519_SIGNATURE_BYTES = 64;
const DEFAULT_ATTESTATION_TTL_SEC = 86_400;
const DEFAULT_KEY_ID = "testbench-gate-ed25519";
const JWS_TYP = "pcr-gate-attestation+jwt";
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

const GateAttestationHeaderSchema = z
  .object({
    alg: z.string().min(1),
    typ: z.literal(JWS_TYP),
    kid: z.string().min(1).max(128).optional(),
  })
  .strict();

export type GateAttestationHeader = z.infer<typeof GateAttestationHeaderSchema>;

const GateAttestationClaimsSchema = z
  .object({
    iss: z.literal("pcr-testbench-runner"),
    sub: z.string().min(1).max(64),
    iat: z.number().int().min(0),
    exp: z.number().int().min(1),
    run_id: z.string().min(1).max(128),
    suite_id: z.string().min(1).max(64),
    region: RegionCodeSchema,
    git_sha: z.string().regex(GIT_SHA_RE),
    config_version: z.string().min(1).max(64),
    evidence_level: EvidenceLevelSchema,
    report_sha256: Sha256HexSchema,
    all_required_gates_passed: z.boolean(),
    must_fail_canary_count: z.number().int().min(0),
    must_fail_caught_count: z.number().int().min(0),
    must_fail_catch_rate: z.number().min(0).max(1),
  })
  .strict();

export type GateAttestationClaims = z.infer<typeof GateAttestationClaimsSchema>;

export interface VerifiedGateAttestation {
  readonly header: GateAttestationHeader & { readonly alg: "EdDSA" };
  readonly claims: GateAttestationClaims;
  readonly tokenSha256: string;
}

function isValidTrimmedText(value: string, maxLen: number): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLen;
}

function collectMetadataViolations(suiteRun: SuiteRunResult): string[] {
  const violations: string[] = [];
  if (!isValidTrimmedText(suiteRun.runId, 128)) {
    violations.push("invalid or missing runId");
  }
  if (!isValidTrimmedText(suiteRun.suiteId, 64)) {
    violations.push("invalid or missing suiteId");
  }
  if (!GIT_SHA_RE.test(suiteRun.gitSha)) {
    violations.push("invalid or missing gitSha");
  }
  if (!isValidTrimmedText(suiteRun.configVersion, 64)) {
    violations.push("missing or oversized configVersion");
  }
  if (!RegionCodeSchema.safeParse(suiteRun.region).success) {
    violations.push("invalid region");
  }
  if (!Sha256HexSchema.safeParse(suiteRun.reportSha256).success) {
    violations.push("invalid reportSha256");
  }
  if (!EvidenceLevelSchema.safeParse(suiteRun.evidenceLevel).success) {
    violations.push("invalid evidenceLevel");
  }
  return violations;
}

function collectGateAndCanaryViolations(suiteRun: SuiteRunResult): string[] {
  const violations: string[] = [];
  if (suiteRun.gates.some((gate) => gate.required && !gate.passed)) {
    violations.push("required gate failed inside gates[]");
  }
  if (suiteRun.canaries.some((canary) => !canary.caught)) {
    violations.push("uncaught must-fail canary present in canaries[]");
  }
  if (suiteRun.canaries.length > 0) {
    const actualCaught = suiteRun.canaries.filter((c) => c.caught).length;
    if (
      suiteRun.canaries.length !== suiteRun.mustFailCanaryCount ||
      actualCaught !== suiteRun.mustFailCaughtCount
    ) {
      violations.push("canaries[] counts contradict suiteRun canary totals");
    }
  }
  return violations;
}

function collectAttestationViolations(suiteRun: SuiteRunResult): string[] {
  const violations: string[] = [];
  if (!suiteRun.allRequiredGatesPassed) {
    violations.push("not all required gates passed");
  }
  if (
    suiteRun.mustFailCanaryCount <= 0 ||
    suiteRun.mustFailCaughtCount !== suiteRun.mustFailCanaryCount ||
    suiteRun.mustFailCatchRate !== 1
  ) {
    violations.push(
      `must-fail canary catch rate below 100% (${suiteRun.mustFailCaughtCount}/${suiteRun.mustFailCanaryCount})`,
    );
  }
  if (suiteRun.budgetExceeded) {
    violations.push("budget cap exceeded");
  }
  violations.push(...collectGateAndCanaryViolations(suiteRun));
  violations.push(...collectMetadataViolations(suiteRun));
  return violations;
}

function parseEd25519PrivateKey(pem: string): crypto.KeyObject | null {
  if (pem.trim().length === 0) {
    return null;
  }
  try {
    const keyObj = crypto.createPrivateKey(pem);
    return keyObj.asymmetricKeyType === "ed25519" ? keyObj : null;
  } catch {
    return null;
  }
}

function isValidEpochSec(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function encodeBase64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function decodeBase64UrlJson(segment: string, label: string): unknown {
  try {
    const raw = Buffer.from(segment, "base64url").toString("utf8");
    return JSON.parse(raw);
  } catch {
    throw new GateAttestationVerificationError(
      "INVALID_JWS_FORMAT",
      `Failed to decode ${label} segment as base64url JSON`,
    );
  }
}

function splitJwsSegments(token: string): readonly [string, string, string] {
  const parts = token.trim().split(".");
  if (parts.length !== 3) {
    throw new GateAttestationVerificationError(
      "INVALID_JWS_FORMAT",
      "Compact JWS must contain exactly 3 dot-separated segments",
    );
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (
    !headerSeg ||
    !payloadSeg ||
    !sigSeg ||
    !BASE64URL_SEGMENT_RE.test(headerSeg) ||
    !BASE64URL_SEGMENT_RE.test(payloadSeg) ||
    !BASE64URL_SEGMENT_RE.test(sigSeg)
  ) {
    throw new GateAttestationVerificationError(
      "INVALID_JWS_FORMAT",
      "JWS segments must be non-empty base64url strings",
    );
  }
  return [headerSeg, payloadSeg, sigSeg];
}

function verifyEd25519JwsSignature(
  signingInput: string,
  sigSegment: string,
  publicKeyPem: string,
): void {
  const sigBytes = Buffer.from(sigSegment, "base64url");
  if (
    sigBytes.byteLength !== ED25519_SIGNATURE_BYTES ||
    sigBytes.toString("base64url") !== sigSegment
  ) {
    throw new GateAttestationVerificationError(
      "INVALID_SIGNATURE",
      "Ed25519 JWS signature must be canonical base64url encoding of 64 bytes",
    );
  }
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(signingInput, "ascii"), publicKeyPem, sigBytes);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new GateAttestationVerificationError(
      "INVALID_SIGNATURE",
      "Ed25519 signature verification failed",
    );
  }
}

export function issueGateAttestation(
  suiteRun: SuiteRunResult,
  signingKeyPem: string,
  options: IssueGateAttestationOptions = {},
): string {
  const violations = collectAttestationViolations(suiteRun);
  const privateKeyObj = parseEd25519PrivateKey(signingKeyPem);
  if (privateKeyObj === null) {
    violations.push("signingKeyPem must be a valid Ed25519 private key PEM");
  }
  const ttlSec = options.ttlSec ?? DEFAULT_ATTESTATION_TTL_SEC;
  if (!Number.isSafeInteger(ttlSec) || ttlSec <= 0) {
    violations.push("ttlSec must be a positive integer");
  }
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (!isValidEpochSec(nowSec) || !Number.isSafeInteger(nowSec + ttlSec)) {
    violations.push("nowSec must be a non-negative safe integer");
  }
  if (violations.length > 0 || privateKeyObj === null) {
    throw new GateAttestationDeniedError(violations);
  }

  const keyId = options.keyId?.trim() || DEFAULT_KEY_ID;
  const trimmedSuiteId = suiteRun.suiteId.trim();
  const header: GateAttestationHeader = {
    alg: "EdDSA",
    typ: JWS_TYP,
    kid: keyId,
  };
  const claims: GateAttestationClaims = {
    iss: "pcr-testbench-runner",
    sub: trimmedSuiteId,
    iat: nowSec,
    exp: nowSec + ttlSec,
    run_id: suiteRun.runId.trim(),
    suite_id: trimmedSuiteId,
    region: suiteRun.region,
    git_sha: suiteRun.gitSha,
    config_version: suiteRun.configVersion.trim(),
    evidence_level: suiteRun.evidenceLevel,
    report_sha256: suiteRun.reportSha256,
    all_required_gates_passed: true,
    must_fail_canary_count: suiteRun.mustFailCanaryCount,
    must_fail_caught_count: suiteRun.mustFailCaughtCount,
    must_fail_catch_rate: 1,
  };

  const encodedHeader = encodeBase64UrlJson(header);
  const encodedPayload = encodeBase64UrlJson(claims);
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .sign(null, Buffer.from(signingInput, "ascii"), privateKeyObj)
    .toString("base64url");
  return `${signingInput}.${signature}`;
}

export function verifyGateAttestation(
  jwsToken: string,
  publicKeyPem: string,
  options: VerifyGateAttestationOptions = {},
): VerifiedGateAttestation {
  const [headerSeg, payloadSeg, sigSeg] = splitJwsSegments(jwsToken);
  const parsedHeader = GateAttestationHeaderSchema.safeParse(
    decodeBase64UrlJson(headerSeg, "header"),
  );
  if (!parsedHeader.success) {
    throw new GateAttestationVerificationError(
      "INVALID_JWS_FORMAT",
      "Gate attestation protected header is invalid",
    );
  }
  if (parsedHeader.data.alg !== "EdDSA") {
    throw new GateAttestationVerificationError(
      "UNSUPPORTED_ALG",
      `Unsupported JWS alg "${parsedHeader.data.alg}" (strictly EdDSA required)`,
    );
  }

  verifyEd25519JwsSignature(`${headerSeg}.${payloadSeg}`, sigSeg, publicKeyPem);

  const parsedClaims = GateAttestationClaimsSchema.safeParse(
    decodeBase64UrlJson(payloadSeg, "payload"),
  );
  if (!parsedClaims.success) {
    throw new GateAttestationVerificationError(
      "INVALID_CLAIMS",
      `Gate attestation claims schema invalid: ${parsedClaims.error.issues[0]?.message ?? "unknown"}`,
    );
  }
  const claims = parsedClaims.data;
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (!isValidEpochSec(nowSec)) {
    throw new GateAttestationVerificationError(
      "INVALID_CLAIMS",
      `Verification nowSec must be a non-negative safe integer (received ${String(nowSec)})`,
    );
  }
  if (claims.exp <= nowSec || claims.iat > claims.exp) {
    throw new GateAttestationVerificationError(
      "EXPIRED_ATTESTATION",
      `Gate attestation expired (exp=${claims.exp}, nowSec=${nowSec})`,
    );
  }
  if (
    !claims.all_required_gates_passed ||
    claims.must_fail_canary_count <= 0 ||
    claims.must_fail_caught_count !== claims.must_fail_canary_count ||
    claims.must_fail_catch_rate !== 1
  ) {
    throw new GateAttestationVerificationError(
      "ATTESTATION_NOT_PASSED",
      "Gate attestation claims do not satisfy 100% pass and canary rejection",
    );
  }

  return {
    header: { ...parsedHeader.data, alg: "EdDSA" },
    claims,
    tokenSha256: crypto.createHash("sha256").update(jwsToken.trim(), "utf8").digest("hex"),
  };
}
