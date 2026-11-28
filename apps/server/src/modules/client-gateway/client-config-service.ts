import crypto from "node:crypto";
import {
  type ClientConfigBundleResponse,
  ClientConfigBundleResponseSchema,
  type ClientUpgradePolicy,
  type RegionCode,
} from "@pcr/contracts";
import { ClientGatewayError } from "./types.ts";

const ED25519_SIGNATURE_BYTES = 64;
const ED25519_RAW_PUBLIC_KEY_BYTES = 32;
const SEMVER_PART_RE = /^\d+$/;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const DEFAULT_BUNDLE_KEY_ID = "pcr-cfg-2026-11";

export interface ClientConfigRuntimeFlags {
  readonly serviceMaintenance: boolean;
  readonly crossLangDisabled: boolean;
  readonly disabledSiteRuleIds: readonly string[];
}

export interface SignedConfigBundlePayload {
  readonly region_code: RegionCode;
  readonly bundle_version: string;
  readonly min_supported_version: string;
  readonly recommended_version: string;
  readonly upgrade_policy: ClientUpgradePolicy;
  readonly service_maintenance: boolean;
  readonly cross_lang_disabled: boolean;
  readonly disabled_site_rule_ids: readonly string[];
  readonly issued_at_epoch_ms: number;
}

export interface ClientConfigBundleServiceDeps {
  readonly regionCode: RegionCode;
  readonly bundleVersion?: string;
  readonly minSupportedVersion?: string;
  readonly recommendedVersion?: string;
  readonly runtimeFlags?: Partial<ClientConfigRuntimeFlags>;
  readonly runtimeFlagsProvider?: () => ClientConfigRuntimeFlags;
  readonly privateKeyPem?: string;
  readonly keyId?: string;
  readonly nowMs?: () => number;
}

export interface ClientConfigBundleQuery {
  readonly clientVersion?: string;
  readonly regionCode?: RegionCode;
}

export interface Ed25519KeyPairMaterial {
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
  readonly publicKeyRawBase64: string;
}

function parseSemverSegment(part: string): number | null {
  if (!SEMVER_PART_RE.test(part)) {
    return null;
  }
  const parsed = Number.parseInt(part, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function parseSemverTriplet(raw: string): readonly [number, number, number] | null {
  const cleaned = raw.trim().replace(/^[vV]/, "").split(/[-+]/, 1)[0];
  if (!cleaned) {
    return null;
  }
  const parts = cleaned.split(".");
  if (parts.length < 1 || parts.length > 3) {
    return null;
  }
  const nums = parts.map(parseSemverSegment);
  if (nums.some((value) => value === null)) {
    return null;
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

export function compareSemverVersions(left: string, right: string): number {
  const a = parseSemverTriplet(left);
  const b = parseSemverTriplet(right);
  if (a === null || b === null) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Invalid semantic version string");
  }
  if (a[0] !== b[0]) {
    return a[0] < b[0] ? -1 : 1;
  }
  if (a[1] !== b[1]) {
    return a[1] < b[1] ? -1 : 1;
  }
  if (a[2] !== b[2]) {
    return a[2] < b[2] ? -1 : 1;
  }
  return 0;
}

export function evaluateClientUpgradePolicy(
  clientVersion: string | undefined,
  minSupportedVersion: string,
  recommendedVersion: string,
): ClientUpgradePolicy {
  const trimmed = clientVersion?.trim() ?? "";
  if (trimmed.length === 0) {
    return "NONE";
  }
  if (parseSemverTriplet(trimmed) === null) {
    return "NONE";
  }
  if (compareSemverVersions(trimmed, minSupportedVersion) < 0) {
    return "FORCE";
  }
  if (compareSemverVersions(trimmed, recommendedVersion) < 0) {
    return "RECOMMENDED";
  }
  return "NONE";
}

export function exportEd25519RawPublicKeyBase64(publicKey: crypto.KeyObject | string): string {
  const keyObj = typeof publicKey === "string" ? crypto.createPublicKey(publicKey) : publicKey;
  if (keyObj.asymmetricKeyType !== "ed25519") {
    throw new TypeError("Config bundle public key must be Ed25519");
  }
  const spkiDer = keyObj.export({ type: "spki", format: "der" });
  const rawKey = spkiDer.subarray(spkiDer.byteLength - ED25519_RAW_PUBLIC_KEY_BYTES);
  return Buffer.from(rawKey).toString("base64");
}

export function generateConfigBundleKeyPair(): Ed25519KeyPairMaterial {
  const pair = crypto.generateKeyPairSync("ed25519");
  const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  return {
    privateKeyPem,
    publicKeyPem,
    publicKeyRawBase64: exportEd25519RawPublicKeyBase64(pair.publicKey),
  };
}

function resolveSigningKeys(privateKeyPem: string | undefined): {
  readonly privateKey: crypto.KeyObject;
  readonly publicKey: crypto.KeyObject;
} {
  if (privateKeyPem === undefined || privateKeyPem.trim().length === 0) {
    return crypto.generateKeyPairSync("ed25519");
  }
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new TypeError("ClientConfigBundleService requires an Ed25519 private key");
  }
  const publicKey = crypto.createPublicKey(privateKey);
  return { privateKey, publicKey };
}

function signBundlePayloadJws(
  payload: SignedConfigBundlePayload,
  privateKey: crypto.KeyObject,
  keyId: string,
): string {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: "EdDSA", typ: "JWT", kid: keyId }),
    "utf8",
  ).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `${headerB64}.${payloadB64}`;
  const signatureB64 = crypto
    .sign(null, Buffer.from(signingInput, "ascii"), privateKey)
    .toString("base64url");
  return `${signingInput}.${signatureB64}`;
}

