import {
  type RedisClientPort,
  type TokenBucketEvalResult,
  normalizePositiveIntMs,
} from "./client.ts";

const MS_PER_DAY = 86_400_000;
const DAY_ROLLOVER_SAFETY_MS = 60_000;

export class DailyFupExceededError extends Error {
  readonly statusCode = 429;
  readonly errorCode = "DAILY_FUP_EXCEEDED" as const;
  readonly usedCount: number;
  readonly dailyLimit: number;
  readonly resetAtEpochMs: number;

  constructor(usedCount: number, dailyLimit: number, resetAtEpochMs: number) {
    super(`Daily FUP limit exceeded (${usedCount}/${dailyLimit})`);
    this.name = "DailyFupExceededError";
    this.usedCount = usedCount;
    this.dailyLimit = dailyLimit;
    this.resetAtEpochMs = resetAtEpochMs;
  }
}

export interface DailyFupResult {
  readonly allowed: boolean;
  readonly usedCount: number;
  readonly dailyLimit: number;
  readonly remainingCount: number;
  readonly resetAtEpochMs: number;
  readonly key: string;
}

function formatUtcYyyymmdd(epochMs: number): string {
  const dt = new Date(epochMs);
  const year = String(dt.getUTCFullYear());
  const month = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const day = String(dt.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function nextUtcMidnightEpochMs(epochMs: number): number {
  const dt = new Date(epochMs);
  return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + 1, 0, 0, 0, 0);
}

export class DailyFupLimiter {
  readonly #redis: RedisClientPort;
  readonly #nowMs: () => number;

  constructor(redis: RedisClientPort, nowMs: () => number = () => Date.now()) {
    this.#redis = redis;
    this.#nowMs = nowMs;
  }

  async consumeDailyCall(accountScopeHash: string, dailyLimit: number): Promise<DailyFupResult> {
    if (!Number.isFinite(dailyLimit) || dailyLimit <= 0) {
      throw new Error("INVALID_DAILY_FUP_LIMIT");
    }
    const nowEpochMs = this.#nowMs();
    const yyyymmdd = formatUtcYyyymmdd(nowEpochMs);
    const key = `rl:daily:${accountScopeHash}:${yyyymmdd}`;
    const resetAtEpochMs = nextUtcMidnightEpochMs(nowEpochMs);
    const rawTtlMs = Math.max(
      DAY_ROLLOVER_SAFETY_MS,
      Math.min(
        MS_PER_DAY + DAY_ROLLOVER_SAFETY_MS,
        resetAtEpochMs - nowEpochMs + DAY_ROLLOVER_SAFETY_MS,
      ),
    );
    const ttlMs = normalizePositiveIntMs(rawTtlMs, "TTL_MS");
    const usedCount = await this.#redis.incrWithTtl(key, ttlMs);
    return {
      allowed: usedCount <= dailyLimit,
      usedCount,
      dailyLimit,
      remainingCount: Math.max(0, dailyLimit - usedCount),
      resetAtEpochMs,
      key,
    };
  }

  async assertWithinDailyFup(
    accountScopeHash: string,
    dailyLimit: number,
  ): Promise<DailyFupResult> {
    const result = await this.consumeDailyCall(accountScopeHash, dailyLimit);
    if (!result.allowed) {
      throw new DailyFupExceededError(result.usedCount, result.dailyLimit, result.resetAtEpochMs);
    }
    return result;
  }
}

export interface TokenBucketLimiterOptions {
  readonly namespace: string;
  readonly capacity: number;
  readonly refillPerSec: number;
  readonly ttlMs: number;
  readonly nowMs?: () => number;
}

export class TokenBucketRateLimiter {
  readonly #redis: RedisClientPort;
  readonly #namespace: string;
  readonly #capacity: number;
  readonly #refillPerSec: number;
  readonly #ttlMs: number;
  readonly #nowMs: () => number;

  constructor(redis: RedisClientPort, options: TokenBucketLimiterOptions) {
    if (
      !Number.isFinite(options.capacity) ||
      options.capacity <= 0 ||
      !Number.isFinite(options.refillPerSec) ||
      options.refillPerSec <= 0
    ) {
      throw new Error("INVALID_TOKEN_BUCKET_OPTIONS");
    }
    this.#redis = redis;
    this.#namespace = options.namespace;
    this.#capacity = options.capacity;
    this.#refillPerSec = options.refillPerSec;
    this.#ttlMs = normalizePositiveIntMs(options.ttlMs, "TTL_MS");
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  async consume(subjectKey: string, requestedTokens = 1): Promise<TokenBucketEvalResult> {
    if (!Number.isFinite(requestedTokens) || requestedTokens <= 0) {
      throw new Error("INVALID_REQUESTED_TOKENS");
    }
    if (requestedTokens > this.#capacity) {
      throw new Error("REQUESTED_TOKENS_EXCEEDS_CAPACITY");
    }
    const key = `rl:tb:${this.#namespace}:${subjectKey}`;
    return this.#redis.evalTokenBucket({
      key,
      capacity: this.#capacity,
      refillPerSec: this.#refillPerSec,
      requestedTokens,
      nowMs: this.#nowMs(),
      ttlMs: this.#ttlMs,
    });
  }
}
