import { describe, expect, it } from "vitest";
import { createSignedOrchestrateHeaders } from "../src/adapters/local/auth-hmac";
import { createBffRuntime } from "../src/index";
import { rotatePendingToStartUnit } from "../src/pipeline/stream-session";
import type { PlannedVoiceUtterance } from "../src/ports";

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

type Runtime = ReturnType<typeof createBffRuntime>;

const newRuntime = (): Runtime =>
  createBffRuntime({ deployRegion: "Global-Region", ttsFixedDurationMs: 1000 });

async function openStream(
  runtime: Runtime,
  userId: string,
  overrides: Record<string, unknown>,
): Promise<Response> {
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
  return res;
}

async function streamUtterances(
  userId: string,
  overrides: Record<string, unknown>,
  runtime: Runtime = newRuntime(),
): Promise<Array<Record<string, unknown>>> {
  const res = await openStream(runtime, userId, overrides);
  return parseSseEvents(await res.text()).filter((e) => e.event === "utterance_ready");
}

/** Reads until the first utterance, then drops the connection, as a client jumping away does. */
async function readUntilFirstUtterance(res: Response): Promise<Array<Record<string, unknown>>> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("no body");
  const decoder = new TextDecoder();
  let text = "";
  while (!parseSseEvents(text).some((e) => e.event === "utterance_ready")) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  await reader.cancel();
  return parseSseEvents(text);
}

const seqs = (events: Array<Record<string, unknown>>): number[] =>
  events.map((e) => Number(e.utterance_seq));

const planned = (utteranceSeq: number, unitId: string): PlannedVoiceUtterance => ({
  utteranceSeq,
  utteranceId: `utt_${utteranceSeq}`,
  chapterId: "ch_01",
  chapterTitle: "",
  utteranceKind: "SAME_LANG_VERBATIM",
  unitId,
  voiceSlot: "host",
  emotion: "NEUTRAL",
  pauseBeforeMs: 0,
  textSha256: "0".repeat(64),
  synthesizedText: "",
});

describe("start_unit_id jumps synthesis to a tapped unit", () => {
  it("starts at the start unit, then fills the skipped head, keeping full-plan seqs", async () => {
    const full = await streamUtterances("uid_start_full", { post_id: "post_start_full" });
    const jumped = await streamUtterances("uid_start_jump", {
      post_id: "post_start_jump",
      start_unit_id: "u_cmt_2",
    });

    const firstTarget = full.find((u) => u.unit_id === "u_cmt_2");
    expect(firstTarget).toBeDefined();
    const firstJumpedSeq = Number(jumped[0]?.utterance_seq);
    expect(firstJumpedSeq).toBeGreaterThan(1);
    expect(firstJumpedSeq).toBeLessThanOrEqual(Number(firstTarget?.utterance_seq));
    // Every planned utterance still arrives once: the tail first, then the head that was skipped.
    expect([...seqs(jumped)].sort((a, b) => a - b)).toEqual(seqs(full));
    const head = seqs(full).filter((seq) => seq < firstJumpedSeq);
    expect(seqs(jumped).slice(-head.length)).toEqual(head);
  });

  it("plays from the top when start_unit_id is not part of the post", async () => {
    const full = await streamUtterances("uid_start_full2", { post_id: "post_start_full2" });
    const unknown = await streamUtterances("uid_start_unknown", {
      post_id: "post_start_unknown",
      start_unit_id: "u_not_in_post",
    });
    expect(seqs(unknown)).toEqual(seqs(full));
  });

  it("a jump resumes the same session from the tapped unit after a dropped stream", async () => {
    const runtime = newRuntime();
    const full = await streamUtterances("uid_jump_ref", { post_id: "post_jump_ref" });
    const first = await readUntilFirstUtterance(
      await openStream(runtime, "uid_jump_same", { post_id: "post_jump_same" }),
    );
    const taskId = String(first.find((e) => e.event === "session_meta")?.ephemeral_task_id);
    const received = seqs(first.filter((e) => e.event === "utterance_ready"));
    expect(received.length).toBeGreaterThan(0);

    const resumed = await streamUtterances(
      "uid_jump_same",
      {
        post_id: "post_jump_same",
        start_unit_id: "u_cmt_2",
        resume_cursor: { ephemeral_task_id: taskId, last_ack_utterance_seq: Math.max(...received) },
      },
      runtime,
    );
    const targetSeq = Number(full.find((u) => u.unit_id === "u_cmt_2")?.utterance_seq);
    const fresh = seqs(resumed).filter((seq) => !received.includes(seq));
    // Nothing received before is synthesized again, nothing is lost, and the tapped unit leads.
    expect(fresh[0]).toBeLessThanOrEqual(targetSeq);
    expect(resumed.find((u) => Number(u.utterance_seq) === fresh[0])?.unit_id).toBe("u_cmt_2");
    expect([...new Set([...received, ...fresh])].sort((a, b) => a - b)).toEqual(seqs(full));
  });
});

describe("rotatePendingToStartUnit", () => {
  const order = ["u1", "u2", "u3", "u4"];
  const pending = [planned(5, "u3"), planned(6, "u4"), planned(2, "u1"), planned(3, "u2")];

  it("puts the start unit first and the earlier gap after the rest", () => {
    const rotated = rotatePendingToStartUnit(pending, "u2", order);
    expect(rotated.map((i) => i.utteranceSeq)).toEqual([3, 5, 6, 2]);
  });

  it("starts at the next pending unit when the start unit is already synthesized", () => {
    const rotated = rotatePendingToStartUnit([planned(6, "u4"), planned(2, "u1")], "u3", order);
    expect(rotated.map((i) => i.utteranceSeq)).toEqual([6, 2]);
  });

  it("keeps the order for a plain reconnect", () => {
    expect(rotatePendingToStartUnit(pending, undefined, order)).toEqual(pending);
  });
});
