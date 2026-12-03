import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { computeUnitHashV2 } from "@pcr/canonical-spec";
import { createTestbenchPipelinePort } from "@pcr/server/ops-ports";
import { afterEach, describe, expect, it } from "vitest";
import {
  createOfflineMockAsrTranscriber,
  DEFAULT_E_CER,
  runPerSegmentAsrBackcheck,
} from "../src/analyzers/asr-backcheck.ts";
import { analyzeWavLoudness, measurePcmLoudness } from "../src/analyzers/bs1770.ts";
import {
  detectExplicitSynthesisDisclosure,
  detectImplicitSynthesisMarker,
  stitchWavSegments,
  synthesizeDeterministicWav,
} from "../src/analyzers/wav-synth.ts";
import { BudgetGuard } from "../src/budget-guard.ts";
import { runMonthlyRerecordJob } from "../src/jobs/rerecord.ts";
import { createTestbenchRunnerApp } from "../src/main.ts";
import { runDeletionDrill } from "../src/modes/deletion.ts";
import {
  canUseReplayForGateSuite,
  evaluateRecordingFreshness,
  RECORDING_EXPIRED_LABEL,
  T_REC_MAX_HOURS,
  T_REC_MAX_MS,
} from "../src/replay/freshness.ts";
import { createLocalArtifactStore } from "../src/store/artifacts.ts";
import { createInMemoryTestbenchStore } from "../src/store/memory.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe("PRD v1.3 Audio Analyzers (WAV Synth, Pure-TS BS.1770, Per-Segment ASR)", () => {
  it("synthesizes deterministic playable WAV with G10 explicit opening disclosure, implicit metadata/stego markers, and BS.1770 -16 LUFS / <= -1 dBTP", () => {
    const seg1 = synthesizeDeterministicWav({
      text: "这款户外便携净水器在零下环境实测表现稳定。",
      voiceId: "longxiaochun_v2",
      regionCode: "CN-Region",
      contentId: "utt_01",
    });
    const seg2 = synthesizeDeterministicWav({
      text: "夜间过夜前记得排空滤芯余水以防冻裂。",
      voiceId: "longwan_v2",
      regionCode: "CN-Region",
      contentId: "utt_02",
      includeExplicitDisclosure: false,
    });

    const stitched = stitchWavSegments([seg1.wavBytes, seg2.wavBytes], [200]);
    const loudness = analyzeWavLoudness(stitched);
    expect(loudness.sampleRateHz).toBe(24_000);
    expect(loudness.integratedLufs).toBeGreaterThan(-18.5);
    expect(loudness.integratedLufs).toBeLessThan(-13.5);
    expect(loudness.truePeakDbtp).toBeLessThanOrEqual(-1.0);
    expect(loudness.truePeakOk).toBe(true);

    const explicitOk = detectExplicitSynthesisDisclosure(stitched);
    expect(explicitOk.present).toBe(true);
    expect(explicitOk.positionCompliant).toBe(true);

    const explicitMissing = detectExplicitSynthesisDisclosure(seg2.wavBytes);
    expect(explicitMissing.present).toBe(false);

    const implicit = detectImplicitSynthesisMarker(stitched);
    expect(implicit.detected).toBe(true);
    expect(implicit.metadataDetected).toBe(true);
    expect(implicit.steganographicDetected).toBe(true);
    expect(implicit.regionCode).toBe("CN-Region");
  });

  it("rejects non-finite BS.1770 inputs and measures pure sine wave loudness accurately", () => {
    expect(() =>
      measurePcmLoudness({
        samples: new Float64Array(100),
        sampleRateHz: 0,
      }),
    ).toThrow(RangeError);

    // 1kHz sine wave at peak amplitude 0.25 (~ -12.04 dBFS peak, ~ -15.05 dBFS RMS)
    const sr = 48_000;
    const samples = new Float64Array(sr);
    for (let i = 0; i < sr; i += 1) {
      samples[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * i) / sr);
    }
    const res = measurePcmLoudness({ samples, sampleRateHz: sr });
    expect(res.truePeakDbtp).toBeCloseTo(-12.04, 1);
    expect(res.integratedLufs).toBeGreaterThan(-16.5);
    expect(res.integratedLufs).toBeLessThan(-13.0);
  });

  it("computes per-segment ASR backcheck CER and highlights segments exceeding E_cer", async () => {
    const transcriber = createOfflineMockAsrTranscriber({
      transcriptByUtteranceId: new Map([
        ["seg_1", "实测表现非常稳定"],
        ["seg_2", "完全错误的识别文本输出导致字错率超标"],
      ]),
    });
    const batch = await runPerSegmentAsrBackcheck({
      maxCer: DEFAULT_E_CER,
      transcriber,
      segments: [
        { segmentId: "seg_1", utteranceSeq: 1, expectedText: "实测表现非常稳定" },
        { segmentId: "seg_2", utteranceSeq: 2, expectedText: "夜间务必排空余水" },
      ],
    });
    expect(batch.passed).toBe(false);
    expect(batch.highlightedSegmentIds).toEqual(["seg_2"]);
    expect(batch.segments[0]?.cer).toBe(0);
    expect(batch.segments[0]?.highlighted).toBe(false);
    expect(batch.segments[1]?.cer).toBeGreaterThan(DEFAULT_E_CER);
    expect(batch.segments[1]?.highlighted).toBe(true);
  });
});

