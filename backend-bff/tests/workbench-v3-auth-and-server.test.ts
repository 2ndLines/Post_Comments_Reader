import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { computePayloadHmacHex } from "../src/adapters/local/auth-hmac";
import { sniffAudioMimeType, synthesizeDeterministicPcmWav } from "../src/domain/audio-format";
import { sha256HexSync } from "../src/domain/sha256";
import { computeTtsSliceCost, simulateTtsRoutingCosts } from "../src/domain/tts-pricing";
import { createBffServer } from "../src/server";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUN_SERVER_SCRIPT = path.resolve(THIS_DIR, "../run-server.mjs");

async function buildSignedHeadersFromSession(params: {
  readonly method: string;
  readonly path: string;
  readonly regionCode: "CN-Region" | "Global-Region";
  readonly bodyText: string;
  readonly accessToken: string;
  readonly hmacSigningKey: string;
  readonly nonceSuffix: string;
}): Promise<Record<string, string>> {
  const timestampSec = Math.floor(Date.now() / 1000);
  const nonce = `nonce_v3_test_${params.nonceSuffix}_${Date.now()}`;
  const hmacHex = await computePayloadHmacHex({
    method: params.method,
    path: params.path,
    regionCode: params.regionCode,
    timestampSec,
    nonce,
    rawBodyText: params.bodyText,
    secret: params.hmacSigningKey,
  });
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${params.accessToken}`,
    "X-Trace-ID": `trc_v3_${params.nonceSuffix}`,
    "X-Region-Code": params.regionCode,
    "X-Timestamp": String(timestampSec),
    "X-Nonce": nonce,
    "X-Device-Attest": "attest_workbench_v3_client",
    "X-Payload-HMAC": hmacHex,
  };
}

function makeOrchestrateBody(postId: string): string {
  const cleanText = "独立网关进程与双区域动态鉴权流式编排验证正文。";
  return JSON.stringify({
    post_id: postId,
    source_domain: "www.reddit.com",
    client_cache_domain: "PUBLIC",
    language_prefs: {
      target_lang: "zh-CN",
      passthrough_langs: ["zh-CN"],
      per_post_override: "AUTO",
    },
    director_prefs: {
      mode: "ROUNDTABLE",
      density_tier: "BRIEF",
      op_must_read: true,
      pitfall_boost: true,
      filter_low_info: true,
    },
    video_chapter: {
      has_video: false,
      video_chapter_mode: "NONE",
      detected_audio_lang: null,
    },
    units: [
      {
        unit_id: "u_m1",
        unit_kind: "POST_BODY",
        author_id: "op_1",
        is_anonymous: false,
        parent_id: null,
        lineage_degraded: false,
        media_only_type: "NONE",
        upvotes: 20,
        published_offset_hours: 1,
        clean_text: cleanText,
        text_sha256: sha256HexSync(`u_m1||op_1||${cleanText}`),
      },
    ],
  });
}

async function startMockOrchestratorServer(): Promise<{
  readonly url: string;
  readonly seenPaths: string[];
  readonly close: () => Promise<void>;
}> {
  const seenPaths: string[] = [];
  const srv = http.createServer((req, res) => {
    seenPaths.push(req.url ?? "");
    res.setHeader("Content-Type", "application/json");
    if ((req.url ?? "").startsWith("/healthz")) {
      res.statusCode = 200;
      res.end(JSON.stringify({ status: "ok", service: "mock-orchestrator" }));
      return;
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ proxied_path: req.url, method: req.method }));
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const port = (srv.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    seenPaths,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

describe("Domain Audio Format Sniffing & TTS Pricing Simulation", () => {
  it("sniffs WAV, MP3, OGG, and raw binary headers and generates valid 16-bit PCM WAV", () => {
    const wavBytes = synthesizeDeterministicPcmWav({
      seedText: "unit_test_waveform",
      durationMs: 600,
      sampleRateHz: 16_000,
    });
    expect(sniffAudioMimeType(wavBytes)).toBe("audio/wav");
    expect(wavBytes.byteLength).toBe(44 + 9600 * 2);

    const id3Mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]);
    const syncMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
    const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00]);
    const rawBytes = new Uint8Array([0x01, 0x02]);

    expect(sniffAudioMimeType(id3Mp3)).toBe("audio/mpeg");
    expect(sniffAudioMimeType(syncMp3)).toBe("audio/mpeg");
    expect(sniffAudioMimeType(oggBytes)).toBe("audio/ogg");
    expect(sniffAudioMimeType(rawBytes)).toBe("application/octet-stream");
  });

  it("computes multi-currency TTS slice costs and simulates regional tier routing", () => {
    const cnyChars = computeTtsSliceCost({
      billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 5.0 },
      charCount: 2000,
      durationMs: 15_000,
      usdToCnyRate: 7.2,
    });
    expect(cnyChars.costCny).toBe(1);

    const usdMin = computeTtsSliceCost({
      billing: { currency: "USD", billing_mode: "PER_MINUTE_AUDIO", price_rate: 0.02 },
      charCount: 500,
      durationMs: 30_000,
      usdToCnyRate: 7.2,
    });
    expect(usdMin.originalCurrency).toBe("USD");
    expect(usdMin.originalAmount).toBe(0.01);
    expect(usdMin.costCny).toBe(0.072);

    const usdTok = computeTtsSliceCost({
      billing: { currency: "USD", billing_mode: "PER_1M_TOKENS", price_rate: 1.0 },
      charCount: 1000,
      durationMs: 10_000,
      usdToCnyRate: 7.0,
    });
    expect(usdTok.costCny).toBeGreaterThan(0);

    const zeroCost = computeTtsSliceCost({
      billing: null,
      charCount: 500,
      durationMs: 2000,
      usdToCnyRate: 7.2,
    });
    expect(zeroCost.costCny).toBe(0);

    const policy = {
      t_hedge_ms: 650,
      t_tts_timeout_ms: 12_000,
      usd_to_cny_rate: 7.2,
      max_run_budget_cny: 5.0,
      free_tier_prefer_macos_offline: true,
      public_domain_whitelist: ["www.reddit.com"],
      updated_at_ms: 1_760_000_000_000,
    };
    const vendors = [
      {
        id: "cn_v1",
        display_name: "CN Primary",
        vendor_category: "NEURAL_TTS" as const,
        region: "CN-Region" as const,
        enabled: true,
        priority: 1,
        has_api_key: true,
        billing: {
          currency: "CNY" as const,
          billing_mode: "PER_10K_CHARS" as const,
          price_rate: 4,
        },
      },
      {
        id: "global_v1",
        display_name: "Global Primary",
        vendor_category: "LLM_TTS" as const,
        region: "Global-Region" as const,
        enabled: true,
        priority: 1,
        has_api_key: true,
        billing: {
          currency: "USD" as const,
          billing_mode: "PER_10K_CHARS" as const,
          price_rate: 1,
        },
      },
    ];

    const freeSim = simulateTtsRoutingCosts({
      regionCode: "CN-Region",
      subscriptionTier: "FREE",
      charCount: 2500,
      sliceCount: 10,
      expectedCacheHitRatePct: 50,
      policy,
      macosAvailable: true,
      vendors,
    });
    expect(freeSim.primary_vendor_id).toBe("macos-native-say");
    expect(freeSim.secondary_vendor_id).toBe("cn_v1");

    const proSim = simulateTtsRoutingCosts({
      regionCode: "CN-Region",
      subscriptionTier: "PRO",
      charCount: 2500,
      sliceCount: 10,
      expectedCacheHitRatePct: 50,
      policy,
      macosAvailable: false,
      vendors,
    });
    expect(proSim.primary_vendor_id).toBe("cn_v1");
    const cnRow = proSim.candidates.find((r) => r.vendor_id === "cn_v1");
    expect(cnRow?.single_post_raw_cost_cny).toBe(1);
    expect(cnRow?.single_post_net_cost_cny).toBe(0.5);
    expect(cnRow?.single_post_saved_cny).toBe(0.5);
  });
});

describe("M-BFF-01: Persistent HTTP/SSE Server, PBKDF2 Auth, Dual-Region & Orchestrator Proxy", () => {
  it("seeds Test Bench with 0600 PBKDF2 hash, registers/logs in users, persists across restart, and enforces dynamic region routing", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_m_bff_01_"));
    const mockOrch = await startMockOrchestratorServer();
    let bff1 = createBffServer({
      host: "127.0.0.1",
      port: 0,
      dataDir: tempDir,
      orchestratorUrl: mockOrch.url,
    });

    try {
      const port1 = await bff1.listen();
      const base1 = `http://127.0.0.1:${port1}`;

      // Verify users.json has 0600 permissions and ZERO plaintext password
      const usersFilePath = path.join(tempDir, "users.json");
      expect(fs.existsSync(usersFilePath)).toBe(true);
      const modeOctal = fs.statSync(usersFilePath).mode & 0o777;
      expect(modeOctal).toBe(0o600);
      const rawUsersDiskText = fs.readFileSync(usersFilePath, "utf8");
      expect(rawUsersDiskText).toContain("test_bench@gmail.com");
      expect(rawUsersDiskText).not.toContain("test123456");

      // Login default Test Bench account & reject wrong password (401)
      const badLogin = await fetch(`${base1}/v2/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "test_bench@gmail.com", password: "wrong_password" }),
      });
      expect(badLogin.status).toBe(401);

      const okLogin = await fetch(`${base1}/v2/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "test_bench@gmail.com", password: "test123456" }),
      });
      expect(okLogin.status).toBe(200);
      const benchPayload = (await okLogin.json()) as {
        user: { account_id: string; username: string; remaining_quota_ms: number };
        session: { access_token: string; home_region: "Global-Region"; hmac_signing_key: string };
      };
      expect(benchPayload.user.account_id).toBe("usr_test_bench");
      expect(benchPayload.user.username).toBe("Test Bench");
      expect(benchPayload.user.remaining_quota_ms).toBe(144_000_000);

      // Register CN-Region user (201) and reject duplicate email (409)
      const regCn = await fetch(`${base1}/v2/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "cn_user@example.com",
          username: "CN Tester",
          password: "secretPassword99",
          home_region: "CN-Region",
          subscription_tier: "PLUS",
        }),
      });
      expect(regCn.status).toBe(201);
      const cnUserPayload = (await regCn.json()) as {
        user: { account_id: string };
        session: { access_token: string; home_region: "CN-Region"; hmac_signing_key: string };
      };
      expect(fs.readFileSync(usersFilePath, "utf8")).not.toContain("secretPassword99");

      const dupReg = await fetch(`${base1}/v2/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "cn_user@example.com", username: "Dup" }),
      });
      expect(dupReg.status).toBe(409);

      // Batch seed + PATCH user quota & iOS prefs
      const seedRes = await fetch(`${base1}/v2/ops/users/batch-seed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          users: [
            {
              email: "erase_me@example.com",
              username: "Erase Target",
              home_region: "Global-Region",
              subscription_tier: "FREE",
            },
          ],
        }),
      });
      expect(seedRes.status).toBe(201);

      const patchRes = await fetch(`${base1}/v2/ops/users/${cnUserPayload.user.account_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          set_remaining_quota_ms: 25_000,
          ios_prefs: { default_cache_domain: "PRIVATE", tau_lineage: 0.91 },
        }),
      });
      expect(patchRes.status).toBe(200);

      // Dynamic dual-region gateway: cross-region token rejected with 403 REGION_TOKEN_MISMATCH
      const orchBody = makeOrchestrateBody("post_dual_region_1");
      const mismatchHeaders = await buildSignedHeadersFromSession({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText: orchBody,
        accessToken: cnUserPayload.session.access_token,
        hmacSigningKey: cnUserPayload.session.hmac_signing_key,
        nonceSuffix: "cross_reg_1",
      });
      const mismatchResp = await fetch(`${base1}/v2/streams/orchestrate`, {
        method: "POST",
        headers: mismatchHeaders,
        body: orchBody,
      });
      expect(mismatchResp.status).toBe(403);
      const mismatchErr = (await mismatchResp.json()) as { error_code: string };
      expect(mismatchErr.error_code).toBe("REGION_TOKEN_MISMATCH");

      // Both Global-Region and CN-Region valid SSE streams succeed on the same gateway
      const globalHeaders = await buildSignedHeadersFromSession({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText: orchBody,
        accessToken: benchPayload.session.access_token,
        hmacSigningKey: benchPayload.session.hmac_signing_key,
        nonceSuffix: "global_sse_1",
      });
      const sseResp = await fetch(`${base1}/v2/streams/orchestrate`, {
        method: "POST",
        headers: globalHeaders,
        body: orchBody,
      });
      expect(sseResp.status).toBe(200);
      expect(sseResp.headers.get("content-type") ?? "").toContain("text/event-stream");
      const sseText = await sseResp.text();
      expect(sseText).toContain(`http://127.0.0.1:${port1}/v2/streams/audio/public/`);

      // Verify /v2/ops/orchestrator/* reverse proxy
      const orchHealth = await fetch(`${base1}/v2/ops/orchestrator/healthz`);
      expect(orchHealth.status).toBe(200);
      const orchProxy = await fetch(`${base1}/v2/ops/orchestrator/vendors/llm?region=CN-Region`);
      expect(orchProxy.status).toBe(200);
      const proxiedJson = (await orchProxy.json()) as { proxied_path: string };
      expect(proxiedJson.proxied_path).toBe("/internal/v2/vendors/llm?region=CN-Region");

      // Restart server on the same dataDir and verify persisted user prefs & quota ledger
      await bff1.close();
      bff1 = createBffServer({
        host: "127.0.0.1",
        port: 0,
        dataDir: tempDir,
        orchestratorUrl: mockOrch.url,
      });
      const port2 = await bff1.listen();
      const usersAfterRestartRes = await fetch(`http://127.0.0.1:${port2}/v2/ops/users`);
      expect(usersAfterRestartRes.status).toBe(200);
      const usersAfterRestart = (await usersAfterRestartRes.json()) as {
        users: Array<{
          account_id: string;
          email: string;
          remaining_quota_ms: number;
          ios_prefs: { default_cache_domain: string; tau_lineage: number };
          session: { access_token: string; hmac_signing_key: string } | null;
        }>;
      };
      const restoredCn = usersAfterRestart.users.find((u) => u.email === "cn_user@example.com");
      expect(restoredCn?.remaining_quota_ms).toBe(25_000);
      expect(restoredCn?.ios_prefs.default_cache_domain).toBe("PRIVATE");
      expect(restoredCn?.ios_prefs.tau_lineage).toBe(0.91);

      // Erase erase_me@example.com via signed DELETE /v2/account/erasure
      const eraseTarget = usersAfterRestart.users.find((u) => u.email === "erase_me@example.com");
      expect(eraseTarget?.session).not.toBeNull();
      if (eraseTarget?.session) {
        const eraseHeaders = await buildSignedHeadersFromSession({
          method: "DELETE",
          path: "/v2/account/erasure",
          regionCode: "Global-Region",
          bodyText: "",
          accessToken: eraseTarget.session.access_token,
          hmacSigningKey: eraseTarget.session.hmac_signing_key,
          nonceSuffix: "erase_1",
        });
        const eraseResp = await fetch(`http://127.0.0.1:${port2}/v2/account/erasure`, {
          method: "DELETE",
          headers: eraseHeaders,
        });
        expect(eraseResp.status).toBe(200);
        const loginAfterErase = await fetch(`http://127.0.0.1:${port2}/v2/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "erase_me@example.com", password: "test123456" }),
        });
        expect(loginAfterErase.status).toBe(401);
      }
    } finally {
      await bff1.close();
      await mockOrch.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("boots standalone run-server.mjs with registerHooks on ephemeral port and responds to /healthz", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_run_srv_"));
    const child = spawn(
      process.execPath,
      ["--experimental-transform-types", "--no-warnings", RUN_SERVER_SCRIPT],
      {
        env: {
          ...process.env,
          PCR_BFF_HOST: "127.0.0.1",
          PCR_BFF_PORT: "0",
          PCR_BFF_DATA_DIR: tempDir,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      const boundPort = await new Promise<number>((resolve, reject) => {
        const timeoutTimer = setTimeout(() => reject(new Error("run-server boot timeout")), 8_000);
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString("utf8");
          const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
          if (match?.[1]) {
            clearTimeout(timeoutTimer);
            resolve(Number.parseInt(match[1], 10));
          }
        });
        child.once("exit", (code) => {
          clearTimeout(timeoutTimer);
          reject(new Error(`run-server exited early with code ${code}`));
        });
      });

      const healthRes = await fetch(`http://127.0.0.1:${boundPort}/healthz`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        status: string;
        dynamic_region_routing: boolean;
      };
      expect(healthJson.status).toBe("ok");
      expect(healthJson.dynamic_region_routing).toBe(true);
    } finally {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        child.once("exit", () => resolve());
      });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
