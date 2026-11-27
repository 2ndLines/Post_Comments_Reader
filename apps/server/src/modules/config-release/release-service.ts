import crypto from "node:crypto";
import { type ConfigBundlePayload, canonicalizeJson, verifyConfigBundle } from "@pcr/config-schema";
import {
  type ConfigCanaryPublishRequest,
  ConfigCanaryPublishRequestSchema,
  type ConfigReleaseState,
  ConfigReleaseStateSchema,
  type ConfigRollbackRequest,
  ConfigRollbackRequestSchema,
  EvidenceModeSchema,
  type RegionCode,
  RegionCodeSchema,
  Sha256HexSchema,
} from "@pcr/contracts";
import { z } from "zod";
import type { RedisClientPort } from "../../platform/redis/client.ts";

const ED25519_SIGNATURE_BYTES = 64;
const JWS_TYP = "pcr-gate-attestation+jwt";
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

export type ConfigReleaseErrorCode =
  | "CONFIG_SIGNATURE_INVALID"
  | "GATE_ATTESTATION_INVALID"
  | "SOAK_WINDOW_NOT_MET"
  | "RESOURCE_NOT_FOUND"
  | "INVALID_PAYLOAD"
  | "ADMIN_REGION_MISMATCH";

export class ConfigReleaseError extends Error {
  readonly statusCode: 400 | 403 | 404 | 409;
  readonly errorCode: ConfigReleaseErrorCode;

  constructor(
    statusCode: 400 | 403 | 404 | 409,
    errorCode: ConfigReleaseErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ConfigReleaseError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface TrustedEd25519Key {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly revoked?: boolean;
}

export interface ConfigReleaseManifestInput {
  readonly bundle_id: string;
  readonly config_version: string;
  readonly region_code: RegionCode;
  readonly bundle_sha256: string;
}

export interface ConfigReleaseHistoryRecord {
  readonly release_id: string;
  readonly bundle_id: string;
  readonly config_version: string;
  readonly region_code: RegionCode;
  readonly bundle_sha256: string;
  readonly signing_key_id: string;
  readonly attestation_run_id: string | null;
  readonly recorded_at_epoch_ms: number;
}

export interface ConfigRollbackOutcome {
  readonly state: ConfigReleaseState;
  readonly previousActiveConfigVersion: string;
  readonly incidentId: string | null;
}

export interface ConfigReleaseServiceOptions {
  readonly regionCode: RegionCode;
  readonly initialActiveVersion?: string;
  readonly bundleSigningKeys?: readonly TrustedEd25519Key[];
  readonly attestationPublicKeys?: readonly TrustedEd25519Key[];
  readonly requireRegisteredBundlePayload?: boolean;
  readonly redis?: RedisClientPort;
  readonly nowMs?: () => number;
}

const GateAttestationHeaderSchema = z
  .object({
    alg: z.string().min(1),
    typ: z.literal(JWS_TYP),
    kid: z.string().min(1).max(128).optional(),
  })
  .strict();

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
    evidence_level: EvidenceModeSchema,
    report_sha256: Sha256HexSchema,
    all_required_gates_passed: z.boolean(),
    must_fail_canary_count: z.number().int().min(0),
    must_fail_caught_count: z.number().int().min(0),
    must_fail_catch_rate: z.number().min(0).max(1),
  })
  .strict();

export type VerifiedGateAttestationClaims = z.infer<typeof GateAttestationClaimsSchema>;

export function configReleaseChannelForRegion(regionCode: RegionCode): string {
  return `pcr:config-release:${regionCode}`;
}

export function buildConfigReleaseManifestBytes(input: ConfigReleaseManifestInput): Buffer {
  const canonical = canonicalizeJson({
    bundle_id: input.bundle_id,
    bundle_sha256: input.bundle_sha256,
    config_version: input.config_version,
    region_code: input.region_code,
  });
  return Buffer.from(canonical, "utf8");
}

export function signConfigReleaseManifest(
  input: ConfigReleaseManifestInput,
  privateKeyPem: string,
): string {
  const keyObj = crypto.createPrivateKey(privateKeyPem);
  if (keyObj.asymmetricKeyType !== "ed25519") {
    throw new TypeError("Config release manifest signing requires an Ed25519 private key");
  }
  const bytes = buildConfigReleaseManifestBytes(input);
  return crypto.sign(null, bytes, keyObj).toString("base64");
}

