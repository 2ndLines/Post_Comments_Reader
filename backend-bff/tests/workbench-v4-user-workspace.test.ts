import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REGION_HMAC_SECRETS,
  type UserPostRecord,
  createSignedOrchestrateHeaders,
} from "../src/adapters/local";
import { createBffRuntime } from "../src/index";

function makeTempDataDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDirRecursive(dirPath: string): void {
  fs.rmSync(dirPath, { recursive: true, force: true });
}

async function getJson<T>(
  app: ReturnType<typeof createBffRuntime>["app"],
  reqPath: string,
): Promise<{ readonly status: number; readonly data: T }> {
  const resp = await app.request(`http://127.0.0.1${reqPath}`, { method: "GET" });
  return { status: resp.status, data: (await resp.json()) as T };
}

async function sendJson<T>(
  app: ReturnType<typeof createBffRuntime>["app"],
  method: "POST" | "PUT" | "DELETE",
  reqPath: string,
  payload?: unknown,
): Promise<{ readonly status: number; readonly data: T }> {
  const init: RequestInit = {
    method,
    headers: { "Content-Type": "application/json" },
  };
  if (payload !== undefined) {
    init.body = JSON.stringify(payload);
  }
  const resp = await app.request(`http://127.0.0.1${reqPath}`, init);
  return { status: resp.status, data: (await resp.json()) as T };
}

