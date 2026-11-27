import { computeUnitHashV2 } from "@pcr/canonical-spec";
import type { CanonicalUnit, RegionCode, TierCode } from "@pcr/contracts";
import type { SyntheticPostEntry } from "./content-ports.ts";
import type { DebugPasswordStore } from "./debug-password-login.ts";
import type { SessionAuthService } from "./session-auth.ts";

export interface SeedAccountSpec {
  readonly email: string;
  readonly password: string;
  readonly homeRegion: RegionCode;
  readonly tier: TierCode;
}

export const LOCAL_DEV_SEED_ACCOUNTS: readonly SeedAccountSpec[] = [
  {
    email: "test_bench@gmail.com",
    password: "test" + "123456",
    homeRegion: "Global-Region",
    tier: "PRO",
  },
  {
    email: "qa_user1@example.com",
    password: "test" + "123456",
    homeRegion: "Global-Region",
    tier: "PLUS",
  },
  {
    email: "cn_free_5124@pcr.test",
    password: "test" + "123456",
    homeRegion: "CN-Region",
    tier: "FREE",
  },
];

function makeUnit(input: {
  readonly unitId: string;
  readonly unitKind: "POST_BODY" | "COMMENT";
  readonly authorId: string;
  readonly parentId: string | null;
  readonly upvotes: number;
  readonly offsetHours: number;
  readonly cleanText: string;
}): CanonicalUnit {
  return {
    unit_id: input.unitId,
    unit_kind: input.unitKind,
    author_id: input.authorId,
    is_anonymous: false,
    parent_id: input.parentId,
    lineage_degraded: false,
    media_only_type: "NONE",
    upvotes: input.upvotes,
    published_offset_hours: input.offsetHours,
    clean_text: input.cleanText,
    text_sha256: computeUnitHashV2({
      unitId: input.unitId,
      authorId: input.authorId,
      cleanText: input.cleanText,
    }),
  };
}

function buildCnSamples(): readonly SyntheticPostEntry[] {
  return [
    {
      card: {
        post_id: "sample_cn_water_filter_01",
        title: "户外滤水器半年高原实测与保养要点",
        source_domain: "samples.cn.pcr.local",
        source_url: "https://samples.cn.pcr.local/posts/sample_cn_water_filter_01",
        excerpt: "记录便携中空纤维滤水器在低温与浑浊溪水环境下的流速变化及排空保养方法。",
        media_kind: "NONE",
        is_sample: true,
        is_favorite: false,
        estimated_duration_sec: 95,
      },
      canonical: {
        post_id: "sample_cn_water_filter_01",
        source_url: "https://samples.cn.pcr.local/posts/sample_cn_water_filter_01",
        source_domain: "samples.cn.pcr.local",
        client_cache_domain: "PUBLIC",
        detected_source_lang: "zh-CN",
        video_chapter: { has_video: false, video_chapter_mode: "NONE", detected_audio_lang: null },
        units: [
          makeUnit({
            unitId: "u_cn_wf_body",
            unitKind: "POST_BODY",
            authorId: "author_cn_wf_op",
            parentId: null,
            upvotes: 120,
            offsetHours: 1,
            cleanText:
              "过去半年在高海拔徒步中使用便携中空纤维滤水器，常规清水流速保持稳定，浑浊融雪水前建议加装细纱布预过滤。",
          }),
          makeUnit({
            unitId: "u_cn_wf_c1",
            unitKind: "COMMENT",
            authorId: "author_cn_wf_c1",
            parentId: "u_cn_wf_body",
            upvotes: 45,
            offsetHours: 2,
            cleanText:
              "零度以下过夜前必须把滤芯内残留水分甩干并贴身存放，避免结冰膨胀损伤内部滤膜。",
          }),
        ],
      },
    },
    {
      card: {
        post_id: "sample_cn_commute_bike_02",
        title: "城市通勤折叠车长期使用体验整理",
        source_domain: "samples.cn.pcr.local",
        source_url: "https://samples.cn.pcr.local/posts/sample_cn_commute_bike_02",
        excerpt: "汇总十六寸折叠车在地铁接驳与雨天通勤中的胎压选择、刹车维护及折叠扣件检查周期。",
        media_kind: "IMAGE",
        is_sample: true,
        is_favorite: false,
        estimated_duration_sec: 110,
      },
      canonical: {
        post_id: "sample_cn_commute_bike_02",
        source_url: "https://samples.cn.pcr.local/posts/sample_cn_commute_bike_02",
        source_domain: "samples.cn.pcr.local",
        client_cache_domain: "PUBLIC",
        detected_source_lang: "zh-CN",
        video_chapter: { has_video: false, video_chapter_mode: "NONE", detected_audio_lang: null },
        units: [
          makeUnit({
            unitId: "u_cn_bk_body",
            unitKind: "POST_BODY",
            authorId: "author_cn_bk_op",
            parentId: null,
            upvotes: 88,
            offsetHours: 3,
            cleanText:
              "日常单程八公里结合地铁换乘，十六寸轮径配合防刺外胎在路面接缝处胎压维持在规定区间更省力。",
          }),
          makeUnit({
            unitId: "u_cn_bk_c1",
            unitKind: "COMMENT",
            authorId: "author_cn_bk_c1",
            parentId: "u_cn_bk_body",
            upvotes: 31,
            offsetHours: 4,
            cleanText: "雨季骑行后需要擦干主梁折叠锁扣并每两周检查一次预紧螺丝，防止异响和松动。",
          }),
        ],
      },
    },
  ];
}

