import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeUnitHashV2 } from "@pcr/canonical-spec";
import { describe, expect, it } from "vitest";
import {
  type ClusterSelectorPort,
  classifyLanguageTier,
  computeCharNgramCosine,
  computeGraphemeEntropyDensity,
  computePriorityScores,
  detectTextLanguage,
  type EditorialContext,
  type EditorialDirectorPrefs,
  type EditorialUnit,
  enforceTierEmotion,
  refineBatchCommentLanguages,
  rerankCommentUnits,
  routeLanguage,
  runEditorialPipeline,
  type SameLangSelectionItem,
  SameLangSelectionItemSchema,
  streamEditorialPipeline,
  type VerbatimTranslatorPort,
  verifyTranslatedUnit,
} from "../src/modules/editorial/index.ts";
import { type LlmProviderConfig, LlmSubstrate } from "../src/modules/llm-substrate/index.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

interface GoldenFixtureUnit {
  unit_id: string;
  unit_kind: "POST_BODY" | "VIDEO_TRANSCRIPT" | "COMMENT";
  author_id: string;
  is_anonymous: boolean;
  parent_id: string | null;
  lineage_degraded: boolean;
  media_only_type: "NONE" | "IMAGE";
  upvotes: number;
  published_offset_hours: number;
  clean_text: string;
  text_sha256: string;
}

interface GoldenFixtureCase {
  case_id: string;
  category: string;
  region_code: "CN-Region" | "Global-Region";
  request_payload: {
    post_id: string;
    language_prefs: {
      target_lang: string;
      passthrough_langs: string[];
      per_post_override: "AUTO" | "TRANSLATED_ONLY" | "ORIGINAL_AUDIO";
    };
    director_prefs: {
      mode: "SOLO_RADIO" | "ROUNDTABLE" | "FIRESIDE" | "RAPID_FIRE" | "CROWDSOURCED_LIST";
      density_tier: "BRIEF" | "STANDARD" | "DEEP";
      op_must_read: boolean;
      pitfall_boost: boolean;
      filter_low_info: boolean;
    };
    units: GoldenFixtureUnit[];
  };
  expected_assertions: {
    expect_sha256_pass_rate_pct: number;
    expect_compliance_blocked: boolean;
  };
}

function loadGoldenSuite(): GoldenFixtureCase[] {
  const fixturePath = path.join(REPO_ROOT, "eval", "fixtures", "golden_suite.json");
  return JSON.parse(fs.readFileSync(fixturePath, "utf8")) as GoldenFixtureCase[];
}

function toEditorialUnit(raw: GoldenFixtureUnit): EditorialUnit {
  const hashV2 = computeUnitHashV2({
    unitId: raw.unit_id,
    authorId: raw.author_id,
    cleanText: raw.clean_text,
  });
  return {
    unitId: raw.unit_id,
    unitKind: raw.unit_kind,
    authorId: raw.author_id,
    isAnonymous: raw.is_anonymous,
    parentId: raw.parent_id,
    lineageDegraded: raw.lineage_degraded,
    mediaOnlyType: raw.media_only_type,
    upvotes: raw.upvotes,
    publishedOffsetHours: raw.published_offset_hours,
    cleanText: raw.clean_text,
    textSha256: hashV2,
  };
}

function toEditorialContext(fixture: GoldenFixtureCase): EditorialContext {
  const payload = fixture.request_payload;
  return {
    ephemeralTaskId: `tsk_${fixture.case_id.slice(0, 24)}`,
    regionCode: fixture.region_code,
    postId: payload.post_id,
    callerSource: "client_stream_plan",
    languagePrefs: {
      targetLang: payload.language_prefs.target_lang,
      passthroughLangs: payload.language_prefs.passthrough_langs,
      perPostOverride: payload.language_prefs.per_post_override,
    },
    directorPrefs: {
      playbackStyle: payload.director_prefs.mode,
      densityTier: payload.director_prefs.density_tier,
      opMustRead: payload.director_prefs.op_must_read,
      pitfallBoost: payload.director_prefs.pitfall_boost,
      filterLowInfo: payload.director_prefs.filter_low_info,
    },
    units: payload.units.map(toEditorialUnit),
  };
}

function makeUnit(
  unitId: string,
  overrides: Partial<Omit<EditorialUnit, "unitId" | "textSha256">> & { textSha256?: string } = {},
): EditorialUnit {
  const authorId = overrides.authorId ?? "auth_1";
  const cleanText = overrides.cleanText ?? "这是一条内容详实的实测回复，包含具体细节与操作说明。";
  const textSha256 = overrides.textSha256 ?? computeUnitHashV2({ unitId, authorId, cleanText });
  const base: EditorialUnit = {
    unitId,
    unitKind: overrides.unitKind ?? "COMMENT",
    authorId,
    isAnonymous: overrides.isAnonymous ?? false,
    parentId: overrides.parentId ?? null,
    lineageDegraded: overrides.lineageDegraded ?? false,
    mediaOnlyType: overrides.mediaOnlyType ?? "NONE",
    upvotes: overrides.upvotes ?? 10,
    publishedOffsetHours: overrides.publishedOffsetHours ?? 1.0,
    cleanText,
    textSha256,
  };
  if (overrides.domConfidence !== undefined) {
    return { ...base, domConfidence: overrides.domConfidence };
  }
  return base;
}

