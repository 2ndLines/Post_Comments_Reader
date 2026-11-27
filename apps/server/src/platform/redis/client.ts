import { Redis } from "ioredis";

export interface RedisSetOptions {
  readonly pxMs?: number;
  readonly nx?: boolean;
}

export interface TokenBucketEvalInput {
  readonly key: string;
  readonly capacity: number;
  readonly refillPerSec: number;
  readonly requestedTokens: number;
  readonly nowMs: number;
  readonly ttlMs: number;
}

export interface TokenBucketEvalResult {
  readonly allowed: boolean;
  readonly remainingTokens: number;
  readonly retryAfterMs: number;
}

export type RedisMessageListener = (message: string) => void;
export type RedisUnsubscribeFn = () => Promise<void>;

export interface RedisClientPort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: RedisSetOptions): Promise<boolean>;
  del(key: string): Promise<number>;
  delIfEquals(key: string, expectedValue: string): Promise<boolean>;
  incrWithTtl(key: string, ttlMs: number): Promise<number>;
  evalTokenBucket(input: TokenBucketEvalInput): Promise<TokenBucketEvalResult>;
  pttlMs(key: string): Promise<number>;
  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string, listener: RedisMessageListener): Promise<RedisUnsubscribeFn>;
  close(): Promise<void>;
}

export function normalizePositiveIntMs(valueMs: number, label: string): number {
  if (!Number.isFinite(valueMs) || valueMs <= 0) {
    throw new Error(`INVALID_${label}`);
  }
  return Math.ceil(valueMs);
}

function normalizeTokenBucketInput(input: TokenBucketEvalInput): TokenBucketEvalInput {
  if (!Number.isFinite(input.capacity) || input.capacity <= 0) {
    throw new Error("INVALID_TOKEN_BUCKET_CAPACITY");
  }
  if (!Number.isFinite(input.refillPerSec) || input.refillPerSec <= 0) {
    throw new Error("INVALID_TOKEN_BUCKET_REFILL_RATE");
  }
  if (!Number.isFinite(input.requestedTokens) || input.requestedTokens <= 0) {
    throw new Error("INVALID_REQUESTED_TOKENS");
  }
  if (input.requestedTokens > input.capacity) {
    throw new Error("REQUESTED_TOKENS_EXCEEDS_CAPACITY");
  }
  if (!Number.isFinite(input.nowMs)) {
    throw new Error("INVALID_TOKEN_BUCKET_NOW_MS");
  }
  return {
    ...input,
    ttlMs: normalizePositiveIntMs(input.ttlMs, "TTL_MS"),
  };
}

const LUA_DEL_IF_EQUALS = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

const LUA_INCR_WITH_TTL = `
local current = redis.call("INCR", KEYS[1])
if current == 1 or redis.call("PTTL", KEYS[1]) < 0 then
  redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return current
`;

const LUA_TOKEN_BUCKET = `
local capacity = tonumber(ARGV[1])
local refill_per_sec = tonumber(ARGV[2])
local requested = tonumber(ARGV[3])
local now_ms = tonumber(ARGV[4])
local ttl_ms = tonumber(ARGV[5])

local data = redis.call("HMGET", KEYS[1], "tokens", "updated_ms")
local tokens = tonumber(data[1])
local updated_ms = tonumber(data[2])
if tokens == nil or updated_ms == nil then
  tokens = capacity
  updated_ms = now_ms
end

local elapsed_ms = math.max(0, now_ms - updated_ms)
local refilled = (elapsed_ms / 1000.0) * refill_per_sec
tokens = math.min(capacity, tokens + refilled)

local allowed = 0
local retry_after_ms = 0
if tokens >= requested then
  tokens = tokens - requested
  allowed = 1
else
  local deficit = requested - tokens
  retry_after_ms = math.ceil((deficit / refill_per_sec) * 1000.0)
end

local next_updated_ms = math.max(updated_ms, now_ms)
redis.call("HMSET", KEYS[1], "tokens", tostring(tokens), "updated_ms", tostring(next_updated_ms))
redis.call("PEXPIRE", KEYS[1], ttl_ms)
return { allowed, tostring(tokens), tostring(retry_after_ms) }
`;

function parseTokenBucketTuple(raw: unknown): TokenBucketEvalResult {
  if (!Array.isArray(raw) || raw.length < 3) {
    throw new Error("REDIS_TOKEN_BUCKET_INVALID_REPLY");
  }
  const allowedFlag = Number(raw[0]);
  const remainingTokens = Number(raw[1]);
  const retryAfterMs = Number(raw[2]);
  return {
    allowed: allowedFlag === 1,
    remainingTokens: Number.isFinite(remainingTokens) ? remainingTokens : 0,
    retryAfterMs: Number.isFinite(retryAfterMs) ? Math.max(0, Math.ceil(retryAfterMs)) : 0,
  };
}

export interface IoRedisConnectionOptions {
  readonly connectTimeoutMs?: number;
  readonly commandTimeoutMs?: number;
  readonly maxRetriesPerRequest?: number | null;
  readonly lazyConnect?: boolean;
}