export function isUserInCanaryBucket(
  userId: string,
  canaryPercent: number,
  releaseId = "default",
): boolean {
  if (!Number.isFinite(canaryPercent) || canaryPercent <= 0) {
    return false;
  }
  if (canaryPercent >= 100) {
    return true;
  }
  const digest = crypto.createHash("sha256").update(`${releaseId}:${userId}`, "utf8").digest();
  const bucket = digest.readUInt32BE(0) % 100;
  return bucket < canaryPercent;
}

function parseTrustedEd25519PublicKey(
  entry: TrustedEd25519Key | undefined,
  errorCode: "CONFIG_SIGNATURE_INVALID" | "GATE_ATTESTATION_INVALID",
  keyLabel: string,
): crypto.KeyObject {
  if (!entry || entry.revoked === true || entry.publicKeyPem.trim().length === 0) {
    throw new ConfigReleaseError(403, errorCode, `Untrusted or revoked ${keyLabel}`);
  }
  let keyObj: crypto.KeyObject;
  try {
    keyObj = crypto.createPublicKey(entry.publicKeyPem);
  } catch {
    throw new ConfigReleaseError(403, errorCode, `Malformed public key PEM for ${keyLabel}`);
  }
  if (keyObj.asymmetricKeyType !== "ed25519") {
    throw new ConfigReleaseError(403, errorCode, `Non-Ed25519 public key rejected for ${keyLabel}`);
  }
  return keyObj;
}

function decodeCanonicalBase64Signature(signatureB64: string): Buffer {
  const decoded = Buffer.from(signatureB64, "base64");
  if (
    decoded.byteLength !== ED25519_SIGNATURE_BYTES ||
    decoded.toString("base64") !== signatureB64
  ) {
    throw new ConfigReleaseError(
      403,
      "CONFIG_SIGNATURE_INVALID",
      "Ed25519 signature must be canonical base64 encoding of 64 bytes",
    );
  }
  return decoded;
}

function decodeBase64UrlJson(segment: string, label: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      `Failed to decode gate attestation ${label} JSON`,
    );
  }
}

function splitCompactJws(token: string): readonly [string, string, string] {
  const parts = token.trim().split(".");
  if (parts.length !== 3) {
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      "Gate attestation JWS must contain exactly 3 dot-separated segments",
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
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      "Gate attestation JWS segments must be non-empty base64url strings",
    );
  }
  return [headerSeg, payloadSeg, sigSeg];
}

function verifyJwsEd25519Signature(
  signingInput: string,
  sigSeg: string,
  publicKey: crypto.KeyObject,
): void {
  const sigBytes = Buffer.from(sigSeg, "base64url");
  if (
    sigBytes.byteLength !== ED25519_SIGNATURE_BYTES ||
    sigBytes.toString("base64url") !== sigSeg
  ) {
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      "Gate attestation signature must be canonical base64url encoding of 64 bytes",
    );
  }
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(signingInput, "ascii"), publicKey, sigBytes);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      "Gate attestation Ed25519 signature verification failed",
    );
  }
}

function assertAttestationClaimsMatch(params: {
  readonly claims: VerifiedGateAttestationClaims;
  readonly expectedRegionCode: RegionCode;
  readonly expectedConfigVersion: string;
  readonly nowSec: number;
}): void {
  const { claims, expectedRegionCode, expectedConfigVersion, nowSec } = params;
  if (claims.exp <= nowSec || claims.iat > claims.exp) {
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      `Gate attestation expired (exp=${claims.exp}, nowSec=${nowSec})`,
    );
  }
  if (claims.region !== expectedRegionCode) {
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      `Gate attestation region ${claims.region} does not match ${expectedRegionCode}`,
    );
  }
  if (claims.config_version !== expectedConfigVersion) {
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      `Gate attestation config_version ${claims.config_version} does not match ${expectedConfigVersion}`,
    );
  }
  if (
    !claims.all_required_gates_passed ||
    claims.must_fail_canary_count <= 0 ||
    claims.must_fail_caught_count !== claims.must_fail_canary_count ||
    claims.must_fail_catch_rate !== 1
  ) {
    throw new ConfigReleaseError(
      403,
      "GATE_ATTESTATION_INVALID",
      "Gate attestation claims do not satisfy 100% gate pass and must-fail catch rate",
    );
  }
}

