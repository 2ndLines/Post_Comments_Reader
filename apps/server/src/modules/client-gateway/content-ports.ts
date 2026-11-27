import type { ClientCanonicalPost, FeedPostCard, RegionCode } from "@pcr/contracts";

export interface SyntheticPostEntry {
  readonly card: FeedPostCard;
  readonly canonical: ClientCanonicalPost;
}

export interface ClientContentPort {
  listRecommendedFeed(regionCode: RegionCode): Promise<readonly FeedPostCard[]>;
  getRecommendedCanonicalPost(
    regionCode: RegionCode,
    postId: string,
  ): Promise<ClientCanonicalPost | null>;
  listAccountPosts(userId: string, regionCode: RegionCode): Promise<readonly FeedPostCard[]>;
  getAccountCanonicalPost(
    userId: string,
    regionCode: RegionCode,
    postId: string,
  ): Promise<ClientCanonicalPost | null>;
}

export class InMemoryClientContentPort implements ClientContentPort {
  readonly #recommendedByRegion: ReadonlyMap<RegionCode, readonly SyntheticPostEntry[]>;
  readonly #accountPostsByUser = new Map<string, readonly SyntheticPostEntry[]>();

  constructor(recommendedByRegion: ReadonlyMap<RegionCode, readonly SyntheticPostEntry[]>) {
    this.#recommendedByRegion = recommendedByRegion;
  }

  registerAccountPosts(userId: string, entries: readonly SyntheticPostEntry[]): void {
    this.#accountPostsByUser.set(userId, entries);
  }

  async listRecommendedFeed(regionCode: RegionCode): Promise<readonly FeedPostCard[]> {
    const entries = this.#recommendedByRegion.get(regionCode) ?? [];
    return entries.map((entry) => entry.card);
  }

  async getRecommendedCanonicalPost(
    regionCode: RegionCode,
    postId: string,
  ): Promise<ClientCanonicalPost | null> {
    const entries = this.#recommendedByRegion.get(regionCode) ?? [];
    return entries.find((entry) => entry.card.post_id === postId)?.canonical ?? null;
  }

  async listAccountPosts(
    userId: string,
    _regionCode: RegionCode,
  ): Promise<readonly FeedPostCard[]> {
    const entries = this.#accountPostsByUser.get(userId) ?? [];
    return entries.map((entry) => entry.card);
  }

  async getAccountCanonicalPost(
    userId: string,
    _regionCode: RegionCode,
    postId: string,
  ): Promise<ClientCanonicalPost | null> {
    const entries = this.#accountPostsByUser.get(userId) ?? [];
    return entries.find((entry) => entry.card.post_id === postId)?.canonical ?? null;
  }
}