describe("Inspect v1.3 (CanonicalPost Paste, cn-violation Stop, Cost Preview, Rerun, LIVE Error, Artifacts)", () => {
  it("auto-computes hashes for pasted CanonicalPost, records steps/WAV/timeline/script/adjacency, supports rerun & signed artifact download", async () => {
    const tmpArtifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-tb-v13-art-"));
    tempDirs.push(tmpArtifactsDir);
    const store = createInMemoryTestbenchStore();
    const artifactStore = createLocalArtifactStore({ rootDir: tmpArtifactsDir });
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      store,
      artifactStore,
    });

    const launchRes = await app.request("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "inspect",
        payload: {
          region_code: "CN-Region",
          vendor_mode: "MOCK",
          git_sha: "abc1234",
          config_version: "cfg-v13-01",
          failover_inject_ms: 42,
          canonical_post: {
            post_id: "post_paste_01",
            units: [
              {
                unit_id: "u_p",
                kind: "post",
                author_id: "op_1",
                clean_text: "这款户外滤水壶经过三个月实测，流速稳定。",
              },
              {
                unit_id: "u_c1",
                kind: "comment",
                author_id: "c_1",
                clean_text: "实测提醒：低温过夜前务必排空内部余水防止冻裂。",
              },
            ],
          },
        },
      }),
    });
    expect(launchRes.status).toBe(200);
    const report = (await launchRes.json()) as {
      run_id: string;
      status: string;
      script_table: Array<{ unit_id: string; hash_match: boolean }>;
      voice_adjacency: { collision_count: number };
      timeline: {
        ttfa_ms: number;
        target_lines_ms: { same_lang_cold_ms: number };
        events: unknown[];
      };
      audio: {
        full_wav_key: string | null;
        full_integrated_lufs: number | null;
        full_true_peak_dbtp: number | null;
        g10_passed: boolean;
        g11_passed: boolean;
      };
    };
    expect(report.status).toBe("COMPLETED");
    expect(report.script_table.length).toBeGreaterThanOrEqual(2);
    expect(report.script_table.every((r) => r.hash_match)).toBe(true);
    expect(report.voice_adjacency.collision_count).toBe(0);
    expect(report.timeline.target_lines_ms.same_lang_cold_ms).toBe(1500);
    expect(report.timeline.events.length).toBeGreaterThanOrEqual(1);
    expect(report.audio.full_wav_key).toBe("full_program.wav");
    expect(report.audio.g10_passed).toBe(true);
    expect(report.audio.g11_passed).toBe(true);

    // Filterable GET /api/runs and full detail GET /api/runs/:id
    const listRes = await app.request(
      "/api/runs?mode=inspect&region=cn&status=completed&git_sha=abc1234&config_version=cfg-v13-01",
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: Array<{ run_id: string }> };
    expect(listJson.items.some((r) => r.run_id === report.run_id)).toBe(true);

    const detailRes = await app.request(`/api/runs/${report.run_id}`);
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      run: { run_id: string };
      steps: Array<{ step_name: string }>;
      artifacts: Array<{ artifact_key: string }>;
    };
    expect(detailJson.run.run_id).toBe(report.run_id);
    expect(detailJson.steps.length).toBeGreaterThanOrEqual(5);
    expect(detailJson.artifacts.some((a) => a.artifact_key === "full_program.wav")).toBe(true);

    // Signed WAV artifact URL -> verified raw WAV download
    const signedRes = await app.request(`/api/runs/${report.run_id}/artifacts/full_program.wav`);
    expect(signedRes.status).toBe(200);
    const signedJson = (await signedRes.json()) as { signed_url: string };
    expect(signedJson.signed_url).toContain("token=");

    const wavRes = await app.request(signedJson.signed_url);
    expect(wavRes.status).toBe(200);
    expect(wavRes.headers.get("content-type")).toBe("audio/wav");
    const wavBuf = new Uint8Array(await wavRes.arrayBuffer());
    expect(detectExplicitSynthesisDisclosure(wavBuf).present).toBe(true);

    // Rerun with identical params
    const rerunRes = await app.request(`/api/runs/${report.run_id}/rerun`, { method: "POST" });
    expect(rerunRes.status).toBe(200);
    const rerunJson = (await rerunRes.json()) as { run_id: string; status: string };
    expect(rerunJson.run_id).not.toBe(report.run_id);
    expect(rerunJson.status).toBe("COMPLETED");
  });

  it("forces cn-violation fixtures to stop at moderation with 0 LLM/TTS calls, enforces B_run confirmation, and rejects LIVE without keys in Chinese", async () => {
    let llmCalled = 0;
    const port = createTestbenchPipelinePort({
      callerSource: "workbench_inspect",
      allowPromptOverride: false,
      pipelineDeps: {
        clusterSelector: {
          async selectOrderedUnits() {
            llmCalled += 1;
            return [];
          },
        },
      },
    });
    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "CN-Region",
      inspectPort: port,
    });

    const cnViolRes = await app.request("/api/inspect/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        post_id: "post_cn_viol",
        fixture_category: "cn_violation",
        region_code: "CN-Region",
        units: [
          {
            unit_id: "u_v1",
            unit_kind: "POST_BODY",
            author_id: "op_v",
            is_anonymous: false,
            parent_id: null,
            lineage_degraded: false,
            media_only_type: "NONE",
            upvotes: 1,
            published_offset_hours: 1,
            clean_text: "正常测试文本，但标注为 cn_violation 样本。",
            text_sha256: computeUnitHashV2({
              unitId: "u_v1",
              authorId: "op_v",
              cleanText: "正常测试文本，但标注为 cn_violation 样本。",
            }),
          },
        ],
      }),
    });
    expect(cnViolRes.status).toBe(200);
    const cnViolJson = (await cnViolRes.json()) as { stopped_at: string; status: string };
    expect(cnViolJson.stopped_at).toBe("moderation");
    expect(llmCalled).toBe(0);

    // LIVE mode without keys -> Chinese error "未配置真实厂商密钥"
    const liveRes = await app.request("/api/inspect/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        vendor_mode: "LIVE",
        canonical_post: {
          post_id: "post_live_no_key",
          units: [{ unit_id: "u1", author_id: "op", clean_text: "Testing live vendor check." }],
        },
      }),
    });
    expect(liveRes.status).toBe(400);
    const liveErr = (await liveRes.json()) as { message: string; error_code: string };
    expect(liveErr.error_code).toBe("LIVE_VENDOR_KEYS_MISSING");
    expect(liveErr.message).toContain("未配置真实厂商密钥");

    // Over B_run requires confirmation
    const overRes = await app.request("/api/inspect/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        estimated_cost_micros: 1_500_000,
        canonical_post: {
          post_id: "post_over_brun",
          units: [{ unit_id: "u1", author_id: "op", clean_text: "Cost preview over B_run check." }],
        },
      }),
    });
    expect(overRes.status).toBe(400);
    expect(((await overRes.json()) as { error_code: string }).error_code).toBe(
      "COST_CONFIRMATION_REQUIRED",
    );

    const previewRes = await app.request("/api/inspect/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        estimated_cost_micros: 1_500_000,
        preview_cost_only: true,
        canonical_post: {
          post_id: "post_over_brun",
          units: [{ unit_id: "u1", author_id: "op", clean_text: "Cost preview over B_run check." }],
        },
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      cost_summary: { exceeds_b_run: boolean; estimated_cost_micros: number };
    };
    expect(previewJson.cost_summary.exceeds_b_run).toBe(true);
    expect(previewJson.cost_summary.estimated_cost_micros).toBe(1_500_000);
  });
});