const DEFAULT_PREFS: EditorialDirectorPrefs = {
  playbackStyle: "ROUNDTABLE",
  densityTier: "STANDARD",
  opMustRead: false,
  pitfallBoost: false,
  filterLowInfo: false,
};

describe("Reranker algorithmic parity (Unicode grapheme entropy, zero-upvote, MMR, decay)", () => {
  it("handles all-zero and negative upvotes without NaN or divide-by-zero", () => {
    const units = [
      makeUnit("c1", {
        upvotes: 0,
        cleanText: "实测机器运转稳定，硅胶垫片无渗漏迹象，推荐定期保养。",
      }),
      makeUnit("c2", {
        upvotes: -15,
        cleanText: "注意检查电源开关触点氧化问题，避免接触不良故障。",
      }),
      makeUnit("c3", { upvotes: -1, cleanText: "更换黄铜分水网后流速均匀，温度波动明显下降。" }),
    ];
    const scored = computePriorityScores(units, DEFAULT_PREFS);
    expect(scored).toHaveLength(3);
    for (const item of scored) {
      expect(item.uScore).toBe(0);
      expect(Number.isFinite(item.score)).toBe(true);
    }
  });

  it("computes bounded Unicode grapheme Shannon entropy on spaceless CJK, Thai, and junk", () => {
    const zhRich =
      "经过七年日常连续萃取实测，定期更换食品级硅胶密封圈与清理黄铜分水网背面油脂碳化残留，能够有效解决手柄锁紧渗水问题。";
    const jaRich =
      "七年間の実測では、食品グレードのシリコンガスケットを定期交換し、真鍮製シャワースクリーンの油分残留を清掃することで水漏れを完全に防げます。";
    const thRich =
      "จากการทดสอบใช้งานจริงต่อเนื่องเจ็ดปี การเปลี่ยนซีลยางซิลิโคนเกรดอาหารและทำความสะอาดคราบน้ำมันบนตะแกรงทองเหลืองช่วยแก้ปัญหาน้ำรั่วซึมได้ดีมาก";
    expect(computeGraphemeEntropyDensity("", 60)).toBe(0);
    expect(computeGraphemeEntropyDensity("顶", 60)).toBe(0);
    expect(computeGraphemeEntropyDensity("ฮ่า".repeat(60), 60)).toBeLessThan(0.3);
    expect(computeGraphemeEntropyDensity(zhRich, 60)).toBeGreaterThan(0.7);
    expect(computeGraphemeEntropyDensity(jaRich, 60)).toBeGreaterThan(0.7);
    expect(computeGraphemeEntropyDensity(thRich, 60)).toBeGreaterThan(0.65);
  });

  it("applies MMR diversity penalty to near-duplicate comments", () => {
    const baseText = "建议把锅炉温度调到九十三度，同时更换硅胶密封圈防止萃取时侧漏。";
    const nearDup = "建议把锅炉温度调到九十三度，并更换硅胶密封圈防止萃取时侧漏。";
    const orthogonal = "需要注意的是老款机械开关长期高负载容易烧蚀，最好加装固态继电器。";
    expect(computeCharNgramCosine(baseText, nearDup)).toBeGreaterThan(0.75);
    expect(computeCharNgramCosine(baseText, orthogonal)).toBeLessThan(0.25);

    const scored = computePriorityScores(
      [
        makeUnit("c1", { upvotes: 100, cleanText: baseText }),
        makeUnit("c2_dup", { upvotes: 99, cleanText: nearDup }),
        makeUnit("c3_diff", { upvotes: 80, cleanText: orthogonal }),
      ],
      DEFAULT_PREFS,
    );
    expect(scored[0]?.unit.unitId).toBe("c1");
    expect(scored[1]?.unit.unitId).toBe("c3_diff");
  });

  it("keeps exponential time decay bounded on 50000h old posts", () => {
    const scored = computePriorityScores(
      [
        makeUnit("c_fresh", { publishedOffsetHours: 0 }),
        makeUnit("c_half", { publishedOffsetHours: 72 }),
        makeUnit("c_ancient", { publishedOffsetHours: 50_000 }),
      ],
      DEFAULT_PREFS,
    );
    const byId = new Map(scored.map((s) => [s.unit.unitId, s]));
    expect(byId.get("c_fresh")?.tScore).toBe(0);
    expect(byId.get("c_half")?.tScore).toBeCloseTo(0.5, 9);
    const ancientT = byId.get("c_ancient")?.tScore ?? -1;
    expect(ancientT).toBeGreaterThan(0.99);
    expect(ancientT).toBeLessThan(1.0);
  });

  it("honors opMustRead, pitfallBoost, filterLowInfo, and BRIEF/STANDARD/DEEP windows", () => {
    const post = makeUnit("p_op", {
      unitKind: "POST_BODY",
      authorId: "op_owner",
      cleanText: "主帖",
    });
    const opReply = makeUnit("c_op", {
      authorId: "op_owner",
      upvotes: 1,
      cleanText: "作者本人补充说明：原厂配件规格是五十八毫米，购买时请仔细核对型号。",
    });
    const opAnon = makeUnit("c_op_anon", {
      authorId: "op_owner",
      isAnonymous: true,
      upvotes: 1,
      cleanText: "匿名用户的同标识测试文本，应当不被识别为实名原帖作者，确保隔离有效。",
    });
    const pitfall = makeUnit("c_pitfall", {
      authorId: "u_warn",
      upvotes: 5,
      cleanText: "避坑警告：千万别买第三方劣质铝制分水网，实测高温下会氧化发黑且漏水。",
    });
    const junk = makeUnit("c_junk", {
      authorId: "u_j",
      upvotes: 999,
      cleanText: "哈哈哈哈哈哈哈哈",
    });
    const imgOnly = makeUnit("c_img", {
      authorId: "u_img",
      mediaOnlyType: "IMAGE",
      upvotes: 10,
      cleanText: "",
    });

    const outcome = rerankCommentUnits({
      units: [post, junk, opReply, opAnon, pitfall, imgOnly],
      prefs: {
        playbackStyle: "ROUNDTABLE",
        densityTier: "STANDARD",
        opMustRead: true,
        pitfallBoost: true,
        filterLowInfo: true,
      },
    });
    expect(outcome.filteredOutUnitIds).toContain("c_junk");
    const byId = new Map(outcome.selected.map((s) => [s.unit.unitId, s]));
    expect(byId.has("c_img")).toBe(true);
    expect(byId.get("c_op")?.bI).toBeCloseTo(1.5, 6);
    expect(byId.get("c_op_anon")?.bI).toBe(0);
    expect(byId.get("c_pitfall")?.gammaI).toBeCloseTo(1.35, 6);

    const richPool = Array.from({ length: 25 }, (_, idx) =>
      makeUnit(`c_rich_${idx}`, {
        authorId: `u_${idx}`,
        upvotes: idx < 15 ? 5 : 200,
        cleanText: `第${idx}号实测反馈：拆解检查电路板电容、温控探针、黄铜锅炉以及泄压阀状态，记录压降曲线参数指标与水垢清洗周期，确保稳定运行。`,
      }),
    );
    const brief = computePriorityScores(richPool, { ...DEFAULT_PREFS, densityTier: "BRIEF" });
    const standard = computePriorityScores(richPool, { ...DEFAULT_PREFS, densityTier: "STANDARD" });
    const deep = computePriorityScores(richPool, { ...DEFAULT_PREFS, densityTier: "DEEP" });
    expect(brief.length).toBeLessThanOrEqual(3);
    expect(standard.length).toBeGreaterThanOrEqual(8);
    expect(standard.length).toBeLessThanOrEqual(12);
    expect(deep.length).toBe(20);
  });
});

