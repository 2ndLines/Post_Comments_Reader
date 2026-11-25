import { describe, expect, it } from "vitest";
import { createSignedOrchestrateHeaders } from "../src/adapters/local/auth-hmac";
import { createBffRuntime } from "../src/index";

function parseSseEvents(sseText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of sseText.split("\n")) {
    if (line.startsWith("data: ")) {
      events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
    }
  }
  return events;
}

const makePayload = (overrides?: Record<string, unknown>) => ({
  post_id: "post_meter_01",
  source_domain: "www.zhihu.com",
  client_cache_domain: "PRIVATE" as const,
  language_prefs: {
    target_lang: "zh-CN" as const,
    passthrough_langs: ["zh-CN" as const],
    per_post_override: "AUTO" as const,
  },
  director_prefs: {
    mode: "ROUNDTABLE" as const,
    density_tier: "STANDARD" as const,
    op_must_read: true,
    pitfall_boost: true,
    filter_low_info: true,
  },
  video_chapter: {
    has_video: false,
    video_chapter_mode: "NONE" as const,
    detected_audio_lang: null,
  },
  units: [
    {
      unit_id: "u_post_main",
      unit_kind: "POST_BODY" as const,
      author_id: "op_1",
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE" as const,
      upvotes: 100,
      published_offset_hours: 0,
      clean_text: "主帖正文第一段内容，用于测试计量状态机。",
      text_sha256: "1".repeat(64),
    },
    {
      unit_id: "u_cmt_1",
      unit_kind: "COMMENT" as const,
      author_id: "user_a",
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE" as const,
      upvotes: 50,
      published_offset_hours: 1,
      clean_text: "第一条高赞评论内容，用于测试分段扣费。",
      text_sha256: "2".repeat(64),
    },
    {
      unit_id: "u_cmt_2",
      unit_kind: "COMMENT" as const,
      author_id: "user_b",
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE" as const,
      upvotes: 30,
      published_offset_hours: 2,
      clean_text: "第二条评论内容，配额耗尽后应通过接力信令交由端侧离线朗读。",
      text_sha256: "3".repeat(64),
    },
  ],
  ...overrides,
});

async function streamUtterances(
  userId: string,
  overrides: Record<string, unknown>,
): Promise<Array<Record<string, unknown>>> {
  const runtime = createBffRuntime({ deployRegion: "Global-Region", ttsFixedDurationMs: 1000 });
  const bodyText = JSON.stringify(makePayload(overrides));
  const headers = await createSignedOrchestrateHeaders({
    method: "POST",
    path: "/v2/streams/orchestrate",
    regionCode: "Global-Region",
    bodyText,
    userId,
    homeRegion: "Global-Region",
    subscriptionTier: "PRO",
  });
  const res = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
    method: "POST",
    headers,
    body: bodyText,
  });
  expect(res.status).toBe(200);
  return parseSseEvents(await res.text()).filter((e) => e.event === "utterance_ready");
}

describe("start_unit_id jumps synthesis to a tapped unit", () => {
  it("skips utterances before the start unit and keeps the full-plan seq numbers", async () => {
    const full = await streamUtterances("uid_start_full", { post_id: "post_start_full" });
    const jumped = await streamUtterances("uid_start_jump", {
      post_id: "post_start_jump",
      start_unit_id: "u_cmt_2",
    });

    const firstTarget = full.find((u) => u.unit_id === "u_cmt_2");
    expect(firstTarget).toBeDefined();
    expect(jumped.length).toBeGreaterThan(0);
    expect(jumped.some((u) => u.unit_id === "u_cmt_2")).toBe(true);
    expect(jumped.some((u) => u.unit_id === "u_post_main" || u.unit_id === "u_cmt_1")).toBe(false);
    const firstJumpedSeq = Number(jumped[0]?.utterance_seq);
    expect(firstJumpedSeq).toBeGreaterThan(1);
    expect(firstJumpedSeq).toBeLessThanOrEqual(Number(firstTarget?.utterance_seq));
  });

  it("plays from the top when start_unit_id is not part of the post", async () => {
    const full = await streamUtterances("uid_start_full2", { post_id: "post_start_full2" });
    const unknown = await streamUtterances("uid_start_unknown", {
      post_id: "post_start_unknown",
      start_unit_id: "u_not_in_post",
    });
    expect(unknown.map((u) => u.utterance_seq)).toEqual(full.map((u) => u.utterance_seq));
  });
});
