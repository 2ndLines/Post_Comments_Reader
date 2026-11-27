import crypto from "node:crypto";
import { type RedisClientPort, normalizePositiveIntMs } from "./client.ts";

export interface SingleFlightOptions {
  readonly redis: RedisClientPort;
  readonly lockTtlMs: number;
  readonly pollIntervalMs?: number;
  readonly waitTimeoutMs?: number;
}

export interface SingleFlightHandlers<T> {
  readonly tryReadCached: () => Promise<T | null>;
  readonly compute: () => Promise<T>;
}

export interface SingleFlightOutcome<T> {
  readonly value: T;
  readonly coalesced: boolean;
}

function sleepMs(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs);
  });
}

/**
 * Combines local in-process promise coalescing with a Redis distributed lock (`sf:{cacheKey}`)
 * so concurrent cold misses across both single and multiple instances execute upstream work once.
 */
export class SingleFlightCoordinator {
  readonly #redis: RedisClientPort;
  readonly #lockTtlMs: number;
  readonly #pollIntervalMs: number;
  readonly #waitTimeoutMs: number;
  readonly #inFlight = new Map<string, Promise<unknown>>();

  constructor(options: SingleFlightOptions) {
    this.#redis = options.redis;
    this.#lockTtlMs = normalizePositiveIntMs(options.lockTtlMs, "SINGLE_FLIGHT_LOCK_TTL_MS");
    this.#pollIntervalMs = normalizePositiveIntMs(
      options.pollIntervalMs ?? 20,
      "SINGLE_FLIGHT_POLL_INTERVAL_MS",
    );
    this.#waitTimeoutMs = normalizePositiveIntMs(
      options.waitTimeoutMs ?? Math.max(this.#lockTtlMs, 1_000),
      "SINGLE_FLIGHT_WAIT_TIMEOUT_MS",
    );
  }

  async execute<T>(cacheKey: string, handlers: SingleFlightHandlers<T>): Promise<T> {
    const outcome = await this.executeWithMeta(cacheKey, handlers);
    return outcome.value;
  }

  async executeWithMeta<T>(
    cacheKey: string,
    handlers: SingleFlightHandlers<T>,
  ): Promise<SingleFlightOutcome<T>> {
    const existing = this.#inFlight.get(cacheKey);
    if (existing !== undefined) {
      const value = (await existing) as T;
      return { value, coalesced: true };
    }

    const promise = this.#runCoordinated(cacheKey, handlers);
    this.#inFlight.set(cacheKey, promise);
    try {
      const value = await promise;
      return { value, coalesced: false };
    } finally {
      if (this.#inFlight.get(cacheKey) === promise) {
        this.#inFlight.delete(cacheKey);
      }
    }
  }

  async #runCoordinated<T>(cacheKey: string, handlers: SingleFlightHandlers<T>): Promise<T> {
    const lockKey = `sf:${cacheKey}`;
    const lockToken = crypto.randomUUID();
    const deadlineMs = Date.now() + this.#waitTimeoutMs;

    while (true) {
      const acquired = await this.#redis.set(lockKey, lockToken, {
        pxMs: this.#lockTtlMs,
        nx: true,
      });
      if (acquired) {
        return this.#executeAsLeader(lockKey, lockToken, handlers);
      }

      const cached = await this.#waitForPeerCache(lockKey, deadlineMs, handlers.tryReadCached);
      if (cached !== null) {
        return cached;
      }

      if (Date.now() >= deadlineMs) {
        const finalCached = await handlers.tryReadCached();
        if (finalCached !== null) {
          return finalCached;
        }
        return handlers.compute();
      }
    }
  }

  async #executeAsLeader<T>(
    lockKey: string,
    lockToken: string,
    handlers: SingleFlightHandlers<T>,
  ): Promise<T> {
    try {
      const cached = await handlers.tryReadCached();
      if (cached !== null) {
        return cached;
      }
      return await handlers.compute();
    } finally {
      await this.#releaseLockSafely(lockKey, lockToken);
    }
  }

  async #releaseLockSafely(lockKey: string, lockToken: string): Promise<void> {
    try {
      await this.#redis.delIfEquals(lockKey, lockToken);
    } catch {
      // Best-effort unlock: lock TTL bounds ownership without discarding compute results or masking primary errors.
    }
  }

  async #waitForPeerCache<T>(
    lockKey: string,
    deadlineMs: number,
    tryReadCached: () => Promise<T | null>,
  ): Promise<T | null> {
    while (Date.now() < deadlineMs) {
      await sleepMs(this.#pollIntervalMs);
      const cached = await tryReadCached();
      if (cached !== null) {
        return cached;
      }
      const remainingLockMs = await this.#redis.pttlMs(lockKey);
      if (remainingLockMs === -2) {
        return null;
      }
    }
    return null;
  }
}
