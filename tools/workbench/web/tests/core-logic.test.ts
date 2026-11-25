import assert from "node:assert/strict";
import test from "node:test";
import {
  computePromptLineDiff,
  summarizePromptLineDiff,
} from "@/components/director/prompt-manager-helpers";
import {
  applyQuickLinesToSlot,
  buildInitialSlotsForPost,
  createNextScriptSlot,
  estimateScriptDurationMs,
  hydrateSlotsFromSavedScriptLines,
  makePostTargetLangKey,
  mergeCachedScriptsIntoSlots,
  toEditableLinesFromSlot,
} from "@/components/director/script-slots-helpers";
import { WorkbenchApiError } from "@/lib/api-client";
import {
  defaultMountedTask,
  defaultUserIosPrefs,
  normalizeUserAccount,
} from "@/lib/api-normalizers";
import { sortRealPostsByPriority, toUserPostSampleId } from "@/lib/concurrency-runner";
import {
  computePercentileMs,
  formatBytes,
  formatClientError,
  formatDualCurrencyFromCny,
  formatDurationMs,
  formatQuotaMs,
  formatReadableDurationShort,
  resolveAuditionPlayableUrl,
} from "@/lib/formatters";
import {
  buildProviderSavePayload,
  countReadyByRegion,
  isOpenAiCompatibleVendor,
  resolveAllowedRegionsForVendor,
  resolveInitialBaseUrl,
} from "@/lib/provider-form-helpers";
import {
  normalizeBaselineSuiteResponse,
  normalizeDashboardAnalytics,
  normalizeGateCheckItem,
  normalizeTestRunMetrics,
} from "@/lib/report-normalizers";
import { createQueuedPostFromUserPost, detectSourceLangFromText } from "@/lib/sample-packs";
import {
  formatActorHumanName,
  formatCheckHumanLabel,
  formatPostHumanTitle,
  formatTranslationGuardReasonMessage,
  formatUnitHumanLabel,
  resolveCommentSpeakerLabel,
} from "@/lib/ui-labels";
import {
  readOptionalUrlParam,
  readUrlQueryParam,
  updateUrlQueryParams,
  writeUrlQueryParam,
} from "@/lib/url-state";
import type { PromptsStoreResponse, ScriptLine, UserPostRecord } from "@/types/workbench";

function withMockWindow(initialHref: string, run: (calls: string[]) => void): void {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const replaceCalls: string[] = [];
  const locationObj = new URL(initialHref);
  (globalThis as { window: unknown }).window = {
    location: locationObj,
    history: {
      replaceState(_data: unknown, _unused: string, nextUrl: string) {
        replaceCalls.push(nextUrl);
        const parsed = new URL(nextUrl, locationObj.origin);
        locationObj.href = parsed.href;
      },
    },
  };
  try {
    run(replaceCalls);
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
}

test("formatters: quota, duration, bytes, currency and percentiles", () => {
  assert.equal(formatQuotaMs(0), "0 ms (已耗尽)");
  assert.match(formatQuotaMs(45_000), /45\.0 s/);
  assert.match(formatQuotaMs(3_600_000), /60\.0 min/);
  assert.match(formatQuotaMs(144_000_000), /40\.0 h/);

  assert.equal(formatDurationMs(420), "420 ms");
  assert.equal(formatDurationMs(1520), "1.52 s (1520 ms)");

  assert.equal(formatReadableDurationShort(0, "0 分钟"), "0 分钟");
  assert.equal(formatReadableDurationShort(45_000), "45.0 秒");
  assert.equal(formatReadableDurationShort(180_000), "3.0 分钟");
  assert.equal(formatReadableDurationShort(7_200_000), "2.0 小时");

  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(2 * 1024 * 1024), "2.00 MB");

  assert.equal(formatDualCurrencyFromCny(0.72, 7.2, "CNY"), "¥0.7200 ($0.10000)");
  assert.equal(formatDualCurrencyFromCny(0.72, 7.2, "USD"), "$0.10000 (¥0.7200)");

  assert.equal(computePercentileMs([], 95), 0);
  assert.equal(computePercentileMs([100, 200, 300, 400, 1000], 50), 300);
  assert.equal(computePercentileMs([100, 200, 300, 400, 1000], 95), 1000);
  assert.equal(computePercentileMs([100, 200, 300, 400, 1000], 0), 100);

  assert.equal(
    formatClientError(new WorkbenchApiError(422, "SAME_LANG_VERBATIM_VIOLATION", "原文不可改写")),
    "[422 SAME_LANG_VERBATIM_VIOLATION] 原文不可改写",
  );
  assert.equal(formatClientError("unexpected", "fallback"), "fallback");

  assert.equal(
    resolveAuditionPlayableUrl({
      audio_url: "https://cdn.example.com/a.mp3",
      audio_base64: "AAAA",
      mime_type: "audio/mpeg",
      byte_length: 4,
      duration_ms: 500,
      cache_hit: false,
      vendor_id: "tts_1",
      model_id: "m1",
    }),
    "data:audio/mpeg;base64,AAAA",
  );
});

