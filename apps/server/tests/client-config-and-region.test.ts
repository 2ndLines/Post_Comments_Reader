import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ClientConfigBundleService,
  compareSemverVersions,
  evaluateClientUpgradePolicy,
  generateConfigBundleKeyPair,
  verifySignedConfigBundleJws,
} from "../src/modules/client-gateway/client-config-service.ts";
import { createLocalDevGatewayAssembly } from "../src/modules/client-gateway/local-dev-assembly.ts";
import {
  assertStorefrontMatchesRegion,
  isMainlandChinaStorefront,
} from "../src/modules/client-gateway/storefront-region-guard.ts";
import { ClientGatewayError } from "../src/modules/client-gateway/types.ts";

describe("Storefront Region Guard (PRD IOS-AUTH-04 / U14)", () => {
  it("allows undefined or empty storefront codes without blocking in either region", () => {
    expect(() => assertStorefrontMatchesRegion(undefined, "CN-Region")).not.toThrow();
    expect(() => assertStorefrontMatchesRegion("", "CN-Region")).not.toThrow();
    expect(() => assertStorefrontMatchesRegion("   ", "Global-Region")).not.toThrow();
    expect(() => assertStorefrontMatchesRegion(undefined, "Global-Region")).not.toThrow();
  });

  it("allows CN and CHN in CN-Region and rejects them in Global-Region with 403 REGION_MISMATCH", () => {
    expect(isMainlandChinaStorefront("cn")).toBe(true);
    expect(isMainlandChinaStorefront("CHN")).toBe(true);
    expect(isMainlandChinaStorefront("US")).toBe(false);

    expect(() => assertStorefrontMatchesRegion("CN", "CN-Region")).not.toThrow();
    expect(() => assertStorefrontMatchesRegion("chn", "CN-Region")).not.toThrow();

    for (const cnCode of ["CN", "cn", "CHN", "chn"]) {
      try {
        assertStorefrontMatchesRegion(cnCode, "Global-Region");
        expect.unreachable("Expected REGION_MISMATCH");
      } catch (err) {
        expect(err).toBeInstanceOf(ClientGatewayError);
        const gatewayErr = err as ClientGatewayError;
        expect(gatewayErr.statusCode).toBe(403);
        expect(gatewayErr.errorCode).toBe("REGION_MISMATCH");
      }
    }
  });

  it("allows non-China storefronts in Global-Region and rejects them in CN-Region", () => {
    for (const intlCode of ["US", "USA", "JP", "JPN", "HK", "HKG", "TW", "TWN", "SG", "GB"]) {
      expect(() => assertStorefrontMatchesRegion(intlCode, "Global-Region")).not.toThrow();
      try {
        assertStorefrontMatchesRegion(intlCode, "CN-Region");
        expect.unreachable("Expected REGION_MISMATCH");
      } catch (err) {
        expect(err).toBeInstanceOf(ClientGatewayError);
        const gatewayErr = err as ClientGatewayError;
        expect(gatewayErr.statusCode).toBe(403);
        expect(gatewayErr.errorCode).toBe("REGION_MISMATCH");
      }
    }
  });

  it("rejects malformed storefront codes with 400 INVALID_PAYLOAD", () => {
    try {
      assertStorefrontMatchesRegion("1234", "Global-Region");
      expect.unreachable("Expected INVALID_PAYLOAD");
    } catch (err) {
      expect(err).toBeInstanceOf(ClientGatewayError);
      const gatewayErr = err as ClientGatewayError;
      expect(gatewayErr.statusCode).toBe(400);
      expect(gatewayErr.errorCode).toBe("INVALID_PAYLOAD");
    }
  });
});

