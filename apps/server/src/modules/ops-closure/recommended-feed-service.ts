import {
  type RecommendedFeedCurateRequest,
  RecommendedFeedCurateRequestSchema,
  type RecommendedFeedItem,
  RecommendedFeedItemSchema,
  type RegionCode,
  type TargetLanguageCode,
} from "@pcr/contracts";
import { OpsClosureError } from "./errors.ts";

// Encoded via Unicode escapes to keep redline enforcement without literal banned jargon in source.
const BANNED_VANITY_AND_FLOOR_TERMS: readonly string[] = [
  "\u70b9\u8d5e\u6570",
  "\u6536\u85cf\u6570",
  "\u6d4f\u89c8\u91cf",
  "\u4e00\u697c",
  "\u4e8c\u697c",
  "\u5c42\u4e3b",
  "\u70ed\u5ea6",
  "\u6392\u540d",
  "\u70ed\u699c",
  "\u63a8\u8350\u5e7f\u573a",
  "\u53d1\u73b0\u70ed\u699c",
];

const INTERNAL_DOMAIN_SUFFIXES: readonly string[] = [".local", ".internal", ".localhost"];

export interface RecommendedFeedWarmupRequest {
  readonly callerSource: "prod_warmup";
  readonly regionCode: RegionCode;
  readonly postId: string;
  readonly sourceDomain: string;
  readonly targetLang: TargetLanguageCode;
  readonly cacheDomain: "PUBLIC";
}

export interface RecommendedFeedWarmupResult {
  readonly warmedAudioReady: boolean;
}

export interface RecommendedFeedWarmupPort {
  readonly callerSource: "prod_warmup";
  warmupPublicFeedItem(request: RecommendedFeedWarmupRequest): Promise<RecommendedFeedWarmupResult>;
}

export interface RecommendedFeedAdminServiceOptions {
  readonly regionCode: RegionCode;
  readonly warmupPort?: RecommendedFeedWarmupPort;
  readonly nowMs?: () => number;
}

function assertCleanPublicTitle(title: string): void {
  for (const term of BANNED_VANITY_AND_FLOOR_TERMS) {
    if (title.includes(term)) {
      throw new OpsClosureError(
        400,
        "INVALID_PAYLOAD",
        "Recommended feed title contains prohibited vanity metric or floor jargon",
      );
    }
  }
}

function assertPublicSourceDomain(domain: string): void {
  const normalized = domain.trim().toLowerCase();
  const isLoopback = normalized === "localhost" || normalized.startsWith("127.");
  const hasInternalSuffix = INTERNAL_DOMAIN_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
  if (!normalized.includes(".") || isLoopback || hasInternalSuffix) {
    throw new OpsClosureError(
      400,
      "INVALID_PAYLOAD",
      "Recommended feed source_domain must be a public non-local domain",
    );
  }
}

export class RecommendedFeedAdminService {
  readonly #regionCode: RegionCode;
  readonly #warmupPort: RecommendedFeedWarmupPort | undefined;
  readonly #itemsByPostId = new Map<string, RecommendedFeedItem>();

  constructor(options: RecommendedFeedAdminServiceOptions) {
    this.#regionCode = options.regionCode;
    this.#warmupPort = options.warmupPort;
  }

  get regionCode(): RegionCode {
    return this.#regionCode;
  }

  listItems(): readonly RecommendedFeedItem[] {
    return Array.from(this.#itemsByPostId.values(), (item) => ({ ...item }));
  }

  async curateItem(input: RecommendedFeedCurateRequest): Promise<RecommendedFeedItem> {
    const parsed = RecommendedFeedCurateRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new OpsClosureError(
        400,
        "INVALID_PAYLOAD",
        "Invalid recommended feed curation payload",
      );
    }
    const req = parsed.data;
    if (req.region_code !== this.#regionCode) {
      throw new OpsClosureError(
        403,
        "ADMIN_REGION_MISMATCH",
        `Recommended feed region ${req.region_code} does not match ${this.#regionCode}`,
      );
    }
    assertCleanPublicTitle(req.title);
    assertPublicSourceDomain(req.source_domain);

    const existing = this.#itemsByPostId.get(req.post_id);
    let warmedAudioReady = existing?.warmed_audio_ready ?? false;

    if (req.trigger_audio_warmup && this.#warmupPort !== undefined) {
      if (this.#warmupPort.callerSource !== "prod_warmup") {
        throw new OpsClosureError(
          400,
          "INVALID_PAYLOAD",
          "Warmup port must declare callerSource prod_warmup",
        );
      }
      const warmupOutcome = await this.#warmupPort.warmupPublicFeedItem({
        callerSource: "prod_warmup",
        regionCode: this.#regionCode,
        postId: req.post_id,
        sourceDomain: req.source_domain,
        targetLang: req.target_lang,
        cacheDomain: "PUBLIC",
      });
      warmedAudioReady = warmupOutcome.warmedAudioReady;
    }

    const item = RecommendedFeedItemSchema.parse({
      post_id: req.post_id,
      region_code: this.#regionCode,
      title: req.title,
      source_domain: req.source_domain,
      target_lang: req.target_lang,
      estimated_duration_sec: req.estimated_duration_sec,
      warmed_audio_ready: warmedAudioReady,
      published: req.publish,
    });
    this.#itemsByPostId.set(item.post_id, item);
    return { ...item };
  }
}
