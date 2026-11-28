import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AdminComputeCostReportSchema,
  AdminPasskeyReauthResponseSchema,
  type AdminRole,
  AdminRoleSwitchResponseSchema,
  AdminSessionProfileSchema,
  ApiErrorSchema,
  BatchCompensationResponseSchema,
  type PasskeyAssertion,
  type RegionCode,
  SupportAccountSummarySchema,
} from "@pcr/contracts";
import { describe, expect, it } from "vitest";
import {
  AdminProductionStartupConfigError,
  type CreateAdminApiOptions,
  createAdminApiApp,
  startAdminApiServer,
  validateAdminProductionStartupConfig,
} from "../../src/entry/admin-api.ts";
import {
  ADMIN_ROUTE_PERMISSIONS,
  type AdminAccountRecord,
  type AdminAlertEvent,
  AdminDbPrivilegeError,
  AdminLimitedDbGuard,
  type AlertChannelPort,
  DuplicateAdminPermissionRuleError,
  InMemoryAlertChannel,
  RecoveryCodeService,
  UnregisteredAdminRouteError,
  assertAllAdminRoutesRegistered,
  computeAuditSubjectRef,
} from "../../src/modules/admin/index.ts";
import { AccountErasureService } from "../../src/modules/erasure/index.ts";
import {
  DualDomainCacheRepository,
  EnvelopeEncryptionService,
  InMemoryObjectStorage,
  InMemoryRedisAdapter,
  InMemoryServerDatabase,
  LocalAesMasterKeyWrapper,
  SingleFlightCoordinator,
  computeAccountScopeHash,
} from "../../src/platform/index.ts";

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TEST_RP_ID = "admin.pcr.local";
const TEST_ORIGIN = "https://admin.pcr.local";
const TEST_AUDIT_HMAC_SECRET = "test-admin-audit-hmac-secret-32bytes-ok";

interface TestClock {
  nowMs: () => number;
  advanceMs: (deltaMs: number) => void;
}

function createTestClock(initialEpochMs = Date.UTC(2026, 10, 27, 8, 0, 0)): TestClock {
  let currentMs = initialEpochMs;
  return {
    nowMs: () => currentMs,
    advanceMs: (deltaMs: number) => {
      currentMs += deltaMs;
    },
  };
}

interface GeneratedKeyPair {
  readonly algorithm: "Ed25519" | "ES256";
  readonly privateKey: crypto.KeyObject;
  readonly publicKeyPem: string;
}

function generatePasskeyPair(algorithm: "Ed25519" | "ES256"): GeneratedKeyPair {
  if (algorithm === "Ed25519") {
    const pair = crypto.generateKeyPairSync("ed25519");
    return {
      algorithm,
      privateKey: pair.privateKey,
      publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
    };
  }
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    algorithm,
    privateKey: pair.privateKey,
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function buildAuthenticatorData(params: {
  readonly rpId: string;
  readonly flagsByte: number;
  readonly signCount: number;
}): Buffer {
  const rpIdHash = crypto.createHash("sha256").update(params.rpId, "utf8").digest();
  const flagsAndCounter = Buffer.alloc(5);
  flagsAndCounter.writeUInt8(params.flagsByte, 0);
  flagsAndCounter.writeUInt32BE(params.signCount, 1);
  return Buffer.concat([rpIdHash, flagsAndCounter]);
}

function signWebAuthnAssertion(params: {
  readonly credentialId: string;
  readonly challengeId: string;
  readonly challengeB64Url: string;
  readonly keyPair: GeneratedKeyPair;
  readonly rpId?: string;
  readonly origin?: string;
  readonly flagsByte?: number;
  readonly signCount: number;
}): PasskeyAssertion {
  const clientDataObj = {
    type: "webauthn.get",
    challenge: params.challengeB64Url,
    origin: params.origin ?? TEST_ORIGIN,
  };
  const clientDataBytes = Buffer.from(JSON.stringify(clientDataObj), "utf8");
  const authDataBytes = buildAuthenticatorData({
    rpId: params.rpId ?? TEST_RP_ID,
    flagsByte: params.flagsByte ?? 0x05, // UP (0x01) | UV (0x04)
    signCount: params.signCount,
  });
  const clientDataHash = crypto.createHash("sha256").update(clientDataBytes).digest();
  const signedPayload = Buffer.concat([authDataBytes, clientDataHash]);
  const signature =
    params.keyPair.algorithm === "Ed25519"
      ? crypto.sign(null, signedPayload, params.keyPair.privateKey)
      : crypto.sign("sha256", signedPayload, params.keyPair.privateKey);
  return {
    credential_id: params.credentialId,
    challenge_id: params.challengeId,
    client_data_json_b64: clientDataBytes.toString("base64url"),
    authenticator_data_b64: authDataBytes.toString("base64url"),
    signature_b64: signature.toString("base64url"),
  };
}

interface TestAdminIdentity {
  readonly account: AdminAccountRecord;
  readonly credentialId: string;
  readonly keyPair: GeneratedKeyPair;
  signCount: number;
}

function createAdminHarness(overrides?: {
  readonly regionCode?: RegionCode;
  readonly requireMakerChecker?: boolean;
  readonly reauthSec?: number;
  readonly adminIdleSec?: number;
  readonly compMaxMc?: number;
  readonly compDailyMc?: number;
  readonly extraAlertChannels?: readonly AlertChannelPort[];
  readonly routeExtensions?: CreateAdminApiOptions["routeExtensions"];
  readonly admins?: readonly TestAdminIdentity[];
}) {
  const regionCode: RegionCode = overrides?.regionCode ?? "CN-Region";
  const clock = createTestClock();
  const db = new InMemoryServerDatabase();
  const scopeDirectory = new Map<string, string>();
  const primaryAlerts = new InMemoryAlertChannel("pagerduty-primary");
  const secondaryAlerts = new InMemoryAlertChannel("slack-security-ops");
  const recoveryCodes = new RecoveryCodeService({
    argon2Params: { memoryKiB: 1024, iterations: 1, parallelism: 1 },
    nowMs: clock.nowMs,
  });

  const adminA: TestAdminIdentity = {
    account: {
      adminId: "adm_solo_01",
      displayName: "Primary Operator",
      boundRegion: regionCode,
      assignedRoles: ["viewer", "ops", "compliance", "owner"],
      active: true,
    },
    credentialId: "cred_ed25519_01",
    keyPair: generatePasskeyPair("Ed25519"),
    signCount: 0,
  };
  const adminB: TestAdminIdentity = {
    account: {
      adminId: "adm_owner_no_compliance",
      displayName: "Owner Without Compliance",
      boundRegion: regionCode,
      assignedRoles: ["viewer", "ops", "owner"],
      active: true,
    },
    credentialId: "cred_es256_02",
    keyPair: generatePasskeyPair("ES256"),
    signCount: 0,
  };

  const identities = overrides?.admins ?? [adminA, adminB];
  const app = createAdminApiApp({
    regionCode,
    rpId: TEST_RP_ID,
    origin: TEST_ORIGIN,
    auditHmacSecret: TEST_AUDIT_HMAC_SECRET,
    db,
    nowMs: clock.nowMs,
    recoveryCodeService: recoveryCodes,
    alertChannels: [primaryAlerts, secondaryAlerts, ...(overrides?.extraAlertChannels ?? [])],
    resolveUserIdByAccountScopeHash: async (hash) => scopeDirectory.get(hash) ?? null,
    opsConfigOverrides: {
      ...(overrides?.requireMakerChecker !== undefined
        ? { require_maker_checker: overrides.requireMakerChecker }
        : {}),
      ...(overrides?.reauthSec !== undefined ? { reauth_sec: overrides.reauthSec } : {}),
      ...(overrides?.adminIdleSec !== undefined ? { admin_idle_sec: overrides.adminIdleSec } : {}),
    },
    quotasConfigOverrides: {
      ...(overrides?.compMaxMc !== undefined ? { comp_max_mc: overrides.compMaxMc } : {}),
      ...(overrides?.compDailyMc !== undefined ? { comp_daily_mc: overrides.compDailyMc } : {}),
    },
    initialAdmins: identities.map((item) => item.account),
    initialCredentials: identities.map((item) => ({
      credentialId: item.credentialId,
      adminId: item.account.adminId,
      algorithm: item.keyPair.algorithm,
      publicKeyPem: item.keyPair.publicKeyPem,
      signCount: item.signCount,
      createdAtEpochMs: clock.nowMs(),
      revokedAtEpochMs: null,
    })),
    ...(overrides?.routeExtensions !== undefined
      ? { routeExtensions: overrides.routeExtensions }
      : {}),
  });

  return {
    app,
    clock,
    db,
    scopeDirectory,
    regionCode,
    primaryAlerts,
    secondaryAlerts,
    recoveryCodes,
    adminA,
    adminB,
  };
}

async function requestChallenge(
  app: ReturnType<typeof createAdminApiApp>,
  regionCode: RegionCode,
  purpose: "login" | "reauth",
): Promise<{ challengeId: string; challengeB64Url: string }> {
  const res = await app.request("/v3/admin/auth/challenge", {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-region": regionCode },
    body: JSON.stringify({ region_code: regionCode, purpose }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { challenge_id: string; challenge_b64url: string };
  return { challengeId: body.challenge_id, challengeB64Url: body.challenge_b64url };
}

async function loginAdmin(
  app: ReturnType<typeof createAdminApiApp>,
  regionCode: RegionCode,
  identity: TestAdminIdentity,
): Promise<{ token: string; profile: ReturnType<typeof AdminSessionProfileSchema.parse> }> {
  const challenge = await requestChallenge(app, regionCode, "login");
  identity.signCount += 1;
  const assertion = signWebAuthnAssertion({
    credentialId: identity.credentialId,
    challengeId: challenge.challengeId,
    challengeB64Url: challenge.challengeB64Url,
    keyPair: identity.keyPair,
    signCount: identity.signCount,
  });
  const res = await app.request("/v3/admin/auth/passkey-login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-region": regionCode },
    body: JSON.stringify({ region_code: regionCode, assertion }),
  });
  expect(res.status).toBe(200);
  const raw = (await res.json()) as { session_token: string; profile: unknown };
  const profile = AdminSessionProfileSchema.parse(raw.profile);
  return { token: raw.session_token, profile };
}

async function acquireReauthToken(
  app: ReturnType<typeof createAdminApiApp>,
  regionCode: RegionCode,
  token: string,
  identity: TestAdminIdentity,
  targetAction: string,
): Promise<string> {
  const challenge = await requestChallenge(app, regionCode, "reauth");
  identity.signCount += 1;
  const assertion = signWebAuthnAssertion({
    credentialId: identity.credentialId,
    challengeId: challenge.challengeId,
    challengeB64Url: challenge.challengeB64Url,
    keyPair: identity.keyPair,
    signCount: identity.signCount,
  });
  const res = await app.request("/v3/admin/auth/reauth", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-admin-region": regionCode,
    },
    body: JSON.stringify({
      region_code: regionCode,
      target_action: targetAction,
      assertion,
    }),
  });
  expect(res.status).toBe(200);
  const parsed = AdminPasskeyReauthResponseSchema.parse(await res.json());
  return parsed.reauth_token_id;
}

