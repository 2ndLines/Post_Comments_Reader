import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type StreamEvent, StreamEventSchema } from "@pcr/contracts";
import { describe, expect, it } from "vitest";
import { computeClientRequestHmacV3 } from "../../src/entry/bff.ts";

function parseSmokeSse(rawSse: string): StreamEvent[] {
  const events: StreamEvent[] = [];
  for (const frame of rawSse.split("\n\n")) {
    const trimmed = frame.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const dataLine = trimmed.split("\n").find((line) => line.startsWith("data: "));
    if (dataLine === undefined) {
      continue;
    }
    const parsedJson = JSON.parse(dataLine.slice("data: ".length)) as unknown;
    events.push(StreamEventSchema.parse(parsedJson));
  }
  return events;
}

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
          PCR_LOCAL_TTS_MODE: "tone",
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
      const meJson = (await meRes.json()) as {
        account: { remaining_quota_pct: number; quota_reset_at_epoch_ms: number };
        quota_reference_rates: unknown[];
      };
      expect(meJson.account.remaining_quota_pct).toBeGreaterThanOrEqual(0);
      expect(meJson.account.remaining_quota_pct).toBeLessThanOrEqual(100);
      expect(meJson.account.quota_reset_at_epoch_ms).toBeGreaterThan(Date.now());
      expect(meJson.quota_reference_rates.length).toBeGreaterThan(0);

      // Storefront region mismatch guard: CN storefront rejected on Global-Region
      const mismatchRes = await fetch(`${bffBase}/v3/auth/email-code/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "mismatch@example.com",
          home_region: "Global-Region",
          storefront_country_code: "CN",
        }),
      });
      expect(mismatchRes.status).toBe(403);
      const mismatchJson = (await mismatchRes.json()) as { error_code: string };
      expect(mismatchJson.error_code).toBe("REGION_MISMATCH");

      // Client signed config bundle
      const cfgRes = await fetch(`${bffBase}/v3/client/config-bundle?client_version=2.6.0`);
      expect(cfgRes.status).toBe(200);
      const cfgJson = (await cfgRes.json()) as {
        upgrade_policy: string;
        signed_bundle_jws: string;
      };
      expect(cfgJson.upgrade_policy).toBe("NONE");
      expect(cfgJson.signed_bundle_jws.split(".").length).toBe(3);

      // Signed POST /v3/account/feedback
      const feedbackBody = JSON.stringify({
        content: "Smoke feedback submission",
        app_version: "2.6.0",
        os_version: "iOS 18.2",
        recent_task_ids: ["tsk_smoke_1"],
      });
      const feedbackTs = String(Math.floor(Date.now() / 1000));
      const feedbackNonce = "smoke_feedback_nonce_001";
      const feedbackSig = computeClientRequestHmacV3({
        signingKey,
        method: "POST",
        path: "/v3/account/feedback",
        regionCode: "Global-Region",
        timestampSec: feedbackTs,
        nonce: feedbackNonce,
        rawBody: feedbackBody,
      });
      const feedbackRes = await fetch(`${bffBase}/v3/account/feedback`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-region-code": "Global-Region",
          "x-timestamp": feedbackTs,
          "x-nonce": feedbackNonce,
          "x-payload-hmac": feedbackSig,
        },
        body: feedbackBody,
      });
      expect(feedbackRes.status).toBe(200);

      // Diagnostics batch: valid allowlisted event accepted; extra url rejected
      const diagOkRes = await fetch(`${bffBase}/v3/diagnostics/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          events: [
            {
              event_id: "evt_smoke_1",
              kind: "INTEGRITY_RESULT",
              occurred_at_epoch_ms: Date.now(),
              result_code: "OK",
              ephemeral_task_id: "tsk_smoke_1",
              unit_seq: 1,
            },
          ],
        }),
      });
      expect(diagOkRes.status).toBe(200);
      const diagBadRes = await fetch(`${bffBase}/v3/diagnostics/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          events: [
            {
              event_id: "evt_smoke_bad",
              kind: "CAPTURE_RESULT",
              occurred_at_epoch_ms: Date.now(),
              result_code: "OK",
              url: "https://example.com/leaked",
            },
          ],
        }),
      });
      expect(diagBadRes.status).toBe(400);

      // Signed POST /v3/account/data-exports -> latest -> download
      const exportTs = String(Math.floor(Date.now() / 1000));
      const exportNonce = "smoke_export_nonce_001";
      const exportSig = computeClientRequestHmacV3({
        signingKey,
        method: "POST",
        path: "/v3/account/data-exports",
        regionCode: "Global-Region",
        timestampSec: exportTs,
        nonce: exportNonce,
        rawBody: "",
      });
      const exportRes = await fetch(`${bffBase}/v3/account/data-exports`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "x-region-code": "Global-Region",
          "x-timestamp": exportTs,
          "x-nonce": exportNonce,
          "x-payload-hmac": exportSig,
        },
      });
      expect(exportRes.status).toBe(200);
      const exportJson = (await exportRes.json()) as { export_id: string; status: string };
      expect(exportJson.status).toBe("READY");
      const downloadRes = await fetch(
        `${bffBase}/v3/account/data-exports/${exportJson.export_id}/download`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(downloadRes.status).toBe(200);
      const downloadText = await downloadRes.text();
      expect(downloadText).not.toContain("clean_text");

      const latestExportRes = await fetch(`${bffBase}/v3/account/data-exports/latest`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(latestExportRes.status).toBe(200);
      const latestExportJson = (await latestExportRes.json()) as { export_id: string };
      expect(latestExportJson.export_id).toBe(exportJson.export_id);

      const missingAccountPostRes = await fetch(
        `${bffBase}/v3/account/posts/post_missing_smoke/canonical`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(missingAccountPostRes.status).toBe(404);

      // Must-fail: every remaining signed route rejects a tampered HMAC v3 signature with 401
      // (a dev server with no signing key would skip verification, so this proves it is on).
      const signedHeaders = (method: string, routePath: string, body: string, nonce: string) => {
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = computeClientRequestHmacV3({
          signingKey,
          method,
          path: routePath,
          regionCode: "Global-Region",
          timestampSec: ts,
          nonce,
          rawBody: body,
        });
        return {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-region-code": "Global-Region",
          "x-timestamp": ts,
          "x-nonce": nonce,
          "x-payload-hmac": sig,
        };
      };
      const subscriptionBody = JSON.stringify({
        signed_transaction_jws: "header.payload.signature",
        product_id: "com.pcr.sub.plus.monthly",
        transaction_id: "2000000999999999",
        environment: "Sandbox",
      });
      const complaintBody = JSON.stringify({
        category: "OTHER",
        content: "Smoke complaint submission",
        contact: null,
      });
      const signedCases: ReadonlyArray<readonly [string, string]> = [
        ["/v3/account/subscription/sync", subscriptionBody],
        ["/v3/compliance/complaints", complaintBody],
      ];
      for (const [routePath, body] of signedCases) {
        const headers = signedHeaders(
          "POST",
          routePath,
          body,
          `smoke_tamper_${routePath.length}_nonce`,
        );
        const tamperedRes = await fetch(`${bffBase}${routePath}`, {
          method: "POST",
          headers: { ...headers, "x-payload-hmac": "0".repeat(64) },
          body,
        });
        expect(tamperedRes.status).toBe(401);
      }

      // Correctly signed subscription sync with an unverifiable JWS is refused.
      const subscriptionRes = await fetch(`${bffBase}/v3/account/subscription/sync`, {
        method: "POST",
        headers: signedHeaders(
          "POST",
          "/v3/account/subscription/sync",
          subscriptionBody,
          "smoke_subscription_nonce_01",
        ),
        body: subscriptionBody,
      });
      // Passed HMAC (not 401) and reached the sync service, which rejects the forged JWS.
      expect(subscriptionRes.status).toBe(400);
      expect(((await subscriptionRes.json()) as { error_code: string }).error_code).toBe(
        "INVALID_PAYLOAD",
      );

      // Compliance complaints are a CN-Region surface: Global-Region refuses both directions.
      const complaintRes = await fetch(`${bffBase}/v3/compliance/complaints`, {
        method: "POST",
        headers: signedHeaders(
          "POST",
          "/v3/compliance/complaints",
          complaintBody,
          "smoke_complaint_nonce_001",
        ),
        body: complaintBody,
      });
      expect(complaintRes.status).toBe(403);
      expect(((await complaintRes.json()) as { error_code: string }).error_code).toBe(
        "COMPLAINT_NOT_SUPPORTED_IN_REGION",
      );
      const complaintsListRes = await fetch(`${bffBase}/v3/compliance/complaints`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(complaintsListRes.status).toBe(403);

      // POST /v3/auth/refresh rotates token and revokes previous token
      const refreshRes = await fetch(`${bffBase}/v3/auth/refresh`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(refreshRes.status).toBe(200);
      const refreshedJson = (await refreshRes.json()) as {
        session: { access_token: string; hmac_signing_key: string };
      };
      const oldMeRes = await fetch(`${bffBase}/v3/account/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(oldMeRes.status).toBe(401);
      const activeToken = refreshedJson.session.access_token;
      const activeSigningKey = refreshedJson.session.hmac_signing_key;

      const patchRes = await fetch(`${bffBase}/v3/account/preferences`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${activeToken}`,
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
        headers: { authorization: `Bearer ${activeToken}` },
      });
      expect(feedRes.status).toBe(200);
      const feedJson = (await feedRes.json()) as { items: { post_id: string }[] };
      const postId = feedJson.items[0]?.post_id ?? "";
      expect(postId.length).toBeGreaterThan(0);

      const canonicalRes = await fetch(`${bffBase}/v3/feed/posts/${postId}/canonical`, {
        headers: { authorization: `Bearer ${activeToken}` },
      });
      expect(canonicalRes.status).toBe(200);
      const canonicalJson = (await canonicalRes.json()) as {
        post_id: string;
        source_domain: string;
        client_cache_domain: "PUBLIC" | "PRIVATE";
        video_chapter: {
          has_video: boolean;
          video_chapter_mode: "NONE" | "SKIP_TO_COMMENTS" | "SUMMARY_THEN_COMMENTS";
          detected_audio_lang: string | null;
        };
        units: unknown[];
      };

      // Signed POST /v3/streams/orchestrate -> 200 SSE lifecycle + WAV download
      const orchBody = JSON.stringify({
        post_id: canonicalJson.post_id,
        source_domain: canonicalJson.source_domain,
        client_cache_domain: canonicalJson.client_cache_domain,
        language_prefs: {
          target_lang: "en-US",
          passthrough_langs: [],
          per_post_override: "AUTO",
        },
        director_prefs: {
          playback_style: "SOLO_RADIO",
          density_tier: "STANDARD",
          op_must_read: true,
          pitfall_boost: true,
          filter_low_info: true,
        },
        video_chapter: canonicalJson.video_chapter,
        controller_epoch: 1,
        demand_revision: 1,
        units: canonicalJson.units,
      });
      const orchTs = String(Math.floor(Date.now() / 1000));
      const orchNonce = "smoke_orch_nonce_001";
      const orchSig = computeClientRequestHmacV3({
        signingKey: activeSigningKey,
        method: "POST",
        path: "/v3/streams/orchestrate",
        regionCode: "Global-Region",
        timestampSec: orchTs,
        nonce: orchNonce,
        rawBody: orchBody,
      });
      const orchRes = await fetch(`${bffBase}/v3/streams/orchestrate`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${activeToken}`,
          "content-type": "application/json",
          "x-region-code": "Global-Region",
          "x-timestamp": orchTs,
          "x-nonce": orchNonce,
          "x-payload-hmac": orchSig,
        },
        body: orchBody,
      });
      expect(orchRes.status).toBe(200);
      expect(orchRes.headers.get("content-type")).toContain("text/event-stream");
      const sseEvents = parseSmokeSse(await orchRes.text());
      const eventNames = sseEvents.map((ev) => ev.event);
      expect(eventNames).toContain("session_opened");
      expect(eventNames).toContain("session_meta");
      expect(eventNames).toContain("chapter_open");
      expect(eventNames).toContain("utterance_ready");
      expect(eventNames).toContain("metering_checkpoint");
      expect(eventNames.at(-1)).toBe("stream_complete");

      const firstUtterance = sseEvents.find((ev) => ev.event === "utterance_ready");
      if (firstUtterance?.event !== "utterance_ready") {
        throw new Error("Expected utterance_ready event in smoke test");
      }
      const audioRes = await fetch(firstUtterance.audio_descriptor.stream_url, {
        headers: { authorization: `Bearer ${activeToken}` },
      });
      expect(audioRes.status).toBe(200);
      expect(audioRes.headers.get("content-type")).toBe("audio/wav");
      const wavBytes = new Uint8Array(await audioRes.arrayBuffer());
      expect(Buffer.from(wavBytes.subarray(0, 4)).toString("ascii")).toBe("RIFF");
      expect(Buffer.from(wavBytes.subarray(8, 12)).toString("ascii")).toBe("WAVE");
      const wavHash = crypto.createHash("sha256").update(wavBytes).digest("hex");
      expect(wavHash).toBe(firstUtterance.audio_descriptor.audio_sha256);

      // Signed DELETE /v3/account/erasure
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = "smoke_erasure_nonce_001";
      const sig = computeClientRequestHmacV3({
        signingKey: activeSigningKey,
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
          authorization: `Bearer ${activeToken}`,
          "x-region-code": "Global-Region",
          "x-timestamp": ts,
          "x-nonce": nonce,
          "x-payload-hmac": sig,
        },
      });
      expect(eraseRes.status).toBe(200);

      const postEraseMe = await fetch(`${bffBase}/v3/account/me`, {
        headers: { authorization: `Bearer ${activeToken}` },
      });
      expect(postEraseMe.status).toBe(401);
    } finally {
      await Promise.all([stopChildProcess(bffProc), stopChildProcess(adminProc)]);
    }
  }, 15_000);
});
