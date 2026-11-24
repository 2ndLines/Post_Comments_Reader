import type { CacheDomain, CanonicalUnit } from "../../domain/contracts";
import { computeUnitSha256 } from "../../domain/sha256";

export type RecommendedMediaKind = "NONE" | "IMAGE" | "VIDEO";

export interface RecommendedFeedItem {
  readonly post_id: string;
  readonly title: string;
  readonly source_domain: string;
  readonly source_url: string;
  readonly excerpt: string;
  readonly media_kind: RecommendedMediaKind;
  readonly is_sample: boolean;
  readonly is_favorite: boolean;
  readonly detected_source_lang: string;
}

export interface CanonicalRecommendedPost {
  readonly post_id: string;
  readonly source_url: string;
  readonly source_domain: string;
  readonly client_cache_domain: CacheDomain;
  readonly detected_source_lang: string;
  readonly video_chapter: {
    readonly has_video: boolean;
    readonly video_chapter_mode: "NONE" | "SKIP_BGM" | "NATIVE_TRACK" | "LOCAL_ASR_TRANSLATE";
    readonly detected_audio_lang: string | null;
  };
  readonly units: readonly CanonicalUnit[];
}

interface RecommendedPostEntry {
  readonly card: RecommendedFeedItem;
  readonly canonical: CanonicalRecommendedPost;
}

function makeVerifiedUnit(params: {
  readonly unitId: string;
  readonly unitKind: CanonicalUnit["unit_kind"];
  readonly authorId: string;
  readonly isAnonymous: boolean;
  readonly parentId: string | null;
  readonly cleanText: string;
  readonly publishedOffsetHours: number;
}): CanonicalUnit {
  return {
    unit_id: params.unitId,
    unit_kind: params.unitKind,
    author_id: params.authorId,
    is_anonymous: params.isAnonymous,
    parent_id: params.parentId,
    dom_confidence: 1.0,
    lineage_degraded: false,
    media_only_type: "NONE",
    upvotes: 0,
    published_offset_hours: params.publishedOffsetHours,
    clean_text: params.cleanText,
    text_sha256: computeUnitSha256(params.unitId, params.authorId, params.cleanText),
  };
}