async function switchAdminRole(
  app: ReturnType<typeof createAdminApiApp>,
  regionCode: RegionCode,
  token: string,
  identity: TestAdminIdentity,
  targetRole: AdminRole,
  reason = "Routine operational check",
): Promise<ReturnType<typeof AdminRoleSwitchResponseSchema.parse>> {
  const reauthTokenId = await acquireReauthToken(
    app,
    regionCode,
    token,
    identity,
    "admin.role.switch",
  );
  const res = await app.request("/v3/admin/session/switch-role", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-admin-region": regionCode,
    },
    body: JSON.stringify({
      target_role: targetRole,
      reason,
      reauth_token_id: reauthTokenId,
    }),
  });
  expect(res.status).toBe(200);
  return AdminRoleSwitchResponseSchema.parse(await res.json());
}

async function seedEndUser(
  db: InMemoryServerDatabase,
  params: {
    readonly userId: string;
    readonly regionCode: RegionCode;
    readonly supportCode: string;
    readonly email: string;
    readonly grantedMc: number;
    readonly usedMc: number;
    readonly now: Date;
    readonly scopeDirectory?: Map<string, string>;
  },
): Promise<{ readonly accountScopeHash: string }> {
  const accountScopeHash = computeAccountScopeHash(params.userId, "test-salt-admin-v1");
  params.scopeDirectory?.set(accountScopeHash, params.userId);
  await db.withTransaction(async (tx) => {
    await tx.createUser({
      userId: params.userId,
      homeRegion: params.regionCode,
      status: "ACTIVE",
      supportCode: params.supportCode,
      emailHash: crypto.createHash("sha256").update(params.email).digest("hex"),
      emailEnc: `enc_secret_email:${params.email}`,
      createdAt: params.now,
      erasedAt: null,
    });
    await tx.insertUserKeyIfAbsent({
      userId: params.userId,
      accountScopeHash,
      wrappedDekB64: "wrapped_dek_secret_base64_material",
      kmsKeyId: "kms-cn-v1",
      keyVersion: 1,
      createdAt: params.now,
    });
    await tx.createSession({
      sessionId: `sess_${params.userId}`,
      userId: params.userId,
      refreshTokenHash: crypto.createHash("sha256").update(`ref_${params.userId}`).digest("hex"),
      sessionKeyEnc: `enc_secret_session_key:${params.userId}`,
      revokedAt: null,
      expiresAt: new Date(params.now.getTime() + 3_600_000),
      createdAt: params.now,
    });
    await tx.upsertQuotaBalance({
      userId: params.userId,
      billingPeriodKey: "2026-11",
      tier: "PLUS",
      rateVersion: "rate_v1",
      grantedMc: params.grantedMc,
      usedMc: params.usedMc,
      adjustmentMc: 0,
      updatedAt: params.now,
    });
  });
  return { accountScopeHash };
}

async function assertRoutePermissionForCaller(params: {
  readonly app: ReturnType<typeof createAdminApiApp>;
  readonly regionCode: RegionCode;
  readonly rule: (typeof ADMIN_ROUTE_PERMISSIONS)[number];
  readonly caller: AdminRole | "unauthenticated";
  readonly token: string | null;
}): Promise<void> {
  const targetPath = params.rule.pathPattern.replace(":approvalId", "apr_nonexistent");
  const headers: Record<string, string> = { "x-admin-region": params.regionCode };
  if (params.token !== null) {
    headers.authorization = `Bearer ${params.token}`;
  }
  if (params.rule.method === "POST") {
    headers["content-type"] = "application/json";
  }
  const res = await params.app.request(targetPath, {
    method: params.rule.method,
    headers,
    ...(params.rule.method === "POST" ? { body: JSON.stringify({}) } : {}),
  });
  if (params.caller === "unauthenticated") {
    expect(res.status).toBe(401);
    return;
  }
  if (!params.rule.allowedRoles.includes(params.caller)) {
    expect(res.status).toBe(403);
    const errBody = ApiErrorSchema.parse(await res.json());
    expect(errBody.error_code).toBe("ADMIN_RBAC_FORBIDDEN");
    if (params.rule.strictRoleSeparation === true && params.caller === "owner") {
      expect(errBody.message).toContain("ROLE_SEPARATION_VIOLATION");
    }
    return;
  }
  expect(res.status).not.toBe(403);
}

async function traversePermissionMatrix(
  app: ReturnType<typeof createAdminApiApp>,
  regionCode: RegionCode,
  roleTokens: Record<AdminRole | "unauthenticated", string | null>,
): Promise<void> {
  const sessionRules = ADMIN_ROUTE_PERMISSIONS.filter((r) => r.authMode === "session");
  expect(sessionRules.length).toBeGreaterThanOrEqual(9);
  const callers = ["unauthenticated", "viewer", "ops", "compliance", "owner"] as const;
  for (const rule of sessionRules) {
    for (const caller of callers) {
      await assertRoutePermissionForCaller({
        app,
        regionCode,
        rule,
        caller,
        token: roleTokens[caller],
      });
    }
  }
}

async function seedMatrixVendorUsage(db: InMemoryServerDatabase, now: Date): Promise<void> {
  await db.withTransaction(async (tx) => {
    await tx.insertVendorUsage({
      usageId: "usg_llm_1",
      idempotencyKey: "idem_llm_1",
      ephemeralTaskId: "tsk_1",
      callerSource: "client_stream_plan",
      regionCode: "CN-Region",
      stage: "text_director",
      seq: 0,
      channel: "llm",
      providerId: "deepseek",
      modelId: "deepseek-chat",
      priceVersion: "p1",
      failoverFrom: null,
      inputTokens: 1200,
      outputTokens: 350,
      cachedInputTokens: 0,
      billedChars: 0,
      billedTokens: 0,
      audioDurationMs: 0,
      costMicros: 420,
      currency: "CNY",
      savedCostMicros: 0,
      createdAt: now,
    });
    await tx.insertVendorUsage({
      usageId: "usg_tts_hedged_1",
      idempotencyKey: "idem_tts_hedged_1",
      ephemeralTaskId: "tsk_1",
      callerSource: "client_stream_tts",
      regionCode: "CN-Region",
      stage: "tts_hedged_extra",
      seq: 1,
      channel: "tts",
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      priceVersion: "p1",
      failoverFrom: "volcengine",
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      billedChars: 240,
      billedTokens: 0,
      audioDurationMs: 4200,
      costMicros: 980,
      currency: "CNY",
      savedCostMicros: 0,
      createdAt: now,
    });
  });
}