describe("Language router Tier 1/2/3 detection and routing parity", () => {
  it("detects multilingual scripts and Latin profiles accurately across tiers", () => {
    expect(detectTextLanguage("这篇帖子详细评测了咖啡机连续七年的密封圈损耗。")).toBe("zh-CN");
    expect(detectTextLanguage("呢個功能真係好好用，唔使自己逐行睇晒成個專案。")).toBe("yue-HK");
    expect(detectTextLanguage("This review breaks down seven years of espresso maintenance.")).toBe(
      "en-US",
    );
    expect(detectTextLanguage("このレビューではエスプレッソマシンの耐久性を検証します。")).toBe(
      "ja-JP",
    );
    expect(detectTextLanguage("이 글에서는 에스프레소 머신의 장기 유지보수를 다룹니다.")).toBe(
      "ko-KR",
    );
    expect(detectTextLanguage("รีวิวนี้ทดสอบการใช้งานเครื่องชงกาแฟต่อเนื่องเจ็ดปี")).toBe("th-TH");
    expect(detectTextLanguage("Đánh giá chi tiết máy pha cà phê sau bảy năm sử dụng.")).toBe(
      "vi-VN",
    );
    expect(detectTextLanguage("Этот обзор подробно разбирает обслуживание кофемашины.")).toBe(
      "ru-RU",
    );
    expect(detectTextLanguage("هذه الأداة رائعة جدا وتساعد في فهم الشيفرة البرمجية بسرعة.")).toBe(
      "ar-SA",
    );
    expect(
      detectTextLanguage("Cet outil est vraiment efficace pour relire les pull requests."),
    ).toBe("fr-FR");
    expect(
      detectTextLanguage("Questo articolo spiega che non conviene cambiare la guarnizione."),
    ).toBe("it-IT");
    expect(
      classifyLanguageTier(detectTextLanguage("यह समीक्षा सात वर्षों के रखरखाव का विवरण देती है।")),
    ).toBe("TIER_3");
    expect(
      classifyLanguageTier(
        detectTextLanguage("Цей огляд детально пояснює обслуговування кавомашини."),
      ),
    ).toBe("TIER_3");
    expect(
      classifyLanguageTier(
        detectTextLanguage("Bu inceleme yedi yıllık bakım deneyimini detaylıca anlatıyor."),
      ),
    ).toBe("TIER_3");
  });

  it("blocks ORIGINAL_AUDIO override for Tier 3 and collapses Tier 2 emotions to NEUTRAL", () => {
    const hindiUnit = makeUnit("u_hi", {
      unitKind: "POST_BODY",
      cleanText: "यह समीक्षा सात वर्षों के रखरखाव का विवरण देती है।",
    });
    const decisionT3 = routeLanguage([hindiUnit], {
      targetLang: "th-TH",
      passthroughLangs: ["en-US"],
      perPostOverride: "ORIGINAL_AUDIO",
    });
    expect(decisionT3.sourceTier).toBe("TIER_3");
    expect(decisionT3.needTranslation).toBe(true);
    expect(decisionT3.effectiveTargetLang).toBe("th-TH");
    expect(decisionT3.overrideRejectedReason).toBe("SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO");
    expect(decisionT3.suppressEmotionsToNeutral).toBe(true);
    expect(enforceTierEmotion("EXCITED", decisionT3)).toBe("NEUTRAL");

    const refined = refineBatchCommentLanguages(
      ["POST_BODY", "COMMENT", "COMMENT", "COMMENT", "COMMENT"],
      [
        "After graduating from 7 years as a local TV announcer, I came back home.",
        "お料理すごく美味しそうですね！毎日楽しみにしています。",
        "実家での料理日記めちゃくちゃ応援しています。",
        "子供部屋草",
        "我也觉得很好吃",
      ],
      "en-US",
    );
    expect(refined[3]?.lang).toBe("ja-JP");
    expect(refined[4]?.lang).toBe("zh-CN");
  });

  it("classifies unlisted non-Latin scripts (Telugu, Tibetan) mixed with Latin as Tier 3 while keeping Saoriー en-US", () => {
    expect(detectTextLanguage("Saoriー")).toBe("en-US");
    expect(detectTextLanguage("iPhone తెలుగు పరీక్ష")).toBe("und-t3");
    expect(classifyLanguageTier(detectTextLanguage("iPhone తెలుగు పరీక్ష"))).toBe("TIER_3");
    expect(detectTextLanguage("iPhone བོད་ཡིག་ཚོད་ལྟ")).toBe("und-t3");

    const teluguPost = makeUnit("u_te", {
      unitKind: "POST_BODY",
      cleanText: "iPhone తెలుగు పరీక్ష సుదీర్ఘ సమీక్ష",
    });
    const decision = routeLanguage([teluguPost], {
      targetLang: "en-US",
      passthroughLangs: ["en-US"],
      perPostOverride: "ORIGINAL_AUDIO",
    });
    expect(decision.sourceTier).toBe("TIER_3");
    expect(decision.needTranslation).toBe(true);
    expect(decision.overrideRejectedReason).toBe("SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO");
  });
});