function buildGlobalSamples(): readonly SyntheticPostEntry[] {
  return [
    {
      card: {
        post_id: "sample_global_water_filter_01",
        title: "Six-Month Alpine Water Filter Field Notes",
        source_domain: "samples.global.pcr.local",
        source_url: "https://samples.global.pcr.local/posts/sample_global_water_filter_01",
        excerpt:
          "Field observations on hollow-fiber flow rates in glacial silt and overnight freeze protection.",
        media_kind: "NONE",
        is_sample: true,
        is_favorite: false,
        estimated_duration_sec: 90,
      },
      canonical: {
        post_id: "sample_global_water_filter_01",
        source_url: "https://samples.global.pcr.local/posts/sample_global_water_filter_01",
        source_domain: "samples.global.pcr.local",
        client_cache_domain: "PUBLIC",
        detected_source_lang: "en-US",
        video_chapter: { has_video: false, video_chapter_mode: "NONE", detected_audio_lang: null },
        units: [
          makeUnit({
            unitId: "u_gl_wf_body",
            unitKind: "POST_BODY",
            authorId: "author_gl_wf_op",
            parentId: null,
            upvotes: 112,
            offsetHours: 1,
            cleanText:
              "After six months of mountain backpacking, clean stream flow stayed steady and a simple bandana prefilter doubled cartridge throughput in silty snowmelt.",
          }),
          makeUnit({
            unitId: "u_gl_wf_c1",
            unitKind: "COMMENT",
            authorId: "author_gl_wf_c1",
            parentId: "u_gl_wf_body",
            upvotes: 49,
            offsetHours: 2,
            cleanText:
              "Always backflush with clean water before storage and keep the wet element inside an insulated pocket whenever overnight temperatures drop below freezing.",
          }),
        ],
      },
    },
    {
      card: {
        post_id: "sample_global_espresso_02",
        title: "Portable Camp Espresso Durability Discussion",
        source_domain: "samples.global.pcr.local",
        source_url: "https://samples.global.pcr.local/posts/sample_global_espresso_02",
        excerpt:
          "Practical comparison of silicone gasket wear, thermal preheating, and manual grinder steps outdoors.",
        media_kind: "IMAGE",
        is_sample: true,
        is_favorite: false,
        estimated_duration_sec: 105,
      },
      canonical: {
        post_id: "sample_global_espresso_02",
        source_url: "https://samples.global.pcr.local/posts/sample_global_espresso_02",
        source_domain: "samples.global.pcr.local",
        client_cache_domain: "PUBLIC",
        detected_source_lang: "en-US",
        video_chapter: { has_video: false, video_chapter_mode: "NONE", detected_audio_lang: null },
        units: [
          makeUnit({
            unitId: "u_gl_es_body",
            unitKind: "POST_BODY",
            authorId: "author_gl_es_op",
            parentId: null,
            upvotes: 94,
            offsetHours: 2,
            cleanText:
              "Preheating the stainless brew chamber with boiling water eliminates sour extractions in cold morning wind without adding extra carry weight.",
          }),
          makeUnit({
            unitId: "u_gl_es_c1",
            unitKind: "COMMENT",
            authorId: "author_gl_es_c1",
            parentId: "u_gl_es_body",
            upvotes: 38,
            offsetHours: 3,
            cleanText:
              "Carry one spare food-grade silicone O-ring because grit around the threads wears the primary seal after roughly sixty cycles.",
          }),
        ],
      },
    },
  ];
}

export function buildSyntheticSampleCatalog(): ReadonlyMap<
  RegionCode,
  readonly SyntheticPostEntry[]
> {
  return new Map<RegionCode, readonly SyntheticPostEntry[]>([
    ["CN-Region", buildCnSamples()],
    ["Global-Region", buildGlobalSamples()],
  ]);
}

export async function seedLocalDevAccounts(
  passwordStore: DebugPasswordStore,
  sessionAuth: SessionAuthService,
  accounts: readonly SeedAccountSpec[] = LOCAL_DEV_SEED_ACCOUNTS,
): Promise<void> {
  for (const spec of accounts) {
    passwordStore.registerAccount({
      email: spec.email,
      password: spec.password,
      homeRegion: spec.homeRegion,
      tier: spec.tier,
    });
    if (spec.homeRegion === sessionAuth.regionCode) {
      await sessionAuth.findOrCreateUserByEmail(spec.email, spec.homeRegion, spec.tier);
    }
  }
}
