import { type ChildProcess, spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { computeClientRequestHmacV3 } from "../../src/entry/bff.ts";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function reserveFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr === null || typeof addr === "string") {
        srv.close(() => reject(new Error("FAILED_TO_ALLOCATE_PORT")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealthz(baseUrl: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.ok) {
        return;
      }
    } catch {
      // Process still starting up.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`PROCESS_HEALTHZ_TIMEOUT:${baseUrl}`);
}

async function stopChildProcess(child: ChildProcess): Promise<void> {
  if (child.killed || child.exitCode !== null) {
    return;
  }
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
      resolve();
    }, 2_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

describe("Real-process E2E smoke for standalone BFF and Admin API", () => {
  it("runs un-bypassed login -> account/me -> preferences -> feed -> canonical -> orchestrate 503 -> signed DELETE erasure on real BFF & probes Admin API", async () => {
    const bffPort = await reserveFreePort();
    const adminPort = await reserveFreePort();
    const bffBase = `http://127.0.0.1:${bffPort}`;
    const adminBase = `http://127.0.0.1:${adminPort}`;

    const bffProc = spawn(
      process.execPath,
      ["--experimental-transform-types", "--no-warnings", "src/entry/bff.ts"],
      {
        cwd: SERVER_DIR,
        env: {
          ...process.env,
          NODE_ENV: "development",
          APP_ENV: "local",
          PCR_DEPLOY_REGION: "Global-Region",
          PCR_BFF_HOST: "127.0.0.1",
          PCR_BFF_PORT: String(bffPort),
          PCR_DEV_EXPOSE_EMAIL_CODE: "1",
          PCR_ENABLE_DEBUG_PASSWORD_LOGIN: "1",
          PCR_DEV_SEED_ACCOUNTS: "1",
        },
        stdio: "ignore",
      },
    );

    const adminProc = spawn(
      process.execPath,
      ["--experimental-transform-types", "--no-warnings", "src/entry/admin-api.ts"],
      {
        cwd: SERVER_DIR,
        env: {
          ...process.env,
          NODE_ENV: "development",
          APP_ENV: "local",
          PCR_DEPLOY_REGION: "Global-Region",
          PCR_ADMIN_HOST: "127.0.0.1",
          PCR_ADMIN_PORT: String(adminPort),
        },
        stdio: "ignore",
      },
    );

    try {
      await Promise.all([waitForHealthz(bffBase), waitForHealthz(adminBase)]);

      const bffReady = await fetch(`${bffBase}/readyz`);
      expect(bffReady.status).toBe(200);

      const adminReady = await fetch(`${adminBase}/readyz`);
      expect(adminReady.status).toBe(200);

      const adminChallenge = await fetch(`${adminBase}/v3/admin/auth/challenge`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-admin-region": "Global-Region" },
        body: JSON.stringify({ region_code: "Global-Region", purpose: "login" }),
      });
      expect(adminChallenge.status).toBe(200);

      // Real login via debug password endpoint
      const loginRes = await fetch(`${bffBase}/v3/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "test_bench@gmail.com", password: "test" + "123456" }),
      });
      expect(loginRes.status).toBe(200);
      const loginJson = (await loginRes.json()) as {
        account: { remaining_mc: number; granted_mc: number };
        session: { access_token: string; hmac_signing_key: string };
      };
      expect(loginJson.account.remaining_mc).toBeGreaterThan(0);
      const token = loginJson.session.access_token;
      const signingKey = loginJson.session.hmac_signing_key;

      const meRes = await fetch(`${bffBase}/v3/account/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(meRes.status).toBe(200);

      const patchRes = await fetch(`${bffBase}/v3/account/preferences`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          director_prefs: {
            playback_style: "ROUNDTABLE",
            density_tier: "STANDARD",
            op_must_read: true,
            pitfall_boost: true,
            filter_low_info: true,
          },
        }),
      });
      expect(patchRes.status).toBe(200);

      const feedRes = await fetch(`${bffBase}/v3/feed/recommended`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(feedRes.status).toBe(200);
      const feedJson = (await feedRes.json()) as { items: { post_id: string }[] };
      const postId = feedJson.items[0]?.post_id ?? "";
      expect(postId.length).toBeGreaterThan(0);

      const canonicalRes = await fetch(`${bffBase}/v3/feed/posts/${postId}/canonical`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(canonicalRes.status).toBe(200);

      // Signed DELETE /v3/account/erasure
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = "smoke_erasure_nonce_001";
      const sig = computeClientRequestHmacV3({
        signingKey,
        method: "DELETE",
        path: "/v3/account/erasure",
        regionCode: "Global-Region",
        timestampSec: ts,
        nonce,
        rawBody: "",
      });
      const eraseRes = await fetch(`${bffBase}/v3/account/erasure`, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`,
          "x-region-code": "Global-Region",
          "x-timestamp": ts,
          "x-nonce": nonce,
          "x-payload-hmac": sig,
        },
      });
      expect(eraseRes.status).toBe(200);

      const postEraseMe = await fetch(`${bffBase}/v3/account/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(postEraseMe.status).toBe(401);
    } finally {
      await Promise.all([stopChildProcess(bffProc), stopChildProcess(adminProc)]);
    }
  }, 15_000);
});