function verifyRegisteredPayloadSignature(
  request: ConfigCanaryPublishRequest,
  payload: ConfigBundlePayload,
  publicKeyPem: string,
): void {
  let verifiedPayload: ConfigBundlePayload;
  try {
    verifiedPayload = verifyConfigBundle(
      {
        algorithm: "Ed25519",
        key_id: request.signing_key_id,
        payload_sha256: request.bundle_sha256,
        signature_b64: request.signature_b64,
        payload,
      },
      { [request.signing_key_id]: publicKeyPem },
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Config bundle verification failed";
    throw new ConfigReleaseError(403, "CONFIG_SIGNATURE_INVALID", detail);
  }
  if (
    verifiedPayload.config_version !== request.config_version ||
    verifiedPayload.region_code !== request.region_code
  ) {
    throw new ConfigReleaseError(
      403,
      "CONFIG_SIGNATURE_INVALID",
      "Signed config bundle payload metadata does not match publish request",
    );
  }
}

function verifyDetachedManifestSignature(
  request: ConfigCanaryPublishRequest,
  publicKey: crypto.KeyObject,
): void {
  const sigBytes = decodeCanonicalBase64Signature(request.signature_b64);
  const manifestBytes = buildConfigReleaseManifestBytes(request);
  let valid = false;
  try {
    valid = crypto.verify(null, manifestBytes, publicKey, sigBytes);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new ConfigReleaseError(
      403,
      "CONFIG_SIGNATURE_INVALID",
      "Ed25519 signature verification failed for config release manifest",
    );
  }
}

function makeReleaseId(): string {
  return `rel_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

export class ConfigReleaseService {
  readonly #regionCode: RegionCode;
  readonly #requireRegisteredBundlePayload: boolean;
  readonly #redis: RedisClientPort | undefined;
  readonly #nowMs: () => number;
  readonly #bundleSigningKeys = new Map<string, TrustedEd25519Key>();
  readonly #attestationPublicKeys = new Map<string, TrustedEd25519Key>();
  readonly #bundlePayloadsById = new Map<string, ConfigBundlePayload>();
  readonly #historyByVersion = new Map<string, ConfigReleaseHistoryRecord>();
  #state: ConfigReleaseState;
  #lastTransitionEpochMs: number;

  constructor(options: ConfigReleaseServiceOptions) {
    this.#regionCode = options.regionCode;
    this.#requireRegisteredBundlePayload = options.requireRegisteredBundlePayload ?? false;
    this.#redis = options.redis;
    this.#nowMs = options.nowMs ?? (() => Date.now());

    for (const key of options.bundleSigningKeys ?? []) {
      this.#bundleSigningKeys.set(key.keyId, { ...key });
    }
    for (const key of options.attestationPublicKeys ?? []) {
      this.#attestationPublicKeys.set(key.keyId, { ...key });
    }

    const nowEpochMs = this.#nowMs();
    const initialVersion = options.initialActiveVersion ?? "cfg-baseline-v0";
    const initialReleaseId = `rel_init_${options.regionCode === "CN-Region" ? "cn" : "gl"}`;
    this.#state = ConfigReleaseStateSchema.parse({
      release_id: initialReleaseId,
      region_code: options.regionCode,
      active_config_version: initialVersion,
      canary_config_version: null,
      canary_percent: 0,
      min_observation_sec: 0,
      updated_at_epoch_ms: nowEpochMs,
    });
    this.#lastTransitionEpochMs = nowEpochMs;
    this.#historyByVersion.set(initialVersion, {
      release_id: initialReleaseId,
      bundle_id: "bnd_initial_baseline",
      config_version: initialVersion,
      region_code: options.regionCode,
      bundle_sha256: "0".repeat(64),
      signing_key_id: "bootstrap",
      attestation_run_id: null,
      recorded_at_epoch_ms: nowEpochMs,
    });
  }

  get regionCode(): RegionCode {
    return this.#regionCode;
  }

  getState(): ConfigReleaseState {
    return { ...this.#state };
  }

  listHistory(): readonly ConfigReleaseHistoryRecord[] {
    return Array.from(this.#historyByVersion.values()).sort(
      (a, b) => b.recorded_at_epoch_ms - a.recorded_at_epoch_ms,
    );
  }

  registerBundlePayload(bundleId: string, payload: ConfigBundlePayload): void {
    this.#bundlePayloadsById.set(bundleId, payload);
  }

  registerBundleSigningKey(key: TrustedEd25519Key): void {
    this.#bundleSigningKeys.set(key.keyId, { ...key });
  }

  revokeBundleSigningKey(keyId: string): void {
    const existing = this.#bundleSigningKeys.get(keyId);
    if (existing) {
      this.#bundleSigningKeys.set(keyId, { ...existing, revoked: true });
    }
  }

  registerAttestationPublicKey(key: TrustedEd25519Key): void {
    this.#attestationPublicKeys.set(key.keyId, { ...key });
  }

  revokeAttestationPublicKey(keyId: string): void {
    const existing = this.#attestationPublicKeys.get(keyId);
    if (existing) {
      this.#attestationPublicKeys.set(keyId, { ...existing, revoked: true });
    }
  }

  isUserInCanary(userId: string): boolean {
    if (this.#state.canary_config_version === null || this.#state.canary_percent <= 0) {
      return false;
    }
    return isUserInCanaryBucket(userId, this.#state.canary_percent, this.#state.release_id);
  }

  verifyPublishEligibility(request: ConfigCanaryPublishRequest): VerifiedGateAttestationClaims {
    const validated = ConfigCanaryPublishRequestSchema.parse(request);
    if (validated.region_code !== this.#regionCode) {
      throw new ConfigReleaseError(
        403,
        "ADMIN_REGION_MISMATCH",
        `Config publish region ${validated.region_code} does not match ${this.#regionCode}`,
      );
    }
    this.#verifyBundleSignature(validated);
    const claims = this.#verifyGateAttestation(validated);
    this.#assertSoakWindowSatisfied(validated);
    return claims;
  }

  async publishCanary(request: ConfigCanaryPublishRequest): Promise<ConfigReleaseState> {
    const validated = ConfigCanaryPublishRequestSchema.parse(request);
    const claims = this.verifyPublishEligibility(validated);
    const nowEpochMs = this.#nowMs();
    const isSameCanary = this.#state.canary_config_version === validated.config_version;
    const nextReleaseId = isSameCanary ? this.#state.release_id : makeReleaseId();

    const promotingToFull = validated.canary_percent === 100;
    this.#state = ConfigReleaseStateSchema.parse({
      release_id: nextReleaseId,
      region_code: this.#regionCode,
      active_config_version: promotingToFull
        ? validated.config_version
        : this.#state.active_config_version,
      canary_config_version: promotingToFull ? null : validated.config_version,
      canary_percent: promotingToFull ? 0 : validated.canary_percent,
      min_observation_sec: validated.min_observation_sec,
      updated_at_epoch_ms: nowEpochMs,
    });
    this.#lastTransitionEpochMs = nowEpochMs;

    this.#historyByVersion.set(validated.config_version, {
      release_id: nextReleaseId,
      bundle_id: validated.bundle_id,
      config_version: validated.config_version,
      region_code: this.#regionCode,
      bundle_sha256: validated.bundle_sha256,
      signing_key_id: validated.signing_key_id,
      attestation_run_id: claims.run_id,
      recorded_at_epoch_ms: nowEpochMs,
    });

    await this.#publishReloadNotification({
      eventType: promotingToFull ? "CONFIG_PROMOTED" : "CONFIG_CANARY_UPDATED",
      releaseId: this.#state.release_id,
      activeConfigVersion: this.#state.active_config_version,
      canaryConfigVersion: this.#state.canary_config_version,
      canaryPercent: this.#state.canary_percent,
      incidentId: null,
      updatedAtEpochMs: nowEpochMs,
    });

    return { ...this.#state };
  }

  async rollback(request: ConfigRollbackRequest): Promise<ConfigRollbackOutcome> {
    const validated = ConfigRollbackRequestSchema.parse(request);
    if (validated.region_code !== this.#regionCode) {
      throw new ConfigReleaseError(
        403,
        "ADMIN_REGION_MISMATCH",
        `Config rollback region ${validated.region_code} does not match ${this.#regionCode}`,
      );
    }
    if (!this.#historyByVersion.has(validated.target_config_version)) {
      throw new ConfigReleaseError(
        404,
        "RESOURCE_NOT_FOUND",
        `Target config version ${validated.target_config_version} not found in verified release history`,
      );
    }

    const previousActiveConfigVersion = this.#state.active_config_version;
    const nowEpochMs = this.#nowMs();
    const rollbackReleaseId = makeReleaseId();
    this.#state = ConfigReleaseStateSchema.parse({
      release_id: rollbackReleaseId,
      region_code: this.#regionCode,
      active_config_version: validated.target_config_version,
      canary_config_version: null,
      canary_percent: 0,
      min_observation_sec: 0,
      updated_at_epoch_ms: nowEpochMs,
    });
    this.#lastTransitionEpochMs = nowEpochMs;

    await this.#publishReloadNotification({
      eventType: "CONFIG_ROLLBACK",
      releaseId: rollbackReleaseId,
      activeConfigVersion: this.#state.active_config_version,
      canaryConfigVersion: null,
      canaryPercent: 0,
      incidentId: validated.incident_id ?? null,
      updatedAtEpochMs: nowEpochMs,
    });

    return {
      state: { ...this.#state },
      previousActiveConfigVersion,
      incidentId: validated.incident_id ?? null,
    };
  }

  #verifyBundleSignature(request: ConfigCanaryPublishRequest): void {
    const keyEntry = this.#bundleSigningKeys.get(request.signing_key_id);
    const publicKey = parseTrustedEd25519PublicKey(
      keyEntry,
      "CONFIG_SIGNATURE_INVALID",
      `signing_key_id "${request.signing_key_id}"`,
    );
    const storedPayload = this.#bundlePayloadsById.get(request.bundle_id);
    if (storedPayload !== undefined) {
      verifyRegisteredPayloadSignature(request, storedPayload, keyEntry?.publicKeyPem ?? "");
      return;
    }
    if (this.#requireRegisteredBundlePayload) {
      throw new ConfigReleaseError(
        403,
        "CONFIG_SIGNATURE_INVALID",
        `Config bundle payload for bundle_id "${request.bundle_id}" is not registered`,
      );
    }
    verifyDetachedManifestSignature(request, publicKey);
  }

  #verifyGateAttestation(request: ConfigCanaryPublishRequest): VerifiedGateAttestationClaims {
    const [headerSeg, payloadSeg, sigSeg] = splitCompactJws(request.gate_attestation_jws);
    const parsedHeader = GateAttestationHeaderSchema.safeParse(
      decodeBase64UrlJson(headerSeg, "header"),
    );
    if (!parsedHeader.success || parsedHeader.data.alg !== "EdDSA") {
      throw new ConfigReleaseError(
        403,
        "GATE_ATTESTATION_INVALID",
        "Gate attestation JWS header invalid or alg is not EdDSA",
      );
    }
    const kid = parsedHeader.data.kid;
    if (!kid) {
      throw new ConfigReleaseError(
        403,
        "GATE_ATTESTATION_INVALID",
        "Gate attestation JWS header missing required kid",
      );
    }
    const publicKey = parseTrustedEd25519PublicKey(
      this.#attestationPublicKeys.get(kid),
      "GATE_ATTESTATION_INVALID",
      `attestation kid "${kid}"`,
    );
    verifyJwsEd25519Signature(`${headerSeg}.${payloadSeg}`, sigSeg, publicKey);

    const parsedClaims = GateAttestationClaimsSchema.safeParse(
      decodeBase64UrlJson(payloadSeg, "payload"),
    );
    if (!parsedClaims.success) {
      throw new ConfigReleaseError(
        403,
        "GATE_ATTESTATION_INVALID",
        "Gate attestation claims schema invalid",
      );
    }
    assertAttestationClaimsMatch({
      claims: parsedClaims.data,
      expectedRegionCode: request.region_code,
      expectedConfigVersion: request.config_version,
      nowSec: Math.floor(this.#nowMs() / 1_000),
    });
    return parsedClaims.data;
  }

  #assertSoakWindowSatisfied(request: ConfigCanaryPublishRequest): void {
    const activeCanary = this.#state.canary_config_version;
    if (activeCanary === null || activeCanary !== request.config_version) {
      return;
    }
    if (request.canary_percent <= this.#state.canary_percent) {
      return;
    }
    const elapsedSec = (this.#nowMs() - this.#lastTransitionEpochMs) / 1_000;
    if (elapsedSec < this.#state.min_observation_sec) {
      throw new ConfigReleaseError(
        409,
        "SOAK_WINDOW_NOT_MET",
        `SOAK_WINDOW_NOT_MET: elapsed ${Math.floor(elapsedSec)}s is below required min_observation_sec ${this.#state.min_observation_sec}s`,
      );
    }
  }

  async #publishReloadNotification(payload: {
    readonly eventType: "CONFIG_CANARY_UPDATED" | "CONFIG_PROMOTED" | "CONFIG_ROLLBACK";
    readonly releaseId: string;
    readonly activeConfigVersion: string;
    readonly canaryConfigVersion: string | null;
    readonly canaryPercent: number;
    readonly incidentId: string | null;
    readonly updatedAtEpochMs: number;
  }): Promise<void> {
    if (this.#redis === undefined) {
      return;
    }
    await this.#redis.publish(
      configReleaseChannelForRegion(this.#regionCode),
      JSON.stringify({
        ...payload,
        regionCode: this.#regionCode,
      }),
    );
  }
}
