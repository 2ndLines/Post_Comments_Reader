import crypto from "node:crypto";
import {
  type RegionCode,
  RegionCodeSchema,
  type RuntimeEmergencyFlagKey,
  RuntimeEmergencyFlagKeySchema,
  type RuntimeFlagState,
  RuntimeFlagStateSchema,
} from "@pcr/contracts";
import { z } from "zod";
import type { RedisClientPort, RedisUnsubscribeFn } from "../../platform/redis/client.ts";

const MS_PER_HOUR = 3_600_000;
const DEFAULT_FLAG_MAX_HOURS = 24;
const DEFAULT_FLAG_APPLY_SEC = 10;

export type RuntimeFlagErrorCode = "INVALID_PAYLOAD" | "ADMIN_REGION_MISMATCH";

export class RuntimeFlagError extends Error {
  readonly statusCode: 400 | 403;
  readonly errorCode: RuntimeFlagErrorCode;

  constructor(statusCode: 400 | 403, errorCode: RuntimeFlagErrorCode, message: string) {
    super(message);
    this.name = "RuntimeFlagError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface SetRuntimeFlagInput {
  readonly region_code: RegionCode;
  readonly flag_key: RuntimeEmergencyFlagKey;
  readonly enabled: boolean;
  readonly ttl_hours: number;
  readonly incident_id?: string | undefined;
}

export interface RuntimeFlagServiceOptions {
  readonly regionCode: RegionCode;
  readonly flagMaxHours?: number;
  readonly flagApplySec?: number;
  readonly expectedInstanceCount?: number;
  readonly redis: RedisClientPort;
  readonly nowMs?: () => number;
}

export interface RuntimeFlagInstanceSubscriberOptions {
  readonly redis: RedisClientPort;
  readonly regionCode: RegionCode;
  readonly instanceId: string;
  readonly nowMs?: () => number;
}

const FlagBroadcastEventSchema = z
  .object({
    eventId: z.string().min(4).max(128),
    regionCode: RegionCodeSchema,
    flagKey: RuntimeEmergencyFlagKeySchema,
    enabled: z.boolean(),
    expiresAtEpochMs: z.number().int().min(0),
  })
  .strict();

const FlagAckEventSchema = z
  .object({
    eventId: z.string().min(4).max(128),
    instanceId: z.string().min(1).max(128),
    appliedAtEpochMs: z.number().int().min(0),
  })
  .strict();

export function runtimeFlagsChannelForRegion(regionCode: RegionCode): string {
  return `pcr:flags:${regionCode}`;
}

export function runtimeFlagAckChannelForEvent(eventId: string): string {
  return `pcr:flags:ack:${eventId}`;
}

interface LocalFlagRecord {
  readonly enabled: boolean;
  readonly expiresAtEpochMs: number;
}

export class RuntimeFlagInstanceSubscriber {
  readonly #redis: RedisClientPort;
  readonly #regionCode: RegionCode;
  readonly #instanceId: string;
  readonly #nowMs: () => number;
  readonly #flags = new Map<RuntimeEmergencyFlagKey, LocalFlagRecord>();
  #unsubscribe: RedisUnsubscribeFn | null = null;