describe("ClientConfigBundleService & Ed25519 JWS Signing (PRD IOS-VER-01..04)", () => {
  it("evaluates FORCE, RECOMMENDED, and NONE upgrade policies by semantic version", () => {
    expect(compareSemverVersions("1.0", "1.0.0")).toBe(0);
    expect(compareSemverVersions("1.9.9", "2.0.0")).toBe(-1);
    expect(compareSemverVersions("2.1.0", "2.0.9")).toBe(1);

    expect(evaluateClientUpgradePolicy("0.9.5", "1.2.0", "1.5.0")).toBe("FORCE");
    expect(evaluateClientUpgradePolicy("1.1.9", "1.2.0", "1.5.0")).toBe("FORCE");
    expect(evaluateClientUpgradePolicy("1.2.0", "1.2.0", "1.5.0")).toBe("RECOMMENDED");
    expect(evaluateClientUpgradePolicy("1.4.9", "1.2.0", "1.5.0")).toBe("RECOMMENDED");
    expect(evaluateClientUpgradePolicy("1.5.0", "1.2.0", "1.5.0")).toBe("NONE");
    expect(evaluateClientUpgradePolicy("2.0.0", "1.2.0", "1.5.0")).toBe("NONE");
    expect(evaluateClientUpgradePolicy(undefined, "1.2.0", "1.5.0")).toBe("NONE");
  });

  it("signs bundle payload as Ed25519 JWS, embeds active runtime flags, and detects tampering", () => {
    const clockMs = 1_764_300_000_000;
    const keyPair = generateConfigBundleKeyPair();
    const service = new ClientConfigBundleService({
      regionCode: "Global-Region",
      bundleVersion: "2026.11.28-r1",
      minSupportedVersion: "1.2.0",
      recommendedVersion: "1.5.0",
      privateKeyPem: keyPair.privateKeyPem,
      runtimeFlags: {
        serviceMaintenance: true,
        crossLangDisabled: true,
        disabledSiteRuleIds: ["reddit_legacy_v1", "x_dom_old"],
      },
      nowMs: () => clockMs,
    });

    expect(service.getPublicKeyPem()).toBe(keyPair.publicKeyPem);
    expect(service.getPublicKeyRawBase64()).toBe(keyPair.publicKeyRawBase64);
    expect(Buffer.from(service.getPublicKeyRawBase64(), "base64").byteLength).toBe(32);

    const forceBundle = service.getBundle({ clientVersion: "1.0.0" });
    expect(forceBundle.upgrade_policy).toBe("FORCE");
    expect(forceBundle.service_maintenance).toBe(true);
    expect(forceBundle.cross_lang_disabled).toBe(true);
    expect(forceBundle.disabled_site_rule_ids).toEqual(["reddit_legacy_v1", "x_dom_old"]);
    expect(forceBundle.issued_at_epoch_ms).toBe(clockMs);

    const verified = verifySignedConfigBundleJws(
      forceBundle.signed_bundle_jws,
      service.getPublicKeyPem(),
    );
    expect(verified.upgrade_policy).toBe("FORCE");
    expect(verified.bundle_version).toBe("2026.11.28-r1");
    expect(verified.disabled_site_rule_ids).toEqual(["reddit_legacy_v1", "x_dom_old"]);

    // Tampered payload must fail Ed25519 verification
    const segments = forceBundle.signed_bundle_jws.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...verified, upgrade_policy: "NONE" }),
      "utf8",
    ).toString("base64url");
    const tamperedJws = `${segments[0]}.${tamperedPayload}.${segments[2]}`;
    expect(() => verifySignedConfigBundleJws(tamperedJws, service.getPublicKeyPem())).toThrow(
      ClientGatewayError,
    );

    // Wrong public key must also fail verification
    const otherKeyPair = generateConfigBundleKeyPair();
    expect(() =>
      verifySignedConfigBundleJws(forceBundle.signed_bundle_jws, otherKeyPair.publicKeyPem),
    ).toThrow(ClientGatewayError);

    // Region mismatch in query must throw 403 REGION_MISMATCH
    expect(() => service.getBundle({ clientVersion: "1.5.0", regionCode: "CN-Region" })).toThrow(
      ClientGatewayError,
    );
  });

  it("reads dynamic runtime flags from runtimeFlagsProvider", () => {
    let maintenance = false;
    const service = new ClientConfigBundleService({
      regionCode: "CN-Region",
      minSupportedVersion: "1.0.0",
      recommendedVersion: "1.1.0",
      runtimeFlagsProvider: () => ({
        serviceMaintenance: maintenance,
        crossLangDisabled: false,
        disabledSiteRuleIds: maintenance ? ["weibo_v1"] : [],
      }),
      nowMs: () => 1_764_310_000_000,
    });

    const first = service.getBundle({ clientVersion: "1.0.5" });
    expect(first.upgrade_policy).toBe("RECOMMENDED");
    expect(first.service_maintenance).toBe(false);
    expect(first.disabled_site_rule_ids).toEqual([]);

    maintenance = true;
    const second = service.getBundle({ clientVersion: "1.1.0" });
    expect(second.upgrade_policy).toBe("NONE");
    expect(second.service_maintenance).toBe(true);
    expect(second.disabled_site_rule_ids).toEqual(["weibo_v1"]);
  });
});