test("api-normalizers: defaults and fallback handling on corrupted payloads", () => {
  const prefs = defaultUserIosPrefs("CN-Region");
  assert.equal(prefs.default_cache_domain, "PUBLIC");
  assert.equal(prefs.director_prefs.mode, "ROUNDTABLE");
  assert.equal(defaultMountedTask().target_cache_domain, "PUBLIC");

  const account = normalizeUserAccount({
    account_id: "usr_alice",
    email: "alice@example.com",
    username: "Alice",
    home_region: "CN-Region",
    subscription_tier: "PLUS",
    remaining_quota_ms: 12_345,
    erased: false,
    ios_prefs: {
      default_cache_domain: "PRIVATE",
      director_prefs: { density_tier: "BRIEF", op_must_read: false },
    },
    mounted_task: {
      workflow_kind: "SSE_ORCHESTRATE_CROSS_LANG",
      target_cache_domain: "PRIVATE",
    },
  });

  assert.equal(account.accountId, "usr_alice");
  assert.equal(account.homeRegion, "CN-Region");
  assert.equal(account.subscriptionTier, "PLUS");
  assert.equal(account.remainingQuotaMs, 12_345);
  assert.equal(account.iosPrefs.default_cache_domain, "PRIVATE");
  assert.equal(account.iosPrefs.director_prefs.density_tier, "BRIEF");
  assert.equal(account.iosPrefs.director_prefs.op_must_read, false);
  assert.equal(account.mountedTask.workflow_kind, "SSE_ORCHESTRATE_CROSS_LANG");

  const fallback = normalizeUserAccount(null);
  assert.equal(fallback.accountId, "usr_unknown");
  assert.equal(fallback.homeRegion, "Global-Region");
  assert.equal(fallback.subscriptionTier, "PRO");
  assert.equal(fallback.remainingQuotaMs, 144_000_000);
});

test("report-normalizers: strips fake charts when has_real_runs=false and normalizes real runs", () => {
  const empty = normalizeDashboardAnalytics({
    has_real_runs: false,
    latency_trend_series: [{ run_id: "fake", p95_latency_ms: 120 }],
  });
  assert.equal(empty.has_real_runs, false);
  assert.deepEqual(empty.latency_trend_series, []);
  assert.deepEqual(empty.vendor_comparison_rows, []);

  const valid = normalizeDashboardAnalytics({
    has_real_runs: true,
    kpis: {
      latest_redline_status: "WARN",
      latest_p95_latency_ms: 280,
      avg_cache_hit_rate_pct: 66.7,
    },
    latency_trend_series: [{ run_id: "run_1", label: "Baseline", p95_latency_ms: 280 }],
  });
  assert.equal(valid.has_real_runs, true);
  assert.equal(valid.kpis.latest_redline_status, "WARN");
  assert.equal(valid.kpis.latest_p95_latency_ms, 280);
  assert.equal(valid.latency_trend_series.length, 1);

  const chk = normalizeGateCheckItem({
    dimension: "SECURITY_REDLINES",
    check_id: "region_token_isolation_403",
    status: "FAIL",
  });
  assert.equal(chk.dimension, "SECURITY_REDLINES");
  assert.equal(chk.status, "FAIL");

  const metrics = normalizeTestRunMetrics({ p95_latency_ms: 240, cache_hit_rate_pct: 75 });
  assert.equal(metrics.p95_latency_ms, 240);
  assert.equal(metrics.cache_hit_rate_pct, 75);

  const suite = normalizeBaselineSuiteResponse({
    suite_runs: [{ run_id: "r1", title: "Run 1", gate_status: "PASS" }],
  });
  assert.equal(suite.suite_runs.length, 1);
  assert.equal(suite.primary_run.run_id, "r1");
});

