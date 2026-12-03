import crypto from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { ApiErrorSchema } from "@pcr/contracts";
import { describe, expect, it } from "vitest";
import { createAdminApiApp } from "../src/entry/admin-api.ts";
import {
  computeClientRequestHmacV3,
  createConvergedBffApp,
  createLocalDevBffOptions,
} from "../src/entry/bff.ts";

describe("ADR 0010 OpenAPIHono Contract-Bound Route Registration", () => {
  it("mounts BFF and Admin API routes on OpenAPIHono and records contract operationIds", () => {
    const bffApp = createConvergedBffApp(
      createLocalDevBffOptions({
        regionCode: "Global-Region",
        enableDebugPasswordLogin: true,
        seedDevAccounts: false,
      }),
    );
    expect(bffApp).toBeInstanceOf(OpenAPIHono);
    const bffDoc = (bffApp as OpenAPIHono).getOpenAPI31Document({
      openapi: "3.1.0",
      info: { title: "BFF", version: "1.0.0" },
    });
    expect(Object.keys(bffDoc.paths ?? {}).length).toBeGreaterThanOrEqual(20);

    const adminApp = createAdminApiApp({ regionCode: "Global-Region" });
    expect(adminApp).toBeInstanceOf(OpenAPIHono);
    const adminDoc = (adminApp as OpenAPIHono).getOpenAPI31Document({
      openapi: "3.1.0",
      info: { title: "Admin", version: "1.0.0" },
    });
    expect(Object.keys(adminDoc.paths ?? {}).length).toBeGreaterThanOrEqual(20);
  });

  it("executes Bearer auth and HMAC v3 signature verification strictly before Zod body validation", async () => {
    let nowEpochMs = 1_760_000_000_000;
    const bffApp = createConvergedBffApp(
      createLocalDevBffOptions({
        regionCode: "Global-Region",
        enableDebugPasswordLogin: true,
        seedDevAccounts: true,
        nowMs: () => nowEpochMs,
      }),
    );

    const loginRes = await bffApp.request("/v3/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "test_bench@gmail.com",
        password: ["test", "123456"].join(""),
      }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as {
      session: { access_token: string; hmac_signing_key: string };
    };

    // 1. Unauthenticated request with invalid schema body -> 401 (never 400)
    const unauthInvalidBody = await bffApp.request("/v3/account/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ unknown_illegal_field: 123 }),
    });
    expect(unauthInvalidBody.status).toBe(401);

    // 2. Authenticated request with tampered HMAC AND invalid schema body -> 401 (HMAC runs before Zod)
    const rawInvalidBody = JSON.stringify({ broken_schema_field: true });
    const tamperedHmacRes = await bffApp.request("/v3/account/feedback", {
      method: "POST",
      headers: {
        authorization: `Bearer ${loginBody.session.access_token}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-timestamp": String(Math.floor(nowEpochMs / 1000)),
        "x-nonce": "nonce_tampered_hmac_before_zod_01",
        "x-payload-hmac": "00".repeat(32),
      },
      body: rawInvalidBody,
    });
    expect(tamperedHmacRes.status).toBe(401);

    // 3. Valid HMAC with schema-invalid body -> 400 INVALID_PAYLOAD via OpenAPIHono defaultHook
    nowEpochMs += 1_000;
    const tsSec = String(Math.floor(nowEpochMs / 1000));
    const nonce = "nonce_valid_hmac_zod_rejects_0002";
    const validSig = computeClientRequestHmacV3({
      signingKey: loginBody.session.hmac_signing_key,
      method: "POST",
      path: "/v3/account/feedback",
      regionCode: "Global-Region",
      timestampSec: tsSec,
      nonce,
      rawBody: rawInvalidBody,
    });
    const validHmacInvalidSchemaRes = await bffApp.request("/v3/account/feedback", {
      method: "POST",
      headers: {
        authorization: `Bearer ${loginBody.session.access_token}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-timestamp": tsSec,
        "x-nonce": nonce,
        "x-payload-hmac": validSig,
      },
      body: rawInvalidBody,
    });
    expect(validHmacInvalidSchemaRes.status).toBe(400);
    const errJson = ApiErrorSchema.parse(await validHmacInvalidSchemaRes.json());
    expect(errJson.error_code).toBe("INVALID_PAYLOAD");
  });

  it("formats malformed JSON syntax errors on BFF and Admin API as 400 ApiError envelopes instead of 503", async () => {
    const bffApp = createConvergedBffApp(
      createLocalDevBffOptions({
        regionCode: "Global-Region",
        enableDebugPasswordLogin: true,
        seedDevAccounts: false,
      }),
    );
    const malformedBff = await bffApp.request("/v3/auth/email-code/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"email": "broken',
    });
    expect(malformedBff.status).toBe(400);
    expect(ApiErrorSchema.parse(await malformedBff.json()).error_code).toBe("INVALID_PAYLOAD");

    const adminApp = createAdminApiApp({ regionCode: "Global-Region" });
    const malformedAdmin = await adminApp.request("/v3/admin/auth/passkey-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"assertion": invalid',
    });
    expect(malformedAdmin.status).toBe(400);
    expect(ApiErrorSchema.parse(await malformedAdmin.json()).error_code).toBe("INVALID_PAYLOAD");
  });

  it("verifies webhook signature before Zod schema validation on POST /v3/webhooks/apple-iap", async () => {
    const sharedSecret = "webhook-zod-order-secret-2026";
    const bffApp = createConvergedBffApp({
      regionCode: "Global-Region",
      appleIapWebhook: {
        verifySignature: async (rawBody, headers) => {
          const provided = headers.get("x-apple-jws-signature") ?? "";
          const expected = crypto.createHmac("sha256", sharedSecret).update(rawBody).digest("hex");
          if (provided !== expected) {
            return null;
          }
          const parsed = JSON.parse(rawBody) as {
            notification_uuid: string;
            original_transaction_id: string;
            transaction_id: string;
            product_id: string;
            notification_type: string;
            environment: "Sandbox" | "Production";
          };
          return {
            notificationUuid: parsed.notification_uuid,
            originalTransactionId: parsed.original_transaction_id,
            transactionId: parsed.transaction_id,
            productId: parsed.product_id,
            notificationType: parsed.notification_type,
            environment: parsed.environment,
          };
        },
        grantIdempotent: async (tx) => ({
          accepted: true,
          idempotentReplay: false,
          transactionId: tx.transactionId,
          grantedMc: 10_000,
        }),
      },
    });

    const invalidPayload = JSON.stringify({ transaction_id: "missing_required_fields" });
    // Bad signature + invalid schema -> must be 401, not 400
    const badSigRes = await bffApp.request("/v3/webhooks/apple-iap", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-apple-jws-signature": "bad_sig",
      },
      body: invalidPayload,
    });
    expect(badSigRes.status).toBe(401);

    // Valid signature + invalid schema -> must be 400 INVALID_PAYLOAD
    const validSig = crypto.createHmac("sha256", sharedSecret).update(invalidPayload).digest("hex");
    const badSchemaRes = await bffApp.request("/v3/webhooks/apple-iap", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-apple-jws-signature": validSig,
      },
      body: invalidPayload,
    });
    expect(badSchemaRes.status).toBe(400);
    expect(ApiErrorSchema.parse(await badSchemaRes.json()).error_code).toBe("INVALID_PAYLOAD");
  });

  it("enforces Admin API session RBAC and region header guards before Zod body validation", async () => {
    const adminApp = createAdminApiApp({ regionCode: "Global-Region" });

    // Unauthenticated request with schema-invalid payload -> 401 ADMIN_UNAUTHENTICATED (not 400)
    const unauthFlagSet = await adminApp.request("/v3/admin/flags/set", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ illegal_flag_payload: true }),
    });
    expect(unauthFlagSet.status).toBe(401);
    expect(ApiErrorSchema.parse(await unauthFlagSet.json()).error_code).toBe(
      "ADMIN_UNAUTHENTICATED",
    );

    // Region mismatch on public auth route with schema-invalid payload -> 403 ADMIN_REGION_MISMATCH (not 400)
    const regionMismatchChallenge = await adminApp.request("/v3/admin/auth/challenge", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-admin-region": "CN-Region",
      },
      body: JSON.stringify({ purpose: "INVALID_PURPOSE" }),
    });
    expect(regionMismatchChallenge.status).toBe(403);
    expect(ApiErrorSchema.parse(await regionMismatchChallenge.json()).error_code).toBe(
      "ADMIN_REGION_MISMATCH",
    );
  });
});