function dispatchToListeners(
  listeners: ReadonlySet<RedisMessageListener> | undefined,
  message: string,
): number {
  if (!listeners || listeners.size === 0) {
    return 0;
  }
  const snapshot = Array.from(listeners);
  for (const listener of snapshot) {
    try {
      listener(message);
    } catch {
      // Isolate individual subscriber errors so broadcast fan-out remains unaffected.
    }
  }
  return snapshot.length;
}

export class IoRedisAdapter implements RedisClientPort {
  readonly #client: Redis;
  #subscriber: Redis | null = null;
  readonly #channelListeners = new Map<string, Set<RedisMessageListener>>();

  constructor(client: Redis) {
    this.#client = client;
  }

  #ensureSubscriber(): Redis {
    if (this.#subscriber !== null) {
      return this.#subscriber;
    }
    const sub = this.#client.duplicate();
    sub.on("message", (channel: string, message: string) => {
      dispatchToListeners(this.#channelListeners.get(channel), message);
    });
    this.#subscriber = sub;
    return sub;
  }

  async #removeChannelListener(channel: string, listener: RedisMessageListener): Promise<void> {
    const current = this.#channelListeners.get(channel);
    if (!current) {
      return;
    }
    current.delete(listener);
    if (current.size > 0) {
      return;
    }
    this.#channelListeners.delete(channel);
    if (this.#subscriber !== null) {
      await this.#subscriber.unsubscribe(channel);
    }
  }

  static fromUrl(url: string, options: IoRedisConnectionOptions = {}): IoRedisAdapter {
    const redisOptions = {
      lazyConnect: options.lazyConnect ?? true,
      ...(options.connectTimeoutMs !== undefined
        ? { connectTimeout: options.connectTimeoutMs }
        : {}),
      ...(options.commandTimeoutMs !== undefined
        ? { commandTimeout: options.commandTimeoutMs }
        : {}),
      ...(options.maxRetriesPerRequest !== undefined
        ? { maxRetriesPerRequest: options.maxRetriesPerRequest }
        : {}),
    };
    return new IoRedisAdapter(new Redis(url, redisOptions));
  }

  async get(key: string): Promise<string | null> {
    return this.#client.get(key);
  }

  async set(key: string, value: string, options: RedisSetOptions = {}): Promise<boolean> {
    const normalizedPxMs =
      options.pxMs !== undefined ? normalizePositiveIntMs(options.pxMs, "PX_MS") : undefined;
    let reply: string | null;
    if (normalizedPxMs !== undefined && options.nx) {
      reply = await this.#client.set(key, value, "PX", normalizedPxMs, "NX");
    } else if (normalizedPxMs !== undefined) {
      reply = await this.#client.set(key, value, "PX", normalizedPxMs);
    } else if (options.nx) {
      reply = await this.#client.set(key, value, "NX");
    } else {
      reply = await this.#client.set(key, value);
    }
    return reply === "OK";
  }

  async del(key: string): Promise<number> {
    return this.#client.del(key);
  }

  async delIfEquals(key: string, expectedValue: string): Promise<boolean> {
    const deleted = await this.#client.eval(LUA_DEL_IF_EQUALS, 1, key, expectedValue);
    return Number(deleted) === 1;
  }

  async incrWithTtl(key: string, ttlMs: number): Promise<number> {
    const normalizedTtlMs = normalizePositiveIntMs(ttlMs, "TTL_MS");
    const value = await this.#client.eval(LUA_INCR_WITH_TTL, 1, key, String(normalizedTtlMs));
    return Number(value);
  }

  async evalTokenBucket(input: TokenBucketEvalInput): Promise<TokenBucketEvalResult> {
    const valid = normalizeTokenBucketInput(input);
    const raw = await this.#client.eval(
      LUA_TOKEN_BUCKET,
      1,
      valid.key,
      String(valid.capacity),
      String(valid.refillPerSec),
      String(valid.requestedTokens),
      String(valid.nowMs),
      String(valid.ttlMs),
    );
    return parseTokenBucketTuple(raw);
  }

  async pttlMs(key: string): Promise<number> {
    return this.#client.pttl(key);
  }

  async publish(channel: string, message: string): Promise<number> {
    return this.#client.publish(channel, message);
  }

  async subscribe(channel: string, listener: RedisMessageListener): Promise<RedisUnsubscribeFn> {
    const sub = this.#ensureSubscriber();
    let listeners = this.#channelListeners.get(channel);
    const isFirst = listeners === undefined;
    if (!listeners) {
      listeners = new Set();
      this.#channelListeners.set(channel, listeners);
    }
    listeners.add(listener);
    if (isFirst) {
      await sub.subscribe(channel);
    }
    let unsubscribed = false;
    return async () => {
      if (unsubscribed) {
        return;
      }
      unsubscribed = true;
      await this.#removeChannelListener(channel, listener);
    };
  }

  async close(): Promise<void> {
    this.#channelListeners.clear();
    if (this.#subscriber !== null) {
      const sub = this.#subscriber;
      this.#subscriber = null;
      await sub.quit();
    }
    await this.#client.quit();
  }
}

