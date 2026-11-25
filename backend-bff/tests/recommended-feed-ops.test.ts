import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HttpStandardLlmGateway,
  generateFeedCardSummaryViaLlm,
} from "../src/adapters/cloud/standard-llm-client";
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

function createMockXAndLlmFetch(): typeof fetch {
  const matchers: readonly {
    readonly match: (url: string) => boolean;
    readonly build: () => Response;
  }[] = [
    {
      match: (u) => u.includes("cdn.syndication.twimg.com/tweet-result?id=1900000000000000001"),
      build: () =>
        new Response(
          JSON.stringify({
            id_str: "1900000000000000001",
            text: "Shipping a unified LLM router API lets every backend feature switch models without touching callers.",
            created_at: "2026-11-23T10:00:00.000Z",
            user: { name: "Systems Eng", screen_name: "syseng" },
            quoted_tweet: {
              id_str: "1900000000000000000",
              text: "Always keep failover chains explicit and region-scoped.",
              created_at: "2026-11-23T09:00:00.000Z",
              user: { name: "Infra Lead", screen_name: "infralead" },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    },
    {
      match: (u) => u.includes("cdn.syndication.twimg.com/tweet-result?id=1900000000000000002"),
      build: () => new Response("Forbidden", { status: 403 }),
    },
    {
      match: (u) => u.includes("publish.twitter.com/oembed") && u.includes("1900000000000000002"),
      build: () =>
        new Response(
          JSON.stringify({
            author_name: "OEmbed Dev",
            author_url: "https://twitter.com/oembed_dev",
            html: '<blockquote class="twitter-tweet"><p>Fallback oEmbed extraction works cleanly when syndication is rate limited.</p>&mdash; OEmbed Dev</blockquote>',
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    },
    {
      match: (u) => u.includes("1900000000000000003"),
      build: () =>
        new Response(
          JSON.stringify({
            text: "Advertisers are using (and loving) the new X Ads Manager",
            user: { name: "Business", screen_name: "XBusiness" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    },
    {
      match: (u) => u.endsWith("/internal/v2/llm/completions"),
      build: () =>
        new Response(
          JSON.stringify({
            content:
              '```json\n{"title": "Unified LLM Router Design Notes", "excerpt": "Routing backend LLM calls through a standard API enables automatic regional failover."}\n```',
            provider_id: "gemini-global-primary",
            vendor_family: "gemini",
            model_id: "gemini-2.5-flash",
            protocol: "gemini_native",
            region_code: "Global-Region",
            role_slot: "selector",
            route_reason: "primary_role_match",
            fallback_used: false,
            latency_ms: 140,
            usage: {
              input_tokens: 120,
              cached_input_tokens: 0,
              output_tokens: 34,
              is_estimated: false,
            },
            attempts: [
              {
                vendor_id: "gemini-global-primary",
                vendor_family: "gemini",
                model_id: "gemini-2.5-flash",
                protocol: "gemini_native",
                ok: true,
                error_code: null,
                latency_ms: 140,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    },
  ];
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const matched = matchers.find((entry) => entry.match(url));
    return matched ? matched.build() : new Response("Not Found", { status: 404 });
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
          max_chars: number;
          char_count: number;
          truncated: boolean;
          cache_keys: string[];
          preview_slices: { preview_url: string; cache_key: string; unit_kind: string }[];
        };
      };
      expect(warmupJson.audio_warmup.status).toBe("WARMED");
      expect(warmupJson.audio_warmup.slice_count).toBe(1);
      expect(warmupJson.audio_warmup.max_chars).toBe(200);
      expect(warmupJson.audio_warmup.truncated).toBe(false);
      expect(warmupJson.audio_warmup.preview_slices[0]?.unit_kind).toBe("POST_BODY");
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
      expect(takedownJson.removed_cache_entries).toBeGreaterThanOrEqual(1);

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

  it("parses X tweets via Syndication/oEmbed, blocks X shell placeholders, routes card summaries via Standard LLM API, and supports draft delete", async () => {
    const dataDir = createTempDir("pcr-feed-x-llm-");
    try {
      const mockFetch = createMockXAndLlmFetch();
      const llmGateway = new HttpStandardLlmGateway("http://orchestrator.internal", mockFetch);
      const runtime = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        enableOpsRoutes: true,
        fetchImpl: mockFetch,
        llmGateway,
      });

      // 1. Syndication X tweet import + automatic routed LLM card summary
      const xImp1 = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "url",
          source_url: "https://x.com/syseng/status/1900000000000000001",
        }),
      });
      expect(xImp1.status).toBe(201);
      const x1 = (await xImp1.json()) as {
        item: {
          post_id: string;
          card: { title: string; excerpt: string };
          summary_meta: { source: string; provider_id: string; model_id: string };
          canonical: { units: { clean_text: string }[] };
        };
      };
      expect(x1.item.card.title).toBe("Unified LLM Router Design Notes");
      expect(x1.item.summary_meta.source).toBe("llm");
      expect(x1.item.summary_meta.provider_id).toBe("gemini-global-primary");
      expect(x1.item.canonical.units.length).toBe(2);
      expect(x1.item.canonical.units[0]?.clean_text).toContain("unified LLM router API");

      // 2. oEmbed fallback X tweet import + manual re-summarize endpoint
      const xImp2 = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "url",
          source_url: "https://x.com/oembed_dev/status/1900000000000000002",
          auto_summarize: false,
        }),
      });
      expect(xImp2.status).toBe(201);
      const x2 = (await xImp2.json()) as {
        item: {
          post_id: string;
          card: { title: string; excerpt: string };
          summary_meta: { source: string };
        };
      };
      expect(x2.item.summary_meta.source).toBe("manual");
      const originalX2Title = x2.item.card.title;
      expect(originalX2Title.trim().length).toBeGreaterThan(0);

      // Re-summarizing a post with an existing non-blank title must preserve the title and update only the excerpt
      const reSum = await runtime.app.request(`/v2/ops/feed/posts/${x2.item.post_id}/summarize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ summary_lang: "en-US" }),
      });
      expect(reSum.status).toBe(200);
      const reSumJson = (await reSum.json()) as {
        item: { card: { title: string; excerpt: string } };
        summary_meta: { source: string; model_id: string };
      };
      expect(reSumJson.summary_meta.source).toBe("llm");
      expect(reSumJson.summary_meta.model_id).toBe("gemini-2.5-flash");
      expect(reSumJson.item.card.title).toBe(originalX2Title);
      expect(reSumJson.item.card.excerpt).toBe(
        "Routing backend LLM calls through a standard API enables automatic regional failover.",
      );

      // Re-summarizing a post whose title is whitespace-only must populate both title and excerpt
      const blankTitleImport = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "structured",
          post_id: "feed_blank_title_sum_01",
          title: "   \t\u3000  ",
          auto_summarize: false,
          units: [
            {
              unit_kind: "POST_BODY",
              author_id: "author_blank_title",
              clean_text:
                "A public thread discussing unified LLM routing across regional gateways.",
            },
          ],
        }),
      });
      expect(blankTitleImport.status).toBe(201);
      const reSumBlank = await runtime.app.request(
        "/v2/ops/feed/posts/feed_blank_title_sum_01/summarize",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ summary_lang: "en-US" }),
        },
      );
      expect(reSumBlank.status).toBe(200);
      const reSumBlankJson = (await reSumBlank.json()) as {
        item: { card: { title: string; excerpt: string } };
      };
      expect(reSumBlankJson.item.card.title).toBe("Unified LLM Router Design Notes");
      expect(reSumBlankJson.item.card.excerpt).toBe(
        "Routing backend LLM calls through a standard API enables automatic regional failover.",
      );

      // 3. X ad/login shell placeholder must be blocked (422 X_TWEET_FETCH_BLOCKED)
      const xBlocked = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "url",
          source_url: "https://x.com/XBusiness/status/1900000000000000003",
        }),
      });
      expect(xBlocked.status).toBe(422);

      // 4. Delete draft post succeeds; deleting built-in sample is rejected (409)
      const delRes = await runtime.app.request(`/v2/ops/feed/posts/${x1.item.post_id}`, {
        method: "DELETE",
      });
      expect(delRes.status).toBe(200);
      const sampleDelRes = await runtime.app.request("/v2/ops/feed/posts/sample_bifl_espresso_01", {
        method: "DELETE",
      });
      expect(sampleDelRes.status).toBe(409);

      // 5. Direct StandardLlmGateway error & malformed JSON branches (high coverage)
      const unreachableGw = new HttpStandardLlmGateway("http://down.local", async () => {
        throw new Error("ECONNREFUSED");
      });
      const netErr = await unreachableGw.complete(
        {
          ephemeral_task_id: "tsk_err_1",
          region_code: "Global-Region",
          role_slot: "selector",
          messages: [{ role: "user", content: "hi" }],
        },
        "trc_net_err",
      );
      expect(netErr.ok).toBe(false);

      const badJsonGw = new HttpStandardLlmGateway(
        "http://bad.local",
        async () =>
          new Response(JSON.stringify({ content: "not json at all" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      );
      const invalidSum = await generateFeedCardSummaryViaLlm({
        llmGateway: badJsonGw,
        regionCode: "Global-Region",
        postId: "p_bad",
        sourceDomain: "example.org",
        fallbackTitle: "Fallback",
        detectedSourceLang: "en-US",
        units: [
          {
            unit_id: "u1",
            unit_kind: "POST_BODY",
            author_id: "op",
            is_anonymous: false,
            parent_id: null,
            dom_confidence: 1,
            lineage_degraded: false,
            media_only_type: "NONE",
            upvotes: 0,
            published_offset_hours: 0,
            clean_text: "Sample text",
            text_sha256: "a".repeat(64),
          },
        ],
        traceId: "trc_bad_sum",
      });
      expect(invalidSum.ok).toBe(false);

      const err503Gw = new HttpStandardLlmGateway(
        "http://err503.local",
        async () =>
          new Response(
            JSON.stringify({ error_code: "LLM_NO_AVAILABLE_PROVIDER", message: "none" }),
            { status: 503, headers: { "Content-Type": "application/json" } },
          ),
      );
      const err503 = await err503Gw.complete(
        {
          ephemeral_task_id: "tsk_err_2",
          region_code: "Global-Region",
          role_slot: "selector",
          preferred_vendor_id: "v1",
          temperature: 0.1,
          max_tokens: 100,
          messages: [{ role: "user", content: "hi" }],
        },
        "trc_503",
      );
      expect(err503.ok).toBe(false);
    } finally {
      removeDirSafe(dataDir);
    }
  });

  it("calls local language detection endpoint on import, sets POST_BODY as primary language, and stores per-unit comment languages", async () => {
    const dataDir = createTempDir("pcr-feed-lid-");
    let lidCalls = 0;
    const classifyMockUnit = (u: { unit_kind: string; text: string }): string => {
      if (u.unit_kind === "POST_BODY") return "en-US";
      if (u.text.includes("呢個")) return "yue-HK";
      if (u.text.includes("大規模")) return "ja-JP";
      return "zh-CN";
    };
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/internal/v2/language/detect")) {
        lidCalls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          units: { unit_id: string; unit_kind: string; text: string }[];
        };
        return new Response(
          JSON.stringify({
            primary_lang: "en-US",
            detector_engine: "lingua_local",
            unit_languages: body.units.map((u) => ({
              unit_id: u.unit_id,
              unit_kind: u.unit_kind,
              detected_lang: classifyMockUnit(u),
              confidence: 0.98,
              detector: "lingua_local",
            })),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    try {
      const runtime = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        enableOpsRoutes: true,
        orchestratorUrl: "http://127.0.0.1:8788",
        fetchImpl: mockFetch,
      });

      // Simulate browser extension structured push with English body + multilingual comments
      const impRes = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "structured",
          post_id: "feed_multilingual_ext_01",
          title: "Claude Code Launch Thread",
          auto_summarize: false,
          units: [
            {
              unit_kind: "POST_BODY",
              author_id: "maker_1",
              clean_text: "Claude Code helps developers understand complex codebases quickly.",
            },
            {
              unit_kind: "COMMENT",
              author_id: "user_zh",
              clean_text: "这个工具在大型代码库里非常好用，逻辑清晰。",
            },
            {
              unit_kind: "COMMENT",
              author_id: "user_yue",
              clean_text: "呢個功能真係好正，唔使自己逐行睇晒成個專案。",
            },
            {
              unit_kind: "COMMENT",
              author_id: "user_ja",
              clean_text: "大規模リポジトリでの作業がとても速くなりました。",
            },
          ],
        }),
      });
      expect(impRes.status).toBe(201);
      expect(lidCalls).toBe(1);

      const imported = (await impRes.json()) as {
        item: {
          card: { detected_source_lang: string };
          canonical: { units: { unit_id: string }[] };
          unit_languages: Record<string, string>;
        };
      };
      expect(imported.item.card.detected_source_lang).toBe("en-US");
      const [uBody, uZh, uYue, uJa] = imported.item.canonical.units;
      expect(uBody && imported.item.unit_languages[uBody.unit_id]).toBe("en-US");
      expect(uZh && imported.item.unit_languages[uZh.unit_id]).toBe("zh-CN");
      expect(uYue && imported.item.unit_languages[uYue.unit_id]).toBe("yue-HK");
      expect(uJa && imported.item.unit_languages[uJa.unit_id]).toBe("ja-JP");

      // Warmup must use ONLY POST_BODY capped at default 200 chars (short body -> full body; long body -> truncated; configurable max_chars)
      const shortWarmupRes = await runtime.app.request(
        "/v2/ops/feed/posts/feed_multilingual_ext_01/warmup",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      expect(shortWarmupRes.status).toBe(200);
      const shortWarmup = (await shortWarmupRes.json()) as {
        audio_warmup: {
          slice_count: number;
          max_chars: number;
          char_count: number;
          truncated: boolean;
        };
      };
      expect(shortWarmup.audio_warmup.slice_count).toBe(1);
      expect(shortWarmup.audio_warmup.max_chars).toBe(200);
      expect(shortWarmup.audio_warmup.truncated).toBe(false);
      expect(shortWarmup.audio_warmup.char_count).toBe(
        "Claude Code helps developers understand complex codebases quickly.".length,
      );

      // Import a post with a long 360-char body + comment and verify default 200-char truncation and custom 80-char override
      const longBody = "这是一段用于测试预热长度截断的长正文内容。".repeat(20);
      const longImpRes = await runtime.app.request("/v2/ops/feed/posts/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "structured",
          post_id: "feed_long_body_warmup_01",
          title: "长正文预热截断测试",
          auto_summarize: false,
          units: [
            { unit_kind: "POST_BODY", author_id: "op_long", clean_text: longBody },
            {
              unit_kind: "COMMENT",
              author_id: "c_long",
              clean_text: "这条评论绝对不应该被纳入预热语音合成。",
            },
          ],
        }),
      });
      expect(longImpRes.status).toBe(201);

      const defaultCapRes = await runtime.app.request(
        "/v2/ops/feed/posts/feed_long_body_warmup_01/warmup",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      expect(defaultCapRes.status).toBe(200);
      const defaultCap = (await defaultCapRes.json()) as {
        audio_warmup: {
          slice_count: number;
          max_chars: number;
          char_count: number;
          truncated: boolean;
        };
      };
      expect(defaultCap.audio_warmup.slice_count).toBe(1);
      expect(defaultCap.audio_warmup.max_chars).toBe(200);
      expect(defaultCap.audio_warmup.char_count).toBe(200);
      expect(defaultCap.audio_warmup.truncated).toBe(true);

      const customCapRes = await runtime.app.request(
        "/v2/ops/feed/posts/feed_long_body_warmup_01/warmup",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ max_chars: 80 }),
        },
      );
      expect(customCapRes.status).toBe(200);
      const customCap = (await customCapRes.json()) as {
        audio_warmup: {
          slice_count: number;
          max_chars: number;
          char_count: number;
          truncated: boolean;
        };
      };
      expect(customCap.audio_warmup.slice_count).toBe(1);
      expect(customCap.audio_warmup.max_chars).toBe(80);
      expect(customCap.audio_warmup.char_count).toBe(80);
      expect(customCap.audio_warmup.truncated).toBe(true);

      // List endpoint summary exposes the persisted default_warmup_max_chars
      const listAfterRes = await runtime.app.request("/v2/ops/feed/posts?region=Global-Region");
      expect(listAfterRes.status).toBe(200);
      const listAfter = (await listAfterRes.json()) as {
        summary: { default_warmup_max_chars: number };
      };
      expect(listAfter.summary.default_warmup_max_chars).toBe(80);
    } finally {
      removeDirSafe(dataDir);
    }
  });

  it("classifies plain-text HTML pages with og:image or header logos as NONE and only real body media as IMAGE/VIDEO", async () => {
    const dataDir = createTempDir("pcr-feed-media-kind-");
    const pages: Record<string, string> = {
      "https://blog.example.com/plain-text-essay": `
        <html>
          <head>
            <title>Plain Text Essay</title>
            <meta property="og:image" content="https://blog.example.com/social-card.png" />
          </head>
          <body>
            <header><img src="/logo.png" alt="Site Logo" width="240" height="80" /></header>
            <article>
              <img class="avatar" src="/author.jpg" width="48" height="48" />
              <img src="/badge.svg" alt="badge" />
              <p>This is a pure text engineering essay with no embedded content photos at all.</p>
              <p>Only decorative site chrome and social share metadata exist outside the body.</p>
            </article>
          </body>
        </html>
      `,
      "https://blog.example.com/photo-post": `
        <html>
          <head><title>Photo Post</title></head>
          <body>
            <article>
              <p>Here is a detailed hardware teardown with high resolution photographs.</p>
              <img src="https://cdn.example.com/teardown-pcb.jpg" width="800" height="600" alt="PCB photo" />
            </article>
          </body>
        </html>
      `,
      "https://blog.example.com/video-post": `
        <html>
          <head><title>Video Post</title></head>
          <body>
            <article>
              <p>Watch the full demonstration recording of the audio pipeline below.</p>
              <video src="https://cdn.example.com/demo.mp4"></video>
            </article>
          </body>
        </html>
      `,
    };
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      const html = pages[url];
      if (html) {
        return new Response(html, {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    try {
      const runtime = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        enableOpsRoutes: true,
        fetchImpl: mockFetch,
      });

      const expectedCases: readonly { readonly url: string; readonly mediaKind: string }[] = [
        { url: "https://blog.example.com/plain-text-essay", mediaKind: "NONE" },
        { url: "https://blog.example.com/photo-post", mediaKind: "IMAGE" },
        { url: "https://blog.example.com/video-post", mediaKind: "VIDEO" },
      ];
      for (const tc of expectedCases) {
        const res = await runtime.app.request("/v2/ops/feed/posts/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "url",
            region: "Global-Region",
            source_url: tc.url,
            auto_summarize: false,
          }),
        });
        expect(res.status).toBe(201);
        const body = (await res.json()) as { item: { card: { media_kind: string } } };
        expect(body.item.card.media_kind).toBe(tc.mediaKind);
      }
    } finally {
      removeDirSafe(dataDir);
    }
  });
});
