import crypto from "node:crypto";
import {
  type RegionCode,
  type TestbenchAuditAction,
  type TestbenchAuditEntry,
  TestbenchAuditEntrySchema,
  type TestbenchRole,
} from "@pcr/contracts";
import { scrubSecrets } from "@pcr/server/llm-substrate";
import type { TbAuditRepository } from "../store/ports.ts";

export const TESTBENCH_AUDIT_RETENTION_DAYS = 365;
export const TESTBENCH_AUDIT_RETENTION_HOURS = TESTBENCH_AUDIT_RETENTION_DAYS * 24;
const TESTBENCH_AUDIT_RETENTION_MS = TESTBENCH_AUDIT_RETENTION_HOURS * 3600 * 1000;

const SENSITIVE_KEY_EXACT_NAMES: ReadonlySet<string> = new Set([
  "cookie",
  "cookies",
  "set_cookie",
  "authorization",
  "password",
  "secret",
  "private_key",
  "signing_key",
  "api_key",
  "access_token",
  "refresh_token",
  "bearer_token",
  "clean_text",
  "raw_text",
  "source_url",
]);

const EXTRA_VALUE_SCRUB_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+ PRIVATE KEY-----/g,
  /(?:cookie|set-cookie)\s*[:=]\s*[^\n;]+/gi,
  /https?:\/\/[^\s"'<>]+/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
];

export interface RecordTestbenchAuditInput {
  readonly actorId: string;
  readonly actorRole: TestbenchRole;
  readonly action: TestbenchAuditAction;
  readonly regionCode: RegionCode;
  readonly targetId: string;
  readonly reason: string;
  readonly detail?: Readonly<Record<string, unknown>>;
  readonly knownSecrets?: readonly string[];
}

export function isSensitiveAuditKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (SENSITIVE_KEY_EXACT_NAMES.has(normalized)) {
    return true;
  }
  if (
    normalized.endsWith("_enc") ||
    normalized.endsWith("-enc") ||
    /[A-Za-z0-9]Enc$/.test(key.trim())
  ) {
    return true;
  }
  if (
    normalized.includes("dek") ||
    normalized.includes("secret") ||
    normalized.includes("token") ||
    normalized.includes("password") ||
    normalized.includes("private_key") ||
    normalized.includes("signing_key")
  ) {
    return true;
  }
  return false;
}

export function scrubAuditText(raw: string, knownSecrets: readonly string[] = []): string {
  let cleaned = scrubSecrets(raw, knownSecrets);
  for (const pattern of EXTRA_VALUE_SCRUB_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[REDACTED]");
  }
  return cleaned;
}

function scrubAuditValue(value: unknown, knownSecrets: readonly string[]): unknown {
  if (typeof value === "string") {
    return scrubAuditText(value, knownSecrets);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubAuditValue(item, knownSecrets));
  }
  if (value !== null && typeof value === "object") {
    return scrubAuditRecord(value as Record<string, unknown>, knownSecrets);
  }
  return value;
}

export function scrubAuditRecord(
  record: Readonly<Record<string, unknown>>,
  knownSecrets: readonly string[] = [],
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, entryVal] of Object.entries(record)) {
    if (isSensitiveAuditKey(key)) {
      output[key] = "[REDACTED]";
      continue;
    }
    output[key] = scrubAuditValue(entryVal, knownSecrets);
  }
  return output;
}

export async function recordTestbenchAudit(
  auditRepo: TbAuditRepository,
  nowMs: () => number,
  input: RecordTestbenchAuditInput,
): Promise<TestbenchAuditEntry> {
  const createdAtEpochMs = nowMs();
  if (!Number.isSafeInteger(createdAtEpochMs) || createdAtEpochMs < 0) {
    throw new RangeError("Audit clock nowMs() must return a non-negative safe integer");
  }
  const knownSecrets = input.knownSecrets ?? [];
  const safeReason = scrubAuditText(input.reason, knownSecrets).trim().slice(0, 500) || "操作记录";
  const detailRedacted = input.detail ? scrubAuditRecord(input.detail, knownSecrets) : {};

  const entry = TestbenchAuditEntrySchema.parse({
    audit_id: `tba_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
    actor_id: input.actorId,
    actor_role: input.actorRole,
    action: input.action,
    region_code: input.regionCode,
    target_id: input.targetId,
    reason: safeReason,
    detail_redacted: detailRedacted,
    retention_hours: TESTBENCH_AUDIT_RETENTION_HOURS,
    created_at_epoch_ms: createdAtEpochMs,
    retention_expires_at_epoch_ms: createdAtEpochMs + TESTBENCH_AUDIT_RETENTION_MS,
  });

  return auditRepo.append(entry);
}
