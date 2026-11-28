import crypto from "node:crypto";
import { signConfigBundle } from "@pcr/config-schema";
import {
  AdminIncidentSchema,
  AdminPasskeyReauthResponseSchema,
  type AdminRole,
  AdminRoleSwitchResponseSchema,
  AdminSessionProfileSchema,
  ApiErrorSchema,
  BatchCompensationResponseSchema,
  ConfigReleaseStateSchema,
  type PasskeyAssertion,
  PublicCacheDenylistEntrySchema,
  RecommendedFeedItemSchema,
  type RegionCode,
  RuntimeFlagStateSchema,
} from "@pcr/contracts";
import { describe, expect, it, vi } from "vitest";
import { createAdminApiApp } from "../../src/entry/admin-api.ts";
import { type AdminAccountRecord, InMemoryAlertChannel } from "../../src/modules/admin/index.ts";
import {
  ConfigReleaseService,
  type TrustedEd25519Key,
  isUserInCanaryBucket,
  signConfigReleaseManifest,
} from "../../src/modules/config-release/index.ts";
import {
  CnComplianceComplaintsService,
  IncidentClosureService,
  PublicCacheDenylistService,
  PublicCacheDenylistSubscriber,
  RecommendedFeedAdminService,
  type RecommendedFeedWarmupPort,
  type RecommendedFeedWarmupRequest,
} from "../../src/modules/ops-closure/index.ts";
import {
  RuntimeFlagInstanceSubscriber,
  RuntimeFlagService,
} from "../../src/modules/runtime-flags/index.ts";
import {
  DualDomainCacheRepository,
  EnvelopeEncryptionService,
  InMemoryObjectStorage,
  InMemoryRedisAdapter,
  InMemoryServerDatabase,
  LocalAesMasterKeyWrapper,
  PublicCacheDenylistedError,
  SingleFlightCoordinator,
  assembleRegionConfigBundle,
  computeAccountScopeHash,
} from "../../src/platform/index.ts";

const TEST_RP_ID = "admin.pcr.local";
const TEST_ORIGIN = "https://admin.pcr.local";
const TEST_AUDIT_HMAC_SECRET = "test-task43-audit-hmac-secret-32bytes";

interface TestClock {
  nowMs: () => number;
  advanceSec: (deltaSec: number) => void;
  advanceHours: (deltaHours: number) => void;
}

function createTestClock(initialEpochMs = Date.UTC(2026, 10, 27, 10, 0, 0)): TestClock {
  let currentMs = initialEpochMs;
  return {
    nowMs: () => currentMs,
    advanceSec: (deltaSec: number) => {
      currentMs += deltaSec * 1_000;
    },
    advanceHours: (deltaHours: number) => {
      currentMs += deltaHours * 3_600_000;
    },
  };
}

interface Ed25519KeyPairPem {
  readonly privateKey: crypto.KeyObject;
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
}

function generateEd25519KeyPairPem(): Ed25519KeyPairPem {
  const pair = crypto.generateKeyPairSync("ed25519");
  return {
    privateKey: pair.privateKey,
    privateKeyPem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function buildAuthenticatorData(rpId: string, signCount: number): Buffer {
  const rpIdHash = crypto.createHash("sha256").update(rpId, "utf8").digest();
  const flagsAndCounter = Buffer.alloc(5);
  flagsAndCounter.writeUInt8(0x05, 0);
  flagsAndCounter.writeUInt32BE(signCount, 1);
  return Buffer.concat([rpIdHash, flagsAndCounter]);
}

function signPasskeyAssertion(params: {
  readonly credentialId: string;
  readonly challengeId: string;
  readonly challengeB64Url: string;
  readonly privateKey: crypto.KeyObject;
  readonly signCount: number;
}): PasskeyAssertion {
  const clientDataBytes = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: params.challengeB64Url,
      origin: TEST_ORIGIN,
    }),
    "utf8",
  );
  const authDataBytes = buildAuthenticatorData(TEST_RP_ID, params.signCount);
  const signedPayload = Buffer.concat([
    authDataBytes,
    crypto.createHash("sha256").update(clientDataBytes).digest(),
  ]);
  const signature = crypto.sign(null, signedPayload, params.privateKey);
  return {
    credential_id: params.credentialId,
    challenge_id: params.challengeId,
    client_data_json_b64: clientDataBytes.toString("base64url"),
    authenticator_data_b64: authDataBytes.toString("base64url"),
    signature_b64: signature.toString("base64url"),
  };
}

interface TestAdminActor {
  readonly account: AdminAccountRecord;
  readonly credentialId: string;
  readonly keyPair: Ed25519KeyPairPem;
  signCount: number;
}

function makeAdminActor(
  adminId: string,
  regionCode: RegionCode,
  assignedRoles: readonly AdminRole[],
): TestAdminActor {
  return {
    account: {
      adminId,
      displayName: `Actor ${adminId}`,
      boundRegion: regionCode,
      assignedRoles,
      active: true,
    },
    credentialId: `cred_${adminId}`,
    keyPair: generateEd25519KeyPairPem(),
    signCount: 0,
  };
}

function signTestGateAttestationJws(params: {
  readonly privateKey: crypto.KeyObject;
  readonly kid?: string;
  readonly alg?: string;
  readonly region: RegionCode;
  readonly configVersion: string;
  readonly nowSec: number;
  readonly ttlSec?: number;
  readonly allRequiredGatesPassed?: boolean;
  readonly mustFailCanaryCount?: number;
  readonly mustFailCaughtCount?: number;
  readonly mustFailCatchRate?: number;
}): string {
  const header: Record<string, unknown> = {
    alg: params.alg ?? "EdDSA",
    typ: "pcr-gate-attestation+jwt",
    ...(params.kid !== undefined ? { kid: params.kid } : {}),
  };
  const canaryCount = params.mustFailCanaryCount ?? 4;
  const caughtCount = params.mustFailCaughtCount ?? canaryCount;
  const claims = {
    iss: "pcr-testbench-runner",
    sub: "suite-release-gate",
    iat: params.nowSec,
    exp: params.nowSec + (params.ttlSec ?? 3_600),
    run_id: `run_${crypto.randomUUID().slice(0, 12)}`,
    suite_id: "suite-release-gate",
    region: params.region,
    git_sha: "a".repeat(40),
    config_version: params.configVersion,
    evidence_level: "LIVE",
    report_sha256: "b".repeat(64),
    all_required_gates_passed: params.allRequiredGatesPassed ?? true,
    must_fail_canary_count: canaryCount,
    must_fail_caught_count: caughtCount,
    must_fail_catch_rate: params.mustFailCatchRate ?? 1,
  };
  const headerSeg = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const payloadSeg = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const signingInput = `${headerSeg}.${payloadSeg}`;
  const sigSeg = crypto
    .sign(null, Buffer.from(signingInput, "ascii"), params.privateKey)
    .toString("base64url");
  return `${signingInput}.${sigSeg}`;
}

