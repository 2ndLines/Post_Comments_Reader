import crypto from "node:crypto";
import {
  type AdminFeedbackItem,
  AdminFeedbackItemSchema,
  type AdminFeedbackListResponse,
  AdminFeedbackListResponseSchema,
  type AdminFeedbackUpdateRequest,
  AdminFeedbackUpdateRequestSchema,
  type AdminRole,
  ClientFeedbackSubmitRequestSchema,
  type ClientFeedbackSubmitResponse,
  ClientFeedbackSubmitResponseSchema,
  type FeedbackStatus,
  type RegionCode,
} from "@pcr/contracts";
import { OpsClosureError } from "./errors.ts";

const URL_SCRUB_PATTERN = /https?:\/\/[^\s"'<>()[\]]+/gi;
const MAX_FEEDBACK_CONTENT_CHARS = 500;
const MIN_SUPPORT_CODE_CHARS = 6;
const MAX_SUPPORT_CODE_CHARS = 64;

export interface SubmitFeedbackInput {
  readonly userId: string;
  readonly supportCode: string | null;
  readonly regionCode: RegionCode;
  readonly content: string;
  readonly appVersion: string;
  readonly osVersion: string;
  readonly recentTaskIds?: readonly string[] | undefined;
}

export interface ListFeedbackFilter {
  readonly status?: FeedbackStatus | undefined;
  readonly supportCode?: string | undefined;
  readonly taskId?: string | undefined;
  readonly sinceEpochMs?: number | undefined;
  readonly untilEpochMs?: number | undefined;
}

export interface FeedbackUpdateActor {
  readonly adminId: string;
  readonly activeRole?: AdminRole | undefined;
}

export interface FeedbackServiceOptions {
  readonly regionCode: RegionCode;
  readonly nowMs?: () => number;
}

interface StoredFeedbackRecord {
  ownerUserId: string | null;
  ownerLinkHash: string;
  item: AdminFeedbackItem;
}

function normalizeSupportCode(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length < MIN_SUPPORT_CODE_CHARS || trimmed.length > MAX_SUPPORT_CODE_CHARS) {
    throw new OpsClosureError(400, "INVALID_PAYLOAD", "Invalid feedback support_code");
  }
  return trimmed;
}

function validateEpochBound(value: number | undefined, fieldName: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new OpsClosureError(
      400,
      "INVALID_PAYLOAD",
      `${fieldName} must be a non-negative safe integer`,
    );
  }
  return value;
}

function computeIrreversibleOwnerHash(userId: string): string {
  const salt = crypto.randomBytes(32).toString("hex");
  return crypto.createHash("sha256").update(`erased:${salt}:${userId}`, "utf8").digest("hex");
}

function redactHttpUrls(content: string): string {
  const scrubbed = content.replace(URL_SCRUB_PATTERN, "[REDACTED_URL]").trim();
  if (scrubbed.length === 0) {
    return "[REDACTED_URL]";
  }
  return scrubbed.slice(0, MAX_FEEDBACK_CONTENT_CHARS);
}

function matchesTextCriterion(actual: string | null, expected: string | undefined): boolean {
  const trimmed = expected?.trim() ?? "";
  return trimmed.length === 0 || actual === trimmed;
}

function matchesTaskCriterion(taskIds: readonly string[], expected: string | undefined): boolean {
  const trimmed = expected?.trim() ?? "";
  return trimmed.length === 0 || taskIds.includes(trimmed);
}

function matchesTimeBounds(
  createdAtEpochMs: number,
  sinceEpochMs: number | undefined,
  untilEpochMs: number | undefined,
): boolean {
  if (sinceEpochMs !== undefined && createdAtEpochMs < sinceEpochMs) {
    return false;
  }
  if (untilEpochMs !== undefined && createdAtEpochMs > untilEpochMs) {
    return false;
  }
  return true;
}

function matchesFeedbackFilter(item: AdminFeedbackItem, filter: ListFeedbackFilter): boolean {
  if (filter.status !== undefined && item.status !== filter.status) {
    return false;
  }
  if (!matchesTextCriterion(item.support_code, filter.supportCode)) {
    return false;
  }
  if (!matchesTaskCriterion(item.recent_task_ids, filter.taskId)) {
    return false;
  }
  return matchesTimeBounds(item.created_at_epoch_ms, filter.sinceEpochMs, filter.untilEpochMs);
}

function cloneFeedbackItem(item: AdminFeedbackItem): AdminFeedbackItem {
  return {
    ...item,
    recent_task_ids: [...item.recent_task_ids],
  };
}

/**
 * Region-isolated in-app user feedback store and admin lifecycle service.
 * Never logs user-submitted feedback text or reproduction links.
 */
export class FeedbackService {
  readonly #regionCode: RegionCode;
  readonly #nowMs: () => number;
  readonly #records = new Map<string, StoredFeedbackRecord>();

