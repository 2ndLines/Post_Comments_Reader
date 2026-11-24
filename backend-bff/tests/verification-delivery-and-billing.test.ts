import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type D1DatabaseLike,
  type D1PreparedStatementLike,
  D1SqlDocumentStore,
  LocalFileDocumentStore,
} from "../src/adapters/cloud/d1-document-store";
import {
  AliyunSmsOtpAdapter,
  AwsSesEmailOtpAdapter,
  HttpWebhookOtpAdapter,
  RegionalVerificationDeliveryRouter,
  ResendEmailOtpAdapter,
  TencentSmsOtpAdapter,
  TwilioSmsOtpAdapter,
  resolveVerificationDeliveryConfig,
} from "../src/adapters/cloud/verification-delivery";
import { MockTtsProvider, computePayloadHmacHex } from "../src/adapters/local";
import { computeUnitSha256, sha256HexSync } from "../src/domain/sha256";
import { createBffRuntime } from "../src/index";

async function buildSignedSessionHeaders(params: {
  readonly method: string;
  readonly path: string;
  readonly bearerToken: string;
  readonly hmacSecret: string;
  readonly rawBodyText: string;
  readonly nowEpochMs: number;
  readonly nonceSeed: string;
}): Promise<Record<string, string>> {
  const timestampSec = Math.floor(params.nowEpochMs / 1000);
  const nonce = `nonce_${sha256HexSync(params.nonceSeed).slice(0, 16)}`;
  const hmacHex = await computePayloadHmacHex({
    method: params.method,
    path: params.path,
    regionCode: "Global-Region",
    timestampSec,
    nonce,
    rawBodyText: params.rawBodyText,
    secret: params.hmacSecret,
  });
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${params.bearerToken}`,
    "X-Region-Code": "Global-Region",
    "X-Timestamp": String(timestampSec),
    "X-Nonce": nonce,
    "X-Device-Attest": "attest_ios_secure_enclave_v26",
    "X-Payload-HMAC": hmacHex,
    "X-Trace-ID": `trc_${sha256HexSync(params.nonceSeed).slice(0, 16)}`,
  };
}

const tempDirs: string[] = [];

function createTempDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr-delivery-billing-test-"));
  tempDirs.push(dir);
  return dir;
}

function cleanupTempDirs(): void {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

function signEs256Jws(payload: Record<string, unknown>, privateKey: crypto.KeyObject): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT" })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${sig.toString("base64url")}`;
}

function executeD1WriteSql(
  table: Map<
    string,
    { namespace: string; doc_key: string; payload_json: string; updated_at_epoch_ms: number }
  >,
  sql: string,
  bound: readonly unknown[],
): { readonly success: boolean; readonly meta: { readonly changes: number } } {
  const ns = String(bound[0] ?? "");
  const key = String(bound[1] ?? "");
  if (sql.includes("INSERT INTO pcr_kv_documents")) {
    table.set(`${ns}\0${key}`, {
      namespace: ns,
      doc_key: key,
      payload_json: String(bound[2] ?? ""),
      updated_at_epoch_ms: Number(bound[3] ?? 0),
    });
    return { success: true, meta: { changes: 1 } };
  }
  if (sql.includes("DELETE FROM pcr_kv_documents")) {
    return { success: true, meta: { changes: table.delete(`${ns}\0${key}`) ? 1 : 0 } };
  }
  return { success: true, meta: { changes: 0 } };
}

function createInMemoryD1Mock(): D1DatabaseLike {
  const table = new Map<
    string,
    { namespace: string; doc_key: string; payload_json: string; updated_at_epoch_ms: number }
  >();

  const makeStmt = (sql: string, bound: readonly unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: readonly unknown[]) {
      return makeStmt(sql, values);
    },
    async first<T = Record<string, unknown>>() {
      if (!sql.includes("SELECT payload_json")) {
        return null;
      }
      const row = table.get(`${String(bound[0] ?? "")}\0${String(bound[1] ?? "")}`);
      return row ? ({ payload_json: row.payload_json } as T) : null;
    },
    async run() {
      return executeD1WriteSql(table, sql, bound);
    },
    async all<T = Record<string, unknown>>() {
      if (!sql.includes("SELECT doc_key")) {
        return { results: [] };
      }
      const ns = String(bound[0] ?? "");
      const rows = [...table.values()]
        .filter((r) => r.namespace === ns)
        .sort((a, b) => a.doc_key.localeCompare(b.doc_key))
        .map((r) => ({ doc_key: r.doc_key }) as T);
      return { results: rows };
    },
  });

  return {
    prepare(sql: string) {
      return makeStmt(sql);
    },
  };
}

function buildMockOtpResponse(url: string, failResend: boolean, failAliyun: boolean): Response {
  const routes: Array<readonly [string, () => Response]> = [
    [
      "resend.test",
      () =>
        failResend
          ? new Response(JSON.stringify({ message: "upstream outage" }), { status: 502 })
          : new Response(JSON.stringify({ id: "resend_msg_101" }), { status: 200 }),
    ],
    [
      "ses.us-east-1.amazonaws.test",
      () => new Response(JSON.stringify({ MessageId: "ses_msg_202" }), { status: 200 }),
    ],
    [
      "dysmsapi.aliyuncs.test",
      () =>
        failAliyun
          ? new Response(JSON.stringify({ Code: "isv.BUSINESS_LIMIT_CONTROL" }), { status: 200 })
          : new Response(JSON.stringify({ Code: "OK", BizId: "aliyun_biz_303" }), { status: 200 }),
    ],
    [
      "sms.tencentcloudapi.test",
      () =>
        new Response(JSON.stringify({ Response: { RequestId: "tc_req_404" } }), { status: 200 }),
    ],
    [
      "api.twilio.test",
      () => new Response(JSON.stringify({ sid: "SM_twilio_505" }), { status: 201 }),
    ],
    ["webhook.test", () => new Response(JSON.stringify({ message_id: "wh_606" }), { status: 200 })],
  ];
  const matched = routes.find(([host]) => url.includes(host));
  return matched ? matched[1]() : new Response("not found", { status: 404 });
}