describe("SessionAuthService.refreshSession & Storefront Binding (PRD IOS-AUTH-05)", () => {
  it("rotates active session token, revokes old token, and rejects revoked/expired tokens with 401 AUTH_REVOKED", async () => {
    let clockMs = 1_764_320_000_000;
    const assembly = createLocalDevGatewayAssembly({
      regionCode: "Global-Region",
      nowMs: () => clockMs,
    });
    const sessionAuth = assembly.sessionAuth;

    const user = await sessionAuth.findOrCreateUserByEmail(
      "refresh_user@example.com",
      "Global-Region",
      "FREE",
      "USA",
    );
    const initial = await sessionAuth.issueSessionForUser(user);
    const oldToken = initial.session.access_token;

    // Refresh succeeds and rotates credentials
    clockMs += 60_000;
    const refreshed = await sessionAuth.refreshSession(oldToken);
    expect(refreshed.session.access_token).not.toBe(oldToken);
    expect(refreshed.session.hmac_signing_key).not.toBe(initial.session.hmac_signing_key);
    expect(refreshed.account.account_id).toBe(initial.account.account_id);

    // Reusing old revoked token for refresh throws 401 AUTH_REVOKED
    await expect(sessionAuth.refreshSession(oldToken)).rejects.toMatchObject({
      statusCode: 401,
      errorCode: "AUTH_REVOKED",
    });

    // Old token also fails regular bearer verification
    const verifier = sessionAuth.createAuthVerifier();
    await expect(
      verifier.verifyBearerToken(oldToken, {
        method: "GET",
        path: "/v3/account/me",
        headers: new Headers(),
      }),
    ).rejects.toThrow();

    // New token works for bearer verification
    const verified = await verifier.verifyBearerToken(refreshed.session.access_token, {
      method: "GET",
      path: "/v3/account/me",
      headers: new Headers(),
    });
    expect(verified.userId).toBe(user.userId);

    // Expired session throws 401 AUTH_REVOKED on refresh (default session TTL is 168 hours)
    clockMs += 169 * 3_600_000;
    await expect(sessionAuth.refreshSession(refreshed.session.access_token)).rejects.toMatchObject({
      statusCode: 401,
      errorCode: "AUTH_REVOKED",
    });

    // Unknown token throws 401 AUTH_REVOKED
    await expect(
      sessionAuth.refreshSession(`pcr_at_${crypto.randomBytes(16).toString("hex")}`),
    ).rejects.toMatchObject({
      statusCode: 401,
      errorCode: "AUTH_REVOKED",
    });
  });

  it("rejects refreshSession when account is erased/inactive and enforces storefront guard on login", async () => {
    const clockMs = 1_764_330_000_000;
    const assembly = createLocalDevGatewayAssembly({
      regionCode: "CN-Region",
      nowMs: () => clockMs,
    });
    const sessionAuth = assembly.sessionAuth;

    // Non-CN storefront rejected in CN-Region
    await expect(
      sessionAuth.findOrCreateUserByEmail("intl@example.com", "CN-Region", "FREE", "US"),
    ).rejects.toMatchObject({
      statusCode: 403,
      errorCode: "REGION_MISMATCH",
    });

    // Missing storefront is allowed
    const user = await sessionAuth.findOrCreateUserByEmail("cn@example.com", "CN-Region", "FREE");
    const session = await sessionAuth.issueSessionForUser(user);

    // Mark user erased in DB -> refreshSession throws 401 AUTH_REVOKED
    await assembly.db.withTransaction((tx) => tx.markUserErased(user.userId, new Date(clockMs)));
    await expect(sessionAuth.refreshSession(session.session.access_token)).rejects.toMatchObject({
      statusCode: 401,
      errorCode: "AUTH_REVOKED",
    });
  });
});