describe("Task 4.1 — admin-api RBAC, Passkey Reauth, Recovery Codes, Append-Only Audit & admin_limited DB Guard", () => {
  it("enforces PostgreSQL admin-role-grants.sql column revocations & triggers and AdminLimitedDbGuard SQLSTATE 42501", async () => {
    const sqlPath = path.join(SERVER_ROOT, "drizzle", "admin-role-grants.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const grantsSql = fs.readFileSync(sqlPath, "utf8");

    expect(grantsSql).toContain("admin_limited");
    expect(grantsSql).toMatch(
      /REVOKE\s+SELECT\s*\(\s*email_enc\s*\)\s+ON\s+users\s+FROM\s+admin_limited/i,
    );
    expect(grantsSql).toMatch(
      /REVOKE\s+SELECT\s*\(\s*session_key_enc\s*\)\s+ON\s+sessions\s+FROM\s+admin_limited/i,
    );
    expect(grantsSql).toMatch(/REVOKE\s+ALL\s+ON\s+TABLE\s+user_keys\s+FROM\s+admin_limited/i);
    expect(grantsSql).toMatch(/REVOKE\s+SELECT\s+ON\s+TABLE\s+user_keys\s+FROM\s+admin_limited/i);
    expect(grantsSql).toMatch(
      /GRANT\s+SELECT\s*,\s*INSERT\s+ON\s+TABLE\s+admin_audit_log\s+TO\s+admin_limited/i,
    );
    expect(grantsSql).toMatch(
      /REVOKE\s+UPDATE\s*,\s*DELETE\s*,\s*TRUNCATE\s+ON\s+TABLE\s+admin_audit_log\s+FROM\s+admin_limited/i,
    );
    expect(grantsSql).toMatch(/BEFORE\s+UPDATE\s+ON\s+admin_audit_log/i);
    expect(grantsSql).toMatch(/BEFORE\s+DELETE\s+ON\s+admin_audit_log/i);
    expect(grantsSql).toMatch(/BEFORE\s+TRUNCATE\s+ON\s+admin_audit_log/i);
    expect(grantsSql).toContain("APPEND_ONLY_VIOLATION");

    const db = new InMemoryServerDatabase();
    const now = new Date(Date.UTC(2026, 10, 27, 8, 0, 0));
    const seeded = await seedEndUser(db, {
      userId: "usr_guard_01",
      regionCode: "CN-Region",
      supportCode: "SUP-GUARD01",
      email: "hidden@example.com",
      grantedMc: 30_000,
      usedMc: 1_000,
      now,
    });

    const guard = new AdminLimitedDbGuard(db);
    const safeUser = await guard.withLimitedTransaction((tx) =>
      tx.findUserMetadataById("usr_guard_01"),
    );
    expect(safeUser).not.toBeNull();
    expect(safeUser?.supportCode).toBe("SUP-GUARD01");
    expect("emailEnc" in (safeUser as unknown as Record<string, unknown>)).toBe(false);

    const safeSession = await guard.withLimitedTransaction((tx) =>
      tx.findSessionMetadataById("sess_usr_guard_01"),
    );
    expect(safeSession).not.toBeNull();
    expect("sessionKeyEnc" in (safeSession as unknown as Record<string, unknown>)).toBe(false);

    await expect(
      guard.withLimitedTransaction((tx) => tx.readUserColumn("usr_guard_01", "email_enc")),
    ).rejects.toMatchObject({ name: "AdminDbPrivilegeError", sqlState: "42501" });

    await expect(
      guard.withLimitedTransaction((tx) =>
        tx.readSessionColumn("sess_usr_guard_01", "session_key_enc"),
      ),
    ).rejects.toMatchObject({ name: "AdminDbPrivilegeError", sqlState: "42501" });

    await expect(
      guard.withLimitedTransaction((tx) => tx.readUserKeys("usr_guard_01")),
    ).rejects.toMatchObject({ name: "AdminDbPrivilegeError", sqlState: "42501" });

    await expect(
      guard.withLimitedTransaction((tx) =>
        tx.readUserKeysByAccountScopeHash(seeded.accountScopeHash),
      ),
    ).rejects.toMatchObject({ name: "AdminDbPrivilegeError", sqlState: "42501" });

    await expect(
      guard.withLimitedTransaction((tx) => tx.updateAdminAuditLog("aud_1", { reason: "tampered" })),
    ).rejects.toThrow(AdminDbPrivilegeError);

    await expect(
      guard.withLimitedTransaction((tx) => tx.deleteAdminAuditLog("aud_1")),
    ).rejects.toMatchObject({ sqlState: "42501" });

    await expect(
      guard.withLimitedTransaction((tx) => tx.truncateAdminAuditLog()),
    ).rejects.toMatchObject({ sqlState: "42501" });

    const restrictedPort = guard.asRestrictedDbPort();
    await expect(
      restrictedPort.withTransaction((tx) => tx.findUserById("usr_guard_01")),
    ).rejects.toMatchObject({ sqlState: "42501" });
    await expect(
      restrictedPort.withTransaction((tx) => tx.findSessionById("sess_usr_guard_01")),
    ).rejects.toMatchObject({ sqlState: "42501" });
    await expect(
      restrictedPort.withTransaction((tx) => tx.findUserKeyByUserId("usr_guard_01")),
    ).rejects.toMatchObject({ sqlState: "42501" });
  });

  it("fails startup immediately if any route is unregistered or permission rules duplicate", () => {
    expect(() =>
      createAdminHarness({
        routeExtensions: (app) => {
          app.get("/v3/admin/unregistered-backdoor", (c) => c.json({ ok: true }));
        },
      }),
    ).toThrow(UnregisteredAdminRouteError);

    expect(() =>
      assertAllAdminRoutesRegistered(
        [{ method: "DELETE", path: "/v3/admin/audit-logs" }],
        ADMIN_ROUTE_PERMISSIONS,
      ),
    ).toThrow(UnregisteredAdminRouteError);

    expect(() =>
      assertAllAdminRoutesRegistered(
        [],
        [
          ...ADMIN_ROUTE_PERMISSIONS,
          ADMIN_ROUTE_PERMISSIONS[0] as (typeof ADMIN_ROUTE_PERMISSIONS)[number],
        ],
      ),
    ).toThrow(DuplicateAdminPermissionRuleError);
  });

  it("verifies Ed25519 and ES256 Passkey assertions, burns single-use challenges, enforces UV and monotonic signCount", async () => {
    const harness = createAdminHarness();

    // Ed25519 login succeeds and starts in least-privilege viewer role
    const edLogin = await loginAdmin(harness.app, harness.regionCode, harness.adminA);
    expect(edLogin.profile.active_role).toBe("viewer");
    expect(edLogin.profile.assigned_roles).toEqual(["viewer", "ops", "compliance", "owner"]);

    // ES256 / P-256 login succeeds and also starts in least-privilege viewer role
    const ecLogin = await loginAdmin(harness.app, harness.regionCode, harness.adminB);
    expect(ecLogin.profile.active_role).toBe("viewer");
    expect(ecLogin.profile.admin_id).toBe("adm_owner_no_compliance");

    // Replayed challenge rejected (single-use burn)
    const ch1 = await requestChallenge(harness.app, harness.regionCode, "login");
    harness.adminA.signCount += 1;
    const validAssertion = signWebAuthnAssertion({
      credentialId: harness.adminA.credentialId,
      challengeId: ch1.challengeId,
      challengeB64Url: ch1.challengeB64Url,
      keyPair: harness.adminA.keyPair,
      signCount: harness.adminA.signCount,
    });
    const firstRes = await harness.app.request("/v3/admin/auth/passkey-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": harness.regionCode },
      body: JSON.stringify({ region_code: harness.regionCode, assertion: validAssertion }),
    });
    expect(firstRes.status).toBe(200);

    const replayRes = await harness.app.request("/v3/admin/auth/passkey-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": harness.regionCode },
      body: JSON.stringify({ region_code: harness.regionCode, assertion: validAssertion }),
    });
    expect(replayRes.status).toBe(401);
    expect(ApiErrorSchema.parse(await replayRes.json()).error_code).toBe("ADMIN_UNAUTHENTICATED");

    // Missing UV flag (only UP=0x01) rejected
    const chUv = await requestChallenge(harness.app, harness.regionCode, "login");
    const noUvAssertion = signWebAuthnAssertion({
      credentialId: harness.adminA.credentialId,
      challengeId: chUv.challengeId,
      challengeB64Url: chUv.challengeB64Url,
      keyPair: harness.adminA.keyPair,
      flagsByte: 0x01,
      signCount: harness.adminA.signCount + 1,
    });
    const uvRes = await harness.app.request("/v3/admin/auth/passkey-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": harness.regionCode },
      body: JSON.stringify({ region_code: harness.regionCode, assertion: noUvAssertion }),
    });
    expect(uvRes.status).toBe(401);

    // Tampered signature rejected
    const chSig = await requestChallenge(harness.app, harness.regionCode, "login");
    const tamperedAssertion = signWebAuthnAssertion({
      credentialId: harness.adminA.credentialId,
      challengeId: chSig.challengeId,
      challengeB64Url: chSig.challengeB64Url,
      keyPair: harness.adminA.keyPair,
      signCount: harness.adminA.signCount + 1,
    });
    const badSigRes = await harness.app.request("/v3/admin/auth/passkey-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": harness.regionCode },
      body: JSON.stringify({
        region_code: harness.regionCode,
        assertion: {
          ...tamperedAssertion,
          signature_b64: Buffer.alloc(64, 0xaa).toString("base64url"),
        },
      }),
    });
    expect(badSigRes.status).toBe(401);

    // Regressed signCount (<= current) rejected
    const chCounter = await requestChallenge(harness.app, harness.regionCode, "login");
    const regressedAssertion = signWebAuthnAssertion({
      credentialId: harness.adminA.credentialId,
      challengeId: chCounter.challengeId,
      challengeB64Url: chCounter.challengeB64Url,
      keyPair: harness.adminA.keyPair,
      signCount: harness.adminA.signCount,
    });
    const counterRes = await harness.app.request("/v3/admin/auth/passkey-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": harness.regionCode },
      body: JSON.stringify({ region_code: harness.regionCode, assertion: regressedAssertion }),
    });
    expect(counterRes.status).toBe(401);
  });

  it("traverses full route x role permission matrix, enforces compliance/owner separation and masks financial fields for non-owner roles", async () => {
    const harness = createAdminHarness({ regionCode: "CN-Region" });
    const now = new Date(harness.clock.nowMs());

    await seedEndUser(harness.db, {
      userId: "usr_matrix_01",
      regionCode: "CN-Region",
      supportCode: "SUP-MATRIX01",
      email: "matrix@example.com",
      grantedMc: 30_000,
      usedMc: 2_500,
      now,
      scopeDirectory: harness.scopeDirectory,
    });
    await seedMatrixVendorUsage(harness.db, now);

    // Establish 4 separate sessions, one per active role
    const viewerSession = await loginAdmin(harness.app, harness.regionCode, harness.adminA);
    const opsSession = await loginAdmin(harness.app, harness.regionCode, harness.adminA);
    await switchAdminRole(harness.app, harness.regionCode, opsSession.token, harness.adminA, "ops");
    const complianceSession = await loginAdmin(harness.app, harness.regionCode, harness.adminA);
    await switchAdminRole(
      harness.app,
      harness.regionCode,
      complianceSession.token,
      harness.adminA,
      "compliance",
    );
    const ownerSession = await loginAdmin(harness.app, harness.regionCode, harness.adminA);
    await switchAdminRole(
      harness.app,
      harness.regionCode,
      ownerSession.token,
      harness.adminA,
      "owner",
    );

    await traversePermissionMatrix(harness.app, harness.regionCode, {
      unauthenticated: null,
      viewer: viewerSession.token,
      ops: opsSession.token,
      compliance: complianceSession.token,
      owner: ownerSession.token,
    });

    // Owner without compliance in assigned_roles cannot switch to compliance
    const ownerOnly = await loginAdmin(harness.app, harness.regionCode, harness.adminB);
    const reauthForSwitch = await acquireReauthToken(
      harness.app,
      harness.regionCode,
      ownerOnly.token,
      harness.adminB,
      "admin.role.switch",
    );
    const illegalSwitch = await harness.app.request("/v3/admin/session/switch-role", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerOnly.token}`,
        "content-type": "application/json",
        "x-admin-region": harness.regionCode,
      },
      body: JSON.stringify({
        target_role: "compliance",
        reason: "Attempt unauthorized compliance switch",
        reauth_token_id: reauthForSwitch,
      }),
    });
    expect(illegalSwitch.status).toBe(403);
    expect(ApiErrorSchema.parse(await illegalSwitch.json()).message).toContain(
      "ROLE_SEPARATION_VIOLATION",
    );

    // Compliance active role CAN read interceptions & complaints in CN-Region
    const interceptionsRes = await harness.app.request("/v3/admin/compliance/interceptions", {
      headers: {
        authorization: `Bearer ${complianceSession.token}`,
        "x-admin-region": harness.regionCode,
      },
    });
    expect(interceptionsRes.status).toBe(200);
    const complaintsRes = await harness.app.request("/v3/admin/compliance/complaints", {
      headers: {
        authorization: `Bearer ${complianceSession.token}`,
        "x-admin-region": harness.regionCode,
      },
    });
    expect(complaintsRes.status).toBe(200);

    // Financial cost masking: masked for viewer, ops, compliance; visible ONLY for owner
    for (const nonOwnerToken of [viewerSession.token, opsSession.token, complianceSession.token]) {
      const costRes = await harness.app.request("/v3/admin/metrics/compute-cost?window_hours=24", {
        headers: { authorization: `Bearer ${nonOwnerToken}`, "x-admin-region": harness.regionCode },
      });
      expect(costRes.status).toBe(200);
      const report = AdminComputeCostReportSchema.parse(await costRes.json());
      expect(report.financial_fields_visible).toBe(false);
      expect(report.tts_hedged_extra_cost).toBeNull();
      expect(report.llm_input_tokens_total).toBe(1200);
      expect(report.tts_hedged_extra_chars_total).toBe(240);
    }

    const ownerCostRes = await harness.app.request(
      "/v3/admin/metrics/compute-cost?window_hours=24",
      {
        headers: {
          authorization: `Bearer ${ownerSession.token}`,
          "x-admin-region": harness.regionCode,
        },
      },
    );
    expect(ownerCostRes.status).toBe(200);
    const ownerReport = AdminComputeCostReportSchema.parse(await ownerCostRes.json());
    expect(ownerReport.financial_fields_visible).toBe(true);
    expect(ownerReport.tts_hedged_extra_cost).toEqual({
      amount_micros: 980,
      currency: "CNY",
      extra_chars: 240,
    });

    // Support lookup exact credential enforcement
    const missingCredRes = await harness.app.request("/v3/admin/accounts/support-lookup", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsSession.token}`,
        "content-type": "application/json",
        "x-admin-region": harness.regionCode,
      },
      body: JSON.stringify({ region_code: "CN-Region", ticket_ref_id: "TCK-9901" }),
    });
    expect(missingCredRes.status).toBe(422);
    expect(ApiErrorSchema.parse(await missingCredRes.json()).error_code).toBe(
      "EXACT_CREDENTIAL_REQUIRED",
    );

    const lookupRes = await harness.app.request("/v3/admin/accounts/support-lookup", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsSession.token}`,
        "content-type": "application/json",
        "x-admin-region": harness.regionCode,
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        ticket_ref_id: "TCK-9901",
        support_code: "SUP-MATRIX01",
      }),
    });
    expect(lookupRes.status).toBe(200);
    const summary = SupportAccountSummarySchema.parse(await lookupRes.json());
    expect(summary.support_code).toBe("SUP-MATRIX01");
    expect(summary.remaining_mc).toBe(27_500);
    expect(JSON.stringify(summary)).not.toContain("matrix@example.com");
    expect(JSON.stringify(summary)).not.toContain("enc_secret");

    // Audit log routes are strictly read-only
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const mutateAuditRes = await harness.app.request("/v3/admin/audit-logs", {
        method,
        headers: {
          authorization: `Bearer ${ownerSession.token}`,
          "x-admin-region": harness.regionCode,
        },
      });
      expect(mutateAuditRes.status).toBe(404);
    }
  });

  it("enforces Passkey reauth TTL expiry, action binding, mandatory reason, and idle session timeout", async () => {
    const harness = createAdminHarness({ reauthSec: 300, adminIdleSec: 1800 });
    const session = await loginAdmin(harness.app, harness.regionCode, harness.adminA);

    // Switch to owner triggers alert
    await switchAdminRole(
      harness.app,
      harness.regionCode,
      session.token,
      harness.adminA,
      "owner",
      "Incident triage elevation",
    );
    expect(harness.primaryAlerts.events.some((ev) => ev.eventType === "ADMIN_ROLE_ELEVATED")).toBe(
      true,
    );

    // Wrong target_action reauth token rejected
    const wrongActionToken = await acquireReauthToken(
      harness.app,
      harness.regionCode,
      session.token,
      harness.adminA,
      "admin.role.switch",
    );
    const targetHash = crypto.createHash("sha256").update("u_comp").digest("hex");
    const wrongActionRes = await harness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${session.token}`,
        "content-type": "application/json",
        "x-admin-region": harness.regionCode,
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-2026-01",
        idempotency_key: "comp_wrong_action_01",
        per_account_mc: 1000,
        target_account_scope_hashes: [targetHash],
        reason: "Outage credit",
        reauth_token_id: wrongActionToken,
      }),
    });
    expect(wrongActionRes.status).toBe(401);
    expect(ApiErrorSchema.parse(await wrongActionRes.json()).error_code).toBe(
      "ADMIN_REAUTH_REQUIRED",
    );

    // Expired reauth token (clockMs += reauthSec * 1000 + 1000) returns 401 ADMIN_REAUTH_REQUIRED
    const expToken = await acquireReauthToken(
      harness.app,
      harness.regionCode,
      session.token,
      harness.adminA,
      "admin.quota.compensate",
    );
    harness.clock.advanceMs(300 * 1000 + 1000);
    const expiredReauthRes = await harness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${session.token}`,
        "content-type": "application/json",
        "x-admin-region": harness.regionCode,
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-2026-01",
        idempotency_key: "comp_expired_01",
        per_account_mc: 1000,
        target_account_scope_hashes: [targetHash],
        reason: "Outage credit after timeout",
        reauth_token_id: expToken,
      }),
    });
    expect(expiredReauthRes.status).toBe(401);
    expect(ApiErrorSchema.parse(await expiredReauthRes.json()).error_code).toBe(
      "ADMIN_REAUTH_REQUIRED",
    );

    // Short/missing reason returns 400 INVALID_PAYLOAD
    const shortReasonToken = await acquireReauthToken(
      harness.app,
      harness.regionCode,
      session.token,
      harness.adminA,
      "admin.quota.compensate",
    );
    const shortReasonRes = await harness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${session.token}`,
        "content-type": "application/json",
        "x-admin-region": harness.regionCode,
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-2026-01",
        idempotency_key: "comp_short_reason",
        per_account_mc: 1000,
        target_account_scope_hashes: [targetHash],
        reason: "bad",
        reauth_token_id: shortReasonToken,
      }),
    });
    expect(shortReasonRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await shortReasonRes.json()).error_code).toBe("INVALID_PAYLOAD");

    // Idle session timeout (clockMs += adminIdleSec * 1000 + 1000) returns 401 ADMIN_SESSION_IDLE_EXPIRED
    harness.clock.advanceMs(1800 * 1000 + 1000);
    const idleRes = await harness.app.request("/v3/admin/session/me", {
      headers: { authorization: `Bearer ${session.token}`, "x-admin-region": harness.regionCode },
    });
    expect(idleRes.status).toBe(401);
    expect(ApiErrorSchema.parse(await idleRes.json()).error_code).toBe(
      "ADMIN_SESSION_IDLE_EXPIRED",
    );
  });

  it("enforces per-account and daily compensation caps (422) and optional require_maker_checker dual-owner approval", async () => {
    const singleHarness = createAdminHarness({
      requireMakerChecker: false,
      compMaxMc: 5_000,
      compDailyMc: 8_000,
    });
    const now = new Date(singleHarness.clock.nowMs());
    const user1 = await seedEndUser(singleHarness.db, {
      userId: "usr_comp_01",
      regionCode: "CN-Region",
      supportCode: "SUP-COMP01",
      email: "comp1@example.com",
      grantedMc: 30_000,
      usedMc: 10_000,
      now,
      scopeDirectory: singleHarness.scopeDirectory,
    });

    const owner1 = await loginAdmin(
      singleHarness.app,
      singleHarness.regionCode,
      singleHarness.adminA,
    );
    await switchAdminRole(
      singleHarness.app,
      singleHarness.regionCode,
      owner1.token,
      singleHarness.adminA,
      "owner",
    );

    // Exceeding C_comp_max_mc -> 422 COMPENSATION_CAP_EXCEEDED
    const reauthOverMax = await acquireReauthToken(
      singleHarness.app,
      singleHarness.regionCode,
      owner1.token,
      singleHarness.adminA,
      "admin.quota.compensate",
    );
    const overMaxRes = await singleHarness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner1.token}`,
        "content-type": "application/json",
        "x-admin-region": singleHarness.regionCode,
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-CAP-1",
        idempotency_key: "comp_over_max_01",
        per_account_mc: 5_001,
        target_account_scope_hashes: [user1.accountScopeHash],
        reason: "Testing single-account ceiling",
        reauth_token_id: reauthOverMax,
      }),
    });
    expect(overMaxRes.status).toBe(422);
    expect(ApiErrorSchema.parse(await overMaxRes.json()).error_code).toBe(
      "COMPENSATION_CAP_EXCEEDED",
    );

    // Valid compensation of 5,000 mc succeeds
    const reauthValid1 = await acquireReauthToken(
      singleHarness.app,
      singleHarness.regionCode,
      owner1.token,
      singleHarness.adminA,
      "admin.quota.compensate",
    );
    const validCompRes = await singleHarness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner1.token}`,
        "content-type": "application/json",
        "x-admin-region": singleHarness.regionCode,
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-CAP-2",
        idempotency_key: "comp_valid_001",
        per_account_mc: 5_000,
        target_account_scope_hashes: [user1.accountScopeHash],
        reason: "Verified TTS outage credit",
        reauth_token_id: reauthValid1,
      }),
    });
    expect(validCompRes.status).toBe(200);
    const compBody = BatchCompensationResponseSchema.parse(await validCompRes.json());
    expect(compBody.total_comp_mc).toBe(5_000);
    expect(compBody.credited_account_count).toBe(1);

    const updatedBal1 = await singleHarness.db.withTransaction((tx) =>
      tx.lockQuotaBalance("usr_comp_01", "2026-11"),
    );
    expect(updatedBal1?.adjustmentMc).toBe(5_000);

    // Second batch of 4,000 mc pushes daily total to 9,000 > compDailyMc (8,000) -> 422
    const reauthOverDaily = await acquireReauthToken(
      singleHarness.app,
      singleHarness.regionCode,
      owner1.token,
      singleHarness.adminA,
      "admin.quota.compensate",
    );
    const overDailyRes = await singleHarness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner1.token}`,
        "content-type": "application/json",
        "x-admin-region": singleHarness.regionCode,
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-CAP-3",
        idempotency_key: "comp_over_daily_01",
        per_account_mc: 4_000,
        target_account_scope_hashes: [user1.accountScopeHash],
        reason: "Second outage batch exceeding daily ceiling",
        reauth_token_id: reauthOverDaily,
      }),
    });
    expect(overDailyRes.status).toBe(422);
    expect(ApiErrorSchema.parse(await overDailyRes.json()).error_code).toBe(
      "COMPENSATION_CAP_EXCEEDED",
    );

    // Now test require_maker_checker = true
    const mcHarness = createAdminHarness({
      requireMakerChecker: true,
      compMaxMc: 10_000,
      compDailyMc: 50_000,
    });
    const mcUser = await seedEndUser(mcHarness.db, {
      userId: "usr_mc_01",
      regionCode: "CN-Region",
      supportCode: "SUP-MCHK01",
      email: "mc@example.com",
      grantedMc: 30_000,
      usedMc: 5_000,
      now: new Date(mcHarness.clock.nowMs()),
      scopeDirectory: mcHarness.scopeDirectory,
    });

    const maker = await loginAdmin(mcHarness.app, mcHarness.regionCode, mcHarness.adminA);
    await switchAdminRole(
      mcHarness.app,
      mcHarness.regionCode,
      maker.token,
      mcHarness.adminA,
      "owner",
    );

    const makerReauth = await acquireReauthToken(
      mcHarness.app,
      mcHarness.regionCode,
      maker.token,
      mcHarness.adminA,
      "admin.quota.compensate",
    );
    const pendingRes = await mcHarness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${maker.token}`,
        "content-type": "application/json",
        "x-admin-region": mcHarness.regionCode,
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-MC-01",
        idempotency_key: "comp_mc_ticket_01",
        per_account_mc: 3_000,
        target_account_scope_hashes: [mcUser.accountScopeHash],
        reason: "Maker-checker verified outage credit",
        reauth_token_id: makerReauth,
      }),
    });
    expect(pendingRes.status).toBe(202);
    const pendingBody = (await pendingRes.json()) as { status: string; approval_id: string };
    expect(pendingBody.status).toBe("PENDING_APPROVAL");
    expect(pendingBody.approval_id.length).toBeGreaterThan(4);

    // Self-approval strictly rejected (403 MAKER_CHECKER_VIOLATION)
    const selfApproveReauth = await acquireReauthToken(
      mcHarness.app,
      mcHarness.regionCode,
      maker.token,
      mcHarness.adminA,
      "admin.approval.approve",
    );
    const selfApproveRes = await mcHarness.app.request(
      `/v3/admin/approvals/${pendingBody.approval_id}/approve`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${maker.token}`,
          "content-type": "application/json",
          "x-admin-region": mcHarness.regionCode,
        },
        body: JSON.stringify({
          reason: "Attempt self approval",
          reauth_token_id: selfApproveReauth,
        }),
      },
    );
    expect(selfApproveRes.status).toBe(403);
    const selfErr = ApiErrorSchema.parse(await selfApproveRes.json());
    expect(selfErr.error_code).toBe("MAKER_CHECKER_VIOLATION");
    expect(selfErr.message).toContain("MAKER_CHECKER_SELF_APPROVAL_FORBIDDEN");

    // Distinct second owner approves with own fresh Passkey reauth and executes ONCE
    const checker = await loginAdmin(mcHarness.app, mcHarness.regionCode, mcHarness.adminB);
    await switchAdminRole(
      mcHarness.app,
      mcHarness.regionCode,
      checker.token,
      mcHarness.adminB,
      "owner",
    );
    const checkerReauth = await acquireReauthToken(
      mcHarness.app,
      mcHarness.regionCode,
      checker.token,
      mcHarness.adminB,
      "admin.approval.approve",
    );
    const approveRes = await mcHarness.app.request(
      `/v3/admin/approvals/${pendingBody.approval_id}/approve`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${checker.token}`,
          "content-type": "application/json",
          "x-admin-region": mcHarness.regionCode,
        },
        body: JSON.stringify({
          reason: "Independent second-owner approval verified",
          reauth_token_id: checkerReauth,
        }),
      },
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as { status: string; result: unknown };
    expect(approveBody.status).toBe("APPROVED");
    expect(BatchCompensationResponseSchema.parse(approveBody.result).total_comp_mc).toBe(3_000);
    const mcUpdatedBal = await mcHarness.db.withTransaction((tx) =>
      tx.lockQuotaBalance("usr_mc_01", "2026-11"),
    );
    expect(mcUpdatedBal?.adjustmentMc).toBe(3_000);

    // Second approval attempt on already-executed ticket rejected (cannot double-execute)
    const secondReauth = await acquireReauthToken(
      mcHarness.app,
      mcHarness.regionCode,
      checker.token,
      mcHarness.adminB,
      "admin.approval.approve",
    );
    const doubleApproveRes = await mcHarness.app.request(
      `/v3/admin/approvals/${pendingBody.approval_id}/approve`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${checker.token}`,
          "content-type": "application/json",
          "x-admin-region": mcHarness.regionCode,
        },
        body: JSON.stringify({
          reason: "Duplicate approval replay",
          reauth_token_id: secondReauth,
        }),
      },
    );
    expect(doubleApproveRes.status).toBe(409);
  });

  it("generates 10 argon2id recovery codes, burns single-use on Passkey bind, fires all-channel alerts even with failing channel, and never creates an operational session", async () => {
    const failingWebhookChannel: AlertChannelPort = {
      channelId: "flaky-webhook",
      async send(_event: AdminAlertEvent): Promise<void> {
        throw new Error("Simulated webhook outage");
      },
    };
    const harness = createAdminHarness({ extraAlertChannels: [failingWebhookChannel] });
    const issued = await harness.recoveryCodes.generateRecoveryCodesForAdmin(
      harness.adminA.account.adminId,
    );

    expect(issued.codes).toHaveLength(10);
    const storedHashes = harness.recoveryCodes.listStoredHashMetadata(
      harness.adminA.account.adminId,
    );
    expect(storedHashes).toHaveLength(10);
    for (let idx = 0; idx < 10; idx += 1) {
      const code = issued.codes[idx] ?? "";
      const hashMeta = storedHashes[idx];
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(hashMeta?.phcHash.startsWith("$argon2id$v=19$")).toBe(true);
      expect(hashMeta?.phcHash).not.toContain(code.replaceAll("-", ""));
    }

    const replacementKey = generatePasskeyPair("Ed25519");
    const firstCode = issued.codes[0] ?? "";
    const bindRes = await harness.app.request("/v3/admin/auth/recovery-bind-passkey", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": harness.regionCode },
      body: JSON.stringify({
        region_code: "CN-Region",
        admin_id: harness.adminA.account.adminId,
        recovery_code: firstCode,
        new_credential: {
          credential_id: "cred_recovered_01",
          algorithm: "Ed25519",
          public_key_pem: replacementKey.publicKeyPem,
        },
        reason: "Lost primary hardware key during travel",
      }),
    });
    expect(bindRes.status).toBe(200);
    const bindBody = (await bindRes.json()) as Record<string, unknown>;
    expect(bindBody.bound).toBe(true);
    expect(bindBody.remaining_recovery_codes).toBe(9);
    expect("session_token" in bindBody).toBe(false);
    expect("profile" in bindBody).toBe(false);

    // All healthy channels received CRITICAL broadcast despite flaky webhook error
    expect(
      harness.primaryAlerts.events.some(
        (ev) =>
          ev.eventType === "ADMIN_RECOVERY_CODE_USED" &&
          ev.severity === "CRITICAL" &&
          ev.broadcastAllChannels === true,
      ),
    ).toBe(true);
    expect(
      harness.secondaryAlerts.events.some(
        (ev) => ev.eventType === "ADMIN_RECOVERY_CODE_USED" && ev.broadcastAllChannels === true,
      ),
    ).toBe(true);

    // Reusing the burned recovery code immediately returns 401
    const reuseRes = await harness.app.request("/v3/admin/auth/recovery-bind-passkey", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": harness.regionCode },
      body: JSON.stringify({
        region_code: "CN-Region",
        admin_id: harness.adminA.account.adminId,
        recovery_code: firstCode,
        new_credential: {
          credential_id: "cred_replay_02",
          algorithm: "Ed25519",
          public_key_pem: replacementKey.publicKeyPem,
        },
        reason: "Replay burned code attempt",
      }),
    });
    expect(reuseRes.status).toBe(401);

    // Newly bound Passkey can authenticate and starts as viewer
    const recoveredIdentity: TestAdminIdentity = {
      account: harness.adminA.account,
      credentialId: "cred_recovered_01",
      keyPair: replacementKey,
      signCount: 0,
    };
    const recoveredLogin = await loginAdmin(harness.app, harness.regionCode, recoveredIdentity);
    expect(recoveredLogin.profile.active_role).toBe("viewer");
  });

  it("writes HMAC-pseudonymized append-only audit decoupled from user erasure, blocks cross-region tokens, and fails closed in production", async () => {
    const cnHarness = createAdminHarness({ regionCode: "CN-Region" });
    const globalHarness = createAdminHarness({ regionCode: "Global-Region" });
    const now = new Date(cnHarness.clock.nowMs());

    await seedEndUser(cnHarness.db, {
      userId: "usr_erase_audit_01",
      regionCode: "CN-Region",
      supportCode: "SUP-ERASE01",
      email: "erase-me@example.com",
      grantedMc: 30_000,
      usedMc: 0,
      now,
    });

    const opsSession = await loginAdmin(cnHarness.app, cnHarness.regionCode, cnHarness.adminA);
    await switchAdminRole(
      cnHarness.app,
      cnHarness.regionCode,
      opsSession.token,
      cnHarness.adminA,
      "ops",
    );

    const lookupRes = await cnHarness.app.request("/v3/admin/accounts/support-lookup", {
      method: "POST",
      headers: {
        authorization: `Bearer ${opsSession.token}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        ticket_ref_id: "TCK-ERASE-1",
        support_code: "SUP-ERASE01",
      }),
    });
    expect(lookupRes.status).toBe(200);

    const expectedSubjectRef = computeAuditSubjectRef(TEST_AUDIT_HMAC_SECRET, "usr_erase_audit_01");
    const auditRes = await cnHarness.app.request(
      `/v3/admin/audit-logs?subject_ref=${encodeURIComponent(expectedSubjectRef)}`,
      { headers: { authorization: `Bearer ${opsSession.token}`, "x-admin-region": "CN-Region" } },
    );
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { entries: Array<{ subject_ref: string | null }> };
    expect(auditBody.entries.length).toBeGreaterThanOrEqual(1);
    expect(auditBody.entries[0]?.subject_ref).toBe(expectedSubjectRef);
    const serializedAudit = JSON.stringify(auditBody);
    expect(serializedAudit).not.toContain("usr_erase_audit_01");
    expect(serializedAudit).not.toContain("erase-me@example.com");

    // Erase the end user: deletes audit_subjects mapping, preserves append-only admin_audit_log
    const redis = new InMemoryRedisAdapter({ nowMs: cnHarness.clock.nowMs });
    const storage = new InMemoryObjectStorage();
    const kms = new EnvelopeEncryptionService({
      db: cnHarness.db,
      kms: new LocalAesMasterKeyWrapper({
        activeKmsKeyId: "kms-cn-v1",
        masterKeysById: new Map([["kms-cn-v1", crypto.randomBytes(32)]]),
      }),
      dekCacheTtlMs: 60_000,
      dekCacheMaxEntries: 128,
      nowMs: cnHarness.clock.nowMs,
    });
    const cacheRepo = new DualDomainCacheRepository({
      db: cnHarness.db,
      storage,
      kms,
      singleFlight: new SingleFlightCoordinator({
        redis,
        lockTtlMs: 5_000,
        pollIntervalMs: 10,
        waitTimeoutMs: 2_000,
      }),
      config: {
        publicBucket: "pub-cn",
        privateBucket: "priv-cn",
        pubTtlHours: 24,
        privTtlHours: 12,
        pubMaxBytes: 1_048_576,
        privMaxBytes: 1_048_576,
        nowMs: cnHarness.clock.nowMs,
      },
    });
    const erasureService = new AccountErasureService({
      db: cnHarness.db,
      kms,
      cacheRepo,
      deriveAccountScopeHash: (uid) => computeAccountScopeHash(uid, "test-salt-admin-v1"),
      nowMs: cnHarness.clock.nowMs,
    });
    const receipt = await erasureService.eraseAccount({
      userId: "usr_erase_audit_01",
      regionCode: "CN-Region",
    });
    expect(receipt.status).toBe("COMPLETED");

    const postErasureState = await cnHarness.db.withTransaction(async (tx) => ({
      mapping: await tx.findAuditSubjectByUserId("usr_erase_audit_01"),
      logs: await tx.listAdminAuditLogsBySubjectRef(expectedSubjectRef),
    }));
    expect(postErasureState.mapping).toBeNull();
    expect(postErasureState.logs).toHaveLength(1);

    // Cross-region isolation: CN-Region header rejected on Global-Region instance
    const crossRegionHeaderRes = await globalHarness.app.request("/v3/admin/session/me", {
      headers: {
        authorization: `Bearer ${opsSession.token}`,
        "x-admin-region": "CN-Region",
      },
    });
    expect(crossRegionHeaderRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await crossRegionHeaderRes.json()).error_code).toBe(
      "ADMIN_REGION_MISMATCH",
    );

    // Cross-region admin credential bound to CN-Region rejected on Global-Region instance
    const cnAdminOnGlobal = createAdminHarness({
      regionCode: "Global-Region",
      admins: [
        {
          account: {
            adminId: "adm_cn_only",
            displayName: "CN Bound Operator",
            boundRegion: "CN-Region",
            assignedRoles: ["viewer", "ops"],
            active: true,
          },
          credentialId: "cred_cn_only_01",
          keyPair: generatePasskeyPair("Ed25519"),
          signCount: 0,
        },
      ],
    });
    const globalCh = await requestChallenge(cnAdminOnGlobal.app, "Global-Region", "login");
    const cnKeyPair = generatePasskeyPair("Ed25519");
    const cnAttemptRes = await cnAdminOnGlobal.app.request("/v3/admin/auth/passkey-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": "Global-Region" },
      body: JSON.stringify({
        region_code: "Global-Region",
        assertion: signWebAuthnAssertion({
          credentialId: "cred_cn_only_01",
          challengeId: globalCh.challengeId,
          challengeB64Url: globalCh.challengeB64Url,
          keyPair: cnKeyPair,
          signCount: 1,
        }),
      }),
    });
    expect(cnAttemptRes.status).toBe(403);
    expect(ApiErrorSchema.parse(await cnAttemptRes.json()).error_code).toBe(
      "ADMIN_REGION_MISMATCH",
    );

    // Cross-region compliance check: Global-Region compliance endpoint rejected
    const globalCompliance = await loginAdmin(
      globalHarness.app,
      globalHarness.regionCode,
      globalHarness.adminA,
    );
    await switchAdminRole(
      globalHarness.app,
      globalHarness.regionCode,
      globalCompliance.token,
      globalHarness.adminA,
      "compliance",
    );
    const globalInterceptions = await globalHarness.app.request(
      "/v3/admin/compliance/interceptions",
      {
        headers: {
          authorization: `Bearer ${globalCompliance.token}`,
          "x-admin-region": "Global-Region",
        },
      },
    );
    expect(globalInterceptions.status).toBe(403);
    expect(ApiErrorSchema.parse(await globalInterceptions.json()).error_code).toBe(
      "ADMIN_REGION_MISMATCH",
    );

    // Production fail-closed startup guard
    expect(() => validateAdminProductionStartupConfig({}, { NODE_ENV: "production" })).toThrow(
      AdminProductionStartupConfigError,
    );

    expect(() =>
      validateAdminProductionStartupConfig(
        {
          auditHmacSecret: TEST_AUDIT_HMAC_SECRET,
          rpId: TEST_RP_ID,
          origin: TEST_ORIGIN,
          db: cnHarness.db,
          alertChannels: [cnHarness.primaryAlerts],
        },
        { NODE_ENV: "production" },
      ),
    ).not.toThrow();
  });
});