async function loginAndElevate(params: {
  readonly app: ReturnType<typeof createAdminApiApp>;
  readonly regionCode: RegionCode;
  readonly actor: TestAdminActor;
  readonly role: AdminRole;
}): Promise<string> {
  const loginChRes = await params.app.request("/v3/admin/auth/challenge", {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-region": params.regionCode },
    body: JSON.stringify({ region_code: params.regionCode, purpose: "login" }),
  });
  expect(loginChRes.status).toBe(200);
  const loginCh = (await loginChRes.json()) as { challenge_id: string; challenge_b64url: string };
  params.actor.signCount += 1;
  const loginRes = await params.app.request("/v3/admin/auth/passkey-login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-region": params.regionCode },
    body: JSON.stringify({
      region_code: params.regionCode,
      assertion: signPasskeyAssertion({
        credentialId: params.actor.credentialId,
        challengeId: loginCh.challenge_id,
        challengeB64Url: loginCh.challenge_b64url,
        privateKey: params.actor.keyPair.privateKey,
        signCount: params.actor.signCount,
      }),
    }),
  });
  expect(loginRes.status).toBe(200);
  const loginBody = (await loginRes.json()) as { session_token: string; profile: unknown };
  AdminSessionProfileSchema.parse(loginBody.profile);
  if (params.role === "viewer") {
    return loginBody.session_token;
  }
  const reauthToken = await acquireReauth({
    app: params.app,
    regionCode: params.regionCode,
    sessionToken: loginBody.session_token,
    actor: params.actor,
    targetAction: "admin.role.switch",
  });
  const switchRes = await params.app.request("/v3/admin/session/switch-role", {
    method: "POST",
    headers: {
      authorization: `Bearer ${loginBody.session_token}`,
      "content-type": "application/json",
      "x-admin-region": params.regionCode,
    },
    body: JSON.stringify({
      target_role: params.role,
      reason: `Elevate to ${params.role} for integration test`,
      reauth_token_id: reauthToken,
    }),
  });
  expect(switchRes.status).toBe(200);
  AdminRoleSwitchResponseSchema.parse(await switchRes.json());
  return loginBody.session_token;
}

async function acquireReauth(params: {
  readonly app: ReturnType<typeof createAdminApiApp>;
  readonly regionCode: RegionCode;
  readonly sessionToken: string;
  readonly actor: TestAdminActor;
  readonly targetAction: string;
}): Promise<string> {
  const chRes = await params.app.request("/v3/admin/auth/challenge", {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-region": params.regionCode },
    body: JSON.stringify({ region_code: params.regionCode, purpose: "reauth" }),
  });
  expect(chRes.status).toBe(200);
  const ch = (await chRes.json()) as { challenge_id: string; challenge_b64url: string };
  params.actor.signCount += 1;
  const reauthRes = await params.app.request("/v3/admin/auth/reauth", {
    method: "POST",
    headers: {
      authorization: `Bearer ${params.sessionToken}`,
      "content-type": "application/json",
      "x-admin-region": params.regionCode,
    },
    body: JSON.stringify({
      region_code: params.regionCode,
      target_action: params.targetAction,
      assertion: signPasskeyAssertion({
        credentialId: params.actor.credentialId,
        challengeId: ch.challenge_id,
        challengeB64Url: ch.challenge_b64url,
        privateKey: params.actor.keyPair.privateKey,
        signCount: params.actor.signCount,
      }),
    }),
  });
  expect(reauthRes.status).toBe(200);
  return AdminPasskeyReauthResponseSchema.parse(await reauthRes.json()).reauth_token_id;
}

function createOpsHarness(options?: {
  readonly regionCode?: RegionCode;
  readonly requireMakerChecker?: boolean;
  readonly flagMaxHours?: number;
  readonly flagApplySec?: number;
  readonly purgeMaxSec?: number;
  readonly warmupPort?: RecommendedFeedWarmupPort;
}) {
  const regionCode: RegionCode = options?.regionCode ?? "CN-Region";
  const clock = createTestClock();
  const db = new InMemoryServerDatabase();
  const redis = new InMemoryRedisAdapter({ nowMs: clock.nowMs });
  const storage = new InMemoryObjectStorage();
  const kms = new EnvelopeEncryptionService({
    db,
    kms: new LocalAesMasterKeyWrapper({
      activeKmsKeyId: "kms-ops-v1",
      masterKeysById: new Map([["kms-ops-v1", crypto.randomBytes(32)]]),
    }),
    dekCacheTtlMs: 60_000,
    dekCacheMaxEntries: 128,
    nowMs: clock.nowMs,
  });
  const cacheRepo = new DualDomainCacheRepository({
    db,
    storage,
    kms,
    singleFlight: new SingleFlightCoordinator({
      redis,
      lockTtlMs: 5_000,
      pollIntervalMs: 10,
      waitTimeoutMs: 2_000,
    }),
    config: {
      publicBucket: "pub-bucket",
      privateBucket: "priv-bucket",
      pubTtlHours: 24,
      privTtlHours: 12,
      pubMaxBytes: 10 * 1024 * 1024,
      privMaxBytes: 10 * 1024 * 1024,
      nowMs: clock.nowMs,
    },
  });

  const bundleKey = generateEd25519KeyPairPem();
  const revokedBundleKey = generateEd25519KeyPairPem();
  const attestationKey = generateEd25519KeyPairPem();
  const revokedAttestationKey = generateEd25519KeyPairPem();
  const rsaKeyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rsaPublicPem = rsaKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();

  const bundleSigningKeys: readonly TrustedEd25519Key[] = [
    { keyId: "cfg-sign-key-v1", publicKeyPem: bundleKey.publicKeyPem },
    { keyId: "cfg-sign-key-revoked", publicKeyPem: revokedBundleKey.publicKeyPem, revoked: true },
    { keyId: "cfg-sign-key-rsa", publicKeyPem: rsaPublicPem },
  ];
  const attestationPublicKeys: readonly TrustedEd25519Key[] = [
    { keyId: "testbench-gate-ed25519", publicKeyPem: attestationKey.publicKeyPem },
    {
      keyId: "testbench-gate-revoked",
      publicKeyPem: revokedAttestationKey.publicKeyPem,
      revoked: true,
    },
  ];

  const configReleaseService = new ConfigReleaseService({
    regionCode,
    initialActiveVersion: "2026.11.26-base",
    bundleSigningKeys,
    attestationPublicKeys,
    redis,
    nowMs: clock.nowMs,
  });
  const runtimeFlagService = new RuntimeFlagService({
    regionCode,
    flagMaxHours: options?.flagMaxHours ?? 24,
    flagApplySec: options?.flagApplySec ?? 10,
    redis,
    nowMs: clock.nowMs,
  });
  const incidentService = new IncidentClosureService({
    regionCode,
    nowMs: clock.nowMs,
  });
  const publicCacheDenylistService = new PublicCacheDenylistService({
    regionCode,
    purgeMaxSec: options?.purgeMaxSec ?? 300,
    redis,
    cacheRepo,
    nowMs: clock.nowMs,
  });
  cacheRepo.attachPublicDenylistChecker((hash) => publicCacheDenylistService.isDenylisted(hash));

  const complaintsService = new CnComplianceComplaintsService({
    regionCode,
    cacheDenylistService: publicCacheDenylistService,
    nowMs: clock.nowMs,
  });
  const recommendedFeedService = new RecommendedFeedAdminService({
    regionCode,
    ...(options?.warmupPort !== undefined ? { warmupPort: options.warmupPort } : {}),
    nowMs: clock.nowMs,
  });

  const alertsChannel = new InMemoryAlertChannel("ops-closure-alerts");
  const scopeDirectory = new Map<string, string>();
  const ownerA = makeAdminActor("adm_owner_a", regionCode, ["viewer", "ops", "owner"]);
  const ownerB = makeAdminActor("adm_owner_b", regionCode, ["viewer", "ops", "owner"]);
  const complianceOfficer = makeAdminActor("adm_compliance_01", regionCode, [
    "viewer",
    "compliance",
  ]);
  const actors = [ownerA, ownerB, complianceOfficer];

  const app = createAdminApiApp({
    regionCode,
    rpId: TEST_RP_ID,
    origin: TEST_ORIGIN,
    auditHmacSecret: TEST_AUDIT_HMAC_SECRET,
    db,
    redis,
    cacheRepo,
    alertChannels: [alertsChannel],
    configReleaseService,
    runtimeFlagService,
    incidentService,
    publicCacheDenylistService,
    complaintsService,
    recommendedFeedService,
    resolveUserIdByAccountScopeHash: async (hash) => scopeDirectory.get(hash) ?? null,
    opsConfigOverrides: {
      require_maker_checker: options?.requireMakerChecker ?? false,
      flag_max_hours: options?.flagMaxHours ?? 24,
      flag_apply_sec: options?.flagApplySec ?? 10,
      purge_max_sec: options?.purgeMaxSec ?? 300,
    },
    initialAdmins: actors.map((a) => a.account),
    initialCredentials: actors.map((a) => ({
      credentialId: a.credentialId,
      adminId: a.account.adminId,
      algorithm: "Ed25519",
      publicKeyPem: a.keyPair.publicKeyPem,
      signCount: 0,
      createdAtEpochMs: clock.nowMs(),
      revokedAtEpochMs: null,
    })),
    nowMs: clock.nowMs,
  });

  return {
    app,
    clock,
    db,
    redis,
    storage,
    kms,
    cacheRepo,
    regionCode,
    alertsChannel,
    scopeDirectory,
    bundleKey,
    revokedBundleKey,
    attestationKey,
    revokedAttestationKey,
    configReleaseService,
    runtimeFlagService,
    incidentService,
    publicCacheDenylistService,
    complaintsService,
    recommendedFeedService,
    ownerA,
    ownerB,
    complianceOfficer,
  };
}