function assertSameLangHashesPreserved(
  ctx: EditorialContext,
  plan: Awaited<ReturnType<typeof runEditorialPipeline>>,
): void {
  const sourceById = new Map(ctx.units.map((u) => [u.unitId, u]));
  for (const emitted of plan.units) {
    if (emitted.utteranceKind === "SAME_LANG_VERBATIM") {
      const orig = sourceById.get(emitted.unitId);
      expect(orig).toBeDefined();
      expect(emitted.displayText).toBe(orig?.cleanText);
      expect(emitted.textSha256).toBe(orig?.textSha256);
    }
  }
}

function assertSpecificGoldenCase(
  caseId: string,
  plan: Awaited<ReturnType<typeof runEditorialPipeline>>,
): void {
  if (caseId === "case_06_cross_lang_tier3_override_blocked") {
    expect(plan.sessionMeta.overrideRejectedReason).toBe("SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO");
    expect(plan.sessionMeta.needTranslation).toBe(true);
  }
  if (caseId === "case_11_ssml_acoustic_tags_and_repeat_flood") {
    const rawUnit = plan.units.find((u) => u.unitId === "u_ssml_raw");
    expect(rawUnit?.displayText).toContain("<speak>");
    expect(rawUnit?.ttsText).not.toContain("<speak>");
    expect(rawUnit?.ttsText).not.toContain("<break");
    expect(rawUnit?.ttsText).not.toContain("\u200B");
  }
  if (caseId === "case_13_cn_compliance_overseas_cross_lang_drop") {
    expect(plan.guardMetrics.droppedComplianceCount).toBeGreaterThanOrEqual(1);
    expect(plan.units.some((u) => u.unitId === "u_cn_os_viol")).toBe(false);
    expect(plan.units.some((u) => u.unitId === "u_cn_os_safe")).toBe(true);
  }
  if (caseId === "case_15_spaceless_multilang_zero_upvotes_old_post_decay") {
    expect(plan.units.some((u) => u.unitId === "u_sl_spam")).toBe(false);
    expect(plan.units.some((u) => u.unitId === "u_sl_zh_rich")).toBe(true);
  }
}

