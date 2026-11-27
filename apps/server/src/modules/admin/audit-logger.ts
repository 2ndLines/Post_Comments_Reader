import crypto from "node:crypto";
import type { AdminRole } from "@pcr/contracts";
import type { AdminAuditLogRecord } from "../../platform/db/uow.ts";
import { scrubSecrets } from "../llm-substrate/index.ts";
import type { AdminLimitedDbGuard } from "./admin-limited-db.ts";

const EXTRA_SENSITIVE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+ PRIVATE KEY-----/g,
  /(?:cookie|set-cookie)\s*[:=]\s*[^\n;]+/gi,
  /https?:\/\/[^\s"'<>]+/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
];

export interface AdminAuditLoggerOptions {
  readonly limitedDb: AdminLimitedDbGuard;
  readonly auditHmacSecret: string;
  readonly nowMs?: () => number;
  readonly traceIdFactory?: () => string;
}

export interface AppendAdminAuditInput {
  readonly adminId: string;
  readonly activeRole: AdminRole;
  readonly action: string;
  readonly targetType: string;
  readonly subjectUserId?: string | null;
  readonly subjectRef?: string | null;
  readonly reason: string;
  readonly beforeSummary?: Record<string, unknown> | null;
  readonly afterSummary?: Record<string, unknown> | null;
  readonly traceId?: string;
  readonly knownSecrets?: readonly string[];
}

export interface ListAdminAuditInput {
  readonly subjectRef?: string;
  readonly limit?: number;
}

export function computeAuditSubjectRef(auditHmacSecret: string, userId: string): string {
  const digest = crypto.createHmac("sha256", auditHmacSecret).update(userId, "utf8").digest("hex");
  return `sub_${digest}`;
}

export function sanitizeAuditText(raw: string, knownSecrets: readonly string[] = []): string {
  let cleaned = scrubSecrets(raw, knownSecrets);
  for (const pattern of EXTRA_SENSITIVE_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[REDACTED]");
  }
  return cleaned;
}

function serializeSanitizedSummary(
  summary: Record<string, unknown> | null | undefined,
  knownSecrets: readonly string[],
): string | null {
  if (summary === null || summary === undefined) {
    return null;
  }
  const rawJson = JSON.stringify(summary);
  return sanitizeAuditText(rawJson, knownSecrets);
}

/**
 * Append-only audit logger with HMAC-SHA256 user pseudonymization.
 * Exposes strictly append() and read-only list() — zero update/delete methods.
 */
export class AdminAuditLogger {
  readonly #limitedDb: AdminLimitedDbGuard;
  readonly #auditHmacSecret: string;
  readonly #nowMs: () => number;
  readonly #traceIdFactory: () => string;

  constructor(options: AdminAuditLoggerOptions) {
    if (options.auditHmacSecret.trim().length < 8) {
      throw new Error("AUDIT_HMAC_SECRET_TOO_SHORT: must be at least 8 characters");
    }
    this.#limitedDb = options.limitedDb;
    this.#auditHmacSecret = options.auditHmacSecret;
    this.#nowMs = options.nowMs ?? (() => Date.now());
    this.#traceIdFactory =
      options.traceIdFactory ??
      (() => `trc_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`);
  }

  computeSubjectRef(userId: string): string {
    return computeAuditSubjectRef(this.#auditHmacSecret, userId);
  }

  async append(input: AppendAdminAuditInput): Promise<AdminAuditLogRecord> {
    const nowDate = new Date(this.#nowMs());
    const extraRedactions: string[] = [...(input.knownSecrets ?? [])];
    const resolvedSubjectRef =
      input.subjectUserId !== undefined && input.subjectUserId !== null
        ? this.computeSubjectRef(input.subjectUserId)
        : (input.subjectRef ?? null);

    if (input.subjectUserId) {
      extraRedactions.push(input.subjectUserId);
    }

    const record: AdminAuditLogRecord = {
      auditId: `aud_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      adminId: input.adminId,
      activeRole: input.activeRole,
      action: input.action,
      targetType: input.targetType,
      subjectRef: resolvedSubjectRef,
      reason: sanitizeAuditText(input.reason, extraRedactions).slice(0, 500),
      beforeJson: serializeSanitizedSummary(input.beforeSummary, extraRedactions),
      afterJson: serializeSanitizedSummary(input.afterSummary, extraRedactions),
      traceId: input.traceId ?? this.#traceIdFactory(),
      createdAt: nowDate,
    };

    return this.#limitedDb.withLimitedTransaction(async (tx) => {
      if (input.subjectUserId && resolvedSubjectRef !== null) {
        await tx.insertAuditSubjectIfAbsent({
          subjectRef: resolvedSubjectRef,
          userId: input.subjectUserId,
          createdAt: nowDate,
        });
      }
      return tx.appendAdminAuditLog(record);
    });
  }

  async list(input: ListAdminAuditInput = {}): Promise<AdminAuditLogRecord[]> {
    return this.#limitedDb.withLimitedTransaction(async (tx) => {
      if (input.subjectRef !== undefined) {
        return tx.listAdminAuditLogsBySubjectRef(input.subjectRef);
      }
      return tx.listAdminAuditLogs(input.limit ?? 100);
    });
  }
}