interface StoredEntry {
  value: string;
  expiresAtMs: number | null;
}

interface BucketEntry {
  tokens: number;
  updatedMs: number;
  expiresAtMs: number;
}

export interface InMemoryRedisOptions {
  readonly nowMs?: () => number;
}

export class InMemoryRedisAdapter implements RedisClientPort {
  readonly #nowMs: () => number;
  readonly #strings = new Map<string, StoredEntry>();
  readonly #buckets = new Map<string, BucketEntry>();
  readonly #channelListeners = new Map<string, Set<RedisMessageListener>>();

  constructor(options: InMemoryRedisOptions = {}) {
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  #readLiveEntry(key: string): StoredEntry | null {
    const entry = this.#strings.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs !== null && entry.expiresAtMs <= this.#nowMs()) {
      this.#strings.delete(key);
      return null;
    }
    return entry;
  }

  async get(key: string): Promise<string | null> {
    const entry = this.#readLiveEntry(key);
    return entry ? entry.value : null;
  }

  async set(key: string, value: string, options: RedisSetOptions = {}): Promise<boolean> {
    const normalizedPxMs =
      options.pxMs !== undefined ? normalizePositiveIntMs(options.pxMs, "PX_MS") : undefined;
    const existing = this.#readLiveEntry(key);
    if (options.nx && existing !== null) {
      return false;
    }
    const expiresAtMs = normalizedPxMs !== undefined ? this.#nowMs() + normalizedPxMs : null;
    this.#strings.set(key, { value, expiresAtMs });
    return true;
  }

  async del(key: string): Promise<number> {
    const existed = this.#readLiveEntry(key) !== null;
    this.#strings.delete(key);
    this.#buckets.delete(key);
    return existed ? 1 : 0;
  }

  async delIfEquals(key: string, expectedValue: string): Promise<boolean> {
    const entry = this.#readLiveEntry(key);
    if (!entry || entry.value !== expectedValue) {
      return false;
    }
    this.#strings.delete(key);
    return true;
  }

  async incrWithTtl(key: string, ttlMs: number): Promise<number> {
    const normalizedTtlMs = normalizePositiveIntMs(ttlMs, "TTL_MS");
    const existing = this.#readLiveEntry(key);
    const currentVal = existing ? Number.parseInt(existing.value, 10) : 0;
    const nextVal = (Number.isFinite(currentVal) ? currentVal : 0) + 1;
    const expiresAtMs =
      existing && existing.expiresAtMs !== null
        ? existing.expiresAtMs
        : this.#nowMs() + normalizedTtlMs;
    this.#strings.set(key, { value: String(nextVal), expiresAtMs });
    return nextVal;
  }

  async evalTokenBucket(input: TokenBucketEvalInput): Promise<TokenBucketEvalResult> {
    const valid = normalizeTokenBucketInput(input);
    const existing = this.#buckets.get(valid.key);
    const live = existing && existing.expiresAtMs > valid.nowMs ? existing : null;
    const baseTokens = live ? live.tokens : valid.capacity;
    const lastUpdatedMs = live ? live.updatedMs : valid.nowMs;
    const elapsedMs = Math.max(0, valid.nowMs - lastUpdatedMs);
    const refilled = (elapsedMs / 1_000) * valid.refillPerSec;
    let tokens = Math.min(valid.capacity, baseTokens + refilled);

    let allowed = false;
    let retryAfterMs = 0;
    if (tokens >= valid.requestedTokens) {
      tokens -= valid.requestedTokens;
      allowed = true;
    } else {
      const deficit = valid.requestedTokens - tokens;
      retryAfterMs = Math.ceil((deficit / valid.refillPerSec) * 1_000);
    }

    const nextUpdatedMs = Math.max(lastUpdatedMs, valid.nowMs);
    this.#buckets.set(valid.key, {
      tokens,
      updatedMs: nextUpdatedMs,
      expiresAtMs: nextUpdatedMs + valid.ttlMs,
    });
    return { allowed, remainingTokens: tokens, retryAfterMs };
  }

  async pttlMs(key: string): Promise<number> {
    const entry = this.#readLiveEntry(key);
    if (!entry) {
      return -2;
    }
    if (entry.expiresAtMs === null) {
      return -1;
    }
    return Math.max(0, entry.expiresAtMs - this.#nowMs());
  }

  async publish(channel: string, message: string): Promise<number> {
    return dispatchToListeners(this.#channelListeners.get(channel), message);
  }

  async subscribe(channel: string, listener: RedisMessageListener): Promise<RedisUnsubscribeFn> {
    let listeners = this.#channelListeners.get(channel);
    if (!listeners) {
      listeners = new Set();
      this.#channelListeners.set(channel, listeners);
    }
    listeners.add(listener);
    let unsubscribed = false;
    return async () => {
      if (unsubscribed) {
        return;
      }
      unsubscribed = true;
      const current = this.#channelListeners.get(channel);
      if (!current) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.#channelListeners.delete(channel);
      }
    };
  }

  async close(): Promise<void> {
    this.#strings.clear();
    this.#buckets.clear();
    this.#channelListeners.clear();
  }
}