test("url-state: reads defaults cleanly and preserves existing query parameters", () => {
  withMockWindow("http://127.0.0.1:5179/?tab=reports&report_tab=finops", (calls) => {
    assert.equal(readUrlQueryParam("report_tab", ["rd", "finops", "diff"], "rd"), "finops");
    assert.equal(readUrlQueryParam("report_tab", ["rd", "finops", "diff"], "rd"), "finops");
    assert.equal(
      readUrlQueryParam("conc_tab", ["concurrency", "redlines", "routing"], "concurrency"),
      "concurrency",
    );
    assert.equal(readOptionalUrlParam("tab"), "reports");

    writeUrlQueryParam("run", "run_123");
    assert.equal(calls.length, 1);
    assert.match(calls[0] ?? "", /tab=reports/);
    assert.match(calls[0] ?? "", /report_tab=finops/);
    assert.match(calls[0] ?? "", /run=run_123/);

    writeUrlQueryParam("run", null);
    assert.doesNotMatch(calls[1] ?? "", /run=/);

    updateUrlQueryParams({
      tab: "reports",
      report_tab: undefined,
      infra_tab: undefined,
      step: null,
    });
    assert.match(calls[2] ?? "", /report_tab=finops/);
    assert.doesNotMatch(calls[2] ?? "", /undefined/);
    assert.doesNotMatch(calls[2] ?? "", /step=/);
  });
});

test("ui-labels & concurrency-runner: speaker resolution, human labels, and post priority sorting", () => {
  assert.equal(formatActorHumanName("usr_test_bench"), "Test Bench");
  assert.equal(formatPostHumanTitle("sim_600c_12s"), "仿真样本 · 600 字 12 句");
  assert.equal(formatUnitHumanLabel("u_imp_3", "COMMENT"), "导入评论 #3");
  assert.equal(
    formatCheckHumanLabel("unknown_check", "PUBLIC Singleflight guard (observed)"),
    "公开缓存 并发合并 guard",
  );
  assert.equal(
    resolveCommentSpeakerLabel({
      voiceSlot: "COMMENT_2",
      authorLabel: "coffee_nerd",
      isOp: false,
    }),
    "coffee_nerd",
  );
  assert.equal(
    resolveCommentSpeakerLabel({
      voiceSlot: "COMMENT_1",
      authorLabel: "op_author",
      isOp: true,
    }),
    "帖主",
  );

  const posts: UserPostRecord[] = [
    {
      post_id: "pub_espresso_maintenance_01",
      owner_account_id: "usr_test_bench",
      title: "内置样例",
      source_url: "https://example.com/builtin",
      source_lang: "zh-CN",
      post_body: "built-in",
      comments: [],
      script_lines: [],
      created_at_ms: 100,
      updated_at_ms: 999,
    },
    {
      post_id: "custom_raw_only",
      owner_account_id: "usr_test_bench",
      title: "纯原文帖子",
      source_url: "https://example.com/raw",
      source_lang: "zh-CN",
      post_body: "body",
      comments: [],
      script_lines: [],
      created_at_ms: 100,
      updated_at_ms: 300,
    },
    {
      post_id: "custom_parsed",
      owner_account_id: "usr_test_bench",
      title: "已解析贴文",
      source_url: "https://example.com/parsed",
      source_lang: "zh-CN",
      post_body: "body",
      comments: [],
      parsed_units: [
        {
          unit_id: "u1",
          unit_kind: "POST_BODY",
          parent_id: null,
          is_op: true,
          author_label: "op",
          has_image: false,
          published_offset_hours: 0,
          raw_text: "hello",
          clean_text: "hello",
          kept: true,
          quality_score: 0.9,
        },
      ],
      script_lines: [],
      created_at_ms: 100,
      updated_at_ms: 200,
    },
  ];

  const sorted = sortRealPostsByPriority(posts);
  assert.deepEqual(
    sorted.map((p) => p.post_id),
    ["custom_parsed", "custom_raw_only"],
  );
  assert.equal(toUserPostSampleId("custom_parsed"), "user_post:custom_parsed");
});

