import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REGION_AUTH_SECRETS,
  DEFAULT_REGION_HMAC_SECRETS,
  LocalAnonymousOrchestratorAdapter,
  MockTtsProvider,
  createSignedOrchestrateHeaders,
  signTestAuthToken,
} from "../src/adapters/local";
import { DEFAULT_RUNTIME_PARAMS } from "../src/domain/runtime-params";
import { createBffRuntime } from "../src/index";

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDirSafe(dir: string): void {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function makeGlobalBearer(userId = "usr_feed_reader_01"): Promise<string> {
  const token = await signTestAuthToken({
    userId,
    homeRegion: "Global-Region",
    subscriptionTier: "FREE",
    expSec: Math.floor(Date.now() / 1000) + 3600,
    secret: DEFAULT_REGION_AUTH_SECRETS["Global-Region"],
  });
  return `Bearer ${token}`;
}

function createMockHnFetch(): typeof fetch {
  const storyJson = JSON.stringify({
    id: 999999,
    type: "story",
    by: "hn_builder",
    title: "Audio Latency Notes for Commuter Apps",
    text: "Measuring cold-start streaming audio latency on regional edge workers.",
    time: 1_760_000_000,
    kids: [999998],
  });
  const commentJson = JSON.stringify({
    id: 999998,
    type: "comment",
    by: "audio_peer",
    text: "Pre-warming shared public audio cuts first-chunk wait below three hundred milliseconds.",
    time: 1_760_003_600,
  });
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("999999")) {
      return new Response(storyJson, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("999998")) {
      return new Response(commentJson, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };
}

describe("Recommended Feed Persistence, Ops Lifecycle, Warmup & Emergency Takedown", () => {
  it("supports sample-first ordering, pagination, ETag 304 caching, and restart recovery", async () => {
    const dataDir = createTempDir("pcr-feed-persist-");
    try {
      const runtime1 = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        enableOpsRoutes: true,
      });
      const authHeader = await makeGlobalBearer();

      const page1Res = await runtime1.app.request("/v2/feed/recommended?limit=2", {
        headers: { Authorization: authHeader },
      });
      expect(page1Res.status).toBe(200);
      const etag = page1Res.headers.get("etag");
      expect(etag).toBeTruthy();
      const page1 = (await page1Res.json()) as {
        items: { post_id: string; is_sample: boolean }[];
        next_cursor: string | null;
        has_more: boolean;
      };
      expect(page1.items.length).toBe(2);
      expect(page1.items[0]?.is_sample).toBe(true);
      expect(page1.items[0]?.post_id).toBe("sample_bifl_espresso_01");
      expect(page1.has_more).toBe(true);
      expect(page1.next_cursor).toBe("2");

      const cached304 = await runtime1.app.request("/v2/feed/recommended?limit=2", {
        headers: {
          Authorization: authHeader,
          "If-None-Match": etag ?? "",
        },
      });
      expect(cached304.status).toBe(304);

      const page2Res = await runtime1.app.request("/v2/feed/recommended?limit=2&cursor=2", {
        headers: { Authorization: authHeader },
      });
      expect(page2Res.status).toBe(200);
      const page2 = (await page2Res.json()) as { items: { post_id: string }[]; has_more: boolean };
      expect(page2.items.length).toBe(1);
      expect(page2.has_more).toBe(false);

      const importRes = await runtime1.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "structured",
          post_id: "feed_persist_restart_01",
          title: "Persistent Storage Recovery Test Post",
          source_url: "https://example.org/threads/persist-restart",
          detected_source_lang: "en-US",
          sort_order: 5,
          units: [
            {
              unit_kind: "POST_BODY",
              author_id: "author_persist",
              clean_text:
                "Storage snapshots remain immutable and verifiable across server restarts.",
            },
          ],
        }),
      });
      expect(importRes.status).toBe(201);

      const publishRes = await runtime1.app.request("/v2/ops/feed/posts/feed_persist_restart_01", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "PUBLISHED" }),
      });
      expect(publishRes.status).toBe(200);

      // Restart BFF on the same dataDir and verify persistence + sample still pinned first
      const runtime2 = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        enableOpsRoutes: true,
      });
      const afterRestart = await runtime2.app.request("/v2/feed/recommended", {
        headers: { Authorization: authHeader },
      });
      expect(afterRestart.status).toBe(200);
      const afterJson = (await afterRestart.json()) as { items: { post_id: string }[] };
      expect(afterJson.items[0]?.post_id).toBe("sample_bifl_espresso_01");
      expect(afterJson.items[1]?.post_id).toBe("feed_persist_restart_01");
    } finally {
      removeDirSafe(dataDir);
    }
  });

  it("enforces draft isolation, URL import, redline/SSRF blocks, read-only text lock, and sample protection", async () => {
    const dataDir = createTempDir("pcr-feed-guards-");
    try {
      const runtime = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        enableOpsRoutes: true,
        fetchImpl: createMockHnFetch(),
      });
      const authHeader = await makeGlobalBearer();

      // 1. Block private host SSRF
      const ssrfRes = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "url",
          source_url: "http://127.0.0.1:8787/internal",
        }),
      });
      expect(ssrfRes.status).toBe(400);

      // 2. Block prohibited platform jargon
      const redlineRes = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "structured",
          title: "Bad \u70b9\u8d5e\u6570 Title",
          source_url: "https://example.org/posts/redline",
          units: [
            {
              unit_kind: "POST_BODY",
              author_id: "author_bad",
              clean_text: "Normal body text.",
            },
          ],
        }),
      });
      expect(redlineRes.status).toBe(400);
      const redlineErr = (await redlineRes.json()) as { error_code: string };
      expect(redlineErr.error_code).toBe("FEED_REDLINE_TERM_BLOCKED");

      // 3. URL import creates DRAFT invisible to client
      const urlImportRes = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "url",
          source_url: "https://news.ycombinator.com/item?id=999999",
          sort_order: 15,
        }),
      });
      expect(urlImportRes.status).toBe(201);
      const imported = (await urlImportRes.json()) as {
        item: { post_id: string; status: string; canonical: { units: { text_sha256: string }[] } };
      };
      expect(imported.item.status).toBe("DRAFT");
      expect(imported.item.canonical.units.length).toBeGreaterThanOrEqual(2);
      expect(imported.item.canonical.units[0]?.text_sha256).toMatch(/^[0-9a-f]{64}$/);

      // Draft must NOT be exposed on client canonical route
      const draftClientRes = await runtime.app.request(
        `/v2/feed/posts/${imported.item.post_id}/canonical`,
        { headers: { Authorization: authHeader } },
      );
      expect(draftClientRes.status).toBe(404);

      // 4. Attempting to mutate original units/clean_text via PATCH must be rejected (strict read-only lock)
      const tamperRes = await runtime.app.request(`/v2/ops/feed/posts/${imported.item.post_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Updated Title",
          units: [{ unit_kind: "POST_BODY", author_id: "hacker", clean_text: "Tampered text" }],
        }),
      });
      expect(tamperRes.status).toBe(400);

      // 5. Built-in sample post cannot be taken down or unpublished
      const sampleUnpubRes = await runtime.app.request(
        "/v2/ops/feed/posts/sample_bifl_espresso_01",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "ARCHIVED" }),
        },
      );
      expect(sampleUnpubRes.status).toBe(409);

      const sampleTakedownRes = await runtime.app.request(
        "/v2/ops/feed/posts/sample_bifl_espresso_01/takedown",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "Should be blocked" }),
        },
      );
      expect(sampleTakedownRes.status).toBe(409);
    } finally {
      removeDirSafe(dataDir);
    }
  });

  it("warms PUBLIC audio cache, deducts normal user quota on playback, purges cache on takedown, and falls back to sample when empty", async () => {
    const dataDir = createTempDir("pcr-feed-warmup-");
    try {
      const runtime = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        enableOpsRoutes: true,
        orchestrator: new LocalAnonymousOrchestratorAdapter({
          runtimeParams: DEFAULT_RUNTIME_PARAMS,
        }),
        primaryTtsProvider: new MockTtsProvider({ name: "feed-test-primary", latencyMs: 5 }),
        secondaryTtsProvider: new MockTtsProvider({ name: "feed-test-secondary", latencyMs: 5 }),
      });
      const userId = "usr_feed_quota_01";
      const authHeader = await makeGlobalBearer(userId);

      const importRes = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "structured",
          post_id: "feed_public_quota_01",
          title: "Public Feed Post With Quota Deduction",
          source_url: "https://news.ycombinator.com/item?id=888001",
          detected_source_lang: "en-US",
          sort_order: 8,
          units: [
            {
              unit_id: "u_q_op",
              unit_kind: "POST_BODY",
              author_id: "author_q_op",
              clean_text:
                "Shared public audio slices save compute while regular playback still bills user quota.",
            },
            {
              unit_id: "u_q_c1",
              unit_kind: "COMMENT",
              author_id: "author_q_c1",
              parent_id: "u_q_op",
              clean_text: "Emergency takedown must invalidate cached public slices immediately.",
            },
          ],
        }),
      });
      expect(importRes.status).toBe(201);

      // Warmup PUBLIC cache before publishing
      const warmupRes = await runtime.app.request(
        "/v2/ops/feed/posts/feed_public_quota_01/warmup",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target_lang: "en-US" }),
        },
      );
      expect(warmupRes.status).toBe(200);
      const warmupJson = (await warmupRes.json()) as {
        audio_warmup: {
          status: string;
          slice_count: number;
          cache_keys: string[];
          preview_slices: { preview_url: string; cache_key: string }[];
        };
      };
      expect(warmupJson.audio_warmup.status).toBe("WARMED");
      expect(warmupJson.audio_warmup.slice_count).toBe(2);
      const firstPreviewUrl = warmupJson.audio_warmup.preview_slices[0]?.preview_url ?? "";
      expect(firstPreviewUrl).toContain("/v2/streams/audio/public/");

      // Verify warmed audio slice is immediately playable from PUBLIC cache
      const audioRes = await runtime.app.request(firstPreviewUrl);
      expect(audioRes.status).toBe(200);
      expect(audioRes.headers.get("x-cache-domain")).toBe("PUBLIC");

      // Publish post
      const publishRes = await runtime.app.request("/v2/ops/feed/posts/feed_public_quota_01", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "PUBLISHED" }),
      });
      expect(publishRes.status).toBe(200);

      // Fetch published canonical snapshot and play via /v2/streams/orchestrate -> verify normal quota deduction
      const canonicalRes = await runtime.app.request(
        "/v2/feed/posts/feed_public_quota_01/canonical",
        {
          headers: { Authorization: authHeader },
        },
      );
      expect(canonicalRes.status).toBe(200);
      const canonical = (await canonicalRes.json()) as {
        post_id: string;
        source_url: string;
        source_domain: string;
        detected_source_lang: string;
        units: unknown[];
      };

      const quotaBefore = await runtime.ports.quotaLedger.getRemainingQuotaMs(userId, "FREE");
      const orchestratePayload = JSON.stringify({
        client_cache_domain: "PUBLIC",
        source_domain: canonical.source_domain,
        post_id: canonical.post_id,
        language_prefs: {
          target_lang: "en-US",
          passthrough_langs: ["en-US"],
          per_post_override: "AUTO",
        },
        director_prefs: {
          mode: "SOLO_RADIO",
          density_tier: "STANDARD",
          op_must_read: true,
          pitfall_boost: false,
          filter_low_info: true,
        },
        video_chapter: {
          has_video: false,
          video_chapter_mode: "NONE",
          detected_audio_lang: null,
        },
        units: canonical.units,
      });
      const signedHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText: orchestratePayload,
        userId,
        homeRegion: "Global-Region",
        subscriptionTier: "FREE",
        authSecret: DEFAULT_REGION_AUTH_SECRETS["Global-Region"],
        hmacSecret: DEFAULT_REGION_HMAC_SECRETS["Global-Region"],
      });
      const streamRes = await runtime.app.request("/v2/streams/orchestrate", {
        method: "POST",
        headers: signedHeaders,
        body: orchestratePayload,
      });
      expect(streamRes.status).toBe(200);
      const sseText = await streamRes.text();
      expect(sseText).toContain("event: utterance_ready");
      expect(sseText).toContain("event: metering_checkpoint");
      expect(sseText).toContain(firstPreviewUrl);
      await runtime.flushBackgroundTasks();

      const quotaAfter = await runtime.ports.quotaLedger.getRemainingQuotaMs(userId, "FREE");
      expect(quotaAfter).toBeLessThan(quotaBefore);

      // Emergency takedown removes post from feed AND purges its PUBLIC audio slices
      const takedownRes = await runtime.app.request(
        "/v2/ops/feed/posts/feed_public_quota_01/takedown",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "Copyright takedown notice" }),
        },
      );
      expect(takedownRes.status).toBe(200);
      const takedownJson = (await takedownRes.json()) as {
        item: { status: string };
        removed_cache_entries: number;
      };
      expect(takedownJson.item.status).toBe("ARCHIVED");
      expect(takedownJson.removed_cache_entries).toBeGreaterThanOrEqual(2);

      // Post & its cached PUBLIC audio must immediately return 404
      const canonicalAfter = await runtime.app.request(
        "/v2/feed/posts/feed_public_quota_01/canonical",
        { headers: { Authorization: authHeader } },
      );
      expect(canonicalAfter.status).toBe(404);
      const audioAfter = await runtime.app.request(firstPreviewUrl);
      expect(audioAfter.status).toBe(404);

      // Region with zero published posts falls back safely to built-in sample
      const cnFallbackRes = await runtime.app.request("/v2/feed/recommended?region=CN-Region", {
        headers: { Authorization: authHeader },
      });
      expect(cnFallbackRes.status).toBe(200);
      const cnFallback = (await cnFallbackRes.json()) as {
        items: { post_id: string; is_sample: boolean }[];
        fallback_used: boolean;
      };
      expect(cnFallback.fallback_used).toBe(true);
      expect(cnFallback.items[0]?.post_id).toBe("sample_bifl_espresso_01");
      expect(cnFallback.items[0]?.is_sample).toBe(true);
    } finally {
      removeDirSafe(dataDir);
    }
  });
});