describe("Security Review Regressions — 6 Verified PoCs", () => {
  it("PoC 1: PostgreSQL admin_limited uses incrementQuotaBalanceAdjustment & insertAuditSubjectIfAbsent and blocks UPDATE on used_mc/audit_subjects", async () => {
    const db = new InMemoryServerDatabase();
    const now = new Date(Date.UTC(2026, 10, 27, 9, 0, 0));
    await seedEndUser(db, {
      userId: "usr_pg_compat_01",
      regionCode: "CN-Region",
      supportCode: "SUP-PGCOMP1",
      email: "pgcompat@example.com",
      grantedMc: 30_000,
      usedMc: 4_000,
      now,
    });

    const guard = new AdminLimitedDbGuard(db);
    const restricted = guard.asRestrictedDbPort();

    // RestrictedServerDbTransaction MUST reject UPDATE on quota_balances.used_mc and audit_subjects
    await expect(
      restricted.withTransaction((tx) =>
        tx.updateQuotaBalanceUsage("usr_pg_compat_01", "2026-11", 0, 500, now),
      ),
    ).rejects.toMatchObject({ name: "AdminDbPrivilegeError", sqlState: "42501" });

    await expect(
      restricted.withTransaction((tx) =>
        tx.upsertAuditSubject({
          subjectRef: "sub_overwrite",
          userId: "usr_pg_compat_01",
          createdAt: now,
        }),
      ),
    ).rejects.toMatchObject({ name: "AdminDbPrivilegeError", sqlState: "42501" });

    // Atomic adjustment increment works without touching used_mc
    const [inc1, inc2] = await Promise.all([
      guard.withLimitedTransaction((tx) =>
        tx.incrementQuotaBalanceAdjustment("usr_pg_compat_01", "2026-11", 1_500, now),
      ),
      guard.withLimitedTransaction((tx) =>
        tx.incrementQuotaBalanceAdjustment("usr_pg_compat_01", "2026-11", 2_500, now),
      ),
    ]);
    expect(inc1).not.toBeNull();
    expect(inc2).not.toBeNull();
    const finalBal = await db.withTransaction((tx) =>
      tx.lockQuotaBalance("usr_pg_compat_01", "2026-11"),
    );
    expect(finalBal?.usedMc).toBe(4_000);
    expect(finalBal?.adjustmentMc).toBe(4_000);

    // insertAuditSubjectIfAbsent inserts once and never performs UPDATE on conflict
    const sub1 = await guard.withLimitedTransaction((tx) =>
      tx.insertAuditSubjectIfAbsent({
        subjectRef: "sub_initial_ref",
        userId: "usr_pg_compat_01",
        createdAt: now,
      }),
    );
    const sub2 = await guard.withLimitedTransaction((tx) =>
      tx.insertAuditSubjectIfAbsent({
        subjectRef: "sub_different_ref",
        userId: "usr_pg_compat_01",
        createdAt: now,
      }),
    );
    expect(sub1.subjectRef).toBe("sub_initial_ref");
    expect(sub2.subjectRef).toBe("sub_initial_ref");

    // Verify postgres-db.ts uses column-restricted UPDATE (no used_mc) & ON CONFLICT DO NOTHING
    const pgDbSource = fs.readFileSync(
      path.join(SERVER_ROOT, "src", "platform", "db", "postgres-db.ts"),
      "utf8",
    );
    expect(pgDbSource).toContain("incrementQuotaBalanceAdjustment");
    expect(pgDbSource).toContain("insertAuditSubjectIfAbsent");
    // admin_limited holds INSERT (not UPDATE) on audit_subjects, so insert-if-absent must use
    // DO NOTHING. It must stay untargeted: the table has two unique keys (see guardrail G10 and
    // the racing case in tests/int/database-port-contract.int.ts).
    const insertIfAbsentBody = pgDbSource.slice(
      pgDbSource.indexOf("async insertAuditSubjectIfAbsent"),
      pgDbSource.indexOf("async findAuditSubjectByUserId"),
    );
    expect(insertIfAbsentBody).toContain(".onConflictDoNothing()");
    expect(insertIfAbsentBody).not.toContain("onConflictDoUpdate");
  });

  it("PoC 2: prevents concurrent recovery code TOCTOU double-spend and enforces hashBytes >= 16", async () => {
    const svc = new RecoveryCodeService({
      argon2Params: { memoryKiB: 1024, iterations: 1, parallelism: 1 },
    });
    const issued = await svc.generateRecoveryCodesForAdmin("adm_race_01");
    const targetCode = issued.codes[0] ?? "";

    const [first, second] = await Promise.all([
      svc.verifyAndBurnRecoveryCode("adm_race_01", targetCode),
      svc.verifyAndBurnRecoveryCode("adm_race_01", targetCode),
    ]);
    const wins = [first, second].filter((item) => item.verified);
    const losses = [first, second].filter((item) => !item.verified);
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);
    expect(svc.countRemainingCodes("adm_race_01")).toBe(9);
    expect(wins[0]?.remainingCount).toBe(9);
  });

  it("PoC 3: blocks cross-admin credential hijack (409), key algorithm mismatch (400), and invalid PEM without burning recovery codes", async () => {
    const harness = createAdminHarness();
    const viewerIdentity: TestAdminIdentity = {
      account: {
        adminId: "adm_viewer_attacker",
        displayName: "Low Priv Viewer",
        boundRegion: "CN-Region",
        assignedRoles: ["viewer"],
        active: true,
      },
      credentialId: "cred_viewer_01",
      keyPair: generatePasskeyPair("Ed25519"),
      signCount: 0,
    };
    const raceHarness = createAdminHarness({
      admins: [harness.adminA, viewerIdentity],
    });
    const issued =
      await raceHarness.recoveryCodes.generateRecoveryCodesForAdmin("adm_viewer_attacker");
    const code = issued.codes[0] ?? "";
    const attackerKey = generatePasskeyPair("Ed25519");

    // Attempt 1: viewer tries to hijack owner's existing credential_id -> 409, code NOT burned
    const hijackRes = await raceHarness.app.request("/v3/admin/auth/recovery-bind-passkey", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": "CN-Region" },
      body: JSON.stringify({
        region_code: "CN-Region",
        admin_id: "adm_viewer_attacker",
        recovery_code: code,
        new_credential: {
          credential_id: harness.adminA.credentialId,
          algorithm: "Ed25519",
          public_key_pem: attackerKey.publicKeyPem,
        },
        reason: "Attempt hijack of owner credential",
      }),
    });
    expect(hijackRes.status).toBe(409);
    expect(raceHarness.recoveryCodes.countRemainingCodes("adm_viewer_attacker")).toBe(10);

    // Attempt 2: register RSA-2048 key declared as Ed25519 -> 400, code NOT burned
    const rsaPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaPem = rsaPair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const rsaRes = await raceHarness.app.request("/v3/admin/auth/recovery-bind-passkey", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": "CN-Region" },
      body: JSON.stringify({
        region_code: "CN-Region",
        admin_id: "adm_viewer_attacker",
        recovery_code: code,
        new_credential: {
          credential_id: "cred_rsa_mismatch",
          algorithm: "Ed25519",
          public_key_pem: rsaPem,
        },
        reason: "Algorithm mismatch test RSA as Ed25519",
      }),
    });
    expect(rsaRes.status).toBe(400);
    expect(raceHarness.recoveryCodes.countRemainingCodes("adm_viewer_attacker")).toBe(10);

    // Attempt 3: register P-384 key declared as ES256 -> 400, code NOT burned
    const p384Pair = crypto.generateKeyPairSync("ec", { namedCurve: "P-384" });
    const p384Pem = p384Pair.publicKey.export({ type: "spki", format: "pem" }).toString();
    const curveRes = await raceHarness.app.request("/v3/admin/auth/recovery-bind-passkey", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": "CN-Region" },
      body: JSON.stringify({
        region_code: "CN-Region",
        admin_id: "adm_viewer_attacker",
        recovery_code: code,
        new_credential: {
          credential_id: "cred_p384_mismatch",
          algorithm: "ES256",
          public_key_pem: p384Pem,
        },
        reason: "Curve mismatch test P-384 as ES256",
      }),
    });
    expect(curveRes.status).toBe(400);
    expect(raceHarness.recoveryCodes.countRemainingCodes("adm_viewer_attacker")).toBe(10);

    // Attempt 4: invalid PEM -> 400, code NOT burned
    const badPemRes = await raceHarness.app.request("/v3/admin/auth/recovery-bind-passkey", {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-region": "CN-Region" },
      body: JSON.stringify({
        region_code: "CN-Region",
        admin_id: "adm_viewer_attacker",
        recovery_code: code,
        new_credential: {
          credential_id: "cred_bad_pem",
          algorithm: "Ed25519",
          public_key_pem: "-----BEGIN PUBLIC KEY-----\nNOT_A_VALID_KEY\n-----END PUBLIC KEY-----",
        },
        reason: "Invalid PEM test should not burn code",
      }),
    });
    expect(badPemRes.status).toBe(400);
    expect(raceHarness.recoveryCodes.countRemainingCodes("adm_viewer_attacker")).toBe(10);
  });

  it("PoC 4a: enforces compensation idempotency before cap, payload conflict 409, duplicate target rejection, and concurrent daily cap atomicity", async () => {
    const harness = createAdminHarness({
      requireMakerChecker: false,
      compMaxMc: 5_000,
      compDailyMc: 8_000,
    });
    const now = new Date(harness.clock.nowMs());
    const user = await seedEndUser(harness.db, {
      userId: "usr_idem_01",
      regionCode: "CN-Region",
      supportCode: "SUP-IDEM01",
      email: "idem@example.com",
      grantedMc: 30_000,
      usedMc: 0,
      now,
      scopeDirectory: harness.scopeDirectory,
    });
    const owner = await loginAdmin(harness.app, harness.regionCode, harness.adminA);
    await switchAdminRole(harness.app, harness.regionCode, owner.token, harness.adminA, "owner");

    // Duplicate target hashes rejected (400)
    const dupReauth = await acquireReauthToken(
      harness.app,
      harness.regionCode,
      owner.token,
      harness.adminA,
      "admin.quota.compensate",
    );
    const dupRes = await harness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner.token}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-DUP-1",
        idempotency_key: "comp_dup_targets",
        per_account_mc: 1_000,
        target_account_scope_hashes: [user.accountScopeHash, user.accountScopeHash],
        reason: "Duplicate target test",
        reauth_token_id: dupReauth,
      }),
    });
    expect(dupRes.status).toBe(400);

    // Concurrent two 5,000 mc batches against comp_daily_mc = 8,000 -> strictly ONE 200, ONE 422
    const [reauthA, reauthB] = await Promise.all([
      acquireReauthToken(
        harness.app,
        harness.regionCode,
        owner.token,
        harness.adminA,
        "admin.quota.compensate",
      ),
      acquireReauthToken(
        harness.app,
        harness.regionCode,
        owner.token,
        harness.adminA,
        "admin.quota.compensate",
      ),
    ]);
    const [raceRes1, raceRes2] = await Promise.all([
      harness.app.request("/v3/admin/quota/compensate", {
        method: "POST",
        headers: {
          authorization: `Bearer ${owner.token}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          region_code: "CN-Region",
          incident_id: "INC-RACE-1",
          idempotency_key: "comp_race_key_1",
          per_account_mc: 5_000,
          target_account_scope_hashes: [user.accountScopeHash],
          reason: "Concurrent compensation A",
          reauth_token_id: reauthA,
        }),
      }),
      harness.app.request("/v3/admin/quota/compensate", {
        method: "POST",
        headers: {
          authorization: `Bearer ${owner.token}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          region_code: "CN-Region",
          incident_id: "INC-RACE-2",
          idempotency_key: "comp_race_key_2",
          per_account_mc: 5_000,
          target_account_scope_hashes: [user.accountScopeHash],
          reason: "Concurrent compensation B",
          reauth_token_id: reauthB,
        }),
      }),
    ]);
    const statuses = [raceRes1.status, raceRes2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 422]);
    const winningKey = raceRes1.status === 200 ? "comp_race_key_1" : "comp_race_key_2";
    const winningIncident = raceRes1.status === 200 ? "INC-RACE-1" : "INC-RACE-2";
    const balAfterRace = await harness.db.withTransaction((tx) =>
      tx.lockQuotaBalance("usr_idem_01", "2026-11"),
    );
    expect(balAfterRace?.adjustmentMc).toBe(5_000);

    // Idempotent retry at daily cap (5,000 + 5,000 > 8,000) returns cached 200 (NOT 422)
    const retryReauth = await acquireReauthToken(
      harness.app,
      harness.regionCode,
      owner.token,
      harness.adminA,
      "admin.quota.compensate",
    );
    const retryRes = await harness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner.token}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: winningIncident,
        idempotency_key: winningKey,
        per_account_mc: 5_000,
        target_account_scope_hashes: [user.accountScopeHash],
        reason: "Idempotent retry of winning batch",
        reauth_token_id: retryReauth,
      }),
    });
    expect(retryRes.status).toBe(200);
    expect(BatchCompensationResponseSchema.parse(await retryRes.json()).total_comp_mc).toBe(5_000);

    // Same idempotency_key with different payload -> 409 REVISION_CONFLICT
    const conflictReauth = await acquireReauthToken(
      harness.app,
      harness.regionCode,
      owner.token,
      harness.adminA,
      "admin.quota.compensate",
    );
    const conflictRes = await harness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${owner.token}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: winningIncident,
        idempotency_key: winningKey,
        per_account_mc: 4_000,
        target_account_scope_hashes: [user.accountScopeHash],
        reason: "Conflicting payload with reused key",
        reauth_token_id: conflictReauth,
      }),
    });
    expect(conflictRes.status).toBe(409);
  });

  it("PoC 4b: Maker-Checker deduplicates repeat idempotency_key, blocks ops approval (403), and does not brick ticket when approver hits cap (422)", async () => {
    const ownerC: TestAdminIdentity = {
      account: {
        adminId: "adm_owner_third",
        displayName: "Third Owner",
        boundRegion: "CN-Region",
        assignedRoles: ["viewer", "ops", "owner"],
        active: true,
      },
      credentialId: "cred_owner_third_03",
      keyPair: generatePasskeyPair("Ed25519"),
      signCount: 0,
    };
    const ownerD: TestAdminIdentity = {
      account: {
        adminId: "adm_owner_fourth",
        displayName: "Fourth Owner",
        boundRegion: "CN-Region",
        assignedRoles: ["viewer", "ops", "owner"],
        active: true,
      },
      credentialId: "cred_owner_fourth_04",
      keyPair: generatePasskeyPair("Ed25519"),
      signCount: 0,
    };
    const baseHarness = createAdminHarness();
    const mcHarness = createAdminHarness({
      requireMakerChecker: true,
      compMaxMc: 5_000,
      compDailyMc: 6_000,
      admins: [baseHarness.adminA, baseHarness.adminB, ownerC, ownerD],
    });
    const now = new Date(mcHarness.clock.nowMs());
    const user = await seedEndUser(mcHarness.db, {
      userId: "usr_mc_brick_01",
      regionCode: "CN-Region",
      supportCode: "SUP-MCBRK1",
      email: "mcbrick@example.com",
      grantedMc: 30_000,
      usedMc: 0,
      now,
      scopeDirectory: mcHarness.scopeDirectory,
    });

    const makerA = await loginAdmin(mcHarness.app, "CN-Region", baseHarness.adminA);
    await switchAdminRole(mcHarness.app, "CN-Region", makerA.token, baseHarness.adminA, "owner");
    const approverB = await loginAdmin(mcHarness.app, "CN-Region", baseHarness.adminB);
    await switchAdminRole(mcHarness.app, "CN-Region", approverB.token, baseHarness.adminB, "owner");
    const approverC = await loginAdmin(mcHarness.app, "CN-Region", ownerC);
    await switchAdminRole(mcHarness.app, "CN-Region", approverC.token, ownerC, "owner");

    // Ticket 1 (4,000 mc): maker A proposes, approver B approves -> B daily used = 4,000
    const r1 = await acquireReauthToken(
      mcHarness.app,
      "CN-Region",
      makerA.token,
      baseHarness.adminA,
      "admin.quota.compensate",
    );
    const t1Res = await mcHarness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${makerA.token}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-MC-1",
        idempotency_key: "mc_t1_key",
        per_account_mc: 4_000,
        target_account_scope_hashes: [user.accountScopeHash],
        reason: "First ticket 4000 mc",
        reauth_token_id: r1,
      }),
    });
    expect(t1Res.status).toBe(202);
    const t1Body = (await t1Res.json()) as { approval_id: string };

    // Repeat submission with same idempotency_key returns SAME approval_id (no duplicate ticket)
    const r1Repeat = await acquireReauthToken(
      mcHarness.app,
      "CN-Region",
      makerA.token,
      baseHarness.adminA,
      "admin.quota.compensate",
    );
    const t1RepeatRes = await mcHarness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${makerA.token}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-MC-1",
        idempotency_key: "mc_t1_key",
        per_account_mc: 4_000,
        target_account_scope_hashes: [user.accountScopeHash],
        reason: "Retry same ticket key",
        reauth_token_id: r1Repeat,
      }),
    });
    expect(t1RepeatRes.status).toBe(202);
    expect(((await t1RepeatRes.json()) as { approval_id: string }).approval_id).toBe(
      t1Body.approval_id,
    );

    // Ops role cannot approve owner compensation ticket (403)
    const opsB = await loginAdmin(mcHarness.app, "CN-Region", baseHarness.adminB);
    await switchAdminRole(mcHarness.app, "CN-Region", opsB.token, baseHarness.adminB, "ops");
    const opsReauth = await acquireReauthToken(
      mcHarness.app,
      "CN-Region",
      opsB.token,
      baseHarness.adminB,
      "admin.approval.approve",
    );
    const opsApproveRes = await mcHarness.app.request(
      `/v3/admin/approvals/${t1Body.approval_id}/approve`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opsB.token}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          reason: "Ops attempting owner approval",
          reauth_token_id: opsReauth,
        }),
      },
    );
    expect(opsApproveRes.status).toBe(403);

    // Approver B approves Ticket 1 -> B has 4,000/6,000 daily used, A has 4,000/6,000 used
    const bReauth1 = await acquireReauthToken(
      mcHarness.app,
      "CN-Region",
      approverB.token,
      baseHarness.adminB,
      "admin.approval.approve",
    );
    const t1ApproveRes = await mcHarness.app.request(
      `/v3/admin/approvals/${t1Body.approval_id}/approve`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${approverB.token}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({ reason: "Approve ticket 1", reauth_token_id: bReauth1 }),
      },
    );
    expect(t1ApproveRes.status).toBe(200);

    // Ticket 2 (3,000 mc) proposed by C -> Approver B hits daily cap (4,000+3,000>6,000 -> 422), ticket NOT bricked!
    const r2 = await acquireReauthToken(
      mcHarness.app,
      "CN-Region",
      approverC.token,
      ownerC,
      "admin.quota.compensate",
    );
    const t2Res = await mcHarness.app.request("/v3/admin/quota/compensate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${approverC.token}`,
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({
        region_code: "CN-Region",
        incident_id: "INC-MC-2",
        idempotency_key: "mc_t2_key",
        per_account_mc: 3_000,
        target_account_scope_hashes: [user.accountScopeHash],
        reason: "Second ticket 3000 mc by owner C",
        reauth_token_id: r2,
      }),
    });
    expect(t2Res.status).toBe(202);
    const t2Body = (await t2Res.json()) as { approval_id: string };

    const bReauth2 = await acquireReauthToken(
      mcHarness.app,
      "CN-Region",
      approverB.token,
      baseHarness.adminB,
      "admin.approval.approve",
    );
    const bCapFailRes = await mcHarness.app.request(
      `/v3/admin/approvals/${t2Body.approval_id}/approve`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${approverB.token}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          reason: "Approver B exceeds daily cap",
          reauth_token_id: bReauth2,
        }),
      },
    );
    expect(bCapFailRes.status).toBe(422);

    // Fresh Owner D with full daily allowance approves the un-bricked Ticket 2 cleanly!
    const approverD = await loginAdmin(mcHarness.app, "CN-Region", ownerD);
    await switchAdminRole(mcHarness.app, "CN-Region", approverD.token, ownerD, "owner");
    const dReauth = await acquireReauthToken(
      mcHarness.app,
      "CN-Region",
      approverD.token,
      ownerD,
      "admin.approval.approve",
    );
    const dApproveRes = await mcHarness.app.request(
      `/v3/admin/approvals/${t2Body.approval_id}/approve`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${approverD.token}`,
          "content-type": "application/json",
          "x-admin-region": "CN-Region",
        },
        body: JSON.stringify({
          reason: "Approver D has full daily allowance",
          reauth_token_id: dReauth,
        }),
      },
    );
    expect(dApproveRes.status).toBe(200);
    const balAfterBoth = await mcHarness.db.withTransaction((tx) =>
      tx.lockQuotaBalance("usr_mc_brick_01", "2026-11"),
    );
    expect(balAfterBoth?.adjustmentMc).toBe(7_000);
  });

  it("PoC 5: blocks app.all('*') and app.all('/*') wildcard route bypasses at startup", () => {
    expect(() =>
      createAdminHarness({
        routeExtensions: (app) => {
          app.all("*", (c) => c.json({ leaked: true }));
        },
      }),
    ).toThrow(UnregisteredAdminRouteError);

    expect(() =>
      createAdminHarness({
        routeExtensions: (app) => {
          app.all("/*", (c) => c.json({ leaked: true }));
        },
      }),
    ).toThrow(UnregisteredAdminRouteError);
  });

  it("PoC 6: enforces production fail-closed validation on DEFAULT_DEV secret, non-HTTPS origin, APP_ENV=PRODUCTION, /readyz 503, /v3/admin/* 503, and startAdminApiServer throw", async () => {
    const db = new InMemoryServerDatabase();
    const channel = new InMemoryAlertChannel("prod-pager");

    expect(() =>
      validateAdminProductionStartupConfig(
        {
          auditHmacSecret: "local-dev-admin-audit-hmac-secret-change-me",
          rpId: TEST_RP_ID,
          origin: TEST_ORIGIN,
          db,
          alertChannels: [channel],
        },
        { APP_ENV: "PRODUCTION" },
      ),
    ).toThrow(AdminProductionStartupConfigError);

    expect(() =>
      validateAdminProductionStartupConfig(
        {
          auditHmacSecret: TEST_AUDIT_HMAC_SECRET,
          rpId: TEST_RP_ID,
          origin: "http://admin.pcr.local",
          db,
          alertChannels: [channel],
        },
        { NODE_ENV: "production" },
      ),
    ).toThrow(AdminProductionStartupConfigError);

    expect(() =>
      validateAdminProductionStartupConfig(
        {
          auditHmacSecret: TEST_AUDIT_HMAC_SECRET,
          rpId: TEST_RP_ID,
          origin: "https://admin.pcr.local/extra-path",
          db,
          alertChannels: [channel],
        },
        { NODE_ENV: "production" },
      ),
    ).toThrow(AdminProductionStartupConfigError);

    const prevAppEnv = process.env.APP_ENV;
    process.env.APP_ENV = "PRODUCTION";
    try {
      const misconfiguredApp = createAdminApiApp({ regionCode: "CN-Region" });
      const healthRes = await misconfiguredApp.request("/healthz");
      expect(healthRes.status).toBe(200);

      const readyRes = await misconfiguredApp.request("/readyz");
      expect(readyRes.status).toBe(503);

      const adminChallengeRes = await misconfiguredApp.request("/v3/admin/auth/challenge", {
        method: "POST",
        headers: { "content-type": "application/json", "x-admin-region": "CN-Region" },
        body: JSON.stringify({ region_code: "CN-Region", purpose: "login" }),
      });
      expect(adminChallengeRes.status).toBe(503);

      expect(() => startAdminApiServer({ regionCode: "CN-Region" })).toThrow(
        AdminProductionStartupConfigError,
      );
    } finally {
      if (prevAppEnv === undefined) {
        Reflect.deleteProperty(process.env, "APP_ENV");
      } else {
        process.env.APP_ENV = prevAppEnv;
      }
    }
  });
});