test("prompt diff: computes ordered LCS line diff and handles repeated lines", () => {
  const identical = computePromptLineDiff("line1\nline2", "line1\nline2");
  assert.deepEqual(summarizePromptLineDiff(identical), { added: 0, removed: 0, changed: 0 });
  assert.deepEqual(
    identical.map((i) => i.kind),
    ["same", "same"],
  );

  const edited = computePromptLineDiff(
    "第一行规则\n\n旧约束\n\n结尾",
    "第一行规则\n\n新约束A\n新约束B\n\n结尾",
  );
  assert.deepEqual(summarizePromptLineDiff(edited), { added: 2, removed: 1, changed: 3 });
  assert.deepEqual(
    edited.map((i) => `${i.kind}:${i.text}`),
    [
      "same:第一行规则",
      "same:",
      "removed:旧约束",
      "added:新约束A",
      "added:新约束B",
      "same:",
      "same:结尾",
    ],
  );
});

test("script slots: initializes two slots, appends rotated prompt slots, and converts read-only lines", () => {
  const store: PromptsStoreResponse = {
    director: {
      active_version_id: "dir_v1",
      versions: [
        {
          version_id: "dir_v1",
          target: "director",
          label: "默认版本",
          source: "seed",
          system_prompt_body: "p1",
          change_summary: "",
          created_at_ms: 1000,
        },
        {
          version_id: "dir_v2",
          target: "director",
          label: "快节奏版",
          source: "manual",
          system_prompt_body: "p2",
          change_summary: "",
          created_at_ms: 2000,
        },
      ],
      protocol_suffix_readonly: "",
    },
    translator: {
      active_version_id: "tr_v1",
      versions: [],
      protocol_suffix_readonly: "",
    },
    benchmark_cases: [],
  };

  const sampleLine: ScriptLine = {
    line_seq: 1,
    utterance_id: "u_1",
    chapter_id: "ch_1",
    chapter_title: "主帖正文",
    utterance_kind: "SAME_LANG_VERBATIM",
    voice_slot: "OP_DEDICATED",
    emotion: "NEUTRAL",
    pause_before_ms: 350,
    display_text: "原始正文内容测试句子",
    editable_text: false,
  };

  const slots = buildInitialSlotsForPost(store, [sampleLine]);
  assert.equal(slots.length, 1);
  assert.equal(slots[0]?.slot_name, "槽位 A");
  assert.equal(slots[0]?.prompt_version_id, "dir_v1");
  assert.equal(slots[0]?.lines.length, 1);

  const slot2 = createNextScriptSlot(slots, store);
  assert.equal(slot2.slot_name, "槽位 B");
  assert.equal(slot2.prompt_version_id, "dir_v2");
  assert.equal(estimateScriptDurationMs([sampleLine]) > 1500, true);

  const editable = toEditableLinesFromSlot([sampleLine]);
  assert.equal(editable[0]?.included, true);
  assert.equal(editable[0]?.editable_text, false);

  assert.equal(makePostTargetLangKey("p1", "zh-CN"), "p1::zh-CN");
  assert.notEqual(makePostTargetLangKey("p1", "zh-CN"), makePostTargetLangKey("p1", "en-US"));

  const merged = mergeCachedScriptsIntoSlots(slots, store, [
    {
      script_id: "scr_cached_1",
      session_id: "dir_1",
      detected_source_lang: "ja-JP",
      effective_target_lang: "zh-CN",
      need_translation: true,
      override_rejected_reason: null,
      llm_vendor_used: "ds",
      fallback_to_offline: false,
      fallback_reason: null,
      prompt_version_id: "dir_v2",
      latency_ms: 1,
      usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0, reasoning_tokens: 0 },
      cost: { currency: "CNY", amount: 0 },
      guard_metrics: {},
      lines: [sampleLine],
      cache_hit: true,
      cached_at_ms: 9999,
      expires_at_ms: 999999,
    },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[1]?.prompt_version_id, "dir_v2");
  assert.equal(merged[1]?.lines.length, 1);

  const emptySlots = buildInitialSlotsForPost(store);
  const hydratedLegacy = hydrateSlotsFromSavedScriptLines(
    emptySlots,
    store,
    [
      {
        line_seq: 1,
        utterance_id: "u_saved_1",
        utterance_kind: "SAME_LANG_VERBATIM",
        voice_slot: "OP_DEDICATED",
        emotion: "EMPHATIC",
        pause_before_ms: 400,
        display_text: "从用户空间保存的历史脚本文本",
        is_op: true,
      },
    ],
    123456,
  );
  assert.equal(hydratedLegacy[0]?.lines.length, 1);
  assert.equal(hydratedLegacy[0]?.lines[0]?.editable_text, false);
  assert.equal(hydratedLegacy[0]?.lines[0]?.display_text, "从用户空间保存的历史脚本文本");

  const quickApplied = applyQuickLinesToSlot(emptySlots, "slot_a", store, [sampleLine]);
  assert.equal(quickApplied[0]?.lines.length, 1);
  assert.equal(quickApplied[0]?.lines[0]?.utterance_id, "u_1");
});

