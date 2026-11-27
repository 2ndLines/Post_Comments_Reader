import crypto from "node:crypto";
import type { AdminRole, RegionCode } from "@pcr/contracts";
import { scrubSecrets } from "../llm-substrate/index.ts";

export type AlertSeverity = "INFO" | "WARN" | "CRITICAL";

export interface AdminAlertEvent {
  readonly alertId: string;
  readonly severity: AlertSeverity;
  readonly eventType: string;
  readonly regionCode: RegionCode;
  readonly adminId: string;
  readonly activeRole: AdminRole | null;
  readonly summary: string;
  readonly auditId: string | null;
  readonly occurredAtEpochMs: number;
  readonly broadcastAllChannels: boolean;
}

export interface AlertChannelPort {
  readonly channelId: string;
  send(event: AdminAlertEvent): Promise<void>;
}

export interface AlertDispatchFailure {
  readonly channelId: string;
  readonly errorMessage: string;
}

export interface AlertDispatchResult {
  readonly alertId: string;
  readonly deliveredChannelIds: readonly string[];
  readonly failedChannels: readonly AlertDispatchFailure[];
}

export interface AlertDeliveryMetrics {
  readonly totalDispatched: number;
  readonly totalDelivered: number;
  readonly totalFailed: number;
  readonly failuresByChannel: Readonly<Record<string, number>>;
}

export interface DispatchAdminAlertInput {
  readonly severity: AlertSeverity;
  readonly eventType: string;
  readonly regionCode: RegionCode;
  readonly adminId: string;
  readonly activeRole: AdminRole | null;
  readonly summary: string;
  readonly auditId?: string | null;
  readonly broadcastAllChannels?: boolean;
}

export interface AdminAlertNotifierOptions {
  readonly channels: readonly AlertChannelPort[];
  readonly nowMs?: () => number;
}

export class InMemoryAlertChannel implements AlertChannelPort {
  readonly channelId: string;
  readonly #events: AdminAlertEvent[] = [];

  constructor(channelId = "in-memory-alerts") {
    this.channelId = channelId;
  }

  get events(): readonly AdminAlertEvent[] {
    return this.#events;
  }

  async send(event: AdminAlertEvent): Promise<void> {
    this.#events.push(event);
  }
}

function selectTargetChannels(
  channels: readonly AlertChannelPort[],
  broadcastAll: boolean,
): readonly AlertChannelPort[] {
  if (broadcastAll || channels.length <= 1) {
    return channels;
  }
  return channels;
}

export class AdminAlertNotifier {
  readonly #channels: readonly AlertChannelPort[];
  readonly #nowMs: () => number;
  #totalDispatched = 0;
  #totalDelivered = 0;
  #totalFailed = 0;
  readonly #failuresByChannel = new Map<string, number>();

  constructor(options: AdminAlertNotifierOptions) {
    this.#channels = [...options.channels];
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  get channelCount(): number {
    return this.#channels.length;
  }

  getMetrics(): AlertDeliveryMetrics {
    const failuresByChannel: Record<string, number> = {};
    for (const [channelId, count] of this.#failuresByChannel.entries()) {
      failuresByChannel[channelId] = count;
    }
    return {
      totalDispatched: this.#totalDispatched,
      totalDelivered: this.#totalDelivered,
      totalFailed: this.#totalFailed,
      failuresByChannel,
    };
  }

  async notifyAllChannels(
    input: Omit<DispatchAdminAlertInput, "broadcastAllChannels">,
  ): Promise<AlertDispatchResult> {
    return this.dispatch({ ...input, broadcastAllChannels: true });
  }

  #recordSettledOutcome(
    channel: AlertChannelPort,
    outcome: PromiseSettledResult<void>,
    deliveredChannelIds: string[],
    failedChannels: AlertDispatchFailure[],
  ): void {
    if (outcome.status === "fulfilled") {
      this.#totalDelivered += 1;
      deliveredChannelIds.push(channel.channelId);
      return;
    }
    this.#totalFailed += 1;
    this.#failuresByChannel.set(
      channel.channelId,
      (this.#failuresByChannel.get(channel.channelId) ?? 0) + 1,
    );
    const rawErr =
      outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
    failedChannels.push({
      channelId: channel.channelId,
      errorMessage: scrubSecrets(rawErr).slice(0, 200),
    });
  }

  async dispatch(input: DispatchAdminAlertInput): Promise<AlertDispatchResult> {
    const alertId = `alrt_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const broadcastAll = input.broadcastAllChannels ?? false;
    const event: AdminAlertEvent = {
      alertId,
      severity: input.severity,
      eventType: input.eventType,
      regionCode: input.regionCode,
      adminId: input.adminId,
      activeRole: input.activeRole,
      summary: scrubSecrets(input.summary).slice(0, 500),
      auditId: input.auditId ?? null,
      occurredAtEpochMs: this.#nowMs(),
      broadcastAllChannels: broadcastAll,
    };

    const targets = selectTargetChannels(this.#channels, broadcastAll);
    this.#totalDispatched += 1;

    const settled = await Promise.allSettled(targets.map((channel) => channel.send(event)));
    const deliveredChannelIds: string[] = [];
    const failedChannels: AlertDispatchFailure[] = [];

    for (let idx = 0; idx < targets.length; idx += 1) {
      const channel = targets[idx];
      const outcome = settled[idx];
      if (channel && outcome) {
        this.#recordSettledOutcome(channel, outcome, deliveredChannelIds, failedChannels);
      }
    }

    return { alertId, deliveredChannelIds, failedChannels };
  }
}