export function verifySignedConfigBundleJws(
  jws: string,
  publicKeyPem: string,
): SignedConfigBundlePayload {
  const parts = jws.trim().split(".");
  if (parts.length !== 3) {
    throw new ClientGatewayError(403, "CONFIG_SIGNATURE_INVALID", "Malformed JWS segment count");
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
    throw new ClientGatewayError(403, "CONFIG_SIGNATURE_INVALID", "Invalid JWS base64url encoding");
  }
  const header = JSON.parse(Buffer.from(headerSeg, "base64url").toString("utf8")) as {
    alg?: unknown;
  };
  if (header.alg !== "EdDSA") {
    throw new ClientGatewayError(403, "CONFIG_SIGNATURE_INVALID", "Unsupported JWS algorithm");
  }
  const sigBytes = Buffer.from(sigSeg, "base64url");
  if (
    sigBytes.byteLength !== ED25519_SIGNATURE_BYTES ||
    sigBytes.toString("base64url") !== sigSeg
  ) {
    throw new ClientGatewayError(403, "CONFIG_SIGNATURE_INVALID", "Invalid Ed25519 signature size");
  }
  const publicKey = crypto.createPublicKey(publicKeyPem);
  const signingInput = `${headerSeg}.${payloadSeg}`;
  const valid = crypto.verify(null, Buffer.from(signingInput, "ascii"), publicKey, sigBytes);
  if (!valid) {
    throw new ClientGatewayError(
      403,
      "CONFIG_SIGNATURE_INVALID",
      "Ed25519 JWS verification failed",
    );
  }
  return JSON.parse(
    Buffer.from(payloadSeg, "base64url").toString("utf8"),
  ) as SignedConfigBundlePayload;
}

function assertValidSemverConfig(version: string, label: string): string {
  const trimmed = version.trim();
  if (parseSemverTriplet(trimmed) === null) {
    throw new Error(`INVALID_SEMVER_CONFIG:${label}`);
  }
  return trimmed;
}

export class ClientConfigBundleService {
  readonly #regionCode: RegionCode;
  readonly #privateKey: crypto.KeyObject;
  readonly #publicKey: crypto.KeyObject;
  readonly #keyId: string;
  readonly #nowMs: () => number;
  readonly #runtimeFlagsProvider: (() => ClientConfigRuntimeFlags) | undefined;
  #bundleVersion: string;
  #minSupportedVersion: string;
  #recommendedVersion: string;
  #runtimeFlags: ClientConfigRuntimeFlags;