test("language detection: classifies Japanese with Kanji+Kana as ja-JP instead of zh-CN", async () => {
  assert.equal(
    detectSourceLangFromText(
      "「生徒が外国人に連れ去られそうに」で閲覧200万回超 静岡市で誤情報が拡散した背景：中日新聞しずおかWeb",
    ),
    "ja-JP",
  );
  assert.equal(detectSourceLangFromText("商用半自动意式咖啡机七年维护复盘"), "zh-CN");
  assert.equal(detectSourceLangFromText("這台商用咖啡機在台北門店運行穩定"), "zh-TW");
  assert.equal(detectSourceLangFromText("한국 커뮤니티 실측 후기"), "ko-KR");
  assert.equal(detectSourceLangFromText("SQLite WAL concurrency performance benchmark"), "en-US");

  const jpPost: UserPostRecord = {
    post_id: "jp_shizuoka_test_01",
    owner_account_id: "usr_test_bench",
    title: "「生徒が外国人に連れ去られそうに」で閲覧200万回超",
    source_url: "https://example.jp/article",
    source_lang: "zh-CN",
    post_body: "静岡市で誤情報が拡散した背景",
    comments: [],
    parsed_units: [
      {
        unit_id: "u_jp_1",
        unit_kind: "POST_BODY",
        parent_id: null,
        is_op: true,
        author_label: "op",
        has_image: false,
        published_offset_hours: 0,
        raw_text: "静岡市で誤情報が拡散した背景について",
        clean_text: "静岡市で誤情報が拡散した背景について",
        kept: true,
        quality_score: 0.95,
      },
    ],
    script_lines: [],
    created_at_ms: 100,
    updated_at_ms: 200,
  };
  const queued = await createQueuedPostFromUserPost(jpPost);
  assert.equal(queued.detectedSourceLang, "ja-JP");
});

test("ui-labels: translates raw guard reason codes into readable Chinese messages", () => {
  assert.match(
    formatTranslationGuardReasonMessage("TRANSLATION_POLARITY_OR_SPAM_RISK"),
    /语义与原文不一致|营销引流/,
  );
  assert.equal(
    formatTranslationGuardReasonMessage("UNKNOWN_GUARD_CODE_XYZ"),
    "未通过播前语义保真与合规校验",
  );
  assert.equal(formatTranslationGuardReasonMessage(""), "");
});

