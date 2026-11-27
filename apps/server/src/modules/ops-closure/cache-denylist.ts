import {
  type PublicCacheDenylistEntry,
  PublicCacheDenylistEntrySchema,
  type PublicCacheDenylistReason,
  PublicCacheDenylistReasonSchema,
  type RegionCode,
  Sha256HexSchema,
} from "@pcr/contracts";
import type { RedisClientPort, RedisUnsubscribeFn } from "../../platform/redis/client.ts";
import type {
  DualDomainCacheRepository,
  PurgePublicContentResult,
} from "../../platform/storage/dual-domain-object-store.ts";
import { OpsClosureError } from "./errors.ts";

const DEFAULT_PURGE_MAX_SEC = 300;

export interface AddPublicCacheDenylistInput {
  readonly region_code: RegionCode;
  readonly content_sha256: string;
  readonly reason_code: PublicCacheDenylistReason;
  readonly purge_sla_sec?: number | undefined;
}

export interface AddPublicCacheDenylistOutcome {
  readonly entry: PublicCacheDenylistEntry;
  readonly purgeResult: PurgePublicContentResult;
  readonly notifiedSubscribers: number;
}

export interface PublicCacheDenylistServiceOptions {
  readonly regionCode: RegionCode;
  readonly purgeMaxSec?: number;
  readonly redis?: RedisClientPort;
  readonly cacheRepo?: DualDomainCacheRepository;
  readonly nowMs?: () => number;
}

export interface PublicCacheDenylistSubscriberOptions {
  readonly redis: RedisClientPort;
  readonly regionCode: RegionCode;
  readonly cacheRepo?: DualDomainCacheRepository;
}

export function cacheDenylistChannelForRegion(regionCode: RegionCode): string {
  return `pcr:cache-denylist:${regionCode}`;
}

export class PublicCacheDenylistSubscriber {
  readonly #redis: RedisClientPort;
  readonly #regionCode: RegionCode;
  readonly #cacheRepo: DualDomainCacheRepository | undefined;
  readonly #denylistedHashes = new Set<string>();
  #unsubscribe: RedisUnsubscribeFn | null = null;

  constructor(options: PublicCacheDenylistSubscriberOptions) {
    this.#redis = options.redis;
    this.#regionCode = options.regionCode;
    this.#cacheRepo = options.cacheRepo;
  }

  async start(): Promise<void> {
    if (this.#unsubscribe !== null) {
      return;
    }
    this.#unsubscribe = await this.#redis.subscribe(
      cacheDenylistChannelForRegion(this.#regionCode),
      (rawMessage) => {
        this.#handleMessage(rawMessage);
      },
    );
  }

  async stop(): Promise<void> {
    if (this.#unsubscribe === null) {
      return;
    }
    const unsub = this.#unsubscribe;
    this.#unsubscribe = null;
    await unsub();
  }

  isDenylisted(contentSha256OrKey: string): boolean {
    return this.#denylistedHashes.has(contentSha256OrKey.trim().toLowerCase());
  }

  #handleMessage(rawMessage: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMessage);
    } catch {
      return;
    }
    const parsed = PublicCacheDenylistEntrySchema.safeParse(parsedJson);
    if (!parsed.success || parsed.data.region_code !== this.#regionCode) {
      return;
    }
    const normalized = parsed.data.content_sha256.toLowerCase();
    this.#denylistedHashes.add(normalized);
    if (this.#cacheRepo !== undefined) {
      void this.#cacheRepo.purgePublicByContentSha256(normalized);
    }
  }
}

export class PublicCacheDenylistService {
  readonly #regionCode: RegionCode;
  readonly #purgeMaxSec: number;
  readonly #redis: RedisClientPort | undefined;
  readonly #cacheRepo: DualDomainCacheRepository | undefined;
  readonly #nowMs: () => number;
  readonly #entries = new Map<string, PublicCacheDenylistEntry>();

  constructor(options: PublicCacheDenylistServiceOptions) {
    this.#regionCode = options.regionCode;
    this.#purgeMaxSec = options.purgeMaxSec ?? DEFAULT_PURGE_MAX_SEC;
    this.#redis = options.redis;
    this.#cacheRepo = options.cacheRepo;
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  get regionCode(): RegionCode {
    return this.#regionCode;
  }

  get purgeMaxSec(): number {
    return this.#purgeMaxSec;
  }

  isDenylisted(contentSha256OrKey: string): boolean {
    return this.#entries.has(contentSha256OrKey.trim().toLowerCase());
  }

  listEntries(): readonly PublicCacheDenylistEntry[] {
    return Array.from(this.#entries.values()).sort(
      (a, b) => b.enforced_at_epoch_ms - a.enforced_at_epoch_ms,
    );
  }

  async addEntry(input: AddPublicCacheDenylistInput): Promise<AddPublicCacheDenylistOutcome> {
    if (input.region_code !== this.#regionCode) {
      throw new OpsClosureError(
        403,
        "ADMIN_REGION_MISMATCH",
        `Cache denylist region ${input.region_code} does not match ${this.#regionCode}`,
      );
    }
    const normalizedHash = input.content_sha256.trim().toLowerCase();
    if (!Sha256HexSchema.safeParse(normalizedHash).success) {
      throw new OpsClosureError(
        400,
        "INVALID_PAYLOAD",
        "content_sha256 must be a 64-character lowercase SHA-256 hex digest",
      );
    }
    const parsedReason = PublicCacheDenylistReasonSchema.safeParse(input.reason_code);
    if (!parsedReason.success) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Invalid cache denylist reason_code");
    }
    const purgeSlaSec = input.purge_sla_sec ?? this.#purgeMaxSec;
    if (!Number.isSafeInteger(purgeSlaSec) || purgeSlaSec < 1 || purgeSlaSec > this.#purgeMaxSec) {
      throw new OpsClosureError(
        400,
        "INVALID_PAYLOAD",
        `purge_sla_sec (${String(purgeSlaSec)}) must be an integer in [1, ${this.#purgeMaxSec}]`,
      );
    }

    const entry = PublicCacheDenylistEntrySchema.parse({
      content_sha256: normalizedHash,
      region_code: this.#regionCode,
      reason_code: parsedReason.data,
      enforced_at_epoch_ms: this.#nowMs(),
      purge_sla_sec: purgeSlaSec,
    });

    // Enforce locally before async purge/broadcast so zero cache hits slip through during takedown.
    this.#entries.set(normalizedHash, entry);

    const purgeResult: PurgePublicContentResult =
      this.#cacheRepo !== undefined
        ? await this.#cacheRepo.purgePublicByContentSha256(normalizedHash)
        : { deletedObjectCount: 0, deletedIndexCount: 0 };

    const notifiedSubscribers =
      this.#redis !== undefined
        ? await this.#redis.publish(
            cacheDenylistChannelForRegion(this.#regionCode),
            JSON.stringify(entry),
          )
        : 0;

    return {
      entry: { ...entry },
      purgeResult,
      notifiedSubscribers,
    };
  }
}