  constructor(options: FeedbackServiceOptions) {
    this.#regionCode = options.regionCode;
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  submitFeedback(input: SubmitFeedbackInput): ClientFeedbackSubmitResponse {
    if (input.regionCode !== this.#regionCode) {
      throw new OpsClosureError(
        403,
        "REGION_MISMATCH",
        "Feedback submission region does not match deployed region",
      );
    }
    const userId = input.userId.trim();
    if (userId.length === 0) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Feedback submitter identity is required");
    }

    const parsed = ClientFeedbackSubmitRequestSchema.safeParse({
      content: input.content,
      app_version: input.appVersion,
      os_version: input.osVersion,
      ...(input.recentTaskIds !== undefined ? { recent_task_ids: [...input.recentTaskIds] } : {}),
    });
    if (!parsed.success) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Invalid feedback submission payload");
    }

    const supportCode = normalizeSupportCode(input.supportCode);
    const nowEpochMs = this.#nowMs();
    const feedbackId = `fbk_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

    const item = AdminFeedbackItemSchema.parse({
      feedback_id: feedbackId,
      region_code: this.#regionCode,
      support_code: supportCode,
      content: parsed.data.content,
      app_version: parsed.data.app_version,
      os_version: parsed.data.os_version,
      recent_task_ids: parsed.data.recent_task_ids ?? [],
      status: "OPEN",
      internal_note: null,
      external_ticket_ref: null,
      repro_url_redacted: false,
      created_at_epoch_ms: nowEpochMs,
      updated_at_epoch_ms: nowEpochMs,
    });

    this.#records.set(feedbackId, {
      ownerUserId: userId,
      ownerLinkHash: crypto.createHash("sha256").update(`active:${userId}`, "utf8").digest("hex"),
      item,
    });

    return ClientFeedbackSubmitResponseSchema.parse({
      feedback_id: feedbackId,
      submitted_at_epoch_ms: nowEpochMs,
    });
  }

  getFeedback(feedbackId: string): AdminFeedbackItem | null {
    const existing = this.#records.get(feedbackId.trim());
    return existing ? cloneFeedbackItem(existing.item) : null;
  }

  listFeedback(filter: ListFeedbackFilter = {}): AdminFeedbackListResponse {
    const sinceEpochMs = validateEpochBound(filter.sinceEpochMs, "sinceEpochMs");
    const untilEpochMs = validateEpochBound(filter.untilEpochMs, "untilEpochMs");
    const normalizedFilter: ListFeedbackFilter = {
      ...filter,
      sinceEpochMs,
      untilEpochMs,
    };

    const items = Array.from(this.#records.values(), (entry) => cloneFeedbackItem(entry.item))
      .filter((item) => matchesFeedbackFilter(item, normalizedFilter))
      .sort(
        (a, b) =>
          b.created_at_epoch_ms - a.created_at_epoch_ms ||
          b.feedback_id.localeCompare(a.feedback_id),
      );

    return AdminFeedbackListResponseSchema.parse({ items });
  }

  updateFeedback(
    feedbackId: string,
    input: AdminFeedbackUpdateRequest,
    actor: FeedbackUpdateActor | string,
  ): AdminFeedbackItem {
    const actorId = typeof actor === "string" ? actor.trim() : actor.adminId.trim();
    if (actorId.length === 0) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Feedback update actor is required");
    }
    const parsed = AdminFeedbackUpdateRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Invalid feedback update payload");
    }

    const normalizedId = feedbackId.trim();
    const record = this.#records.get(normalizedId);
    if (!record) {
      throw new OpsClosureError(404, "RESOURCE_NOT_FOUND", "Feedback entry not found");
    }

    const req = parsed.data;
    const shouldRedactUrl = req.redact_repro_url === true;
    const nextContent = shouldRedactUrl ? redactHttpUrls(record.item.content) : record.item.content;
    const nextItem = AdminFeedbackItemSchema.parse({
      ...record.item,
      content: nextContent,
      status: req.status ?? record.item.status,
      internal_note:
        req.internal_note !== undefined ? req.internal_note : record.item.internal_note,
      external_ticket_ref:
        req.external_ticket_ref !== undefined
          ? req.external_ticket_ref
          : record.item.external_ticket_ref,
      repro_url_redacted: shouldRedactUrl ? true : record.item.repro_url_redacted,
      updated_at_epoch_ms: this.#nowMs(),
    });

    record.item = nextItem;
    return cloneFeedbackItem(nextItem);
  }

  anonymizeForErasedAccount(userId: string): number {
    const normalizedUserId = userId.trim();
    if (normalizedUserId.length === 0) {
      return 0;
    }
    let anonymizedCount = 0;
    const nowEpochMs = this.#nowMs();
    for (const record of this.#records.values()) {
      if (record.ownerUserId !== normalizedUserId) {
        continue;
      }
      record.ownerUserId = null;
      record.ownerLinkHash = computeIrreversibleOwnerHash(normalizedUserId);
      record.item = AdminFeedbackItemSchema.parse({
        ...record.item,
        support_code: null,
        updated_at_epoch_ms: nowEpochMs,
      });
      anonymizedCount += 1;
    }
    return anonymizedCount;
  }

  hasPlaintextUserLink(userId: string): boolean {
    const normalizedUserId = userId.trim();
    if (normalizedUserId.length === 0) {
      return false;
    }
    for (const record of this.#records.values()) {
      if (record.ownerUserId === normalizedUserId) {
        return true;
      }
    }
    return false;
  }
}
