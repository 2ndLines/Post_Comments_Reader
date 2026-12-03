import { normalizePositiveIntMs, type RedisClientPort } from "./client.ts";

export class ReplayNonceRejectedError extends Error {
  readonly statusCode = 401;
  readonly errorCode = "AUTH_UNAUTHENTICATED" as const;

  constructor(scope: string) {
    super(`Replay nonce already consumed for scope: ${scope}`);
    this.name = "ReplayNonceRejectedError";
  }
}

export class ReplayNonceStore {
  readonly #redis: RedisClientPort;

  constructor(redis: RedisClientPort) {
    this.#redis = redis;
  }

  async consumeOnce(scope: string, nonce: string, ttlMs: number): Promise<boolean> {
    if (!scope || !nonce) {
      throw new Error("INVALID_REPLAY_NONCE_ARGS");
    }
    const normalizedTtlMs = normalizePositiveIntMs(ttlMs, "TTL_MS");
    const key = `nonce:${scope}:${nonce}`;
    return this.#redis.set(key, "1", { pxMs: normalizedTtlMs, nx: true });
  }

  async assertFreshNonce(scope: string, nonce: string, ttlMs: number): Promise<void> {
    const accepted = await this.consumeOnce(scope, nonce, ttlMs);
    if (!accepted) {
      throw new ReplayNonceRejectedError(scope);
    }
  }
}