  constructor(deps: ClientConfigBundleServiceDeps) {
    const keys = resolveSigningKeys(deps.privateKeyPem);
    this.#regionCode = deps.regionCode;
    this.#privateKey = keys.privateKey;
    this.#publicKey = keys.publicKey;
    this.#keyId = deps.keyId?.trim() || DEFAULT_BUNDLE_KEY_ID;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
    this.#runtimeFlagsProvider = deps.runtimeFlagsProvider;
    this.#bundleVersion = deps.bundleVersion?.trim() || "2026.11.28-default";
    this.#minSupportedVersion = assertValidSemverConfig(
      deps.minSupportedVersion ?? "1.0.0",
      "minSupportedVersion",
    );
    this.#recommendedVersion = assertValidSemverConfig(
      deps.recommendedVersion ?? "1.0.0",
      "recommendedVersion",
    );
    this.#runtimeFlags = {
      serviceMaintenance: deps.runtimeFlags?.serviceMaintenance ?? false,
      crossLangDisabled: deps.runtimeFlags?.crossLangDisabled ?? false,
      disabledSiteRuleIds: [...(deps.runtimeFlags?.disabledSiteRuleIds ?? [])],
    };
  }

  get regionCode(): RegionCode {
    return this.#regionCode;
  }

  getPublicKeyPem(): string {
    return this.#publicKey.export({ type: "spki", format: "pem" }).toString();
  }

  getPublicKeyRawBase64(): string {
    return exportEd25519RawPublicKeyBase64(this.#publicKey);
  }

  updateRuntimeFlags(flags: Partial<ClientConfigRuntimeFlags>): void {
    this.#runtimeFlags = {
      serviceMaintenance: flags.serviceMaintenance ?? this.#runtimeFlags.serviceMaintenance,
      crossLangDisabled: flags.crossLangDisabled ?? this.#runtimeFlags.crossLangDisabled,
      disabledSiteRuleIds:
        flags.disabledSiteRuleIds !== undefined
          ? [...flags.disabledSiteRuleIds]
          : this.#runtimeFlags.disabledSiteRuleIds,
    };
  }

  updateVersionPolicy(policy: {
    readonly bundleVersion?: string;
    readonly minSupportedVersion?: string;
    readonly recommendedVersion?: string;
  }): void {
    if (policy.bundleVersion !== undefined && policy.bundleVersion.trim().length > 0) {
      this.#bundleVersion = policy.bundleVersion.trim();
    }
    if (policy.minSupportedVersion !== undefined) {
      this.#minSupportedVersion = assertValidSemverConfig(
        policy.minSupportedVersion,
        "minSupportedVersion",
      );
    }
    if (policy.recommendedVersion !== undefined) {
      this.#recommendedVersion = assertValidSemverConfig(
        policy.recommendedVersion,
        "recommendedVersion",
      );
    }
  }

  getBundle(query: ClientConfigBundleQuery = {}): ClientConfigBundleResponse {
    if (query.regionCode !== undefined && query.regionCode !== this.#regionCode) {
      throw new ClientGatewayError(
        403,
        "REGION_MISMATCH",
        `Requested config region ${query.regionCode} does not match ${this.#regionCode}`,
      );
    }
    const nowEpochMs = this.#nowMs();
    if (!Number.isSafeInteger(nowEpochMs) || nowEpochMs < 0) {
      throw new ClientGatewayError(503, "SERVICE_UNAVAILABLE", "Invalid server clock timestamp");
    }
    const flags = this.#runtimeFlagsProvider?.() ?? this.#runtimeFlags;
    const upgradePolicy = evaluateClientUpgradePolicy(
      query.clientVersion,
      this.#minSupportedVersion,
      this.#recommendedVersion,
    );
    const payload: SignedConfigBundlePayload = {
      region_code: this.#regionCode,
      bundle_version: this.#bundleVersion,
      min_supported_version: this.#minSupportedVersion,
      recommended_version: this.#recommendedVersion,
      upgrade_policy: upgradePolicy,
      service_maintenance: flags.serviceMaintenance,
      cross_lang_disabled: flags.crossLangDisabled,
      disabled_site_rule_ids: [...flags.disabledSiteRuleIds],
      issued_at_epoch_ms: nowEpochMs,
    };
    const signedBundleJws = signBundlePayloadJws(payload, this.#privateKey, this.#keyId);
    return ClientConfigBundleResponseSchema.parse({
      ...payload,
      signed_bundle_jws: signedBundleJws,
    });
  }
}