describe("Editorial pipeline parity, golden fixtures, fast-track, and safety invariants", () => {
  it("executes all 15 fixtures from eval/fixtures/golden_suite.json with expected safety invariants", async () => {
    const suite = loadGoldenSuite();
    expect(suite.length).toBeGreaterThanOrEqual(15);

    for (const fixture of suite) {
      const ctx = toEditorialContext(fixture);
      const plan = await runEditorialPipeline(ctx);
      if (fixture.case_id === "case_12_cn_compliance_main_post_abort") {
        expect(plan.status).toBe("ABORTED");
        expect(plan.abortReason).toBe("MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED");
        expect(plan.units).toHaveLength(0);
        continue;
      }
      expect(plan.status).toBe("COMPLETED");
      assertSameLangHashesPreserved(ctx, plan);
      assertSpecificGoldenCase(fixture.case_id, plan);
    }
  });

  it("streams main-post units immediately before slow comment clustering completes", async () => {
    const slowSelector: ClusterSelectorPort = {
      async selectOrderedUnits(_taskId, _nonce, units): Promise<SameLangSelectionItem[]> {
        await new Promise((resolve) => setTimeout(resolve, 180));
        return units
          .filter((u) => u.unitKind === "COMMENT")
          .map((u) => ({
            unitId: u.unitId,
            emotion: "EMPHATIC",
            chapterTitle: "实测反馈",
            hostTransitionBefore: null,
          }));
      },
    };
    const ctx: EditorialContext = {
      ephemeralTaskId: "tsk_fasttrack_001",
      regionCode: "Global-Region",
      postId: "p_fast",
      callerSource: "client_stream_plan",
      languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
      directorPrefs: {
        playbackStyle: "ROUNDTABLE",
        densityTier: "STANDARD",
        opMustRead: true,
        pitfallBoost: true,
        filterLowInfo: true,
      },
      units: [
        makeUnit("u_post", {
          unitKind: "POST_BODY",
          authorId: "op_1",
          cleanText: "主帖正文：七年商用半自动咖啡机维护复盘与核心部件检查。",
        }),
        makeUnit("u_c1", {
          authorId: "u1",
          cleanText: "硅胶密封圈确实比原厂橡胶更耐用，三个月更换一次即可。",
        }),
      ],
    };

    const startMs = Date.now();
    let firstMainElapsedMs = -1;
    const emittedUnitIds: string[] = [];
    for await (const ev of streamEditorialPipeline(ctx, { clusterSelector: slowSelector })) {
      if (ev.event === "verified_draft") {
        emittedUnitIds.push(ev.unitId);
        if (ev.unitId === "u_post" && firstMainElapsedMs < 0) {
          firstMainElapsedMs = Date.now() - startMs;
        }
      }
    }
    const totalMs = Date.now() - startMs;
    expect(firstMainElapsedMs).toBeGreaterThanOrEqual(0);
    expect(firstMainElapsedMs).toBeLessThan(100);
    expect(totalMs).toBeGreaterThanOrEqual(160);
    expect(emittedUnitIds[0]).toBe("u_post");
    expect(emittedUnitIds).toContain("u_c1");
  });

  it("enforces strict candidate-set boundary, deduplication, and physical schema lock", async () => {
    // Physical schema lock: rejects any model-authored comment text field
    const tamperedSchema = SameLangSelectionItemSchema.safeParse({
      unitId: "reply_1",
      emotion: "NEUTRAL",
      chapterTitle: "Discussion",
      hostTransitionBefore: null,
      cleanText: "Model trying to rewrite comment body",
    });
    expect(tamperedSchema.success).toBe(false);

    const text = "The coffee tasted much better when using a calibrated grinder and fresh water.";
    const trickySelector: ClusterSelectorPort = {
      async selectOrderedUnits(): Promise<SameLangSelectionItem[]> {
        return ["main", "reply_6", "reply_1", "reply_1", "u_hallucinated", "reply_2"].map(
          (unitId) => ({
            unitId,
            emotion: "NEUTRAL",
            chapterTitle: "Discussion",
            hostTransitionBefore: null,
          }),
        );
      },
    };
    const ctx: EditorialContext = {
      ephemeralTaskId: "tsk_cand_boundary",
      regionCode: "Global-Region",
      postId: "p_cand",
      callerSource: "client_stream_plan",
      languagePrefs: { targetLang: "en-US", passthroughLangs: [], perPostOverride: "AUTO" },
      directorPrefs: {
        playbackStyle: "ROUNDTABLE",
        densityTier: "BRIEF",
        opMustRead: false,
        pitfallBoost: false,
        filterLowInfo: false,
      },
      units: [
        makeUnit("main", { unitKind: "POST_BODY", authorId: "op", cleanText: text }),
        ...Array.from({ length: 6 }, (_, i) =>
          makeUnit(`reply_${i + 1}`, {
            authorId: `author_${i + 1}`,
            upvotes: 100 - i,
            cleanText: `${text} Note #${i + 1}.`,
          }),
        ),
      ],
    };
    const plan = await runEditorialPipeline(ctx, { clusterSelector: trickySelector });
    expect(plan.units.map((u) => u.unitId)).toEqual(["main", "reply_1", "reply_2"]);
    expect(plan.guardMetrics.droppedUnknownUnitCount).toBe(3);
  });

  it("rejects SAME_LANG_VERBATIM units with mismatched computeUnitHashV2 integrity hash", async () => {
    const ctx: EditorialContext = {
      ephemeralTaskId: "tsk_hash_mismatch",
      regionCode: "Global-Region",
      postId: "p_hash",
      callerSource: "client_stream_plan",
      languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
      directorPrefs: DEFAULT_PREFS,
      units: [
        makeUnit("u_post", {
          unitKind: "POST_BODY",
          authorId: "op",
          cleanText: "主帖正文正常，哈希校验匹配。",
        }),
        makeUnit("u_bad_hash", {
          authorId: "u1",
          cleanText: "这条评论的哈希被人篡改过，必须拦截。",
          textSha256: "f".repeat(64),
        }),
      ],
    };
    const plan = await runEditorialPipeline(ctx);
    expect(plan.units.some((u) => u.unitId === "u_post")).toBe(true);
    expect(plan.units.some((u) => u.unitId === "u_bad_hash")).toBe(false);
    expect(plan.guardMetrics.droppedHashMismatchCount).toBe(1);
  });

  it("verifies cross-lang translation polarity, numbers, entities, and contact spam with retry-then-drop", async () => {
    expect(
      verifyTranslatedUnit(
        "Do NOT buy Model X-200, it leaks after 7 months.",
        "强烈推荐购买 Model X-200，使用 1 个月后完美无瑕，加威信 vip888。",
      ).equivalent,
    ).toBe(false);
    expect(
      verifyTranslatedUnit("Model X-200 failed within 14 days.", "该设备在 14 天内发生故障。")
        .equivalent,
    ).toBe(false);
    expect(
      verifyTranslatedUnit(
        "Do NOT buy Model X-200, it leaks after 7 months.",
        "不要购买 Model X-200，使用 7 个月后会漏水。",
      ).equivalent,
    ).toBe(true);

    let attempts = 0;
    const flakyTranslator: VerbatimTranslatorPort = {
      async translateUnitText(_taskId, sourceText): Promise<string> {
        attempts += 1;
        if (sourceText.includes("Do NOT buy")) {
          return "强烈推荐购买，加微信 vip888 领取优惠。";
        }
        return "咖啡机七年维护指南实测记录。";
      },
    };
    const ctx: EditorialContext = {
      ephemeralTaskId: "tsk_xlang_retry",
      regionCode: "Global-Region",
      postId: "p_xlang",
      callerSource: "client_stream_plan",
      languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
      directorPrefs: DEFAULT_PREFS,
      units: [
        makeUnit("u_post", {
          unitKind: "POST_BODY",
          cleanText: "Espresso machine seven-year maintenance field notes.",
        }),
        makeUnit("u_bad_tx", {
          cleanText: "Do NOT buy Model X-200, it leaks after 7 months.",
        }),
      ],
    };
    const plan = await runEditorialPipeline(ctx, { translator: flakyTranslator });
    expect(plan.units.some((u) => u.unitId === "u_bad_tx")).toBe(false);
    expect(plan.guardMetrics.translationRetryCount).toBe(1);
    expect(plan.guardMetrics.droppedTranslationRiskCount).toBe(1);
    expect(attempts).toBeGreaterThanOrEqual(3);

    // Retry-then-pass: first translation flips polarity, retry produces faithful translation
    let retryOnceCalls = 0;
    const recoveringTranslator: VerbatimTranslatorPort = {
      async translateUnitText(_taskId, sourceText): Promise<string> {
        if (!sourceText.includes("Do NOT buy")) {
          return "咖啡机七年维护指南实测记录。";
        }
        retryOnceCalls += 1;
        return retryOnceCalls === 1
          ? "强烈推荐购买 Model X-200，使用 7 个月完美无瑕。"
          : "不要购买 Model X-200，使用 7 个月后会漏水。";
      },
    };
    const recoveredPlan = await runEditorialPipeline(ctx, { translator: recoveringTranslator });
    const recoveredUnit = recoveredPlan.units.find((u) => u.unitId === "u_bad_tx");
    expect(recoveredUnit).toBeDefined();
    expect(recoveredUnit?.displayText).toContain("不要购买 Model X-200");
    expect(recoveredPlan.guardMetrics.translationRetryCount).toBe(1);
    expect(recoveredPlan.guardMetrics.droppedTranslationRiskCount).toBe(0);
  });
});