const RECOMMENDED_CATALOG: readonly RecommendedPostEntry[] = [
  {
    card: {
      post_id: "sample_bifl_espresso_01",
      title: "商用半自动咖啡机七年维护实测复盘",
      source_domain: "public.samples.internal",
      source_url: "https://public.samples.internal/posts/sample_bifl_espresso_01",
      excerpt: "一台双锅炉家用机连续使用七年的水垢排查、垫圈更换与温控稳定性记录。",
      media_kind: "NONE",
      is_sample: true,
      is_favorite: false,
      detected_source_lang: "zh-CN",
    },
    canonical: {
      post_id: "sample_bifl_espresso_01",
      source_url: "https://public.samples.internal/posts/sample_bifl_espresso_01",
      source_domain: "public.samples.internal",
      client_cache_domain: "PUBLIC",
      detected_source_lang: "zh-CN",
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        makeVerifiedUnit({
          unitId: "u_espresso_op",
          unitKind: "POST_BODY",
          authorId: "author_espresso_op",
          isAnonymous: false,
          parentId: null,
          cleanText:
            "这台双锅炉咖啡机用了整整七年，唯一换过三次的是冲煮头硅胶密封圈，每两年除垢一次直到现在压力依然稳定在九巴。",
          publishedOffsetHours: 0,
        }),
        makeVerifiedUnit({
          unitId: "u_espresso_c1",
          unitKind: "COMMENT",
          authorId: "author_water_tech",
          isAnonymous: false,
          parentId: "u_espresso_op",
          cleanText: "硬水地区一定要装软水滤芯，柠檬酸浓度太高反而容易腐蚀黄铜锅炉焊接处。",
          publishedOffsetHours: 1.5,
        }),
        makeVerifiedUnit({
          unitId: "u_espresso_c2",
          unitKind: "COMMENT",
          authorId: "author_repair_bench",
          isAnonymous: false,
          parentId: "u_espresso_c1",
          cleanText: "补充一点：硅胶圈建议买食品级黑色氟橡胶，耐高温不易发硬。",
          publishedOffsetHours: 3,
        }),
      ],
    },
  },
  {
    card: {
      post_id: "feed_hn_anc_transparency_01",
      title: "Using Transparency Mode Without Missing Station Announcements",
      source_domain: "news.ycombinator.com",
      source_url: "https://news.ycombinator.com/item?id=41000001",
      excerpt:
        "Practical audio ducking and EQ tips for listening to spoken threads during rail commutes.",
      media_kind: "IMAGE",
      is_sample: false,
      is_favorite: false,
      detected_source_lang: "en-US",
    },
    canonical: {
      post_id: "feed_hn_anc_transparency_01",
      source_url: "https://news.ycombinator.com/item?id=41000001",
      source_domain: "news.ycombinator.com",
      client_cache_domain: "PUBLIC",
      detected_source_lang: "en-US",
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        makeVerifiedUnit({
          unitId: "u_anc_op",
          unitKind: "POST_BODY",
          authorId: "author_commuter_dev",
          isAnonymous: false,
          parentId: null,
          cleanText:
            "When listening to podcasts on the train, setting spoken loudness near minus sixteen LUFS keeps voices clear while letting station chimes cut through safely.",
          publishedOffsetHours: 0,
        }),
        makeVerifiedUnit({
          unitId: "u_anc_c1",
          unitKind: "COMMENT",
          authorId: "author_dsp_eng",
          isAnonymous: false,
          parentId: "u_anc_op",
          cleanText:
            "Keeping inter-utterance pauses slightly wider around three hundred fifty milliseconds also makes announcements easy to notice without rewinding.",
          publishedOffsetHours: 1,
        }),
      ],
    },
  },
  {
    card: {
      post_id: "feed_reddit_usb_c_power_02",
      title: "Why Some USB-C Cables Drop From 100W to 15W Mid-Charge",
      source_domain: "www.reddit.com",
      source_url: "https://www.reddit.com/r/hardware/comments/usb_c_emarker_notes",
      excerpt:
        "Field measurements on e-marker negotiation retries, connector heating, and cable resistance.",
      media_kind: "NONE",
      is_sample: false,
      is_favorite: false,
      detected_source_lang: "en-US",
    },
    canonical: {
      post_id: "feed_reddit_usb_c_power_02",
      source_url: "https://www.reddit.com/r/hardware/comments/usb_c_emarker_notes",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC",
      detected_source_lang: "en-US",
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        makeVerifiedUnit({
          unitId: "u_usbc_op",
          unitKind: "POST_BODY",
          authorId: "author_power_lab",
          isAnonymous: false,
          parentId: null,
          cleanText:
            "If an e-marker chip overheats inside a tight charger housing, the PD controller renegotiates down to five volts at three amps as a thermal safeguard.",
          publishedOffsetHours: 0,
        }),
        makeVerifiedUnit({
          unitId: "u_usbc_c1",
          unitKind: "COMMENT",
          authorId: "author_pcb_tester",
          isAnonymous: false,
          parentId: "u_usbc_op",
          cleanText:
            "Cleaning lint from the phone receptacle often restores full twenty-volt negotiation immediately.",
          publishedOffsetHours: 2,
        }),
      ],
    },
  },
];

export function listRecommendedFeedItems(): readonly RecommendedFeedItem[] {
  return RECOMMENDED_CATALOG.map((entry) => ({ ...entry.card }));
}

export function getCanonicalRecommendedPost(postId: string): CanonicalRecommendedPost | null {
  const matched = RECOMMENDED_CATALOG.find((entry) => entry.card.post_id === postId);
  return matched ? matched.canonical : null;
}