  constructor(options: RuntimeFlagInstanceSubscriberOptions) {
    this.#redis = options.redis;
    this.#regionCode = options.regionCode;
    this.#instanceId = options.instanceId;
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  get instanceId(): string {
    return this.#instanceId;
  }

  async start(): Promise<void> {
    if (this.#unsubscribe !== null) {
      return;
    }
    this.#unsubscribe = await this.#redis.subscribe(
      runtimeFlagsChannelForRegion(this.#regionCode),
      (rawMessage) => {
        void this.#handleBroadcastMessage(rawMessage);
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

  isFlagEnabled(flagKey: RuntimeEmergencyFlagKey, nowMsOverride?: number): boolean {
    const record = this.#flags.get(flagKey);
    if (!record || !record.enabled) {
      return false;
    }
    const effectiveNowMs = nowMsOverride ?? this.#nowMs();
    return effectiveNowMs < record.expiresAtEpochMs;
  }

  async #handleBroadcastMessage(rawMessage: string): Promise<void> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMessage);
    } catch {
      return;
    }
    const parsed = FlagBroadcastEventSchema.safeParse(parsedJson);
    if (!parsed.success || parsed.data.regionCode !== this.#regionCode) {
      return;
    }
    const evt = parsed.data;
    this.#flags.set(evt.flagKey, {
      enabled: evt.enabled,
      expiresAtEpochMs: evt.expiresAtEpochMs,
    });
    await this.#redis.publish(
      runtimeFlagAckChannelForEvent(evt.eventId),
      JSON.stringify({
        eventId: evt.eventId,
        instanceId: this.#instanceId,
        appliedAtEpochMs: this.#nowMs(),
      }),
    );
  }
}

function parseAckInstanceId(rawMessage: string, expectedEventId: string): string | null {
  try {
    const parsed = FlagAckEventSchema.safeParse(JSON.parse(rawMessage));
    if (!parsed.success || parsed.data.eventId !== expectedEventId) {
      return null;
    }
    return parsed.data.instanceId;
  } catch {
    return null;
  }
}

function computeApplyLatencySec(
  wallStartMs: number,
  clockStartMs: number,
  clockEndMs: number,
): number {
  const wallElapsedSec = Math.max(0, (Date.now() - wallStartMs) / 1_000);
  const clockElapsedSec = Math.max(0, (clockEndMs - clockStartMs) / 1_000);
  return Number(Math.max(wallElapsedSec, clockElapsedSec).toFixed(3));
}

export class RuntimeFlagService {
  readonly #regionCode: RegionCode;
  readonly #flagMaxHours: number;
  readonly #flagApplySec: number;
  readonly #expectedInstanceCount: number | undefined;
  readonly #redis: RedisClientPort;
  readonly #nowMs: () => number;
  readonly #flags = new Map<RuntimeEmergencyFlagKey, RuntimeFlagState>();