describe("Task 4.3 — Signed Config Canary Rollout, Runtime Flags, Ops Closure & Public Cache Denylist", () => {
  it("1. Fail-closed verification rejects invalid/revoked Ed25519 bundle signatures and missing/expired/tampered/mismatched gate_attestation_jws with 403", async () => {
    const h = createOpsHarness({ regionCode: "CN-Region" });
    const ownerToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerA,
      role: "owner",
    });

    const bundlePayload = assembleRegionConfigBundle({
      regionCode: "CN-Region",
      configVersion: "2026.11.27-rc1",
      gitSha: "a".repeat(40),
      createdAtEpochMs: h.clock.nowMs(),
    });
    const signedBundle = signConfigBundle(
      bundlePayload,
      h.bundleKey.privateKeyPem,
      "cfg-sign-key-v1",
    );
    h.configReleaseService.registerBundlePayload("bnd_cn_rc1", bundlePayload);

    const nowSec = Math.floor(h.clock.nowMs() / 1_000);
    const validJws = signTestGateAttestationJws({
      privateKey: h.attestationKey.privateKey,
      kid: "testbench-gate-ed25519",
      region: "CN-Region",
      configVersion: "2026.11.27-rc1",
      nowSec,
    });

    const sendPublish = async (overrides: Record<string, unknown>) => {
      const reauthToken = await acquireReauth({
        app: h.app,
        regionCode: "CN-Region",
        sessionToken: ownerToken,
        actor: h.ownerA,
        targetAction: "admin.config.publish",
      });
      return h.app.request("/v3/admin/config-releases/publish", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          bundle_id: "bnd_cn_rc1",
          config_version: "2026.11.27-rc1",
          region_code: "CN-Region",
          bundle_sha256: signedBundle.payload_sha256,
          signature_b64: signedBundle.signature_b64,
          signing_key_id: "cfg-sign-key-v1",
          gate_attestation_jws: validJws,
          canary_percent: 10,
          min_observation_sec: 300,
          reason: "Testing cryptographic release verification",
          reauth_token_id: reauthToken,
          ...overrides,
        }),
      });
    };

    // (a) Unknown signing_key_id -> 403 CONFIG_SIGNATURE_INVALID
    const unknownKeyRes = await sendPublish({ signing_key_id: "cfg-sign-unknown" });
    expect(unknownKeyRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await unknownKeyRes.json()).error_code).toBe(
      "CONFIG_SIGNATURE_INVALID",
    );

    // (b) Revoked signing_key_id -> 403 CONFIG_SIGNATURE_INVALID
    const revokedBundleSig = signConfigBundle(
      bundlePayload,
      h.revokedBundleKey.privateKeyPem,
      "cfg-sign-key-revoked",
    );
    const revokedKeyRes = await sendPublish({
      signing_key_id: "cfg-sign-key-revoked",
      signature_b64: revokedBundleSig.signature_b64,
    });
    expect(revokedKeyRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await revokedKeyRes.json()).error_code).toBe(
      "CONFIG_SIGNATURE_INVALID",
    );

    // (c) Non-Ed25519 (RSA) key in registry -> 403 CONFIG_SIGNATURE_INVALID
    const rsaKeyRes = await sendPublish({ signing_key_id: "cfg-sign-key-rsa" });
    expect(rsaKeyRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await rsaKeyRes.json()).error_code).toBe(
      "CONFIG_SIGNATURE_INVALID",
    );

    // (d) Tampered signature -> 403 CONFIG_SIGNATURE_INVALID
    const badSigRes = await sendPublish({
      signature_b64: Buffer.alloc(64, 0x77).toString("base64"),
    });
    expect(badSigRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await badSigRes.json()).error_code).toBe(
      "CONFIG_SIGNATURE_INVALID",
    );

    // (e) Tampered bundle_sha256 -> 403 CONFIG_SIGNATURE_INVALID
    const badHashRes = await sendPublish({ bundle_sha256: "f".repeat(64) });
    expect(badHashRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await badHashRes.json()).error_code).toBe(
      "CONFIG_SIGNATURE_INVALID",
    );

    // (f) Tampered JWS signature -> 403 GATE_ATTESTATION_INVALID
    const jwsParts = validJws.split(".");
    const tamperedJws = `${jwsParts[0]}.${jwsParts[1]}.${Buffer.alloc(64, 0x33).toString("base64url")}`;
    const tamperedJwsRes = await sendPublish({ gate_attestation_jws: tamperedJws });
    expect(tamperedJwsRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await tamperedJwsRes.json()).error_code).toBe(
      "GATE_ATTESTATION_INVALID",
    );

    // (g) Wrong JWS alg (HS256) -> 403 GATE_ATTESTATION_INVALID
    const wrongAlgJws = signTestGateAttestationJws({
      privateKey: h.attestationKey.privateKey,
      kid: "testbench-gate-ed25519",
      alg: "HS256",
      region: "CN-Region",
      configVersion: "2026.11.27-rc1",
      nowSec,
    });
    const wrongAlgRes = await sendPublish({ gate_attestation_jws: wrongAlgJws });
    expect(wrongAlgRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await wrongAlgRes.json()).error_code).toBe(
      "GATE_ATTESTATION_INVALID",
    );

    // (h) Expired JWS -> 403 GATE_ATTESTATION_INVALID
    const expiredJws = signTestGateAttestationJws({
      privateKey: h.attestationKey.privateKey,
      kid: "testbench-gate-ed25519",
      region: "CN-Region",
      configVersion: "2026.11.27-rc1",
      nowSec: nowSec - 7_200,
      ttlSec: 3_600,
    });
    const expiredRes = await sendPublish({ gate_attestation_jws: expiredJws });
    expect(expiredRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await expiredRes.json()).error_code).toBe(
      "GATE_ATTESTATION_INVALID",
    );

    // (i) Wrong region in JWS -> 403 GATE_ATTESTATION_INVALID
    const wrongRegionJws = signTestGateAttestationJws({
      privateKey: h.attestationKey.privateKey,
      kid: "testbench-gate-ed25519",
      region: "Global-Region",
      configVersion: "2026.11.27-rc1",
      nowSec,
    });
    const wrongRegionRes = await sendPublish({ gate_attestation_jws: wrongRegionJws });
    expect(wrongRegionRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await wrongRegionRes.json()).error_code).toBe(
      "GATE_ATTESTATION_INVALID",
    );

    // (j) Wrong config_version in JWS -> 403 GATE_ATTESTATION_INVALID
    const wrongVerJws = signTestGateAttestationJws({
      privateKey: h.attestationKey.privateKey,
      kid: "testbench-gate-ed25519",
      region: "CN-Region",
      configVersion: "2026.11.27-other",
      nowSec,
    });
    const wrongVerRes = await sendPublish({ gate_attestation_jws: wrongVerJws });
    expect(wrongVerRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await wrongVerRes.json()).error_code).toBe(
      "GATE_ATTESTATION_INVALID",
    );

    // (k) must_fail_catch_rate < 1 -> 403 GATE_ATTESTATION_INVALID
    const weakCanaryJws = signTestGateAttestationJws({
      privateKey: h.attestationKey.privateKey,
      kid: "testbench-gate-ed25519",
      region: "CN-Region",
      configVersion: "2026.11.27-rc1",
      nowSec,
      mustFailCanaryCount: 4,
      mustFailCaughtCount: 3,
      mustFailCatchRate: 0.75,
    });
    const weakCanaryRes = await sendPublish({ gate_attestation_jws: weakCanaryJws });
    expect(weakCanaryRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await weakCanaryRes.json()).error_code).toBe(
      "GATE_ATTESTATION_INVALID",
    );

    // (l) Missing gate_attestation_jws -> 400 INVALID_PAYLOAD
    const missingJwsRes = await sendPublish({ gate_attestation_jws: undefined });
    expect(missingJwsRes.status).toBe(400);
  });

  it("2. Runs deterministic canary bucketing, enforces min_observation_sec soak guard, promotes to 100%, supports Maker-Checker, and executes one-click rollback", async () => {
    const h = createOpsHarness({ regionCode: "CN-Region" });
    const ownerToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerA,
      role: "owner",
    });

    const reloadMessages: string[] = [];
    const unsubscribeReload = await h.redis.subscribe("pcr:config-release:CN-Region", (msg) => {
      reloadMessages.push(msg);
    });

    const bundleSha = "c".repeat(64);
    const manifestSig = signConfigReleaseManifest(
      {
        bundle_id: "bnd_cn_v2",
        config_version: "2026.11.27-v2",
        region_code: "CN-Region",
        bundle_sha256: bundleSha,
      },
      h.bundleKey.privateKeyPem,
    );
    const nowSec = Math.floor(h.clock.nowMs() / 1_000);
    const validJws = signTestGateAttestationJws({
      privateKey: h.attestationKey.privateKey,
      kid: "testbench-gate-ed25519",
      region: "CN-Region",
      configVersion: "2026.11.27-v2",
      nowSec,
      ttlSec: 86_400,
    });

    const publishStep = async (canaryPercent: number, minObservationSec: number) => {
      const reauthToken = await acquireReauth({
        app: h.app,
        regionCode: "CN-Region",
        sessionToken: ownerToken,
        actor: h.ownerA,
        targetAction: "admin.config.publish",
      });
      return h.app.request("/v3/admin/config-releases/publish", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          bundle_id: "bnd_cn_v2",
          config_version: "2026.11.27-v2",
          region_code: "CN-Region",
          bundle_sha256: bundleSha,
          signature_b64: manifestSig,
          signing_key_id: "cfg-sign-key-v1",
          gate_attestation_jws: validJws,
          canary_percent: canaryPercent,
          min_observation_sec: minObservationSec,
          reason: `Canary rollout stage ${canaryPercent}%`,
          reauth_token_id: reauthToken,
        }),
      });
    };

    // Start canary at 10% with 300s soak window
    const step10Res = await publishStep(10, 300);
    expect(step10Res.status).toBe(200);
    const state10 = ConfigReleaseStateSchema.parse(await step10Res.json());
    expect(state10.active_config_version).toBe("2026.11.26-base");
    expect(state10.canary_config_version).toBe("2026.11.27-v2");
    expect(state10.canary_percent).toBe(10);
    expect(state10.min_observation_sec).toBe(300);

    // Deterministic canary bucketing check
    expect(isUserInCanaryBucket("usr_test_1", 0, state10.release_id)).toBe(false);
    expect(isUserInCanaryBucket("usr_test_1", 100, state10.release_id)).toBe(true);
    let inBucketCount = 0;
    for (let i = 0; i < 1_000; i += 1) {
      const uid = `usr_bucket_${i}`;
      const first = isUserInCanaryBucket(uid, 10, state10.release_id);
      const second = isUserInCanaryBucket(uid, 10, state10.release_id);
      expect(first).toBe(second);
      if (first) {
        inBucketCount += 1;
      }
    }
    expect(inBucketCount).toBeGreaterThan(60);
    expect(inBucketCount).toBeLessThan(140);

    // Premature advance at +299s -> 409 SOAK_WINDOW_NOT_MET
    h.clock.advanceSec(299);
    const prematureRes = await publishStep(50, 300);
    expect(prematureRes.status).toBe(409);
    const prematureErr = ApiErrorSchema.parse(await prematureRes.json());
    expect(prematureErr.message).toContain("SOAK_WINDOW_NOT_MET");

    // Advance past 300s -> promote to 50%, then after another 300s promote to 100%
    h.clock.advanceSec(1);
    const step50Res = await publishStep(50, 300);
    expect(step50Res.status).toBe(200);
    expect(ConfigReleaseStateSchema.parse(await step50Res.json()).canary_percent).toBe(50);

    h.clock.advanceSec(300);
    const promoteRes = await publishStep(100, 300);
    expect(promoteRes.status).toBe(200);
    const promoted = ConfigReleaseStateSchema.parse(await promoteRes.json());
    expect(promoted.active_config_version).toBe("2026.11.27-v2");
    expect(promoted.canary_config_version).toBeNull();
    expect(promoted.canary_percent).toBe(0);

    // Create incident and execute one-click rollback to previous baseline
    const createdInc = h.incidentService.createIncident({
      regionCode: "CN-Region",
      severity: "P1",
      summary: "Canary regression on 2026.11.27-v2",
      incidentId: "INC-ROLLBACK-01",
    });

    const rbReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: ownerToken,
      actor: h.ownerA,
      targetAction: "admin.config.rollback",
    });
    const rbRes = await h.app.request("/v3/admin/config-releases/rollback", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        target_config_version: "2026.11.26-base",
        incident_id: createdInc.incident.incident_id,
        reason: "Rollback to verified baseline during incident",
        reauth_token_id: rbReauth,
      }),
    });
    expect(rbRes.status).toBe(200);
    const rolledBack = ConfigReleaseStateSchema.parse(await rbRes.json());
    expect(rolledBack.active_config_version).toBe("2026.11.26-base");
    expect(rolledBack.canary_config_version).toBeNull();
    expect(rolledBack.canary_percent).toBe(0);
    expect(reloadMessages.length).toBeGreaterThanOrEqual(4);
    expect(reloadMessages[reloadMessages.length - 1]).toContain("CONFIG_ROLLBACK");

    const linkedIncident = h.incidentService.getIncident("INC-ROLLBACK-01");
    expect(linkedIncident?.incident.linked_release_id).toBe(rolledBack.release_id);

    // Rollback to nonexistent version -> 404
    const badRbReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: ownerToken,
      actor: h.ownerA,
      targetAction: "admin.config.rollback",
    });
    const badRbRes = await h.app.request("/v3/admin/config-releases/rollback", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        target_config_version: "does-not-exist-v99",
        reason: "Rollback unknown version test",
        reauth_token_id: badRbReauth,
      }),
    });
    expect(badRbRes.status).toBe(404);

    // Maker-Checker flow for config publish
    const mc = createOpsHarness({ regionCode: "CN-Region", requireMakerChecker: true });
    const makerToken = await loginAndElevate({
      app: mc.app,
      regionCode: "CN-Region",
      actor: mc.ownerA,
      role: "owner",
    });
    const checkerToken = await loginAndElevate({
      app: mc.app,
      regionCode: "CN-Region",
      actor: mc.ownerB,
      role: "owner",
    });
    const mcSig = signConfigReleaseManifest(
      {
        bundle_id: "bnd_mc_01",
        config_version: "2026.11.27-mc",
        region_code: "CN-Region",
        bundle_sha256: "d".repeat(64),
      },
      mc.bundleKey.privateKeyPem,
    );
    const mcJws = signTestGateAttestationJws({
      privateKey: mc.attestationKey.privateKey,
      kid: "testbench-gate-ed25519",
      region: "CN-Region",
      configVersion: "2026.11.27-mc",
      nowSec: Math.floor(mc.clock.nowMs() / 1_000),
    });
    const mcReauth = await acquireReauth({
      app: mc.app,
      regionCode: "CN-Region",
      sessionToken: makerToken,
      actor: mc.ownerA,
      targetAction: "admin.config.publish",
    });
    const proposeRes = await mc.app.request("/v3/admin/config-releases/publish", {
      method: "POST",
      headers: {
        authorization: `Bearer ${makerToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        bundle_id: "bnd_mc_01",
        config_version: "2026.11.27-mc",
        region_code: "CN-Region",
        bundle_sha256: "d".repeat(64),
        signature_b64: mcSig,
        signing_key_id: "cfg-sign-key-v1",
        gate_attestation_jws: mcJws,
        canary_percent: 10,
        min_observation_sec: 300,
        reason: "Maker-checker config release proposal",
        reauth_token_id: mcReauth,
      }),
    });
    expect(proposeRes.status).toBe(202);
    const proposal = (await proposeRes.json()) as { status: string; approval_id: string };
    expect(proposal.status).toBe("PENDING_APPROVAL");

    const checkerReauth = await acquireReauth({
      app: mc.app,
      regionCode: "CN-Region",
      sessionToken: checkerToken,
      actor: mc.ownerB,
      targetAction: "admin.approval.approve",
    });
    const approveRes = await mc.app.request(`/v3/admin/approvals/${proposal.approval_id}/approve`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${checkerToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        reason: "Second owner verified config release attestation",
        reauth_token_id: checkerReauth,
      }),
    });
    expect(approveRes.status).toBe(200);
    const approvedBody = (await approveRes.json()) as { status: string; result: unknown };
    expect(approvedBody.status).toBe("APPROVED");
    expect(ConfigReleaseStateSchema.parse(approvedBody.result).canary_config_version).toBe(
      "2026.11.27-mc",
    );

    await unsubscribeReload();
  });

  it("3. Enforces runtime flag TTL bounds, broadcasts cross-instance Redis Pub/Sub hot-reload with ACK confirmation, and auto-expires past ttl_hours", async () => {
    const h = createOpsHarness({ regionCode: "CN-Region", flagMaxHours: 24, flagApplySec: 10 });
    const opsToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerA,
      role: "ops",
    });

    const instance1 = new RuntimeFlagInstanceSubscriber({
      redis: h.redis,
      regionCode: "CN-Region",
      instanceId: "bff-cn-pod-01",
      nowMs: h.clock.nowMs,
    });
    const instance2 = new RuntimeFlagInstanceSubscriber({
      redis: h.redis,
      regionCode: "CN-Region",
      instanceId: "bff-cn-pod-02",
      nowMs: h.clock.nowMs,
    });
    await instance1.start();
    await instance2.start();

    // Out-of-range ttl_hours (25 > 24) -> rejected 400 INVALID_PAYLOAD
    const badTtlReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.flags.set",
    });
    const badTtlRes = await h.app.request("/v3/admin/flags/set", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        flag_key: "disable_hedged_tts",
        enabled: true,
        ttl_hours: 25,
        reason: "Exceeding flagMaxHours should fail",
        reauth_token_id: badTtlReauth,
      }),
    });
    expect(badTtlRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await badTtlRes.json()).error_code).toBe("INVALID_PAYLOAD");

    // Valid flag set broadcasts to 2 BFF subscribers and collects 2 ACKs within flagApplySec
    const validReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.flags.set",
    });
    const setRes = await h.app.request("/v3/admin/flags/set", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        flag_key: "disable_hedged_tts",
        enabled: true,
        ttl_hours: 4,
        reason: "Mitigate vendor TTS burst latency",
        reauth_token_id: validReauth,
      }),
    });
    expect(setRes.status).toBe(200);
    const flagState = RuntimeFlagStateSchema.parse(await setRes.json());
    expect(flagState.enabled).toBe(true);
    expect(flagState.applied_instance_count).toBe(2);
    expect(flagState.apply_latency_sec).toBeLessThanOrEqual(10);
    expect(flagState.expires_at_epoch_ms).toBe(h.clock.nowMs() + 4 * 3_600_000);

    // Immediately active on service and both BFF instances
    expect(h.runtimeFlagService.isFlagEnabled("CN-Region", "disable_hedged_tts")).toBe(true);
    expect(instance1.isFlagEnabled("disable_hedged_tts")).toBe(true);
    expect(instance2.isFlagEnabled("disable_hedged_tts")).toBe(true);

    // Advance virtual clock past ttl_hours -> automatically expires everywhere
    h.clock.advanceHours(4);
    expect(h.runtimeFlagService.isFlagEnabled("CN-Region", "disable_hedged_tts")).toBe(false);
    expect(instance1.isFlagEnabled("disable_hedged_tts")).toBe(false);
    expect(instance2.isFlagEnabled("disable_hedged_tts")).toBe(false);

    // Re-authenticate after 4h idle expiry to inspect GET /v3/admin/flags
    const freshViewerToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerA,
      role: "viewer",
    });
    const listRes = await h.app.request("/v3/admin/flags", {
      headers: { authorization: `Bearer ${freshViewerToken}`, "x-admin-region": "CN-Region" },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      flags: Array<{ flag_key: string; enabled: boolean }>;
    };
    const listed = listBody.flags.find((item) => item.flag_key === "disable_hedged_tts");
    expect(listed?.enabled).toBe(false);

    await instance1.stop();
    await instance2.stop();
  });

  it("4. Immediately purges PUBLIC cache on denylist takedown, propagates over Redis Pub/Sub, blocks reads (null) and writes (451 PublicCacheDenylistedError)", async () => {
    const h = createOpsHarness({ regionCode: "CN-Region", purgeMaxSec: 300 });
    const opsToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerA,
      role: "ops",
    });

    const peerSubscriber = new PublicCacheDenylistSubscriber({
      redis: h.redis,
      regionCode: "CN-Region",
    });
    await peerSubscriber.start();

    const targetContentSha = "e".repeat(64);
    const privateScopeHash = computeAccountScopeHash("usr_private_01", "salt-ops");
    await h.db.withTransaction(async (tx) => {
      await tx.createUser({
        userId: "usr_private_01",
        homeRegion: "CN-Region",
        status: "ACTIVE",
        supportCode: "SUP-PRIV01",
        emailHash: null,
        emailEnc: null,
        createdAt: new Date(h.clock.nowMs()),
        erasedAt: null,
      });
    });
    await h.kms.ensureUserDek("usr_private_01", privateScopeHash);

    // Seed PUBLIC audio cache and PRIVATE audio cache
    await h.cacheRepo.put({
      cacheKey: "pub_audio_post_42_seg_0",
      cacheDomain: "PUBLIC",
      artifactKind: "AUDIO_SLICE",
      accountScopeHash: null,
      providerId: "dashscope",
      resolvedVoiceId: "cosyvoice-zh-1",
      audioDurationMs: 3_200,
      serverTextSha256: targetContentSha,
      audioSha256: "1".repeat(64),
      contentType: "audio/mpeg",
      payload: Uint8Array.from([1, 2, 3, 4, 5]),
    });
    await h.cacheRepo.put({
      cacheKey: "priv_audio_post_42_seg_0",
      cacheDomain: "PRIVATE",
      artifactKind: "AUDIO_SLICE",
      accountScopeHash: privateScopeHash,
      providerId: "dashscope",
      resolvedVoiceId: "cosyvoice-zh-1",
      audioDurationMs: 3_200,
      serverTextSha256: targetContentSha,
      audioSha256: "1".repeat(64),
      contentType: "audio/mpeg",
      payload: Uint8Array.from([9, 8, 7]),
    });

    // Verify PUBLIC cache HIT before takedown
    const beforeHit = await h.cacheRepo.get({
      cacheKey: "pub_audio_post_42_seg_0",
      cacheDomain: "PUBLIC",
      requesterAccountScopeHash: null,
    });
    expect(beforeHit?.hit).toBe(true);

    // Execute denylist takedown via admin API
    const denyReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.cache_denylist.add",
    });
    const denyRes = await h.app.request("/v3/admin/cache-denylist", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        content_sha256: targetContentSha,
        reason_code: "COMPLIANCE_TAKEDOWN",
        reason: "Verified policy takedown notice",
        reauth_token_id: denyReauth,
      }),
    });
    expect(denyRes.status).toBe(200);
    const entry = PublicCacheDenylistEntrySchema.parse(await denyRes.json());
    expect(entry.content_sha256).toBe(targetContentSha);
    expect(entry.purge_sla_sec).toBeLessThanOrEqual(300);

    // Peer subscriber received Redis broadcast immediately
    expect(peerSubscriber.isDenylisted(targetContentSha)).toBe(true);

    // Immediate PUBLIC get() returns null (0 hit) and storage object purged
    const afterGet = await h.cacheRepo.get({
      cacheKey: "pub_audio_post_42_seg_0",
      cacheDomain: "PUBLIC",
      requesterAccountScopeHash: null,
    });
    expect(afterGet).toBeNull();
    expect(await h.storage.listKeysByPrefix("pub-bucket", "public/")).toHaveLength(0);

    // Re-caching denylisted PUBLIC content throws PublicCacheDenylistedError (451)
    await expect(
      h.cacheRepo.put({
        cacheKey: "pub_audio_post_42_seg_0_retry",
        cacheDomain: "PUBLIC",
        artifactKind: "AUDIO_SLICE",
        accountScopeHash: null,
        providerId: "dashscope",
        resolvedVoiceId: "cosyvoice-zh-1",
        audioDurationMs: 3_200,
        serverTextSha256: targetContentSha,
        audioSha256: "2".repeat(64),
        contentType: "audio/mpeg",
        payload: Uint8Array.from([1, 2, 3]),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(PublicCacheDenylistedError);
      const typed = err as PublicCacheDenylistedError;
      expect(typed.statusCode).toBe(451);
      expect(typed.errorCode).toBe("PUBLIC_CACHE_DENYLISTED");
      return true;
    });

    // PRIVATE domain entry remains isolated and readable by its owner
    const privStillHit = await h.cacheRepo.get({
      cacheKey: "priv_audio_post_42_seg_0",
      cacheDomain: "PRIVATE",
      requesterAccountScopeHash: privateScopeHash,
    });
    expect(privStillHit?.hit).toBe(true);

    await peerSubscriber.stop();
  });

  it("5. Completes full operational closure: alert escalation -> P0 incident -> linked flag -> idempotent compensation -> linked rollback -> resolved + audit & alerts", async () => {
    const h = createOpsHarness({ regionCode: "CN-Region" });

    // Seed affected end user
    const nowDate = new Date(h.clock.nowMs());
    const userScopeHash = computeAccountScopeHash("usr_outage_01", "salt-closure");
    h.scopeDirectory.set(userScopeHash, "usr_outage_01");
    await h.db.withTransaction(async (tx) => {
      await tx.createUser({
        userId: "usr_outage_01",
        homeRegion: "CN-Region",
        status: "ACTIVE",
        supportCode: "SUP-OUTAGE1",
        emailHash: crypto.createHash("sha256").update("outage@example.com").digest("hex"),
        emailEnc: "enc:outage@example.com",
        createdAt: nowDate,
        erasedAt: null,
      });
      await tx.upsertQuotaBalance({
        userId: "usr_outage_01",
        billingPeriodKey: "2026-11",
        tier: "PRO",
        rateVersion: "rate_v1",
        grantedMc: 50_000,
        usedMc: 12_000,
        adjustmentMc: 0,
        updatedAt: nowDate,
      });
    });

    // Step 1: Alert unacked past SLA escalates to P0 incident
    const alertTriggeredAt = h.clock.nowMs() - 400_000;
    const escalated = h.incidentService.escalateAlertToIncident({
      alertId: "alt_p0_tts_outage",
      regionCode: "CN-Region",
      severity: "P0",
      summary: "Primary TTS vendor outage in CN-Region exceeded 300s SLA",
      triggeredAtEpochMs: alertTriggeredAt,
      ackSlaSec: 300,
      ackedAtEpochMs: null,
    });
    const incidentId = escalated.incident.incident_id;
    expect(AdminIncidentSchema.parse(escalated.incident).severity).toBe("P0");
    expect(escalated.incident.status).toBe("OPEN");

    const opsToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerA,
      role: "ops",
    });
    const ownerToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerB,
      role: "owner",
    });

    // Step 2: Ops activates linked emergency flag
    const flagReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.flags.set",
    });
    const flagRes = await h.app.request("/v3/admin/flags/set", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        flag_key: "disable_primary_tts",
        enabled: true,
        ttl_hours: 2,
        incident_id: incidentId,
        reason: "Isolate failing primary TTS vendor during P0 outage",
        reauth_token_id: flagReauth,
      }),
    });
    expect(flagRes.status).toBe(200);

    // Step 3: Owner executes idempotent batch compensation linked to incident; retry does not double-credit
    const compPayload = {
      region_code: "CN-Region",
      incident_id: incidentId,
      idempotency_key: "idem_closure_p0_batch_01",
      per_account_mc: 3_000,
      target_account_scope_hashes: [userScopeHash],
      reason: "P0 TTS outage compensation linked to incident",
    };
    const compReauth1 = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: ownerToken,
      actor: h.ownerB,
      targetAction: "admin.quota.compensate",
    });
    const compRes1 = await h.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({ ...compPayload, reauth_token_id: compReauth1 }),
    });
    expect(compRes1.status).toBe(200);
    const compBody1 = BatchCompensationResponseSchema.parse(await compRes1.json());

    const compReauth2 = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: ownerToken,
      actor: h.ownerB,
      targetAction: "admin.quota.compensate",
    });
    const compRes2 = await h.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({ ...compPayload, reauth_token_id: compReauth2 }),
    });
    expect(compRes2.status).toBe(200);
    const compBody2 = BatchCompensationResponseSchema.parse(await compRes2.json());
    expect(compBody2.batch_id).toBe(compBody1.batch_id);

    const bal = await h.db.withTransaction((tx) => tx.lockQuotaBalance("usr_outage_01", "2026-11"));
    expect(bal?.adjustmentMc).toBe(3_000);

    // Step 4: Ops triggers linked rollback
    const rbReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.config.rollback",
    });
    const rbRes = await h.app.request("/v3/admin/config-releases/rollback", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        target_config_version: "2026.11.26-base",
        incident_id: incidentId,
        reason: "Confirm rollback to clean baseline config",
        reauth_token_id: rbReauth,
      }),
    });
    expect(rbRes.status).toBe(200);
    const rbState = ConfigReleaseStateSchema.parse(await rbRes.json());

    // Step 5: Transition incident OPEN -> MITIGATED -> RESOLVED
    for (const nextStatus of ["MITIGATED", "RESOLVED"] as const) {
      const stReauth = await acquireReauth({
        app: h.app,
        regionCode: "CN-Region",
        sessionToken: opsToken,
        actor: h.ownerA,
        targetAction: "admin.incidents.status",
      });
      const stRes = await h.app.request(`/v3/admin/incidents/${incidentId}/status`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${opsToken}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          region_code: "CN-Region",
          status: nextStatus,
          reason: `Incident transitioned to ${nextStatus}`,
          reauth_token_id: stReauth,
        }),
      });
      expect(stRes.status).toBe(200);
    }

    // Verify full closure record via GET /v3/admin/incidents
    const incListRes = await h.app.request("/v3/admin/incidents", {
      headers: { authorization: `Bearer ${opsToken}`, "x-admin-region": "CN-Region" },
    });
    expect(incListRes.status).toBe(200);
    const incList = (await incListRes.json()) as {
      incidents: Array<{
        incident: ReturnType<typeof AdminIncidentSchema.parse>;
        linked_compensation_batch_ids: string[];
      }>;
    };
    const closedRecord = incList.incidents.find((item) => item.incident.incident_id === incidentId);
    expect(closedRecord?.incident.status).toBe("RESOLVED");
    expect(closedRecord?.incident.linked_flag_keys).toContain("disable_primary_tts");
    expect(closedRecord?.incident.linked_release_id).toBe(rbState.release_id);
    expect(closedRecord?.linked_compensation_batch_ids).toContain(compBody1.batch_id);

    // Verify append-only audit log and independent alerts captured all closure mutations
    const auditRes = await h.app.request("/v3/admin/audit-logs?limit=50", {
      headers: { authorization: `Bearer ${ownerToken}`, "x-admin-region": "CN-Region" },
    });
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { entries: Array<{ action: string }> };
    const actions = auditBody.entries.map((entry) => entry.action);
    expect(actions).toContain("RUNTIME_FLAG_SET");
    expect(actions).toContain("QUOTA_BATCH_COMPENSATION");
    expect(actions).toContain("CONFIG_RELEASE_ROLLBACK");
    expect(actions).toContain("INCIDENT_STATUS_TRANSITION");
    expect(JSON.stringify(auditBody)).not.toContain("usr_outage_01");

    const alertTypes = h.alertsChannel.events.map((ev) => ev.eventType);
    expect(alertTypes).toContain("ADMIN_RUNTIME_FLAG_UPDATED");
    expect(alertTypes).toContain("ADMIN_QUOTA_COMPENSATED");
    expect(alertTypes).toContain("ADMIN_CONFIG_ROLLBACK");
    expect(alertTypes).toContain("ADMIN_INCIDENT_UPDATED");
  });

  it("6. Isolates CN complaints queue to compliance role in CN-Region, blocks owner (ROLE_SEPARATION_VIOLATION) and Global-Region, and links takedown to PublicCacheDenylistService", async () => {
    const cn = createOpsHarness({ regionCode: "CN-Region" });
    const targetSha = "9".repeat(64);
    await cn.cacheRepo.put({
      cacheKey: "pub_cn_reported_audio",
      cacheDomain: "PUBLIC",
      artifactKind: "AUDIO_SLICE",
      accountScopeHash: null,
      providerId: "dashscope",
      resolvedVoiceId: "cosyvoice-zh-1",
      audioDurationMs: 2_500,
      serverTextSha256: targetSha,
      audioSha256: "8".repeat(64),
      contentType: "audio/mpeg",
      payload: Uint8Array.from([4, 5, 6]),
    });

    const complaint = cn.complaintsService.submitComplaint({
      complaintId: "cmp_cn_001",
      category: "USER_REPORT_TAKEDOWN",
      contentSha256: targetSha,
    });
    expect(complaint.status).toBe("OPEN");

    // Owner blocked on GET and POST resolve with 403 ROLE_SEPARATION_VIOLATION
    const ownerToken = await loginAndElevate({
      app: cn.app,
      regionCode: "CN-Region",
      actor: cn.ownerA,
      role: "owner",
    });
    const ownerListRes = await cn.app.request("/v3/admin/compliance/complaints", {
      headers: { authorization: `Bearer ${ownerToken}`, "x-admin-region": "CN-Region" },
    });
    expect(ownerListRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await ownerListRes.json()).message).toContain(
      "ROLE_SEPARATION_VIOLATION",
    );

    const ownerResolveRes = await cn.app.request(
      "/v3/admin/compliance/complaints/cmp_cn_001/resolve",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          region_code: "CN-Region",
          resolution_action: "TAKEDOWN_PUBLIC_CACHE",
          reason: "Owner trying to access compliance queue",
          reauth_token_id: "reauth_unused",
        }),
      },
    );
    expect(ownerResolveRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await ownerResolveRes.json()).message).toContain(
      "ROLE_SEPARATION_VIOLATION",
    );

    // Compliance role in CN-Region resolves complaint with takedown linked to PublicCacheDenylistService
    const compToken = await loginAndElevate({
      app: cn.app,
      regionCode: "CN-Region",
      actor: cn.complianceOfficer,
      role: "compliance",
    });
    const resolveReauth = await acquireReauth({
      app: cn.app,
      regionCode: "CN-Region",
      sessionToken: compToken,
      actor: cn.complianceOfficer,
      targetAction: "admin.compliance.complaint.resolve",
    });
    const resolveRes = await cn.app.request("/v3/admin/compliance/complaints/cmp_cn_001/resolve", {
      method: "POST",
      headers: {
        authorization: `Bearer ${compToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        resolution_action: "TAKEDOWN_PUBLIC_CACHE",
        reason: "Confirmed user report takedown",
        reauth_token_id: resolveReauth,
      }),
    });
    expect(resolveRes.status).toBe(200);
    const resolvedBody = (await resolveRes.json()) as {
      complaint: { status: string };
      denylist_entry: unknown;
    };
    expect(resolvedBody.complaint.status).toBe("RESOLVED");
    expect(PublicCacheDenylistEntrySchema.parse(resolvedBody.denylist_entry).content_sha256).toBe(
      targetSha,
    );
    expect(cn.publicCacheDenylistService.isDenylisted(targetSha)).toBe(true);
    expect(
      await cn.cacheRepo.get({
        cacheKey: "pub_cn_reported_audio",
        cacheDomain: "PUBLIC",
        requesterAccountScopeHash: null,
      }),
    ).toBeNull();

    // Global-Region blocked 403 even for compliance role
    const global = createOpsHarness({ regionCode: "Global-Region" });
    const globalCompToken = await loginAndElevate({
      app: global.app,
      regionCode: "Global-Region",
      actor: global.complianceOfficer,
      role: "compliance",
    });
    const globalGetRes = await global.app.request("/v3/admin/compliance/complaints", {
      headers: { authorization: `Bearer ${globalCompToken}`, "x-admin-region": "Global-Region" },
    });
    expect(globalGetRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await globalGetRes.json()).error_code).toBe(
      "ADMIN_REGION_MISMATCH",
    );
  });

  it("7. Curates public recommended-feed via prod_warmup callback and strictly rejects vanity/unknown fields", async () => {
    const warmupCalls: RecommendedFeedWarmupRequest[] = [];
    const warmupPort: RecommendedFeedWarmupPort = {
      callerSource: "prod_warmup",
      warmupPublicFeedItem: vi.fn(async (req: RecommendedFeedWarmupRequest) => {
        warmupCalls.push(req);
        return { warmedAudioReady: true };
      }),
    };
    const h = createOpsHarness({ regionCode: "CN-Region", warmupPort });
    const opsToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerA,
      role: "ops",
    });

    const curateReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.recommended_feed.curate",
    });
    const curateRes = await h.app.request("/v3/admin/recommended-feed/curate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        post_id: "pub_post_2026_01",
        title: "Open Source Systems Engineering Discussion",
        source_domain: "news.ycombinator.com",
        target_lang: "zh-CN",
        estimated_duration_sec: 185,
        publish: true,
        trigger_audio_warmup: true,
        reason: "Curate verified public technical thread",
        reauth_token_id: curateReauth,
      }),
    });
    expect(curateRes.status).toBe(200);
    const curated = RecommendedFeedItemSchema.parse(await curateRes.json());
    expect(curated.warmed_audio_ready).toBe(true);
    expect(curated.published).toBe(true);
    expect(warmupCalls).toHaveLength(1);
    expect(warmupCalls[0]?.callerSource).toBe("prod_warmup");
    expect(warmupCalls[0]?.cacheDomain).toBe("PUBLIC");

    const listRes = await h.app.request("/v3/admin/recommended-feed", {
      headers: { authorization: `Bearer ${opsToken}`, "x-admin-region": "CN-Region" },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: unknown[] };
    expect(listBody.items).toHaveLength(1);
    expect(RecommendedFeedItemSchema.parse(listBody.items[0]).post_id).toBe("pub_post_2026_01");

    // Reject unknown vanity metric field via strict Zod schema
    const badFieldReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.recommended_feed.curate",
    });
    const badFieldRes = await h.app.request("/v3/admin/recommended-feed/curate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        post_id: "pub_post_2026_02",
        title: "Clean Title",
        source_domain: "news.ycombinator.com",
        target_lang: "zh-CN",
        estimated_duration_sec: 120,
        publish: true,
        trigger_audio_warmup: false,
        reason: "Attempting vanity field injection",
        reauth_token_id: badFieldReauth,
        hot_rank: 1,
      }),
    });
    expect(badFieldRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await badFieldRes.json()).error_code).toBe("INVALID_PAYLOAD");

    // Reject banned vanity/floor term inside title
    const bannedTitleReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.recommended_feed.curate",
    });
    const bannedTitleRes = await h.app.request("/v3/admin/recommended-feed/curate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        post_id: "pub_post_2026_03",
        title: "Thread summary with \u70b9\u8d5e\u6570 999",
        source_domain: "news.ycombinator.com",
        target_lang: "zh-CN",
        estimated_duration_sec: 120,
        publish: true,
        trigger_audio_warmup: false,
        reason: "Testing vanity jargon filter",
        reauth_token_id: bannedTitleReauth,
      }),
    });
    expect(bannedTitleRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await bannedTitleRes.json()).error_code).toBe("INVALID_PAYLOAD");
  });

  it("8. Covers HTTP incident creation/invalid transition guards, alert SLA checks, denylist SLA validation, read endpoints, and Redis pub/sub isolation", async () => {
    const h = createOpsHarness({ regionCode: "CN-Region", purgeMaxSec: 300 });
    const opsToken = await loginAndElevate({
      app: h.app,
      regionCode: "CN-Region",
      actor: h.ownerA,
      role: "ops",
    });

    // Alert escalation rejects already-acked and pre-SLA alerts, deduplicates repeats
    expect(() =>
      h.incidentService.escalateAlertToIncident({
        alertId: "alt_acked",
        regionCode: "CN-Region",
        severity: "P1",
        summary: "Already acknowledged alert",
        triggeredAtEpochMs: h.clock.nowMs() - 600_000,
        ackSlaSec: 300,
        ackedAtEpochMs: h.clock.nowMs() - 100_000,
      }),
    ).toThrow(/acknowledged/i);
    expect(() =>
      h.incidentService.escalateAlertToIncident({
        alertId: "alt_fresh",
        regionCode: "CN-Region",
        severity: "P1",
        summary: "Alert within SLA window",
        triggeredAtEpochMs: h.clock.nowMs() - 60_000,
        ackSlaSec: 300,
        ackedAtEpochMs: null,
      }),
    ).toThrow(/ack_sla_sec/i);

    // Create incident via POST /v3/admin/incidents
    const createReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.incidents.create",
    });
    const createRes = await h.app.request("/v3/admin/incidents", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        severity: "P2",
        summary: "Elevated cache miss latency investigation",
        incident_id: "INC-HTTP-CREATE-1",
        reason: "Open tracked incident for latency spike",
        reauth_token_id: createReauth,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as { incident: unknown };
    expect(AdminIncidentSchema.parse(createdBody.incident).incident_id).toBe("INC-HTTP-CREATE-1");

    // Transition to RESOLVED, then verify backward transition RESOLVED -> OPEN returns 409
    const resolveReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.incidents.status",
    });
    const resolveRes = await h.app.request("/v3/admin/incidents/INC-HTTP-CREATE-1/status", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        status: "RESOLVED",
        reason: "Latency returned to normal baseline",
        reauth_token_id: resolveReauth,
      }),
    });
    expect(resolveRes.status).toBe(200);

    const reopenReauth = await acquireReauth({
      app: h.app,
      regionCode: "CN-Region",
      sessionToken: opsToken,
      actor: h.ownerA,
      targetAction: "admin.incidents.status",
    });
    const reopenRes = await h.app.request("/v3/admin/incidents/INC-HTTP-CREATE-1/status", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsToken}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        status: "OPEN",
        reason: "Invalid backward transition check",
        reauth_token_id: reopenReauth,
      }),
    });
    expect(reopenRes.status).toBe(409);

    // Denylist rejects purge_sla_sec > purgeMaxSec
    await expect(
      h.publicCacheDenylistService.addEntry({
        region_code: "CN-Region",
        content_sha256: "7".repeat(64),
        reason_code: "CORRUPTED_AUDIO",
        purge_sla_sec: 301,
      }),
    ).rejects.toThrow(/purge_sla_sec/);

    // Read endpoints GET /v3/admin/config-releases and GET /v3/admin/cache-denylist
    const relRes = await h.app.request("/v3/admin/config-releases", {
      headers: { authorization: `Bearer ${opsToken}`, "x-admin-region": "CN-Region" },
    });
    expect(relRes.status).toBe(200);
    const relBody = (await relRes.json()) as { current: unknown; history: unknown[] };
    expect(ConfigReleaseStateSchema.parse(relBody.current).active_config_version).toBe(
      "2026.11.26-base",
    );
    expect(relBody.history.length).toBeGreaterThanOrEqual(1);

    const denyListRes = await h.app.request("/v3/admin/cache-denylist", {
      headers: { authorization: `Bearer ${opsToken}`, "x-admin-region": "CN-Region" },
    });
    expect(denyListRes.status).toBe(200);
    const denyListBody = (await denyListRes.json()) as {
      purge_max_sec: number;
      entries: unknown[];
    };
    expect(denyListBody.purge_max_sec).toBe(300);

    // Redis pub/sub listener error isolation & unsubscribe idempotency
    const received: string[] = [];
    const unsubBad = await h.redis.subscribe("pcr:test:iso", () => {
      throw new Error("Simulated faulty listener");
    });
    const unsubGood = await h.redis.subscribe("pcr:test:iso", (msg) => {
      received.push(msg);
    });
    expect(await h.redis.publish("pcr:test:iso", "hello-1")).toBe(2);
    expect(received).toEqual(["hello-1"]);
    await unsubBad();
    await unsubBad();
    await unsubGood();
    expect(await h.redis.publish("pcr:test:iso", "hello-2")).toBe(0);
    expect(received).toEqual(["hello-1"]);
  });
});
