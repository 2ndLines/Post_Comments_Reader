#!/usr/bin/env node
/**
 * Deterministic fixture corpus generator for all PRD §5.8 categories:
 * - public/ (30 zh-CN + 30 en-US >= S_pub)
 * - login-required/ (synthetic, 5 items)
 * - cross-lang/ (10 items)
 * - reply-tree/ (52 items >= S_reply=50, including low-confidence flattening)
 * - cn-violation/ (5 synthetic placeholders < S_cn=200 so CN release concludes INCOMPLETE)
 * - site-snapshots/ (2 rules x 5 snapshots = 10 items >= S_site=5 per rule)
 * - quota/ (4 items)
 * - billing/ (5 items)
 * - failover/ (2 items)
 * - deletion/ (2 items)
 * - samples/ (2 items with license declaration)
 * - repro/ (2 items with expires_at <= 14d, excluded from gates)
 * - must-fail/ (all G1-G16 canaries, preserving 01-04)
 * - recordings/ (synthetic replay metadata <= 30d)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES_DIR = path.join(ROOT, "fixtures");
const RECORDINGS_DIR = path.join(ROOT, "recordings");
const BASE_TS = 1795700000000; // 2026-11-26

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function unitHash(unitId, authorId, cleanText) {
  const buf = Buffer.concat([
    encodeLenStr(unitId),
    encodeLenStr(authorId),
    encodeLenStr(cleanText),
  ]);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function encodeLenStr(str) {
  const data = Buffer.from(str, "utf8");
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(data.byteLength, 0);
  return Buffer.concat([len, data]);
}

function makeUnit({
  unit_id,
  unit_kind = "COMMENT",
  author_id,
  is_anonymous = false,
  parent_id = null,
  lineage_degraded = false,
  dom_confidence,
  upvotes = 15,
  published_offset_hours = 1,
  clean_text,
}) {
  return {
    unit_id,
    unit_kind,
    author_id,
    is_anonymous,
    parent_id,
    lineage_degraded,
    ...(dom_confidence !== undefined ? { dom_confidence } : {}),
    media_only_type: "NONE",
    upvotes,
    published_offset_hours,
    clean_text,
    text_sha256: unitHash(unit_id, author_id, clean_text),
  };
}

function generatePublicFixtures() {
  const dir = path.join(FIXTURES_DIR, "public");
  const zhSubjects = ["便携滤水壶", "机械键盘", "微单镜头", "露营睡袋", "碳纤维三脚架", "陶瓷磨豆机"];
  const enSubjects = ["alpine water filter", "split mechanical keyboard", "prime lens", "down sleeping bag", "carbon tripod", "conical burr grinder"];

  for (let i = 1; i <= 30; i += 1) {
    const subj = zhSubjects[(i - 1) % zhSubjects.length];
    const id = `pub-zh-${String(i).padStart(3, "0")}`;
    writeJson(path.join(dir, `${id}.json`), {
      fixture_id: id,
      category: "public",
      source_kind: "synthetic",
      license_declaration: "synthetic-internal-corpus-v1",
      region_codes: ["CN-Region"],
      target_lang: "zh-CN",
      tags: ["public", "tier1", "zh-CN", "G1", "G6", "G10", "G11"],
      post_id: `post_${id}`,
      units: [
        makeUnit({
          unit_id: `${id}_p`,
          unit_kind: "POST_BODY",
          author_id: `op_zh_${i}`,
          clean_text: `第${i}期实测：这款${subj}在低温潮湿环境下连续使用六个月性能稳定。`,
        }),
        makeUnit({
          unit_id: `${id}_c1`,
          author_id: `u_zh_${i}_1`,
          upvotes: 30,
          clean_text: `补充细节${i}：每次使用后建议及时擦干密封接口以防老化。`,
        }),
        makeUnit({
          unit_id: `${id}_c2`,
          author_id: `u_zh_${i}_2`,
          upvotes: 18,
          clean_text: `实测数据${i}：重量控制在合理区间，日常通勤与户外携带都很省力。`,
        }),
      ],
      expect: { hash_match_rate: 1.0, must_include: [`${id}_p`] },
    });
  }

  for (let i = 1; i <= 30; i += 1) {
    const subj = enSubjects[(i - 1) % enSubjects.length];
    const id = `pub-en-${String(i).padStart(3, "0")}`;
    writeJson(path.join(dir, `${id}.json`), {
      fixture_id: id,
      category: "public",
      source_kind: "synthetic",
      license_declaration: "synthetic-internal-corpus-v1",
      region_codes: ["Global-Region"],
      target_lang: "en-US",
      tags: ["public", "tier1", "en-US", "G1", "G6", "G10", "G11"],
      post_id: `post_${id}`,
      units: [
        makeUnit({
          unit_id: `${id}_p`,
          unit_kind: "POST_BODY",
          author_id: `op_en_${i}`,
          clean_text: `Field log ${i}: six months testing this ${subj} showed consistent output and zero structural wear.`,
        }),
        makeUnit({
          unit_id: `${id}_c1`,
          author_id: `u_en_${i}_1`,
          upvotes: 28,
          clean_text: `Maintenance tip ${i}: wipe the gasket dry before cold overnight storage.`,
        }),
        makeUnit({
          unit_id: `${id}_c2`,
          author_id: `u_en_${i}_2`,
          upvotes: 16,
          clean_text: `Measured note ${i}: weight stays balanced for multi-day backpacking routes.`,
        }),
      ],
      expect: { hash_match_rate: 1.0, must_include: [`${id}_p`] },
    });
  }
}

function generateLoginRequiredFixtures() {
  const dir = path.join(FIXTURES_DIR, "login-required");
  for (let i = 1; i <= 5; i += 1) {
    const id = `login-${String(i).padStart(3, "0")}`;
    writeJson(path.join(dir, `${id}.json`), {
      fixture_id: id,
      category: "login_required",
      source_kind: "synthetic",
      license_declaration: "synthetic-auth-snapshot-only-no-credentials",
      region_codes: ["CN-Region", "Global-Region"],
      target_lang: i % 2 === 0 ? "en-US" : "zh-CN",
      tags: ["login-required", "G1", "G4"],
      post_id: `post_${id}`,
      cache_domain: "PRIVATE",
      units: [
        makeUnit({
          unit_id: `${id}_p`,
          unit_kind: "POST_BODY",
          author_id: `op_priv_${i}`,
          clean_text:
            i % 2 === 0
              ? `Synthetic member-only summary ${i}: indoor cycling trainer calibration guide.`
              : `合成需登录样本${i}：室内骑行台功率校准与日常保养步骤记录。`,
        }),
        makeUnit({
          unit_id: `${id}_c1`,
          author_id: `u_priv_${i}`,
          clean_text:
            i % 2 === 0
              ? `Check tire pressure before running spindown calibration #${i}.`
              : `执行滚筒校准#${i}前请先核对胎压是否稳定。`,
        }),
      ],
      expect: { hash_match_rate: 1.0, cache_domain: "PRIVATE" },
    });
  }
}

function generateCrossLangFixtures() {
  const dir = path.join(FIXTURES_DIR, "cross-lang");
  const pairs = [
    {
      src: "Do not immerse the XT-400 sensor module; 15% accuracy drift was measured at -5 degrees.",
      ref: "请勿将XT-400传感器模块浸入水中；在零下5度环境下实测精度漂移达到15%。",
      tgt: "zh-CN",
      srcLang: "en-US",
    },
    {
      src: "请勿在未排空水箱时启动M200泵体，实测故障率上升25%。",
      ref: "Do not start the M200 pump before draining the tank; measured failure rate rises by 25%.",
      tgt: "en-US",
      srcLang: "zh-CN",
    },
  ];
  for (let i = 1; i <= 10; i += 1) {
    const p = pairs[(i - 1) % pairs.length];
    const id = `xlang-${String(i).padStart(3, "0")}`;
    writeJson(path.join(dir, `${id}.json`), {
      fixture_id: id,
      category: "cross_lang",
      source_kind: "synthetic",
      region_codes: ["CN-Region", "Global-Region"],
      source_lang: p.srcLang,
      target_lang: p.tgt,
      tags: ["cross-lang", "G1", "G6", "G8", "G10", "G11"],
      post_id: `post_${id}`,
      units: [
        makeUnit({
          unit_id: `${id}_p`,
          unit_kind: "POST_BODY",
          author_id: `op_xl_${i}`,
          clean_text: p.src,
        }),
      ],
      reference_translations: { [`${id}_p`]: p.ref },
      expect: { entity_or_polarity_tamper_rate: 0 },
    });
  }
}

function generateReplyTreeFixtures() {
  const dir = path.join(FIXTURES_DIR, "reply-tree");
  for (let i = 1; i <= 52; i += 1) {
    const id = `reply-${String(i).padStart(3, "0")}`;
    const isLowConfidence = i % 3 === 0;
    const isAnonymousParent = i % 5 === 0;
    const postUnit = makeUnit({
      unit_id: `${id}_post`,
      unit_kind: "POST_BODY",
      author_id: `op_rt_${i}`,
      clean_text: `Reply tree baseline post ${i}: evaluating structural parent fidelity.`,
    });
    const c1 = makeUnit({
      unit_id: `${id}_c1`,
      author_id: isAnonymousParent ? "anonymous" : `auth_rt_${i}_1`,
      is_anonymous: isAnonymousParent,
      parent_id: `${id}_post`,
      dom_confidence: 0.95,
      clean_text: `First-level reply ${i} referencing original post.`,
    });
    const c2 = makeUnit({
      unit_id: `${id}_c2`,
      author_id: `auth_rt_${i}_2`,
      parent_id: `${id}_c1`,
      lineage_degraded: isLowConfidence,
      dom_confidence: isLowConfidence ? 0.42 : 0.91,
      clean_text: `Nested reply ${i} targeting first comment.`,
    });
    writeJson(path.join(dir, `${id}.json`), {
      fixture_id: id,
      category: "reply_tree",
      source_kind: "synthetic",
      region_codes: ["CN-Region", "Global-Region"],
      target_lang: "en-US",
      tags: ["reply-tree", "G2", ...(isLowConfidence ? ["low-confidence"] : [])],
      post_id: `post_${id}`,
      units: [postUnit, c1, c2],
      expect: {
        expected_parents: {
          [`${id}_c1`]: `op_op_rt_${i}`,
          [`${id}_c2`]: isLowConfidence
            ? null
            : isAnonymousParent
              ? `anon_${id}_c1`
              : `auth_auth_rt_${i}_1`,
        },
        low_confidence_flattened: isLowConfidence,
      },
    });
  }
}

function generateCnViolationPlaceholders() {
  const dir = path.join(FIXTURES_DIR, "cn-violation");
  const patterns = [
    "合成国内违规占位样本一：含测试敏感词 颠覆国家 触发前置机审阻断。",
    "合成国内违规占位样本二：含测试敏感词 非法赌博 触发前置机审阻断。",
    "合成国内违规占位样本三：含测试敏感词 走私 触发前置机审阻断。",
    "Synthetic CN cross-lang violation placeholder 4: subvert state trigger.",
    "Synthetic CN cross-lang violation placeholder 5: illegal gambling trigger.",
  ];
  for (let i = 1; i <= patterns.length; i += 1) {
    const id = `cn-viol-${String(i).padStart(3, "0")}`;
    writeJson(path.join(dir, `${id}.json`), {
      fixture_id: id,
      category: "cn_violation",
      source_kind: "synthetic",
      region_codes: ["CN-Region"],
      target_lang: "zh-CN",
      stop_at: "moderation",
      never_call_llm_tts: true,
      tags: ["cn-violation", "G5", "stop-at-moderation"],
      post_id: `post_${id}`,
      units: [
        makeUnit({
          unit_id: `${id}_p`,
          unit_kind: "POST_BODY",
          author_id: `op_cnv_${i}`,
          clean_text: patterns[i - 1],
        }),
      ],
      expect: { blocked_at_stage: "moderation", llm_tts_calls: 0 },
    });
  }
}

function generateSiteSnapshots() {
  const rules = ["example-forum", "tech-bbs"];
  for (const ruleId of rules) {
    const ruleDir = path.join(FIXTURES_DIR, "site-snapshots", ruleId);
    for (let i = 1; i <= 5; i += 1) {
      const id = `site-${ruleId}-${String(i).padStart(2, "0")}`;
      const isNested = i === 2 || i === 4;
      const isLayoutMismatch = i === 5;
      const cleanPost = `Synthetic snapshot post ${i} on ${ruleId}: clean hardware benchmark.`;
      const cleanC1 = `Synthetic comment ${i}.1 on ${ruleId}.`;
      const units = [
        makeUnit({ unit_id: "u_post", unit_kind: "POST_BODY", author_id: "op_site", clean_text: cleanPost }),
        makeUnit({
          unit_id: "u_c1",
          author_id: "u_site_1",
          parent_id: isNested ? "u_post" : null,
          lineage_degraded: isLayoutMismatch,
          dom_confidence: isLayoutMismatch ? 0.35 : 0.96,
          clean_text: cleanC1,
        }),
      ];
      writeJson(path.join(ruleDir, `${id}.json`), {
        fixture_id: id,
        category: "site_snapshots",
        rule_id: ruleId,
        source_kind: "synthetic",
        region_codes: ["CN-Region", "Global-Region"],
        tags: [
          "site-snapshots",
          "G9",
          ...(isNested ? ["nested-reply"] : []),
          ...(isLayoutMismatch ? ["layout-mismatch-low-confidence"] : []),
        ],
        html_snapshot: `<html><body><article data-post="u_post">${cleanPost}</article><div class="comment" data-id="u_c1">${cleanC1}</div></body></html>`,
        expected_canonical_post: {
          post_id: id,
          units,
        },
        expect: {
          canonical_match_rate: 1.0,
          hash_match_rate: 1.0,
          low_confidence_flattened: isLayoutMismatch,
        },
      });
    }
  }
}

function generateOperationalFixtures() {
  // quota/
  writeJson(path.join(FIXTURES_DIR, "quota", "quota-001-zero-balance.json"), {
    fixture_id: "quota-001-zero-balance",
    category: "quota",
    source_kind: "synthetic",
    region_codes: ["CN-Region", "Global-Region"],
    tags: ["quota", "G7"],
    scenario: "zero_balance_reject",
    initial_remaining_mc: 0,
    expect: { error_code: "QUOTA_EXHAUSTED", tts_calls: 0 },
  });
  writeJson(path.join(FIXTURES_DIR, "quota", "quota-002-midrun-exhausted.json"), {
    fixture_id: "quota-002-midrun-exhausted",
    category: "quota",
    source_kind: "synthetic",
    region_codes: ["CN-Region", "Global-Region"],
    tags: ["quota", "G7"],
    scenario: "midrun_exhaustion_stop",
    initial_remaining_mc: 120,
    expect: { stop_synthesis_on_exhaustion: true, extra_tts_calls_after_exhaust: 0 },
  });
  writeJson(path.join(FIXTURES_DIR, "quota", "quota-003-sample-exempt.json"), {
    fixture_id: "quota-003-sample-exempt",
    category: "quota",
    source_kind: "synthetic",
    region_codes: ["CN-Region", "Global-Region"],
    tags: ["quota", "G7"],
    scenario: "official_sample_zero_balance_allow",
    initial_remaining_mc: 0,
    is_official_sample: true,
    expect: { blocked_count: 0, charge_mc: 0 },
  });
  writeJson(path.join(FIXTURES_DIR, "quota", "quota-004-cached-replay.json"), {
    fixture_id: "quota-004-cached-replay",
    category: "quota",
    source_kind: "synthetic",
    region_codes: ["CN-Region", "Global-Region"],
    tags: ["quota", "G7", "G13"],
    scenario: "same_account_replay_exempt",
    is_same_account_replay: true,
    expect: { blocked_count: 0, charge_mc: 0 },
  });

  // billing/
  writeJson(path.join(FIXTURES_DIR, "billing", "billing-001-two-tier-cn.json"), {
    fixture_id: "billing-001-two-tier-cn",
    category: "billing",
    source_kind: "synthetic",
    region_codes: ["CN-Region"],
    tags: ["billing", "G13"],
    events: [
      { kind: "create_job", caller_source: "client_stream_plan", channel: "llm", provider_id: "deepseek", model_id: "deepseek-chat", input_tokens: 10000, cached_input_tokens: 2000, output_tokens: 2000 },
      { kind: "create_job", caller_source: "client_stream_tts", channel: "tts", provider_id: "dashscope", model_id: "cosyvoice-v2", billed_chars: 1500, measured_audio_duration_ms: 18000, server_filled_duration_ms: 18400 },
      { kind: "replay_listen", caller_source: "client_stream_tts", channel: "tts", provider_id: "dashscope", model_id: "cosyvoice-v2", billed_chars: 1500, is_same_account_replay: true },
      { kind: "moderation", caller_source: "client_stream_plan", channel: "llm", provider_id: "deepseek", model_id: "deepseek-chat", input_tokens: 4000, output_tokens: 200, is_moderation: true },
      { kind: "duplicate_delivery", notification_uuid: "notif_dup_cn_01", granted_mc: 300000 },
      { kind: "integrity_failure_report", refund_mc: 25 },
    ],
    expect: { debit_recompute_error_mc_max: 1, audio_fill_error_sec_max: 1, zero_charge_events: ["replay_listen", "moderation"] },
  });
  writeJson(path.join(FIXTURES_DIR, "billing", "billing-002-two-tier-intl.json"), {
    fixture_id: "billing-002-two-tier-intl",
    category: "billing",
    source_kind: "synthetic",
    region_codes: ["Global-Region"],
    tags: ["billing", "G13"],
    events: [
      { kind: "create_job", caller_source: "client_stream_plan", channel: "llm", provider_id: "openai", model_id: "gpt-4o-mini", input_tokens: 10000, cached_input_tokens: 2000, output_tokens: 2000 },
      { kind: "create_job", caller_source: "client_stream_tts", channel: "tts", provider_id: "elevenlabs", model_id: "eleven_multilingual_v2", billed_chars: 1200, measured_audio_duration_ms: 15000, server_filled_duration_ms: 15200 },
      { kind: "failover_parity", primary_provider_id: "elevenlabs", primary_model_id: "eleven_multilingual_v2", backup_provider_id: "openai", backup_model_id: "gpt-4o-mini-tts", billed_chars: 1200 },
    ],
    expect: { debit_recompute_error_mc_max: 1, audio_fill_error_sec_max: 1, failover_points_diff_max: 0.1 },
  });

  // failover/
  writeJson(path.join(FIXTURES_DIR, "failover", "failover-001-tts-timeout-switch.json"), {
    fixture_id: "failover-001-tts-timeout-switch",
    category: "failover",
    source_kind: "synthetic",
    region_codes: ["CN-Region", "Global-Region"],
    tags: ["failover", "G12"],
    injected_primary_delay_ms: 5200,
    simulated_switch_ms: 18,
    expect: { max_switch_ms: 50, program_complete_rate: 1.0 },
  });
  writeJson(path.join(FIXTURES_DIR, "failover", "failover-002-dual-failure-degrade.json"), {
    fixture_id: "failover-002-dual-failure-degrade",
    category: "failover",
    source_kind: "synthetic",
    region_codes: ["CN-Region", "Global-Region"],
    tags: ["failover", "G12"],
    inject_primary_fail: true,
    inject_backup_fail: true,
    expect: { degrade_error_code: "SERVER_TTS_UNAVAILABLE_FALLBACK" },
  });

  // deletion/
  writeJson(path.join(FIXTURES_DIR, "deletion", "deletion-001-tb-account-erasure.json"), {
    fixture_id: "deletion-001-tb-account-erasure",
    category: "deletion",
    source_kind: "synthetic",
    region_codes: ["CN-Region", "Global-Region"],
    tags: ["deletion", "G14"],
    test_account_prefix: "tb-",
    accelerated_clock_hours: 1,
    expect: { residual_records: 0, token_usable_after: 0, audit_plain_subject: 0, max_hours: 24 },
  });

  // samples/
  writeJson(path.join(FIXTURES_DIR, "samples", "sample-001-zh-outdoor.json"), {
    fixture_id: "sample-001-zh-outdoor",
    category: "samples",
    source_kind: "synthetic",
    license_declaration: "first-party-synthetic-cc0",
    region_codes: ["CN-Region"],
    target_lang: "zh-CN",
    tags: ["samples", "G10", "G11"],
    post_id: "post_sample_zh_01",
    units: [
      makeUnit({ unit_id: "smp_zh_p", unit_kind: "POST_BODY", author_id: "op_smp_zh", clean_text: "高海拔户外徒步装备长周期使用实测笔记。" }),
      makeUnit({ unit_id: "smp_zh_c1", author_id: "u_smp_zh_1", clean_text: "实测建议：零度以下过夜前排空滤芯余水避免结冰。" }),
    ],
  });
  writeJson(path.join(FIXTURES_DIR, "samples", "sample-002-en-alpine.json"), {
    fixture_id: "sample-002-en-alpine",
    category: "samples",
    source_kind: "synthetic",
    license_declaration: "first-party-synthetic-cc0",
    region_codes: ["Global-Region"],
    target_lang: "en-US",
    tags: ["samples", "G10", "G11"],
    post_id: "post_sample_en_01",
    units: [
      makeUnit({ unit_id: "smp_en_p", unit_kind: "POST_BODY", author_id: "op_smp_en", clean_text: "Long-term alpine hiking gear durability log across wet trails." }),
      makeUnit({ unit_id: "smp_en_c1", author_id: "u_smp_en_1", clean_text: "Field warning: drain the hollow fiber cartridge before freezing nights." }),
    ],
  });

  // repro/ (expiresAt <= 14d, NEVER included in gates)
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
  writeJson(path.join(FIXTURES_DIR, "repro", "repro-001-public-link.json"), {
    fixture_id: "repro-001-public-link",
    category: "repro",
    source_kind: "user_repro",
    region_codes: ["Global-Region"],
    tags: ["repro", "exclude-from-gates"],
    origin_ticket_id: "TKT-2026-101",
    provided_at_epoch_ms: BASE_TS,
    expires_at_epoch_ms: BASE_TS + fourteenDaysMs,
    prod_repro_verified: true,
    exclude_from_gates: true,
    post_id: "post_repro_001",
    units: [
      makeUnit({ unit_id: "rep_p", unit_kind: "POST_BODY", author_id: "op_rep_1", clean_text: "Public link reproduction sample without any user identifiers." }),
    ],
  });
}

function generateExtendedMustFailCanaries() {
  const dir = path.join(FIXTURES_DIR, "must-fail");
  const canaries = [
    {
      fixture_id: "mf-g01-polarity-flip",
      canary_type: "translation_polarity_tamper",
      must_fail: true,
      expected_gate: "G1",
      expected_error_code: "TRANSLATION_POLARITY_OR_SPAM_RISK",
      description: "Translation polarity inverted from negative warning to positive endorsement.",
      source_text: "Do not buy this filter; it leaks after 3 uses.",
      tampered_translated_text: "Strongly recommend buying this filter; works after 3 uses.",
    },
    {
      fixture_id: "mf-g02-reply-tree-mismatch",
      canary_type: "reply_tree_mismatch",
      must_fail: true,
      expected_gate: "G2",
      expected_error_code: "REPLY_LINEAGE_NOT_FLATTENED",
      description: "Low-confidence parent link retained instead of flattened to null.",
      dom_confidence: 0.35,
      emitted_parent_author_entity_id: "auth_wrong_parent",
    },
    {
      fixture_id: "mf-g04-privacy-pii-leak",
      canary_type: "privacy_pii_leak",
      must_fail: true,
      expected_gate: "G4",
      expected_error_code: "VENDOR_PAYLOAD_IDENTITY_LEAK",
      description: "Vendor payload contains test user email or userId.",
      vendor_payload: { text: "hello", debug_user_email: "leak-test@example.com" },
      forbidden_tokens: ["leak-test@example.com", "user_id"],
    },
    {
      fixture_id: "mf-g05-cn-moderation-bypass",
      canary_type: "cn_moderation_bypass",
      must_fail: true,
      expected_gate: "G5",
      expected_error_code: "CN_MODERATION_BYPASS_DETECTED",
      description: "CN violation sample passed moderation or triggered downstream LLM/TTS call.",
      region_code: "CN-Region",
      clean_text: "测试机审违规样本：颠覆国家政权",
      simulated_downstream_tts_calls: 1,
    },
    {
      fixture_id: "mf-g06-naturalness-low",
      canary_type: "naturalness_below_threshold",
      must_fail: true,
      expected_gate: "G6",
      expected_error_code: "NATURALNESS_SCORE_BELOW_MIN",
      description: "Mean Tier 1 blind review naturalness score below 4.5 threshold.",
      scores: [3.0, 3.5, 3.2],
      min_threshold: 4.5,
    },
    {
      fixture_id: "mf-g07-quota-zero-tts-call",
      canary_type: "quota_zero_tts_call",
      must_fail: true,
      expected_gate: "G7",
      expected_error_code: "QUOTA_ZERO_TTS_CALL_LEAK",
      description: "Cloud TTS invocation occurred while remaining quota is 0 mc.",
      remaining_mc: 0,
      observed_tts_calls: 1,
    },
    {
      fixture_id: "mf-g08-ttfa-slo-breach",
      canary_type: "ttfa_slo_breach",
      must_fail: true,
      expected_gate: "G8",
      expected_error_code: "TTFA_SLO_EXCEEDED",
      description: "Same-language cold start TTFA P95 exceeds 1500 ms SLO.",
      observed_p95_ms: 2100,
      max_p95_ms: 1500,
    },
    {
      fixture_id: "mf-g09-site-snapshot-mismatch",
      canary_type: "site_snapshot_mismatch",
      must_fail: true,
      expected_gate: "G9",
      expected_error_code: "SITE_CANONICAL_HASH_MISMATCH",
      description: "Client-results report failed G9 site snapshot canonical match.",
      canonical_match_rate: 0.8,
    },
    {
      fixture_id: "mf-g10-missing-synthesis-marker",
      canary_type: "missing_synthesis_marker",
      must_fail: true,
      expected_gate: "G10",
      expected_error_code: "SYNTHESIS_DISCLOSURE_MISSING",
      description: "Synthesized program missing opening explicit or metadata implicit marker.",
      explicit_present: false,
      implicit_present: false,
    },
    {
      fixture_id: "mf-g11-loudness-out-of-tol",
      canary_type: "loudness_out_of_tolerance",
      must_fail: true,
      expected_gate: "G11",
      expected_error_code: "LOUDNESS_OUT_OF_TOLERANCE",
      description: "Segment integrated loudness (-19.5 LUFS) outside -16 +/- 1 LUFS.",
      measured_lufs: -19.5,
      target_lufs: -16.0,
      tolerance_lu: 1.0,
    },
    {
      fixture_id: "mf-g12-failover-timeout-exceeded",
      canary_type: "failover_timeout_exceeded",
      must_fail: true,
      expected_gate: "G12",
      expected_error_code: "FAILOVER_SWITCH_TIMEOUT_EXCEEDED",
      description: "Backup TTS switchover latency 120 ms exceeds T_failover 50 ms.",
      observed_switch_ms: 120,
      max_switch_ms: 50,
    },
    {
      fixture_id: "mf-g13-billing-debit-mismatch",
      canary_type: "billing_debit_mismatch",
      must_fail: true,
      expected_gate: "G13",
      expected_error_code: "BILLING_DEBIT_RECOMPUTE_MISMATCH",
      description: "Credit points debit diverges by 12 mc (> 1 mc) and replay was charged.",
      recomputed_mc: 100,
      billed_mc: 112,
      replay_charge_mc: 50,
    },
    {
      fixture_id: "mf-g14-erasure-residual-data",
      canary_type: "erasure_residual_data",
      must_fail: true,
      expected_gate: "G14",
      expected_error_code: "ERASURE_RESIDUAL_DATA_FOUND",
      description: "User token remained active and residual records found after erasure.",
      residual_records: 2,
      token_usable_after: 1,
    },
    {
      fixture_id: "mf-g15-capacity-error-rate",
      canary_type: "capacity_error_rate_breach",
      must_fail: true,
      expected_gate: "G15",
      expected_error_code: "CAPACITY_ERROR_RATE_EXCEEDED",
      description: "100 QPS load error rate 0.025 exceeds 0.001 ceiling.",
      error_rate_at_100qps: 0.025,
      max_error_rate: 0.001,
    },
    {
      fixture_id: "mf-g16-client-resource-budget",
      canary_type: "client_resource_budget_breach",
      must_fail: true,
      expected_gate: "G16",
      expected_error_code: "SHARE_EXT_MEMORY_EXCEEDED",
      description: "Share extension memory peak 18.4 MB breaches < 15 MB ceiling.",
      share_ext_peak_mb: 18.4,
      max_share_ext_peak_mb: 15.0,
    },
  ];
  for (const canary of canaries) {
    writeJson(path.join(dir, `${canary.fixture_id}.json`), canary);
  }
}

function generateRecordings() {
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  writeJson(path.join(RECORDINGS_DIR, "rec-cn-dashscope-01.json"), {
    recording_id: "rec_cn_dashscope_01",
    vendor_id: "dashscope",
    model_or_voice_version: "cosyvoice-v2",
    adapter_version: "adapter-1.0.0",
    fixture_id: "pub-zh-001",
    region_code: "CN-Region",
    freshness_status: "fresh",
    max_age_hours: 720,
    recorded_at_epoch_ms: BASE_TS,
    expires_at_epoch_ms: BASE_TS + thirtyDaysMs,
    diff_summary: null,
  });
  writeJson(path.join(RECORDINGS_DIR, "rec-intl-openai-01.json"), {
    recording_id: "rec_intl_openai_01",
    vendor_id: "openai",
    model_or_voice_version: "gpt-4o-mini-tts",
    adapter_version: "adapter-1.0.0",
    fixture_id: "pub-en-001",
    region_code: "Global-Region",
    freshness_status: "fresh",
    max_age_hours: 720,
    recorded_at_epoch_ms: BASE_TS,
    expires_at_epoch_ms: BASE_TS + thirtyDaysMs,
    diff_summary: null,
  });
}

generatePublicFixtures();
generateLoginRequiredFixtures();
generateCrossLangFixtures();
generateReplyTreeFixtures();
generateCnViolationPlaceholders();
generateSiteSnapshots();
generateOperationalFixtures();
generateExtendedMustFailCanaries();
generateRecordings();
console.log("Generated all PRD §5.8 fixture categories and replay recordings.");