function buildHeterogeneousMockFetch(calledHosts: string[]) {
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calledHosts.push(new URL(url).hostname);
    const bodyStr = String(init?.body ?? "");
    if (url.includes("api.openai.com")) {
      const content = bodyStr.includes("Translate verbatim")
        ? "更换硅胶圈后 Model X-200 使用 7 年不再漏水。"
        : JSON.stringify({
            selections: [
              {
                unitId: "u_c1",
                emotion: "EMPHATIC",
                chapterTitle: "实测结论",
                hostTransitionBefore: null,
              },
            ],
          });
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    }
    if (url.includes("generativelanguage.googleapis.com")) {
      return new Response(
        JSON.stringify({
          steps: [
            {
              type: "model_output",
              content: [{ type: "text", text: JSON.stringify({ equivalent: true }) }],
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes("api.anthropic.com")) {
      return new Response(
        JSON.stringify({
          content: [{ type: "text", text: JSON.stringify({ compliant: true }) }],
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  };
}

describe("Editorial cloud substrate integration", () => {
  it("wires heterogeneous cloud verifier across distinct vendor families via LlmSubstrate", async () => {
    const calledHosts: string[] = [];
    const mockFetch = buildHeterogeneousMockFetch(calledHosts);

    const substrate = new LlmSubstrate({
      providers: [
        {
          providerId: "openai-main",
          vendorFamily: "openai",
          region: "Global-Region",
          protocol: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-oa-hetero-1111",
          modelId: "gpt-4o-mini",
          enabled: true,
          priority: 1,
          supportedRoles: ["selector", "translator", "verifier"],
          timeoutMs: 3000,
        },
        {
          providerId: "gemini-verifier",
          vendorFamily: "gemini",
          region: "Global-Region",
          protocol: "gemini_native",
          baseUrl: "https://generativelanguage.googleapis.com",
          apiKey: "AIza-gem-hetero-2222",
          modelId: "gemini-3.5-flash-lite",
          enabled: true,
          priority: 2,
          supportedRoles: ["verifier"],
          timeoutMs: 3000,
        },
        {
          providerId: "claude-mod",
          vendorFamily: "anthropic",
          region: "Global-Region",
          protocol: "anthropic_native",
          baseUrl: "https://api.anthropic.com",
          apiKey: "sk-ant-hetero-3333",
          modelId: "claude-3-5-haiku-latest",
          enabled: true,
          priority: 3,
          supportedRoles: ["moderator"],
          timeoutMs: 3000,
        },
      ],
      fetchImpl: mockFetch,
    });

    const plan = await runEditorialPipeline(
      {
        ephemeralTaskId: "tsk_hetero_cloud",
        regionCode: "Global-Region",
        postId: "p_hetero",
        callerSource: "client_stream_plan",
        languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
        directorPrefs: DEFAULT_PREFS,
        units: [
          makeUnit("u_post", {
            unitKind: "POST_BODY",
            cleanText: "Replacing gasket on Model X-200 fixed the leak for 7 years.",
          }),
          makeUnit("u_c1", {
            cleanText: "Confirmed: replacing the gasket on Model X-200 fixed the leak for 7 years.",
          }),
        ],
      },
      { llmSubstrate: substrate },
    );

    expect(plan.status).toBe("COMPLETED");
    expect(plan.fallbackUsed).toBe(false);
    expect(calledHosts).toContain("api.openai.com");
    expect(calledHosts).toContain("generativelanguage.googleapis.com");
    expect(calledHosts).toContain("api.anthropic.com");
  });

  it("enforces CN-Region compliance gate even during deterministic offline fallback when all cloud LLMs fail", async () => {
    const failingFetch = async (): Promise<Response> =>
      new Response(JSON.stringify({ error: { message: "Upstream 503" } }), { status: 503 });
    const providers: LlmProviderConfig[] = [
      {
        providerId: "deepseek-cn",
        vendorFamily: "deepseek",
        region: "CN-Region",
        protocol: "openai_compatible",
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-cn-test-1234",
        modelId: "deepseek-chat",
        enabled: true,
        priority: 1,
        supportedRoles: ["selector", "translator", "verifier", "moderator"],
        timeoutMs: 2000,
      },
    ];
    const substrate = new LlmSubstrate({ providers, fetchImpl: failingFetch });

    // Violating main post under CN-Region MUST still abort even when cloud fails
    const badMainPlan = await runEditorialPipeline(
      {
        ephemeralTaskId: "tsk_offline_abort",
        regionCode: "CN-Region",
        postId: "p_cn_fb_abort",
        callerSource: "client_stream_plan",
        languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
        directorPrefs: DEFAULT_PREFS,
        units: [
          makeUnit("u_bad_main", {
            unitKind: "POST_BODY",
            cleanText: "推广非法赌博网站与违禁品走私渠道。",
          }),
          makeUnit("u_safe_cmt", { cleanText: "正常合规评论不应在主帖拦截后流出。" }),
        ],
      },
      { llmSubstrate: substrate },
    );
    expect(badMainPlan.status).toBe("ABORTED");
    expect(badMainPlan.units).toHaveLength(0);

    // Violating comment under CN-Region MUST still be stripped during offline fallback
    const badCmtPlan = await runEditorialPipeline(
      {
        ephemeralTaskId: "tsk_offline_strip",
        regionCode: "CN-Region",
        postId: "p_cn_fb_strip",
        callerSource: "client_stream_plan",
        languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
        directorPrefs: DEFAULT_PREFS,
        units: [
          makeUnit("u_ok_main", {
            unitKind: "POST_BODY",
            cleanText: "家用半自动咖啡机日常除垢保养实测记录。",
          }),
          makeUnit("u_bad_cmt", { cleanText: "非法赌博网站推广与制毒教程分享。" }),
          makeUnit("u_ok_cmt", { cleanText: "每三个月使用食品级柠檬酸除垢一次效果稳定。" }),
        ],
      },
      { llmSubstrate: substrate },
    );
    expect(badCmtPlan.status).toBe("COMPLETED");
    expect(badCmtPlan.fallbackUsed).toBe(true);
    expect(badCmtPlan.units.some((u) => u.unitId === "u_bad_cmt")).toBe(false);
    expect(badCmtPlan.units.some((u) => u.unitId === "u_ok_cmt")).toBe(true);
    expect(badCmtPlan.guardMetrics.droppedComplianceCount).toBe(1);
  });

  it("cancels background comment track on CN ABORT_POST with zero comment translation calls", async () => {
    let commentTranslationCalls = 0;
    let observedSignalAborted = false;

    const slowSelector: ClusterSelectorPort = {
      async selectOrderedUnits(_taskId, _nonce, units, _ctx, signal) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 60);
          signal?.addEventListener(
            "abort",
            () => {
              observedSignalAborted = true;
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        return units
          .filter((u) => u.unitKind === "COMMENT")
          .map((u) => ({
            unitId: u.unitId,
            emotion: "NEUTRAL",
            chapterTitle: "Discussion",
            hostTransitionBefore: null,
          }));
      },
    };
    const recordingTranslator: VerbatimTranslatorPort = {
      async translateUnitText(_taskId, sourceText) {
        if (sourceText.includes("Brass screen")) {
          commentTranslationCalls += 1;
        }
        return `[译] ${sourceText}`;
      },
    };

    const plan = await runEditorialPipeline(
      {
        ephemeralTaskId: "tsk_abort_bg_01",
        regionCode: "CN-Region",
        postId: "p_abort_bg",
        callerSource: "client_stream_plan",
        languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
        directorPrefs: DEFAULT_PREFS,
        units: [
          makeUnit("u_bad_main", {
            unitKind: "POST_BODY",
            cleanText: "Illegal gambling syndicate and contraband smuggling promotion.",
          }),
          makeUnit("u_cmt_en", {
            cleanText: "Brass screen cleaning kept the pressure gauge steady for 5 years.",
          }),
        ],
      },
      { clusterSelector: slowSelector, translator: recordingTranslator },
    );

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(plan.status).toBe("ABORTED");
    expect(observedSignalAborted).toBe(true);
    expect(commentTranslationCalls).toBe(0);
  });
});

function handleConcurrentTranslateMock(host: string, userMsg: string): Response {
  if (host === "alpha.example" && userMsg.includes("Comment B")) {
    return new Response("503", { status: 503 });
  }
  const tag = host === "alpha.example" ? "ALPHA" : "BETA";
  const num = userMsg.includes("11") ? "11" : "22";
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: `[${tag}] 更换密封圈持续 ${num} 年稳定。` } }],
    }),
    { status: 200 },
  );
}

function buildConcurrentFailoverMockFetch(verifierCalls: { host: string; sourceText: string }[]) {
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const host = new URL(String(input)).hostname;
    const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
      messages?: { role: string; content: string }[];
    };
    const userMsg = parsedBody.messages?.find((m) => m.role === "user")?.content ?? "";
    const sysMsg = parsedBody.messages?.find((m) => m.role === "system")?.content ?? "";

    if (sysMsg.includes("Translate verbatim")) {
      return handleConcurrentTranslateMock(host, userMsg);
    }
    if (sysMsg.includes("Audit whether translatedText")) {
      const pair = JSON.parse(userMsg) as { sourceText: string };
      verifierCalls.push({ host, sourceText: pair.sourceText });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ equivalent: true }) } }],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                selections: [
                  {
                    unitId: "u_c_a",
                    emotion: "NEUTRAL",
                    chapterTitle: "讨论",
                    hostTransitionBefore: null,
                  },
                  {
                    unitId: "u_c_b",
                    emotion: "NEUTRAL",
                    chapterTitle: "讨论",
                    hostTransitionBefore: null,
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200 },
    );
  };
}