  constructor(options: RuntimeFlagServiceOptions) {
    this.#regionCode = options.regionCode;
    this.#flagMaxHours = options.flagMaxHours ?? DEFAULT_FLAG_MAX_HOURS;
    this.#flagApplySec = options.flagApplySec ?? DEFAULT_FLAG_APPLY_SEC;
    this.#expectedInstanceCount = options.expectedInstanceCount;
    this.#redis = options.redis;
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  get regionCode(): RegionCode {
    return this.#regionCode;
  }

  get flagMaxHours(): number {
    return this.#flagMaxHours;
  }

  get flagApplySec(): number {
    return this.#flagApplySec;
  }

  isFlagEnabled(
    regionCode: RegionCode,
    flagKey: RuntimeEmergencyFlagKey,
    nowMsOverride?: number,
  ): boolean {
    if (regionCode !== this.#regionCode) {
      return false;
    }
    const state = this.#flags.get(flagKey);
    if (!state || !state.enabled) {
      return false;
    }
    const effectiveNowMs = nowMsOverride ?? this.#nowMs();
    return effectiveNowMs < state.expires_at_epoch_ms;
  }

  listFlags(nowMsOverride?: number): readonly RuntimeFlagState[] {
    const effectiveNowMs = nowMsOverride ?? this.#nowMs();
    return Array.from(this.#flags.values(), (flag) => ({
      ...flag,
      enabled: flag.enabled && effectiveNowMs < flag.expires_at_epoch_ms,
    }));
  }

  async setFlag(input: SetRuntimeFlagInput): Promise<RuntimeFlagState> {
    if (input.region_code !== this.#regionCode) {
      throw new RuntimeFlagError(
        403,
        "ADMIN_REGION_MISMATCH",
        `Runtime flag region ${input.region_code} does not match ${this.#regionCode}`,
      );
    }
    const parsedKey = RuntimeEmergencyFlagKeySchema.safeParse(input.flag_key);
    if (!parsedKey.success) {
      throw new RuntimeFlagError(
        400,
        "INVALID_PAYLOAD",
        "Runtime flag key is not in the allowlist",
      );
    }
    if (
      !Number.isSafeInteger(input.ttl_hours) ||
      input.ttl_hours < 1 ||
      input.ttl_hours > this.#flagMaxHours
    ) {
      throw new RuntimeFlagError(
        400,
        "INVALID_PAYLOAD",
        `FLAG_DURATION_EXCEEDED: ttl_hours (${String(input.ttl_hours)}) must be an integer in [1, ${this.#flagMaxHours}]`,
      );
    }

    const clockStartMs = this.#nowMs();
    const wallStartMs = Date.now();
    const ttlMs = input.ttl_hours * MS_PER_HOUR;
    const expiresAtEpochMs = clockStartMs + ttlMs;
    const eventId = `flgev_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

    await this.#redis.set(
      `pcr:flags:state:${this.#regionCode}:${parsedKey.data}`,
      JSON.stringify({
        flagKey: parsedKey.data,
        enabled: input.enabled,
        expiresAtEpochMs,
      }),
      { pxMs: ttlMs },
    );

    const appliedInstanceCount = await this.#broadcastAndCollectAcks({
      eventId,
      flagKey: parsedKey.data,
      enabled: input.enabled,
      expiresAtEpochMs,
    });
    const applyLatencySec = computeApplyLatencySec(wallStartMs, clockStartMs, this.#nowMs());

    const state = RuntimeFlagStateSchema.parse({
      flag_key: parsedKey.data,
      region_code: this.#regionCode,
      enabled: input.enabled,
      expires_at_epoch_ms: expiresAtEpochMs,
      applied_instance_count: appliedInstanceCount,
      apply_latency_sec: applyLatencySec,
    });
    this.#flags.set(parsedKey.data, state);
    return { ...state };
  }

  async #broadcastAndCollectAcks(params: {
    readonly eventId: string;
    readonly flagKey: RuntimeEmergencyFlagKey;
    readonly enabled: boolean;
    readonly expiresAtEpochMs: number;
  }): Promise<number> {
    const ackedInstances = new Set<string>();
    let targetCount = this.#expectedInstanceCount ?? 0;
    let resolveWait: (() => void) | null = null;

    const unsubscribeAck = await this.#redis.subscribe(
      runtimeFlagAckChannelForEvent(params.eventId),
      (rawMessage) => {
        const instanceId = parseAckInstanceId(rawMessage, params.eventId);
        if (instanceId === null) {
          return;
        }
        ackedInstances.add(instanceId);
        if (targetCount > 0 && ackedInstances.size >= targetCount && resolveWait !== null) {
          resolveWait();
        }
      },
    );

    try {
      const deliveredCount = await this.#redis.publish(
        runtimeFlagsChannelForRegion(this.#regionCode),
        JSON.stringify({
          eventId: params.eventId,
          regionCode: this.#regionCode,
          flagKey: params.flagKey,
          enabled: params.enabled,
          expiresAtEpochMs: params.expiresAtEpochMs,
        }),
      );
      targetCount = this.#expectedInstanceCount ?? deliveredCount;
      if (targetCount > 0 && ackedInstances.size < targetCount) {
        await new Promise<void>((resolve) => {
          const timer = globalThis.setTimeout(resolve, this.#flagApplySec * 1_000);
          resolveWait = () => {
            globalThis.clearTimeout(timer);
            resolve();
          };
          if (ackedInstances.size >= targetCount) {
            resolveWait();
          }
        });
      }
      return ackedInstances.size;
    } finally {
      await unsubscribeAck();
    }
  }
}