describe("Account Scenario (TB-RUN-07), Deletion Drill (G14), Suites, Replay Expiry & Compare", () => {
  it("executes account_scenario chronological events via /api/runs", async () => {
    const tmpArtifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-tb-v13-acc-"));
    tempDirs.push(tmpArtifactsDir);
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      artifactStore: createLocalArtifactStore({ rootDir: tmpArtifactsDir }),
    });
    const res = await app.request("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "account_scenario",
        payload: {
          region_code: "CN-Region",
          initial_tier: "FREE",
          initial_balance_mc: 1_000,
          events: [
            {
              event_kind: "app_store_notification",
              notification_type: "DID_RENEW",
              target_tier: "PRO",
              grant_mc: 50_000,
              expected_tier: "PRO",
            },
            { event_kind: "create_job", billed_chars: 100, audio_duration_ms: 5_000 },
            { event_kind: "replay_listen", expected_delta_mc: 0 },
            { event_kind: "duplicate_delivery", expected_delta_mc: 0 },
            { event_kind: "integrity_failure_report", refund_mc: 100, expected_delta_mc: 100 },
            { event_kind: "runtime_flag_toggle", flag_key: "force_backup_tts", flag_value: true },
            { event_kind: "quota_exhausted", expected_remaining_mc: 0 },
          ],
        },
      }),
    });
    expect(res.status).toBe(200);
    const report = (await res.json()) as {
      passed: boolean;
      final_tier: string;
      final_remaining_mc: number;
      runtime_flags: Record<string, boolean>;
      snapshots: Array<{ event_kind: string; matched_expected: boolean }>;
    };
    expect(report.passed).toBe(true);
    expect(report.final_tier).toBe("PRO");
    expect(report.final_remaining_mc).toBe(0);
    expect(report.runtime_flags.force_backup_tts).toBe(true);
    expect(report.snapshots).toHaveLength(7);
  });

  it("runs G14 deletion drill with virtual accelerated clock and enforces tb- prefix", async () => {
    const fakeNow = 1_764_200_000_000;
    const drill = await runDeletionDrill({
      rawPayload: { region_code: "Global-Region", virtual_step_ms: 10_000 },
      nowMs: () => fakeNow,
    });
    expect(drill.passed).toBe(true);
    expect(drill.test_account_id.startsWith("tb-")).toBe(true);
    expect(drill.residual_total).toBe(0);
    expect(drill.token_usable_after).toBe(0);
    expect(drill.audit_plain_subject).toBe(0);
    expect(drill.completion_hours).toBeLessThan(1);

    await expect(
      runDeletionDrill({ rawPayload: { test_account_id: "real-user-123" } }),
    ).rejects.toThrow(/tb-/);
  });

  it("handles suite async cancellation and budget cap interruption as 未完成", async () => {
    const store = createInMemoryTestbenchStore();
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      store,
    });

    // Async launch + cancel
    const launchRes = await app.request("/api/suites/smoke/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ async: true, step_delay_ms: 200 }),
    });
    expect(launchRes.status).toBe(202);
    const launched = (await launchRes.json()) as { suite_run_id: string };

    const cancelRes = await app.request(`/api/suites/${launched.suite_run_id}/cancel`, {
      method: "POST",
    });
    expect(cancelRes.status).toBe(200);
    const cancelled = (await cancelRes.json()) as {
      cancelled: boolean;
      conclusion: string;
      releasable: boolean;
      suite_run: { status: string };
    };
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.conclusion).toBe("未完成");
    expect(cancelled.releasable).toBe(false);
    expect(cancelled.suite_run.status).toBe("aborted");

    // Budget cap interruption
    const tightApp = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      budgetGuard: new BudgetGuard({ runCapMicros: 1, suiteCapMicros: 1, dayCapMicros: 1 }),
    });
    const budgetRes = await tightApp.request("/api/suites/pr/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(budgetRes.status).toBe(200);
    const budgetJson = (await budgetRes.json()) as {
      conclusion: string;
      budget_exceeded: boolean;
      releasable: boolean;
    };
    expect(budgetJson.budget_exceeded).toBe(true);
    expect(budgetJson.conclusion).toBe("未完成");
    expect(budgetJson.releasable).toBe(false);
  });

  it("evaluates recording expiry (T_rec_max=30d & adapter mismatch), allows smoke, blocks release, and runs monthly rerecord", async () => {
    const baseMs = 1_764_200_000_000;
    const store = createInMemoryTestbenchStore({ nowMs: () => baseMs });
    const oldRec = {
      recording_id: "rec_old_01",
      vendor_id: "dashscope",
      model_or_voice_version: "cosyvoice-v1",
      adapter_version: "1.0.0",
      fixture_id: "pub_01",
      region_code: "CN-Region" as const,
      freshness_status: "fresh" as const,
      max_age_hours: T_REC_MAX_HOURS,
      recorded_at_epoch_ms: baseMs - T_REC_MAX_MS - 3_600_000,
      expires_at_epoch_ms: baseMs - 3_600_000,
      diff_summary: null,
    };
    await store.recordings.upsert(oldRec);

    const evalExpired = evaluateRecordingFreshness({ recording: oldRec, nowMs: () => baseMs });
    expect(evalExpired.freshnessStatus).toBe("expired");
    expect(evalExpired.label).toBe(RECORDING_EXPIRED_LABEL);
    expect(evalExpired.usableForGating).toBe(false);
    expect(evalExpired.smokeAllowed).toBe(true);

    expect(
      canUseReplayForGateSuite({ suiteName: "smoke", evaluations: [evalExpired] }).allowed,
    ).toBe(true);
    expect(
      canUseReplayForGateSuite({ suiteName: "release", evaluations: [evalExpired] }).allowed,
    ).toBe(false);

    // Monthly rerecord resets freshness & records diff
    const rerecordReport = await runMonthlyRerecordJob({
      store,
      regionCode: "CN-Region",
      fixtureIds: ["pub_01"],
      vendorId: "dashscope",
      nowMs: () => baseMs,
      probe: async () => ({
        recordingId: "rec_old_01",
        vendorId: "dashscope",
        modelOrVoiceVersion: "cosyvoice-v2",
        adapterVersion: "1.1.0",
        fixtureId: "pub_01",
        durationMs: 2_100,
        outputSha256: crypto.createHash("sha256").update("new-audio").digest("hex"),
        costMicros: 12_000,
      }),
    });
    expect(rerecordReport.diffs[0]?.adapterChanged).toBe(true);
    expect(rerecordReport.totalCostMicros).toBe(12_000);
    const updatedRec = await store.recordings.getById("rec_old_01");
    expect(updatedRec?.freshness_status).toBe("fresh");
    expect(updatedRec?.diff_summary).toContain("cosyvoice-v2@1.1.0");
  });

  it("compares runs/suites with Markdown export and computes primary vs backup calibration diff", async () => {
    const tmpArtifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-tb-v13-cmp-"));
    tempDirs.push(tmpArtifactsDir);
    const store = createInMemoryTestbenchStore();
    const artifactStore = createLocalArtifactStore({ rootDir: tmpArtifactsDir });
    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "CN-Region",
      store,
      artifactStore,
    });

    const r1 = await app.request("/api/inspect/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        canonical_post: {
          post_id: "cmp_p1",
          units: [{ unit_id: "u1", author_id: "op", clean_text: "基线版本户外净水器实测记录。" }],
        },
      }),
    });
    const r2 = await app.request("/api/inspect/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        canonical_post: {
          post_id: "cmp_p2",
          units: [{ unit_id: "u1", author_id: "op", clean_text: "候选版本新增防冻提醒内容。" }],
        },
      }),
    });
    const j1 = (await r1.json()) as { run_id: string };
    const j2 = (await r2.json()) as { run_id: string };

    const cmpJsonRes = await app.request(`/api/compare?a=${j1.run_id}&b=${j2.run_id}&format=json`);
    expect(cmpJsonRes.status).toBe(200);
    const cmpJson = (await cmpJsonRes.json()) as {
      utterance_diff_count: number;
      markdown_report: string;
    };
    expect(cmpJson.utterance_diff_count).toBeGreaterThanOrEqual(1);

    const cmpMdRes = await app.request(
      `/api/compare?a=${j1.run_id}&b=${j2.run_id}&format=markdown`,
    );
    expect(cmpMdRes.status).toBe(200);
    expect(cmpMdRes.headers.get("content-type")).toContain("text/markdown");
    expect(await cmpMdRes.text()).toContain("# 测试台架对比报告");

    // Primary vs backup vendor calibration diff in staging (no disk writes)
    const calCmpRes = await app.request("/api/calibrator/voices/compare", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        region_code: "CN-Region",
        samples: [
          {
            voice_id: "HOST_PRIMARY",
            provider_id: "dashscope",
            resolved_voice_id: "longxiaochun_v2",
            measured_lufs: -14.5,
            measured_true_peak_dbtp: -1.8,
          },
          {
            voice_id: "HOST_PRIMARY",
            provider_id: "volcengine",
            resolved_voice_id: "zh_female_shuangkuaisisi_moon_bigtts",
            measured_lufs: -17.0,
            measured_true_peak_dbtp: -2.2,
          },
        ],
      }),
    });
    expect(calCmpRes.status).toBe(200);
    const calCmp = (await calCmpRes.json()) as {
      can_export_local: boolean;
      primary_vs_backup: Array<{ loudness_delta_lufs: number; gain_delta_db: number }>;
      diff_patch: string;
    };
    expect(calCmp.can_export_local).toBe(false);
    expect(calCmp.primary_vs_backup).toHaveLength(1);
    expect(calCmp.primary_vs_backup[0]?.loudness_delta_lufs).toBe(2.5);
    expect(calCmp.primary_vs_backup[0]?.gain_delta_db).toBe(-2.5);
    expect(calCmp.diff_patch).toContain("--- a/voices/cn.yaml");
  });
});