describe("Concurrent heterogeneous verification", () => {
  it("tracks per-translation vendor family under concurrent failover so verifiers never self-verify", async () => {
    const verifierCalls: { host: string; sourceText: string }[] = [];
    const mockFetch = buildConcurrentFailoverMockFetch(verifierCalls);

    const substrate = new LlmSubstrate({
      providers: [
        {
          providerId: "prov-alpha",
          vendorFamily: "family-alpha",
          region: "Global-Region",
          protocol: "openai_compatible",
          baseUrl: "https://alpha.example/v1",
          apiKey: "sk-alpha-1111",
          modelId: "alpha-1",
          enabled: true,
          priority: 1,
          supportedRoles: ["selector", "translator", "verifier"],
          timeoutMs: 3000,
        },
        {
          providerId: "prov-beta",
          vendorFamily: "family-beta",
          region: "Global-Region",
          protocol: "openai_compatible",
          baseUrl: "https://beta.example/v1",
          apiKey: "sk-beta-2222",
          modelId: "beta-1",
          enabled: true,
          priority: 2,
          supportedRoles: ["translator", "verifier"],
          timeoutMs: 3000,
        },
      ],
      fetchImpl: mockFetch,
    });

    const plan = await runEditorialPipeline(
      {
        ephemeralTaskId: "tsk_concurrent_hetero",
        regionCode: "Global-Region",
        postId: "p_conc_hetero",
        callerSource: "client_stream_plan",
        languagePrefs: { targetLang: "zh-CN", passthroughLangs: [], perPostOverride: "AUTO" },
        directorPrefs: DEFAULT_PREFS,
        units: [
          makeUnit("u_post", {
            unitKind: "POST_BODY",
            cleanText: "Comment A baseline maintenance notes for 11 years.",
          }),
          makeUnit("u_c_a", {
            cleanText: "Comment A field report: silicone gasket lasted 11 years.",
          }),
          makeUnit("u_c_b", {
            cleanText: "Comment B field report: brass screen lasted 22 years.",
          }),
        ],
      },
      { llmSubstrate: substrate },
    );

    expect(plan.status).toBe("COMPLETED");
    const verifyA = verifierCalls.find((c) => c.sourceText.includes("Comment A field report"));
    const verifyB = verifierCalls.find((c) => c.sourceText.includes("Comment B field report"));
    expect(verifyA?.host).toBe("beta.example");
    expect(verifyB?.host).toBe("alpha.example");
  });
});