test("provider-form-helpers: enforces overseas vendor region lock, OpenAI badge, base_url payload, and ALL-Regions readiness", () => {
  assert.deepEqual(resolveAllowedRegionsForVendor("openai"), ["Global-Region"]);
  assert.deepEqual(resolveAllowedRegionsForVendor("gemini"), ["Global-Region"]);
  assert.deepEqual(resolveAllowedRegionsForVendor("anthropic"), ["Global-Region"]);
  assert.deepEqual(resolveAllowedRegionsForVendor("elevenlabs"), ["Global-Region"]);
  assert.deepEqual(resolveAllowedRegionsForVendor("qwen"), [
    "CN-Region",
    "Global-Region",
    "ALL-Regions",
  ]);
  assert.deepEqual(resolveAllowedRegionsForVendor("deepseek"), [
    "CN-Region",
    "Global-Region",
    "ALL-Regions",
  ]);

  const qwenTpl = {
    vendor_key: "qwen",
    display_name: "阿里云百炼 / 千问 (Qwen)",
    default_region: "CN-Region" as const,
    supports_llm: true,
    supports_tts: true,
    default_llm_protocol: "openai_compatible" as const,
    default_llm_base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
    default_tts_protocol: "dashscope_http_tts",
    default_tts_base_url: "https://maas.qianwenaiapi.com/api/v1",
    requires_app_id: false,
    requires_group_id: false,
    docs_hint: "",
    llm_models: [],
    tts_models: [],
  };
  const geminiTpl = {
    ...qwenTpl,
    vendor_key: "gemini",
    default_region: "Global-Region" as const,
    default_llm_protocol: "gemini_native" as const,
    default_llm_base_url: "https://generativelanguage.googleapis.com/v1beta",
  };
  assert.equal(isOpenAiCompatibleVendor(qwenTpl), true);
  assert.equal(isOpenAiCompatibleVendor(geminiTpl), false);
  assert.equal(isOpenAiCompatibleVendor(null), false);

  assert.equal(
    resolveInitialBaseUrl(qwenTpl, null),
    "https://maas.qianwenaiapi.com/compatible-mode/v1",
  );

  const savedLlmAndTts = buildProviderSavePayload({
    vendorKey: "qwen",
    displayName: " 千问 ",
    region: "ALL-Regions",
    apiKey: " sk-test ",
    appId: "",
    groupId: "",
    baseUrl: " https://maas.qianwenaiapi.com/compatible-mode/v1 ",
    preservedTtsBaseUrl: "https://maas.qianwenaiapi.com/api/v1",
    supportsLlm: true,
  });
  assert.deepEqual(savedLlmAndTts, {
    vendor_key: "qwen",
    display_name: "千问",
    region: "ALL-Regions",
    api_key: "sk-test",
    default_llm_base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
    default_tts_base_url: "https://maas.qianwenaiapi.com/api/v1",
  });

  const savedTtsOnly = buildProviderSavePayload({
    editingId: "prov_el_1",
    vendorKey: "elevenlabs",
    displayName: "ElevenLabs",
    region: "Global-Region",
    apiKey: "",
    appId: "",
    groupId: "",
    baseUrl: "https://api.elevenlabs.io/v1",
    preservedTtsBaseUrl: "",
    supportsLlm: false,
  });
  assert.deepEqual(savedTtsOnly, {
    id: "prov_el_1",
    vendor_key: "elevenlabs",
    display_name: "ElevenLabs",
    region: "Global-Region",
    default_tts_base_url: "https://api.elevenlabs.io/v1",
  });

  const stat = countReadyByRegion([
    { enabled: true, region: "ALL-Regions", has_api_key: true },
    { enabled: true, region: "CN-Region", has_api_key: false, linked_llm_vendor_id: "llm_1" },
    { enabled: true, region: "Global-Region", has_api_key: false },
    { enabled: false, region: "CN-Region", has_api_key: true },
  ]);
  assert.deepEqual(stat, { enabled: 3, cnReady: 2, globalReady: 2, missingKey: 1 });
});