describe("Switchable Email & SMS Verification Delivery, Recommended Feed, StoreKit 2 Billing, and D1 Store", () => {
  it("switches Global & CN email/sms providers, fails over primary->fallback, rolls back failed OTP challenges, and sanitizes errors", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : String(input);
      const headerRecord: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        headerRecord[k.toLowerCase()] = v;
      });
      calls.push({ url, headers: headerRecord, body: String(init?.body ?? "") });
      return buildMockOtpResponse(url, true, true);
    };

    const config = resolveVerificationDeliveryConfig({
      disallowDevMockInProduction: false,
      allowGlobalSms: false,
      regions: {
        "Global-Region": {
          emailPrimary: "resend",
          emailFallback: "aws_ses",
          smsPrimary: "twilio_sms",
          smsFallback: "http_webhook",
        },
        "CN-Region": {
          emailPrimary: "http_webhook",
          emailFallback: null,
          smsPrimary: "aliyun_sms",
          smsFallback: "tencent_sms",
        },
      },
      resend: {
        apiKey: "rk_live_secret_do_not_leak",
        fromAddress: "auth@pcr.app",
        apiUrl: "https://resend.test/emails",
        timeoutMs: 3000,
      },
      awsSes: {
        accessKeyId: "AKIA_TEST_SES",
        secretAccessKey: "secret_ses_key_do_not_leak",
        awsRegion: "us-east-1",
        fromAddress: "auth@pcr.app",
        endpointUrl: "https://ses.us-east-1.amazonaws.test",
        timeoutMs: 3000,
      },
      aliyunSms: {
        accessKeyId: "AK_ALIYUN",
        accessKeySecret: "secret_aliyun_key",
        signName: "声读App",
        templateCode: "SMS_999999",
        endpointUrl: "https://dysmsapi.aliyuncs.test",
        timeoutMs: 3000,
      },
      tencentSms: {
        secretId: "SKID_TENCENT",
        secretKey: "secret_tencent_key",
        smsSdkAppId: "1400123456",
        signName: "声读App",
        templateId: "888888",
        tencentRegion: "ap-guangzhou",
        endpointUrl: "https://sms.tencentcloudapi.test",
        timeoutMs: 3000,
      },
      twilioSms: {
        accountSid: "AC1234567890",
        authToken: "twilio_auth_secret",
        fromNumber: "+15550109999",
        endpointUrl: "https://api.twilio.test",
        timeoutMs: 3000,
      },
      httpWebhookEmail: {
        channel: "email",
        endpointUrl: "https://webhook.test/email",
        hmacSecret: "wh_hmac_secret",
        timeoutMs: 3000,
      },
      httpWebhookSms: {
        channel: "sms",
        endpointUrl: "https://webhook.test/sms",
        bearerToken: "wh_bearer",
        timeoutMs: 3000,
      },
    });

    const router = new RegionalVerificationDeliveryRouter(
      config,
      mockFetch,
      () => 1_780_000_000_000,
    );

    // 1. Global Email primary (Resend 502) automatically fails over to AWS SES (SigV4 signed)
    const globalEmailRes = await router.dispatch({
      channel: "email",
      regionCode: "Global-Region",
      destination: "global.user@example.com",
      code: "654321",
      ttlSec: 300,
      locale: "en-US",
      traceId: "trc_global_email_1",
    });
    expect(globalEmailRes.ok).toBe(true);
    if (globalEmailRes.ok) {
      expect(globalEmailRes.value.providerId).toBe("aws_ses");
      expect(globalEmailRes.value.messageId).toBe("ses_msg_202");
      expect(globalEmailRes.value.isDryRunMock).toBe(false);
    }
    const sesCall = calls.find((c) => c.url.includes("ses.us-east-1.amazonaws.test"));
    expect(sesCall?.headers.authorization).toContain("AWS4-HMAC-SHA256");

    // 2. CN Email uses HttpWebhook with X-Webhook-Signature
    const cnEmailRes = await router.dispatch({
      channel: "email",
      regionCode: "CN-Region",
      destination: "cn.user@example.com",
      code: "112233",
      ttlSec: 300,
      locale: "zh-CN",
      traceId: "trc_cn_email_1",
    });
    expect(cnEmailRes.ok).toBe(true);
    if (cnEmailRes.ok) {
      expect(cnEmailRes.value.providerId).toBe("http_webhook");
    }
    const whEmailCall = calls.find((c) => c.url.includes("webhook.test/email"));
    expect(whEmailCall?.headers["x-webhook-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);

    // 3. CN SMS primary (Aliyun BUSINESS_LIMIT) fails over to Tencent SMS (TC3 signed)
    const cnSmsRes = await router.dispatch({
      channel: "sms",
      regionCode: "CN-Region",
      destination: "+8613800138000",
      code: "246810",
      ttlSec: 300,
      locale: "zh-CN",
      traceId: "trc_cn_sms_1",
    });
    expect(cnSmsRes.ok).toBe(true);
    if (cnSmsRes.ok) {
      expect(cnSmsRes.value.providerId).toBe("tencent_sms");
      expect(cnSmsRes.value.messageId).toBe("tc_req_404");
    }
    const tcCall = calls.find((c) => c.url.includes("sms.tencentcloudapi.test"));
    expect(tcCall?.headers.authorization).toContain("TC3-HMAC-SHA256");

    // 4. Global SMS dispatches via Twilio when invoked directly
    const globalSmsRes = await router.dispatch({
      channel: "sms",
      regionCode: "Global-Region",
      destination: "+14155550199",
      code: "778899",
      ttlSec: 300,
      locale: "en-US",
      traceId: "trc_global_sms_1",
    });
    expect(globalSmsRes.ok).toBe(true);
    if (globalSmsRes.ok) {
      expect(globalSmsRes.value.providerId).toBe("twilio_sms");
    }
    const twilioCall = calls.find((c) => c.url.includes("api.twilio.test"));
    expect(twilioCall?.headers.authorization).toMatch(/^Basic /);

    // 5. Production fail-closed guard when dev_mock is resolved
    const prodMockRouter = new RegionalVerificationDeliveryRouter(
      resolveVerificationDeliveryConfig({ disallowDevMockInProduction: true }),
      mockFetch,
    );
    const prodBlockRes = await prodMockRouter.dispatch({
      channel: "email",
      regionCode: "Global-Region",
      destination: "sensitive@example.com",
      code: "999111",
      ttlSec: 300,
      traceId: "trc_prod_block",
    });
    expect(prodBlockRes.ok).toBe(false);
    if (!prodBlockRes.ok) {
      expect(prodBlockRes.error.status).toBe(503);
      expect(prodBlockRes.error.error_code).toBe("VERIFICATION_PROVIDER_NOT_CONFIGURED");
      expect(prodBlockRes.error.message).not.toContain("sensitive@example.com");
      expect(prodBlockRes.error.message).not.toContain("999111");
    }

    // 6. Wire into createBffRuntime: failed email dispatch rolls back cooldown + never exposes OTP
    let capturedDispatchedCode = "";
    let shouldFailSingleProvider = true;
    const dataDir = createTempDataDir();
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      dynamicRegionRouting: true,
      dataDir,
      orchestratorUrl: "http://127.0.0.1:9",
      primaryTtsProvider: new MockTtsProvider({ name: "mock-1" }),
      secondaryTtsProvider: new MockTtsProvider({ name: "mock-2" }),
      nowEpochMs: () => 1_780_000_000_000,
      fetchImpl: async (_url, init) => {
        if (shouldFailSingleProvider) {
          return new Response("bad gateway", { status: 500 });
        }
        const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { text?: string };
        const matched = parsedBody.text?.match(/(\d{6})/);
        capturedDispatchedCode = matched?.[1] ?? "";
        return new Response(JSON.stringify({ id: "resend_recovered_1" }), { status: 200 });
      },
      verificationDeliveryConfig: {
        disallowDevMockInProduction: false,
        regions: {
          "Global-Region": {
            emailPrimary: "resend",
            emailFallback: null,
            smsPrimary: "dev_mock",
            smsFallback: null,
          },
          "CN-Region": {
            emailPrimary: "resend",
            emailFallback: null,
            smsPrimary: "dev_mock",
            smsFallback: null,
          },
        },
        resend: {
          apiKey: "rk_test_123",
          fromAddress: "noreply@pcr.app",
          apiUrl: "https://resend.local/emails",
          timeoutMs: 3000,
        },
      },
    });

    // Upstream failure returns 502 and rolls back challenge so retry does NOT 429
    const firstSend = await runtime.app.request("http://127.0.0.1/v2/auth/email-code/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "retry-user@example.com" }),
    });
    expect(firstSend.status).toBe(502);

    shouldFailSingleProvider = false;
    const secondSend = await runtime.app.request("http://127.0.0.1/v2/auth/email-code/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "retry-user@example.com" }),
    });
    expect(secondSend.status).toBe(200);
    const secondJson = (await secondSend.json()) as { dev_preview_code?: string };
    expect(secondJson.dev_preview_code).toBeUndefined();
    expect(capturedDispatchedCode).toMatch(/^\d{6}$/);

    const verifyEmail = await runtime.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "retry-user@example.com", code: capturedDispatchedCode }),
    });
    expect(verifyEmail.status).toBe(200);

    // Phone login rejected in Global-Region (403), allowed in CN-Region
    const globalPhoneRes = await runtime.app.request("http://127.0.0.1/v2/auth/phone-code/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+14155550123", home_region: "Global-Region" }),
    });
    expect(globalPhoneRes.status).toBe(403);

    const cnPhoneSend = await runtime.app.request("http://127.0.0.1/v2/auth/phone-code/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "13800138000", home_region: "CN-Region" }),
    });
    expect(cnPhoneSend.status).toBe(200);
    const cnPhoneJson = (await cnPhoneSend.json()) as { dev_preview_code?: string };
    expect(cnPhoneJson.dev_preview_code).toMatch(/^\d{6}$/);

    const cnPhoneVerify = await runtime.app.request("http://127.0.0.1/v2/auth/phone-code/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: "+8613800138000",
        code: cnPhoneJson.dev_preview_code ?? "",
        home_region: "CN-Region",
      }),
    });
    expect(cnPhoneVerify.status).toBe(200);
    const cnAccount = (await cnPhoneVerify.json()) as {
      account: { home_region: string };
      session: { access_token: string };
    };
    expect(cnAccount.account.home_region).toBe("CN-Region");
    expect(cnAccount.session.access_token.length).toBeGreaterThan(10);

    // Ops verification providers snapshot exposes zero secrets
    const providersRes = await runtime.app.request(
      "http://127.0.0.1/v2/ops/verification/providers",
    );
    expect(providersRes.status).toBe(200);
    const providersText = await providersRes.text();
    expect(providersText).not.toContain("rk_test_123");
    cleanupTempDirs();
  });

  it("serves authenticated recommended feed, canonical posts with verified unit SHA-256, ES256 StoreKit 2 billing upgrades, and D1 SQL document CRUD", async () => {
    const dataDir = createTempDataDir();
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const publicKeyPem = publicKey.export({ format: "pem", type: "spki" }).toString();
    let nowMs = 1_780_100_000_000;

    const bootConfig = {
      deployRegion: "Global-Region" as const,
      dynamicRegionRouting: true,
      dataDir,
      orchestratorUrl: "http://127.0.0.1:9",
      primaryTtsProvider: new MockTtsProvider({ name: "mock-p" }),
      secondaryTtsProvider: new MockTtsProvider({ name: "mock-s" }),
      nowEpochMs: () => nowMs,
      storeKitBillingConfig: {
        enforceJwsSignature: true,
        pinnedPublicKeyPem: publicKeyPem,
        expectedBundleIds: ["com.pcr.app"],
      },
    };
    const runtime1 = createBffRuntime(bootConfig);

    // 1. Recommended feed & billing catalog require authentication
    const unauthFeed = await runtime1.app.request("http://127.0.0.1/v2/feed/recommended");
    expect(unauthFeed.status).toBe(401);
    const unauthCatalog = await runtime1.app.request("http://127.0.0.1/v2/billing/catalog");
    expect(unauthCatalog.status).toBe(401);

    // Register two users (A & B) via email OTP
    const sendA = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "storekit-a@example.com" }),
    });
    const codeA = ((await sendA.json()) as { dev_preview_code: string }).dev_preview_code;
    const authA = (await (
      await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "storekit-a@example.com", code: codeA }),
      })
    ).json()) as {
      account: { tier: string; remaining_quota_ms: number };
      session: { access_token: string; hmac_signing_key: string };
    };
    expect(authA.account.tier).toBe("FREE");

    const sendB = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "storekit-b@example.com" }),
    });
    const codeB = ((await sendB.json()) as { dev_preview_code: string }).dev_preview_code;
    const authB = (await (
      await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "storekit-b@example.com", code: codeB }),
      })
    ).json()) as {
      session: { access_token: string; hmac_signing_key: string };
    };

    // 2. Fetch recommended feed & verify zero vanity fields + SHA-256 integrity of canonical post
    const feedRes = await runtime1.app.request("http://127.0.0.1/v2/feed/recommended", {
      headers: { Authorization: `Bearer ${authA.session.access_token}` },
    });
    expect(feedRes.status).toBe(200);
    const feedBodyText = await feedRes.text();
    expect(feedBodyText).not.toMatch(/"(like_count|view_count|rank|hot_score|favorite_count)"/);
    const feedJson = JSON.parse(feedBodyText) as {
      items: Array<{ post_id: string; is_sample: boolean }>;
    };
    expect(feedJson.items.length).toBeGreaterThanOrEqual(2);
    expect(feedJson.items[0]?.is_sample).toBe(true);

    const canonicalRes = await runtime1.app.request(
      `http://127.0.0.1/v2/feed/posts/${feedJson.items[0]?.post_id ?? ""}/canonical`,
      { headers: { Authorization: `Bearer ${authA.session.access_token}` } },
    );
    expect(canonicalRes.status).toBe(200);
    const canonical = (await canonicalRes.json()) as {
      post_id: string;
      units: Array<{ unit_id: string; author_id: string; clean_text: string; text_sha256: string }>;
    };
    for (const unit of canonical.units) {
      expect(unit.text_sha256).toBe(
        computeUnitSha256(unit.unit_id, unit.author_id, unit.clean_text),
      );
    }

    // 3. Billing catalog returns parameterized product IDs and quota seconds
    const catalogRes = await runtime1.app.request("http://127.0.0.1/v2/billing/catalog", {
      headers: { Authorization: `Bearer ${authA.session.access_token}` },
    });
    expect(catalogRes.status).toBe(200);
    const catalogJson = (await catalogRes.json()) as {
      items: Array<{ tier: string; product_id: string; monthly_quota_sec: number }>;
    };
    const plusProduct = catalogJson.items.find((item) => item.tier === "PLUS");
    expect(plusProduct?.product_id).toBe("com.pcr.global.plus.monthly");

    // 4. Signed ES256 StoreKit 2 JWS verification upgrades A from FREE -> PLUS
    const validPlusJws = signEs256Jws(
      {
        transactionId: "tx_storekit_plus_001",
        originalTransactionId: "orig_storekit_001",
        bundleId: "com.pcr.app",
        productId: "com.pcr.global.plus.monthly",
        purchaseDate: nowMs - 1_000,
        expiresDate: nowMs + 30 * 86_400_000,
        environment: "Sandbox",
      },
      privateKey,
    );
    const verifyBodyA = JSON.stringify({
      signed_transaction_jws: validPlusJws,
      expected_product_id: "com.pcr.global.plus.monthly",
    });
    const headersA1 = await buildSignedSessionHeaders({
      method: "POST",
      path: "/v2/billing/apple/verify",
      bearerToken: authA.session.access_token,
      hmacSecret: authA.session.hmac_signing_key,
      rawBodyText: verifyBodyA,
      nowEpochMs: nowMs,
      nonceSeed: "a1",
    });
    const upgradeResA = await runtime1.app.request("http://127.0.0.1/v2/billing/apple/verify", {
      method: "POST",
      headers: headersA1,
      body: verifyBodyA,
    });
    expect(upgradeResA.status).toBe(200);
    const upgradeJsonA = (await upgradeResA.json()) as {
      upgraded: boolean;
      idempotent_replay: boolean;
      tier: string;
      remaining_quota_ms: number;
    };
    expect(upgradeJsonA.upgraded).toBe(true);
    expect(upgradeJsonA.idempotent_replay).toBe(false);
    expect(upgradeJsonA.tier).toBe("PLUS");
    expect(upgradeJsonA.remaining_quota_ms).toBeGreaterThan(authA.account.remaining_quota_ms);

    // 5. Restart runtime: verify persisted PLUS tier & quota, same-account idempotent replay, and cross-account 409 conflict
    nowMs += 5_000;
    const runtime2 = createBffRuntime(bootConfig);
    const meResA = await runtime2.app.request("http://127.0.0.1/v2/account/me", {
      headers: { Authorization: `Bearer ${authA.session.access_token}` },
    });
    expect(meResA.status).toBe(200);
    const meJsonA = (await meResA.json()) as {
      account: { tier: string; remaining_quota_ms: number };
    };
    expect(meJsonA.account.tier).toBe("PLUS");
    expect(meJsonA.account.remaining_quota_ms).toBe(upgradeJsonA.remaining_quota_ms);

    const headersA2 = await buildSignedSessionHeaders({
      method: "POST",
      path: "/v2/billing/apple/verify",
      bearerToken: authA.session.access_token,
      hmacSecret: authA.session.hmac_signing_key,
      rawBodyText: verifyBodyA,
      nowEpochMs: nowMs,
      nonceSeed: "a2",
    });
    const replayResA = await runtime2.app.request("http://127.0.0.1/v2/billing/apple/verify", {
      method: "POST",
      headers: headersA2,
      body: verifyBodyA,
    });
    expect(replayResA.status).toBe(200);
    expect(((await replayResA.json()) as { idempotent_replay: boolean }).idempotent_replay).toBe(
      true,
    );

    const headersB1 = await buildSignedSessionHeaders({
      method: "POST",
      path: "/v2/billing/apple/verify",
      bearerToken: authB.session.access_token,
      hmacSecret: authB.session.hmac_signing_key,
      rawBodyText: verifyBodyA,
      nowEpochMs: nowMs,
      nonceSeed: "b1",
    });
    const conflictResB = await runtime2.app.request("http://127.0.0.1/v2/billing/apple/verify", {
      method: "POST",
      headers: headersB1,
      body: verifyBodyA,
    });
    expect(conflictResB.status).toBe(409);

    // 6. Revoked & tampered JWS signatures are rejected
    const revokedJws = signEs256Jws(
      {
        transactionId: "tx_storekit_revoked",
        originalTransactionId: "orig_revoked",
        bundleId: "com.pcr.app",
        productId: "com.pcr.global.pro.monthly",
        purchaseDate: nowMs - 2_000,
        expiresDate: nowMs + 86_400_000,
        revocationDate: nowMs - 500,
      },
      privateKey,
    );
    const revokedBody = JSON.stringify({ signed_transaction_jws: revokedJws });
    const headersB2 = await buildSignedSessionHeaders({
      method: "POST",
      path: "/v2/billing/apple/verify",
      bearerToken: authB.session.access_token,
      hmacSecret: authB.session.hmac_signing_key,
      rawBodyText: revokedBody,
      nowEpochMs: nowMs,
      nonceSeed: "b2",
    });
    const revokedRes = await runtime2.app.request("http://127.0.0.1/v2/billing/apple/verify", {
      method: "POST",
      headers: headersB2,
      body: revokedBody,
    });
    expect(revokedRes.status).toBe(403);

    const { privateKey: untrustedKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const tamperedBody = JSON.stringify({
      signed_transaction_jws: signEs256Jws(
        {
          transactionId: "tx_storekit_forged",
          bundleId: "com.pcr.app",
          productId: "com.pcr.global.pro.monthly",
          expiresDate: nowMs + 86_400_000,
        },
        untrustedKey,
      ),
    });
    const headersB3 = await buildSignedSessionHeaders({
      method: "POST",
      path: "/v2/billing/apple/verify",
      bearerToken: authB.session.access_token,
      hmacSecret: authB.session.hmac_signing_key,
      rawBodyText: tamperedBody,
      nowEpochMs: nowMs,
      nonceSeed: "b3",
    });
    const tamperedRes = await runtime2.app.request("http://127.0.0.1/v2/billing/apple/verify", {
      method: "POST",
      headers: headersB3,
      body: tamperedBody,
    });
    expect(tamperedRes.status).toBe(401);

    // 7. D1SqlDocumentStore & LocalFileDocumentStore share DocumentStorePort semantics
    const d1Store = new D1SqlDocumentStore(createInMemoryD1Mock(), () => nowMs);
    const localDocStore = new LocalFileDocumentStore(dataDir);
    for (const store of [d1Store, localDocStore]) {
      await store.put("billing", "tx_1", { tier: "PLUS", active: true });
      await store.put("billing", "tx_2", { tier: "PRO", active: true });
      await store.put("other_ns", "tx_1", { tier: "FREE", active: false });
      expect(await store.get<{ tier: string }>("billing", "tx_1")).toEqual({
        tier: "PLUS",
        active: true,
      });
      expect(await store.get<{ tier: string }>("other_ns", "tx_1")).toEqual({
        tier: "FREE",
        active: false,
      });
      expect(await store.listKeys("billing")).toEqual(["tx_1", "tx_2"]);
      expect(await store.delete("billing", "tx_1")).toBe(true);
      expect(await store.get("billing", "tx_1")).toBeNull();
    }
    cleanupTempDirs();
  });

  it("covers env resolution, all provider success/error/network-throw branches, and D1/local edge cases", async () => {
    const envConfig = resolveVerificationDeliveryConfig(undefined, {
      NODE_ENV: "production",
      PCR_VERIFICATION_TIMEOUT_MS: "2500",
      PCR_ALLOW_GLOBAL_SMS: "1",
      PCR_EMAIL_PROVIDER_GLOBAL: "resend",
      PCR_EMAIL_FALLBACK_PROVIDER_GLOBAL: "aws_ses",
      PCR_SMS_PROVIDER_GLOBAL: "twilio_sms",
      PCR_SMS_FALLBACK_PROVIDER_GLOBAL: "http_webhook",
      PCR_EMAIL_PROVIDER_CN: "http_webhook",
      PCR_EMAIL_FALLBACK_PROVIDER_CN: "resend",
      PCR_SMS_PROVIDER_CN: "aliyun_sms",
      PCR_SMS_FALLBACK_PROVIDER_CN: "tencent_sms",
      PCR_RESEND_API_KEY: "rk_env_1",
      PCR_AWS_SES_ACCESS_KEY_ID: "ak_ses_1",
      PCR_AWS_SES_SECRET_ACCESS_KEY: "sk_ses_1",
      PCR_ALIYUN_SMS_ACCESS_KEY_ID: "ak_ali_1",
      PCR_ALIYUN_SMS_ACCESS_KEY_SECRET: "sk_ali_1",
      PCR_TENCENT_SMS_SECRET_ID: "sid_tc_1",
      PCR_TENCENT_SMS_SECRET_KEY: "skey_tc_1",
      PCR_TWILIO_ACCOUNT_SID: "AC_ENV",
      PCR_TWILIO_AUTH_TOKEN: "tok_env",
      PCR_TWILIO_MESSAGING_SERVICE_SID: "MG_ENV",
      PCR_OTP_EMAIL_WEBHOOK_URL: "https://wh.env.test/email",
      PCR_OTP_SMS_WEBHOOK_URL: "https://wh.env.test/sms",
      PCR_OTP_WEBHOOK_TOKEN: "wh_tok",
      PCR_OTP_WEBHOOK_HMAC_SECRET: "wh_hmac",
    });
    expect(envConfig.disallowDevMockInProduction).toBe(true);
    expect(envConfig.allowGlobalSms).toBe(true);
    expect(envConfig.requestTimeoutMs).toBe(2500);
    expect(envConfig.twilioSms?.messagingServiceSid).toBe("MG_ENV");

    const okResend = new ResendEmailOtpAdapter(
      { apiKey: "k", fromAddress: "a@b.c", apiUrl: "https://r.test", timeoutMs: 1000 },
      async () => new Response(JSON.stringify({ id: "r_ok" }), { status: 200 }),
    );
    expect(
      (
        await okResend.sendCode({
          channel: "email",
          regionCode: "Global-Region",
          destination: "u@x.com",
          code: "123456",
          ttlSec: 300,
          traceId: "t1",
        })
      ).ok,
    ).toBe(true);

    const okAliyun = new AliyunSmsOtpAdapter(
      {
        accessKeyId: "k",
        accessKeySecret: "s",
        signName: "S",
        templateCode: "T",
        endpointUrl: "https://a.test",
        timeoutMs: 1000,
      },
      async () => new Response(JSON.stringify({ Code: "OK", BizId: "ali_ok" }), { status: 200 }),
    );
    expect(
      (
        await okAliyun.sendCode({
          channel: "sms",
          regionCode: "CN-Region",
          destination: "+8613800138000",
          code: "123456",
          ttlSec: 300,
          locale: "zh-CN",
          traceId: "t2",
        })
      ).ok,
    ).toBe(true);

    const okTwilioSvc = new TwilioSmsOtpAdapter(
      {
        accountSid: "AC1",
        authToken: "tok",
        messagingServiceSid: "MG1",
        endpointUrl: "https://tw.test",
        timeoutMs: 1000,
      },
      async () => new Response(JSON.stringify({ sid: "SM_mg" }), { status: 201 }),
    );
    expect(
      (
        await okTwilioSvc.sendCode({
          channel: "sms",
          regionCode: "Global-Region",
          destination: "+14155550100",
          code: "123456",
          ttlSec: 300,
          traceId: "t3",
        })
      ).ok,
    ).toBe(true);

    const okWebhookSms = new HttpWebhookOtpAdapter(
      { channel: "sms", endpointUrl: "https://wh.test/sms", bearerToken: "bt", timeoutMs: 1000 },
      async () => new Response(JSON.stringify({ message_id: "wh_sms_1" }), { status: 200 }),
    );
    expect(
      (
        await okWebhookSms.sendCode({
          channel: "sms",
          regionCode: "Global-Region",
          destination: "+14155550100",
          code: "123456",
          ttlSec: 300,
          locale: "zh-CN",
          traceId: "t4",
        })
      ).ok,
    ).toBe(true);

    const errorAdapters = [
      new ResendEmailOtpAdapter(
        { apiKey: "k", fromAddress: "a@b.c", apiUrl: "https://r.test", timeoutMs: 1000 },
        async () => new Response("err", { status: 500 }),
      ),
      new ResendEmailOtpAdapter(
        { apiKey: "k", fromAddress: "a@b.c", apiUrl: "https://r.test", timeoutMs: 1000 },
        async () => {
          throw new Error("net");
        },
      ),
      new AwsSesEmailOtpAdapter(
        {
          accessKeyId: "k",
          secretAccessKey: "s",
          awsRegion: "us-east-1",
          fromAddress: "a@b.c",
          endpointUrl: "https://s.test",
          timeoutMs: 1000,
        },
        async () => new Response("err", { status: 500 }),
      ),
      new AwsSesEmailOtpAdapter(
        {
          accessKeyId: "k",
          secretAccessKey: "s",
          awsRegion: "us-east-1",
          fromAddress: "a@b.c",
          endpointUrl: "https://s.test",
          timeoutMs: 1000,
        },
        async () => {
          throw new Error("net");
        },
      ),
      new AliyunSmsOtpAdapter(
        {
          accessKeyId: "k",
          accessKeySecret: "s",
          signName: "S",
          templateCode: "T",
          endpointUrl: "https://a.test",
          timeoutMs: 1000,
        },
        async () => {
          throw new Error("net");
        },
      ),
      new TencentSmsOtpAdapter(
        {
          secretId: "id",
          secretKey: "sk",
          smsSdkAppId: "1",
          signName: "S",
          templateId: "T",
          tencentRegion: "ap-guangzhou",
          endpointUrl: "https://tc.test",
          timeoutMs: 1000,
        },
        async () =>
          new Response(JSON.stringify({ Response: { Error: { Code: "Failed" } } }), {
            status: 200,
          }),
      ),
      new TencentSmsOtpAdapter(
        {
          secretId: "id",
          secretKey: "sk",
          smsSdkAppId: "1",
          signName: "S",
          templateId: "T",
          tencentRegion: "ap-guangzhou",
          endpointUrl: "https://tc.test",
          timeoutMs: 1000,
        },
        async () => {
          throw new Error("net");
        },
      ),
      new TwilioSmsOtpAdapter(
        {
          accountSid: "AC1",
          authToken: "tok",
          fromNumber: "+1",
          endpointUrl: "https://tw.test",
          timeoutMs: 1000,
        },
        async () => new Response("err", { status: 400 }),
      ),
      new TwilioSmsOtpAdapter(
        {
          accountSid: "AC1",
          authToken: "tok",
          fromNumber: "+1",
          endpointUrl: "https://tw.test",
          timeoutMs: 1000,
        },
        async () => {
          throw new Error("net");
        },
      ),
      new HttpWebhookOtpAdapter(
        { channel: "email", endpointUrl: "https://wh.test", timeoutMs: 1000 },
        async () => new Response("err", { status: 503 }),
      ),
      new HttpWebhookOtpAdapter(
        { channel: "sms", endpointUrl: "https://wh.test", timeoutMs: 1000 },
        async () => {
          throw new Error("net");
        },
      ),
    ];
    for (const adapter of errorAdapters) {
      const outcome = await adapter.sendCode({
        channel: adapter.channel,
        regionCode: "Global-Region",
        destination: "target",
        code: "123456",
        ttlSec: 300,
        traceId: "t_err",
      });
      expect(outcome.ok).toBe(false);
    }

    const unconfiguredRouter = new RegionalVerificationDeliveryRouter(
      resolveVerificationDeliveryConfig({
        disallowDevMockInProduction: false,
        regions: {
          "Global-Region": {
            emailPrimary: "aws_ses",
            emailFallback: null,
            smsPrimary: "aliyun_sms",
            smsFallback: "dev_mock",
          },
          "CN-Region": {
            emailPrimary: "dev_mock",
            emailFallback: null,
            smsPrimary: "dev_mock",
            smsFallback: null,
          },
        },
      }),
    );
    const missingEmailRes = await unconfiguredRouter.dispatch({
      channel: "email",
      regionCode: "Global-Region",
      destination: "u@example.com",
      code: "123456",
      ttlSec: 300,
      traceId: "t_missing",
    });
    expect(missingEmailRes.ok).toBe(false);
    expect(unconfiguredRouter.getActiveProvidersSnapshot().length).toBe(2);

    const d1BadJsonDb: D1DatabaseLike = {
      prepare: () => ({
        bind() {
          return this;
        },
        async first<T>() {
          return { payload_json: "{invalid-json" } as T;
        },
        async run() {
          return { success: true, meta: { changes: 0 } };
        },
        async all() {
          return { results: [] };
        },
      }),
    };
    const d1BadStore = new D1SqlDocumentStore(d1BadJsonDb);
    expect(await d1BadStore.get("ns", "missing")).toBeNull();
    expect(await d1BadStore.delete("ns", "missing")).toBe(false);
    expect(await d1BadStore.listKeys("ns")).toEqual([]);

    const tempDir = createTempDataDir();
    const localEmpty = new LocalFileDocumentStore(tempDir);
    expect(await localEmpty.listKeys("empty_ns")).toEqual([]);
    expect(await localEmpty.delete("empty_ns", "missing")).toBe(false);
    cleanupTempDirs();
  });

  it("auto-selects Resend from env, formats rich HTML+reply_to+tags+Idempotency-Key payloads, persists hot-switched 0600 credentials, and supports ops test-send", async () => {
    // 1. Auto-selects Resend for Global-Region when PCR_RESEND_API_KEY is present and provider is unset
    const autoEnv = resolveVerificationDeliveryConfig(undefined, {
      PCR_RESEND_API_KEY: "re_auto_secret_1234",
      PCR_RESEND_REPLY_TO: "support@pcr.example",
    });
    expect(autoEnv.regions["Global-Region"].emailPrimary).toBe("resend");
    expect(autoEnv.resend?.fromAddress).toBe("Post&Comments Reader <onboarding@resend.dev>");
    expect(autoEnv.resend?.replyTo).toBe("support@pcr.example");

    // 2. ResendEmailOtpAdapter sends official REST payload + Idempotency-Key + HTML & zh-CN copy
    let capturedAuthHeader = "";
    let capturedIdempotencyKey = "";
    let capturedBody: Record<string, unknown> = {};
    const resendAdapter = new ResendEmailOtpAdapter(
      {
        apiKey: "re_secret_987654",
        fromAddress: "Post&Comments Reader <noreply@pcr.example>",
        replyTo: "help@pcr.example",
        apiUrl: "https://api.resend.test/emails",
        timeoutMs: 3000,
      },
      async (_input, init) => {
        const hdrs = new Headers(init?.headers);
        capturedAuthHeader = hdrs.get("authorization") ?? "";
        capturedIdempotencyKey = hdrs.get("idempotency-key") ?? "";
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: "resend_rich_001" }), { status: 200 });
      },
    );
    const richRes = await resendAdapter.sendCode({
      channel: "email",
      regionCode: "Global-Region",
      destination: "listener@example.com",
      code: "739104",
      ttlSec: 300,
      locale: "zh-CN",
      traceId: "trc_resend_rich_01",
    });
    expect(richRes.ok).toBe(true);
    expect(capturedAuthHeader).toBe("Bearer re_secret_987654");
    expect(capturedIdempotencyKey).toMatch(/^pcr-otp\/trc_resend_rich_01\/[0-9a-f]{12}$/);
    expect(capturedBody.reply_to).toEqual(["help@pcr.example"]);
    expect(String(capturedBody.html ?? "")).toContain("739104");
    expect(String(capturedBody.text ?? "")).toContain("739104");
    expect(capturedBody.tags).toEqual([
      { name: "channel", value: "email_otp" },
      { name: "region", value: "Global-Region" },
    ]);

    // 3. Hot-switch Resend credentials via PUT /v2/ops/verification/providers, verify 0600 file mode, mask secrets, test-send, & persist across restart
    const dataDir = createTempDataDir();
    const sentDispatches: Array<{ url: string; auth: string; html: string; text: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const hdrs = new Headers(init?.headers);
      const bodyJson = JSON.parse(String(init?.body ?? "{}")) as { html?: string; text?: string };
      sentDispatches.push({
        url: typeof input === "string" ? input : String(input),
        auth: hdrs.get("authorization") ?? "",
        html: bodyJson.html ?? "",
        text: bodyJson.text ?? "",
      });
      return new Response(JSON.stringify({ id: "resend_live_tx_77" }), { status: 200 });
    };

    const bootCfg = {
      deployRegion: "Global-Region" as const,
      dynamicRegionRouting: true,
      dataDir,
      orchestratorUrl: "http://127.0.0.1:9",
      primaryTtsProvider: new MockTtsProvider({ name: "mock-p" }),
      secondaryTtsProvider: new MockTtsProvider({ name: "mock-s" }),
      nowEpochMs: () => 1_780_200_000_000,
      fetchImpl: mockFetch,
    };
    const runtime1 = createBffRuntime(bootCfg);

    // One-shot draft_resend test-send works without saving first
    const draftTestRes = await runtime1.app.request(
      "http://127.0.0.1/v2/ops/verification/test-send",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: "email",
          region_code: "Global-Region",
          destination: "preview@example.com",
          locale: "en-US",
          draft_resend: {
            api_key: "re_draft_secret_abcd",
            from_address: "Preview <onboarding@resend.dev>",
            api_url: "https://draft.resend.test/emails",
          },
        }),
      },
    );
    expect(draftTestRes.status).toBe(200);
    const draftJson = (await draftTestRes.json()) as {
      sent: boolean;
      provider_id: string;
      message_id: string;
      is_dry_run_mock: boolean;
    };
    expect(draftJson.sent).toBe(true);
    expect(draftJson.provider_id).toBe("resend");
    expect(draftJson.is_dry_run_mock).toBe(false);
    expect(sentDispatches[0]?.auth).toBe("Bearer re_draft_secret_abcd");

    // Save Resend permanently via PUT /v2/ops/verification/providers
    const putRes = await runtime1.app.request("http://127.0.0.1/v2/ops/verification/providers", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        regions: { "Global-Region": { email_primary: "resend", email_fallback: "aws_ses" } },
        resend: {
          api_key: "re_saved_prod_key_wxyz",
          from_address: "App <noreply@example.com>",
          reply_to: "reply@example.com",
          api_url: "https://saved.resend.test/emails",
        },
      }),
    });
    expect(putRes.status).toBe(200);
    const putText = await putRes.text();
    expect(putText).not.toContain("re_saved_prod_key_wxyz");
    const putJson = JSON.parse(putText) as {
      credentials: { resend: { configured: boolean; api_key_masked: string } };
    };
    expect(putJson.credentials.resend.configured).toBe(true);
    expect(putJson.credentials.resend.api_key_masked).toBe("re_s***wxyz");

    // Verify 0600 file permissions on persisted verification_delivery.json
    const cfgFilePath = path.join(dataDir, "verification_delivery.json");
    expect(fs.statSync(cfgFilePath).mode & 0o777).toBe(0o600);

    // Update only reply_to with masked api_key -> original secret is preserved!
    const partialPutRes = await runtime1.app.request(
      "http://127.0.0.1/v2/ops/verification/providers",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resend: {
            api_key: "re_s***wxyz",
            reply_to: "updated-reply@example.com",
          },
        }),
      },
    );
    expect(partialPutRes.status).toBe(200);

    // Restart runtime: real /v2/auth/email-code/send immediately uses persisted Resend without exposing dev_preview_code
    const runtime2 = createBffRuntime(bootCfg);
    const otpSendRes = await runtime2.app.request("http://127.0.0.1/v2/auth/email-code/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "live-user@example.com", locale: "zh-CN" }),
    });
    expect(otpSendRes.status).toBe(200);
    const otpSendJson = (await otpSendRes.json()) as { dev_preview_code?: string };
    expect(otpSendJson.dev_preview_code).toBeUndefined();
    const lastDispatch = sentDispatches[sentDispatches.length - 1];
    expect(lastDispatch?.url).toBe("https://saved.resend.test/emails");
    expect(lastDispatch?.auth).toBe("Bearer re_saved_prod_key_wxyz");
    const matchedCode = lastDispatch?.text.match(/(\d{6})/)?.[1] ?? "";
    expect(matchedCode).toMatch(/^\d{6}$/);

    const otpVerifyRes = await runtime2.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "live-user@example.com", code: matchedCode }),
    });
    expect(otpVerifyRes.status).toBe(200);

    cleanupTempDirs();
  });
});