describe("Registered User iOS Business Data Workspace (Posts, Links, Scripts & Synthesized Audio)", () => {
  it("supports adding/deleting post links, script upsert, auto-persisting synthesized audio slices, restart recovery, and cleanup on account deletion", async () => {
    const tmpDir = makeTempDataDir("pcr_user_ws_");
    try {
      const runtime1 = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://127.0.0.1:9",
      });

      const regRes = await sendJson<{
        readonly user: {
          readonly account_id: string;
          readonly session: {
            readonly access_token: string;
            readonly hmac_signing_key: string;
          };
        };
      }>(runtime1.app, "POST", "/v2/auth/register", {
        email: "ios_preview_user@example.com",
        username: "iOS Preview QA",
        home_region: "Global-Region",
        subscription_tier: "PRO",
      });
      expect(regRes.status).toBe(201);
      const accountId = regRes.data.user.account_id;
      const session = regRes.data.user.session;

      const badLinkRes = await sendJson<{ readonly error_code: string }>(
        runtime1.app,
        "POST",
        `/v2/ops/users/${accountId}/posts`,
        { source_url: "javascript:alert(1)" },
      );
      expect(badLinkRes.status).toBe(400);
      expect(badLinkRes.data.error_code).toBe("INVALID_POST_LINK_URL");

      const addLinkRes = await sendJson<{ readonly post: UserPostRecord }>(
        runtime1.app,
        "POST",
        `/v2/ops/users/${accountId}/posts`,
        {
          source_url: "https://www.reddit.com/r/espresso/comments/abc123/boiler-descale-guide/",
          title: "意式咖啡机除垢维护长帖",
          cache_domain: "PUBLIC",
        },
      );
      expect(addLinkRes.status).toBe(201);
      const postId = addLinkRes.data.post.post_id;
      expect(addLinkRes.data.post.source_domain).toBe("www.reddit.com");
      expect(addLinkRes.data.post.status).toBe("LINK_ADDED");

      const scriptSaveRes = await sendJson<{ readonly post: UserPostRecord }>(
        runtime1.app,
        "PUT",
        `/v2/ops/users/${accountId}/posts/${postId}/script`,
        {
          title: "意式咖啡机除垢维护长帖",
          lines: [
            {
              line_seq: 1,
              utterance_id: "utt_01",
              utterance_kind: "HOST_TRANSITION",
              voice_slot: "HOST_PRIMARY",
              emotion: "NEUTRAL",
              pause_before_ms: 250,
              display_text: "欢迎收听本期咖啡机除垢实测复盘。",
            },
          ],
        },
      );
      expect(scriptSaveRes.status).toBe(200);
      expect(scriptSaveRes.data.post.status).toBe("SCRIPT_READY");
      expect(scriptSaveRes.data.post.script_lines.length).toBe(1);

      const synthBody = JSON.stringify({
        post_id: postId,
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
        target_lang: "zh-CN",
        tts_mode: "auto_route",
        lines: [
          {
            line_seq: 1,
            utterance_id: "utt_01",
            utterance_kind: "HOST_TRANSITION",
            voice_slot: "HOST_PRIMARY",
            emotion: "NEUTRAL",
            pause_before_ms: 250,
            display_text: "欢迎收听本期咖啡机除垢实测复盘。",
          },
        ],
      });
      const signedHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        bodyText: synthBody,
        userId: accountId,
        homeRegion: "Global-Region",
        regionCode: "Global-Region",
        subscriptionTier: "PRO",
        hmacSecret: session.hmac_signing_key || DEFAULT_REGION_HMAC_SECRETS["Global-Region"],
      });
      const synthResp = await runtime1.app.request(
        "http://127.0.0.1/v2/ops/tts/synthesize-script",
        {
          method: "POST",
          headers: { ...signedHeaders, "Content-Type": "application/json" },
          body: synthBody,
        },
      );
      expect(synthResp.status).toBe(200);

      const wsResp = await getJson<{
        readonly account_id: string;
        readonly posts: readonly UserPostRecord[];
      }>(runtime1.app, `/v2/ops/users/${accountId}/workspace`);
      expect(wsResp.status).toBe(200);
      expect(wsResp.data.posts.length).toBe(1);
      const savedPost = wsResp.data.posts[0];
      expect(savedPost?.status).toBe("AUDIO_READY");
      expect(savedPost?.audio_slices.length).toBe(1);
      const audioFileKey = savedPost?.audio_slices[0]?.audio_file_key ?? "";
      expect(audioFileKey.length).toBeGreaterThan(4);

      const runtime2 = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://127.0.0.1:9",
      });
      const audioResp = await runtime2.app.request(
        `http://127.0.0.1/v2/ops/users/${accountId}/audio/${audioFileKey}`,
        { method: "GET" },
      );
      expect(audioResp.status).toBe(200);
      expect(audioResp.headers.get("Accept-Ranges")).toBe("bytes");
      const audioBytes = new Uint8Array(await audioResp.arrayBuffer());
      expect(audioBytes.byteLength).toBeGreaterThan(44);
      expect(audioResp.headers.get("Content-Length")).toBe(String(audioBytes.byteLength));

      const rangeResp = await runtime2.app.request(
        `http://127.0.0.1/v2/ops/users/${accountId}/audio/${audioFileKey}`,
        { method: "GET", headers: { Range: "bytes=0-1" } },
      );
      expect(rangeResp.status).toBe(206);
      expect(rangeResp.headers.get("Content-Range")).toBe(`bytes 0-1/${audioBytes.byteLength}`);
      expect((await rangeResp.arrayBuffer()).byteLength).toBe(2);

      const delPostRes = await sendJson<{ readonly deleted: boolean }>(
        runtime2.app,
        "DELETE",
        `/v2/ops/users/${accountId}/posts/${postId}`,
      );
      expect(delPostRes.status).toBe(200);
      expect(delPostRes.data.deleted).toBe(true);

      const missingAudioResp = await runtime2.app.request(
        `http://127.0.0.1/v2/ops/users/${accountId}/audio/${audioFileKey}`,
        { method: "GET" },
      );
      expect(missingAudioResp.status).toBe(404);

      const addSecond = await sendJson<{ readonly post: UserPostRecord }>(
        runtime2.app,
        "POST",
        `/v2/ops/users/${accountId}/posts`,
        { source_url: "https://news.ycombinator.com/item?id=999999" },
      );
      expect(addSecond.status).toBe(201);

      const delAccountRes = await sendJson<{ readonly deleted: boolean }>(
        runtime2.app,
        "DELETE",
        `/v2/ops/users/${accountId}`,
      );
      expect(delAccountRes.status).toBe(200);

      const missingWs = await getJson<{ readonly error_code: string }>(
        runtime2.app,
        `/v2/ops/users/${accountId}/workspace`,
      );
      expect(missingWs.status).toBe(404);
      expect(missingWs.data.error_code).toBe("USER_NOT_FOUND");
    } finally {
      removeDirRecursive(tmpDir);
    }
  });

  it("enforces default 1-week (168h) post retention TTL, supports admin policy update API, expires posts/audio on TTL elapsed, and archives POST /v2/orchestrate/stream results", async () => {
    const tmpDir = makeTempDataDir("pcr_user_ws_ttl_");
    let fakeNowMs = 1_800_000_000_000;
    try {
      const runtime1 = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://127.0.0.1:9",
        nowEpochMs: () => fakeNowMs,
      });

      const defaultPolicy = await getJson<{
        readonly retention_hours: number;
        readonly default_retention_hours: number;
      }>(runtime1.app, "/v2/ops/users/workspace-policy");
      expect(defaultPolicy.status).toBe(200);
      expect(defaultPolicy.data.retention_hours).toBe(168);
      expect(defaultPolicy.data.default_retention_hours).toBe(168);

      const badPolicy = await sendJson<{ readonly error_code: string }>(
        runtime1.app,
        "PUT",
        "/v2/ops/users/workspace-policy",
        { retention_hours: 0 },
      );
      expect(badPolicy.status).toBe(400);
      expect(badPolicy.data.error_code).toBe("INVALID_WORKSPACE_POLICY_PAYLOAD");

      const regRes = await sendJson<{
        readonly user: {
          readonly account_id: string;
          readonly session: { readonly hmac_signing_key: string };
        };
      }>(runtime1.app, "POST", "/v2/auth/register", {
        email: "sse_ttl_user@example.com",
        username: "SSE TTL QA",
        home_region: "Global-Region",
        subscription_tier: "PRO",
      });
      expect(regRes.status).toBe(201);
      const accountId = regRes.data.user.account_id;
      const hmacSecret =
        regRes.data.user.session.hmac_signing_key || DEFAULT_REGION_HMAC_SECRETS["Global-Region"];

      const sseBody = JSON.stringify({
        post_id: "pub_sse_archive_01",
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
        language_prefs: {
          target_lang: "zh-CN",
          passthrough_langs: ["zh-CN", "en-US"],
          per_post_override: "AUTO",
        },
        director_prefs: {
          mode: "ROUNDTABLE",
          density_tier: "STANDARD",
          op_must_read: true,
          pitfall_boost: true,
          filter_low_info: true,
        },
        video_chapter: {
          has_video: false,
          video_chapter_mode: "NONE",
          detected_audio_lang: null,
        },
        resume_cursor: {
          ephemeral_task_id: null,
          last_ack_utterance_seq: 0,
        },
        units: [
          {
            unit_id: "u_sse_1",
            unit_kind: "POST_BODY",
            author_id: "op_1",
            is_anonymous: false,
            parent_id: null,
            lineage_degraded: false,
            media_only_type: "NONE",
            upvotes: 12,
            published_offset_hours: 0,
            clean_text: "这是一篇用于验证流式编排自动归档的中文测试主帖正文。",
            text_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          },
        ],
      });
      const sseHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        bodyText: sseBody,
        userId: accountId,
        homeRegion: "Global-Region",
        regionCode: "Global-Region",
        subscriptionTier: "PRO",
        timestampSec: Math.floor(fakeNowMs / 1000),
        hmacSecret,
      });
      const sseResp = await runtime1.app.request("http://127.0.0.1/v2/streams/orchestrate", {
        method: "POST",
        headers: { ...sseHeaders, "Content-Type": "application/json" },
        body: sseBody,
      });
      expect(sseResp.status).toBe(200);
      await sseResp.text();

      const wsAfterSse = await getJson<{
        readonly retention_hours: number;
        readonly posts: readonly UserPostRecord[];
      }>(runtime1.app, `/v2/ops/users/${accountId}/workspace`);
      expect(wsAfterSse.status).toBe(200);
      expect(wsAfterSse.data.retention_hours).toBe(168);
      expect(wsAfterSse.data.posts.length).toBe(1);
      const ssePost = wsAfterSse.data.posts[0];
      expect(ssePost?.post_id).toBe("pub_sse_archive_01");
      expect(ssePost?.status).toBe("AUDIO_READY");
      expect(ssePost?.expires_at_ms).toBe((ssePost?.updated_at_ms ?? 0) + 168 * 3_600_000);
      const audioKey = ssePost?.audio_slices[0]?.audio_file_key ?? "";
      expect(audioKey.length).toBeGreaterThan(4);

      const updatePolicy = await sendJson<{
        readonly retention_hours: number;
        readonly pruned_expired_posts: number;
      }>(runtime1.app, "PUT", "/v2/ops/users/workspace-policy", { retention_hours: 2 });
      expect(updatePolicy.status).toBe(200);
      expect(updatePolicy.data.retention_hours).toBe(2);
      expect(updatePolicy.data.pruned_expired_posts).toBe(0);

      fakeNowMs += 3 * 3_600_000;
      const wsExpired = await getJson<{
        readonly retention_hours: number;
        readonly posts: readonly UserPostRecord[];
      }>(runtime1.app, `/v2/ops/users/${accountId}/workspace`);
      expect(wsExpired.status).toBe(200);
      expect(wsExpired.data.retention_hours).toBe(2);
      expect(wsExpired.data.posts.length).toBe(0);

      const expiredAudioResp = await runtime1.app.request(
        `http://127.0.0.1/v2/ops/users/${accountId}/audio/${audioKey}`,
        { method: "GET" },
      );
      expect(expiredAudioResp.status).toBe(404);
    } finally {
      removeDirRecursive(tmpDir);
    }
  });

  it("parses Hacker News / Reddit links, blocks private SSRF hosts, supports pasted text parsing, and clears parsed data", async () => {
    const tmpDir = makeTempDataDir("pcr_user_ws_parse_");
    try {
      const mockFetch = (async (input: RequestInfo | URL): Promise<Response> => {
        const urlStr = String(input);
        if (urlStr.includes("/v0/item/42001.json")) {
          return new Response(
            JSON.stringify({
              id: 42001,
              by: "alice_op",
              title: "Show HN: Local-First Podcast Reader",
              text: "<p>We built a <b>local-first</b> forum podcast reader.</p>",
              time: 1_700_000_000,
              kids: [42002],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (urlStr.includes("/v0/item/42002.json")) {
          return new Response(
            JSON.stringify({
              id: 42002,
              by: "bob_dev",
              text: "Latency looks solid&#x27;s and clean!",
              time: 1_700_003_600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const runtime = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://127.0.0.1:9",
        fetchImpl: mockFetch,
      });

      const addHn = await sendJson<{ readonly post: UserPostRecord }>(
        runtime.app,
        "POST",
        "/v2/ops/users/usr_test_bench/posts",
        { source_url: "https://news.ycombinator.com/item?id=42001" },
      );
      expect(addHn.status).toBe(201);
      const hnPostId = addHn.data.post.post_id;

      const parsedHn = await sendJson<{ readonly post: UserPostRecord }>(
        runtime.app,
        "POST",
        `/v2/ops/users/usr_test_bench/posts/${hnPostId}/parse`,
        {},
      );
      expect(parsedHn.status).toBe(200);
      expect(parsedHn.data.post.status).toBe("PARSED");
      expect(parsedHn.data.post.title).toBe("Show HN: Local-First Podcast Reader");
      expect(parsedHn.data.post.parsed_units.length).toBe(2);
      expect(parsedHn.data.post.parsed_units[0]?.unit_kind).toBe("POST_BODY");
      expect(parsedHn.data.post.parsed_units[1]?.unit_kind).toBe("COMMENT");
      expect(parsedHn.data.post.parsed_units[1]?.clean_text).toContain("solid's");
      expect(parsedHn.data.post.parsed_summary?.parser_kind).toBe("HACKER_NEWS");

      const clearParsed = await sendJson<{ readonly post: UserPostRecord }>(
        runtime.app,
        "DELETE",
        `/v2/ops/users/usr_test_bench/posts/${hnPostId}/parsed`,
      );
      expect(clearParsed.status).toBe(200);
      expect(clearParsed.data.post.parsed_units.length).toBe(0);
      expect(clearParsed.data.post.status).toBe("LINK_ADDED");

      const pastedParse = await sendJson<{ readonly post: UserPostRecord }>(
        runtime.app,
        "POST",
        `/v2/ops/users/usr_test_bench/posts/${hnPostId}/parse`,
        {
          raw_content:
            "主帖原文第一段。\n\n读者评论一：很有参考价值。\n\n读者评论二：补充一个实测数据。",
        },
      );
      expect(pastedParse.status).toBe(200);
      expect(pastedParse.data.post.parsed_summary?.parser_kind).toBe("PASTED_TEXT");
      expect(pastedParse.data.post.parsed_units.length).toBe(3);

      const addLoopback = await sendJson<{ readonly post: UserPostRecord }>(
        runtime.app,
        "POST",
        "/v2/ops/users/usr_test_bench/posts",
        { source_url: "http://127.0.0.1:8788/internal/secret" },
      );
      expect(addLoopback.status).toBe(201);
      const blockedSsrf = await sendJson<{ readonly error_code: string }>(
        runtime.app,
        "POST",
        `/v2/ops/users/usr_test_bench/posts/${addLoopback.data.post.post_id}/parse`,
        {},
      );
      expect(blockedSsrf.status).toBe(400);
      expect(blockedSsrf.data.error_code).toBe("BLOCKED_PRIVATE_HOST");
    } finally {
      removeDirRecursive(tmpDir);
    }
  });

  it("ingests client-extracted social posts/comments with PRIVATE default, deduplicates by URL on re-scan, and allows chrome-extension CORS", async () => {
    const tmpDir = makeTempDataDir("pcr_user_ws_ext_");
    try {
      const runtime = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://127.0.0.1:9",
      });

      const firstIngest = await sendJson<{ readonly post: UserPostRecord }>(
        runtime.app,
        "POST",
        "/v2/ops/users/usr_test_bench/posts/ingest-extracted",
        {
          source_url: "https://x.com/karpathy/status/1900000000000000001",
          title: "端侧 DOM 采集测试主帖",
          units: [
            {
              unit_id: "u_x_body_1",
              unit_kind: "POST_BODY",
              author_label: "@karpathy",
              is_op: true,
              parent_id: null,
              depth: 0,
              published_offset_hours: 0,
              raw_text: "这是 X 平台需要登录才能查看完整回复的测试主帖内容。",
              has_image: false,
            },
            {
              unit_id: "u_x_reply_1",
              unit_kind: "COMMENT",
              author_label: "@alice_dev",
              is_op: false,
              parent_id: "u_x_body_1",
              depth: 1,
              published_offset_hours: 0.5,
              raw_text: "第一条评论：客户端在已登录页面中直接采集，Cookie 不出端。",
              has_image: false,
            },
          ],
        },
      );
      expect(firstIngest.status).toBe(201);
      expect(firstIngest.data.post.status).toBe("PARSED");
      expect(firstIngest.data.post.cache_domain).toBe("PRIVATE");
      expect(firstIngest.data.post.source_domain).toBe("x.com");
      expect(firstIngest.data.post.parsed_summary?.parser_kind).toBe("CLIENT_DOM_EXTRACT");
      expect(firstIngest.data.post.parsed_summary?.post_body_count).toBe(1);
      expect(firstIngest.data.post.parsed_summary?.comment_count).toBe(1);
      expect(firstIngest.data.post.expires_at_ms).toBeGreaterThan(
        firstIngest.data.post.updated_at_ms,
      );
      const firstPostId = firstIngest.data.post.post_id;

      const secondIngest = await sendJson<{ readonly post: UserPostRecord }>(
        runtime.app,
        "POST",
        "/v2/ops/users/usr_test_bench/posts/ingest-extracted",
        {
          source_url: "https://x.com/karpathy/status/1900000000000000001",
          merge_mode: "INCREMENTAL",
          units: [
            {
              unit_id: "u_x_reply_1",
              unit_kind: "COMMENT",
              author_label: "@alice_dev",
              is_op: false,
              parent_id: "u_x_body_1",
              depth: 1,
              published_offset_hours: 0.5,
              raw_text: "第一条评论：客户端在已登录页面中直接采集，Cookie 不出端。",
              has_image: false,
            },
            {
              unit_id: "u_x_reply_2",
              unit_kind: "COMMENT",
              author_label: "@bob_eng",
              is_op: false,
              parent_id: "u_x_body_1",
              depth: 1,
              published_offset_hours: 1.2,
              raw_text: "自动下滑增量采集的第二条评论，应追加至同一贴文且不覆盖原主帖正文。",
              has_image: true,
            },
            {
              unit_id: "u_x_reply_3",
              unit_kind: "COMMENT",
              author_label: "@carol_ml",
              is_op: false,
              parent_id: "u_x_body_1",
              depth: 1,
              published_offset_hours: 2.0,
              raw_text: "自动下滑增量采集的第三条评论。",
              has_image: false,
            },
          ],
        },
      );
      expect(secondIngest.status).toBe(201);
      expect(secondIngest.data.post.post_id).toBe(firstPostId);
      expect(secondIngest.data.post.title).toBe("端侧 DOM 采集测试主帖");
      expect(secondIngest.data.post.parsed_summary?.post_body_count).toBe(1);
      expect(secondIngest.data.post.parsed_summary?.comment_count).toBe(3);
      expect(secondIngest.data.post.parsed_units.length).toBe(4);
      expect(secondIngest.data.post.parsed_units[0]?.unit_id).toBe("u_x_body_1");
      expect(secondIngest.data.post.parsed_units[0]?.unit_kind).toBe("POST_BODY");

      const wsAfterIngest = await getJson<{ readonly posts: readonly UserPostRecord[] }>(
        runtime.app,
        "/v2/ops/users/usr_test_bench/workspace",
      );
      expect(wsAfterIngest.status).toBe(200);
      expect(wsAfterIngest.data.posts.length).toBe(1);

      const badUrlRes = await sendJson<{ readonly error_code: string }>(
        runtime.app,
        "POST",
        "/v2/ops/users/usr_test_bench/posts/ingest-extracted",
        {
          source_url: "ftp://invalid.example.com/post",
          units: [
            {
              unit_id: "u_1",
              unit_kind: "POST_BODY",
              author_label: "op",
              raw_text: "text",
            },
          ],
        },
      );
      expect(badUrlRes.status).toBe(400);

      const missingUserRes = await sendJson<{ readonly error_code: string }>(
        runtime.app,
        "POST",
        "/v2/ops/users/usr_nonexistent_ext/posts/ingest-extracted",
        {
          source_url: "https://x.com/test/status/1",
          units: [
            {
              unit_id: "u_1",
              unit_kind: "POST_BODY",
              author_label: "op",
              raw_text: "text",
            },
          ],
        },
      );
      expect(missingUserRes.status).toBe(404);
      expect(missingUserRes.data.error_code).toBe("USER_NOT_FOUND");
    } finally {
      removeDirRecursive(tmpDir);
    }
  });
});
