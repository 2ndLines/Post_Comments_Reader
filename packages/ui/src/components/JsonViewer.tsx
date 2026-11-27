import { cn } from "../lib/cn.ts";

export const REDACTED_VALUE = "[REDACTED]";
export const CIRCULAR_VALUE = "[CIRCULAR]";

const SUBSTRING_SENSITIVE_PATTERNS: readonly string[] = [
  "secret",
  "token",
  "password",
  "passwd",
  "cookie",
  "email_enc",
  "session_key_enc",
  "private_key",
  "recovery_code",
  "api_key",
  "authorization",
  "credential",
  "dek",
];

const SEGMENT_SENSITIVE_PATTERNS: readonly string[] = ["pem", "dek", "salt", "hmac"];

const VALUE_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
];

function normalizeKeyForScan(rawKey: string): string {
  return rawKey
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s.]+/g, "_")
    .toLowerCase();
}

export function scrubSecretStrings(raw: string): string {
  let sanitized = raw;
  for (const pattern of VALUE_SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, REDACTED_VALUE);
  }
  return sanitized;
}

export function isSensitiveJsonKey(rawKey: string): boolean {
  const normalized = normalizeKeyForScan(rawKey);
  const compact = normalized.replaceAll("_", "");

  for (const pattern of SUBSTRING_SENSITIVE_PATTERNS) {
    if (normalized.includes(pattern) || compact.includes(pattern.replaceAll("_", ""))) {
      return true;
    }
  }

  const segments = normalized.split("_");
  if (segments[segments.length - 1] === "enc") {
    return true;
  }
  for (const seg of segments) {
    if (SEGMENT_SENSITIVE_PATTERNS.includes(seg)) {
      return true;
    }
  }
  return false;
}

function redactObjectEntries(
  obj: object,
  activeAncestors: WeakSet<object>,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(obj)) {
    sanitized[key] = isSensitiveJsonKey(key)
      ? REDACTED_VALUE
      : redactRecursive(nested, activeAncestors);
  }
  return sanitized;
}

function redactRecursive(value: unknown, activeAncestors: WeakSet<object>): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "string") {
    return scrubSecretStrings(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (activeAncestors.has(value)) {
    return CIRCULAR_VALUE;
  }

  activeAncestors.add(value);
  try {
    return Array.isArray(value)
      ? value.map((item) => redactRecursive(item, activeAncestors))
      : redactObjectEntries(value, activeAncestors);
  } finally {
    activeAncestors.delete(value);
  }
}

export function redactSensitiveJson(value: unknown): unknown {
  return redactRecursive(value, new WeakSet<object>());
}

export interface JsonViewerProps {
  readonly data: unknown;
  readonly title?: string;
  readonly maxHeightClass?: string;
  readonly className?: string;
}

export function JsonViewer({
  data,
  title,
  maxHeightClass = "max-h-72",
  className,
}: JsonViewerProps) {
  const safePayload = redactSensitiveJson(data);
  const serialized = JSON.stringify(safePayload, null, 2);

  return (
    <div
      data-slot="json-viewer"
      className={cn("min-w-0 rounded-lg border border-rule bg-paper", className)}
    >
      {title ? (
        <div className="border-b border-rule px-3 py-1.5 text-[11px] font-medium text-ink-muted">
          {title}
        </div>
      ) : null}
      <pre
        className={cn(
          "m-0 overflow-auto p-3 font-mono text-[11px] leading-5 text-ink-2",
          maxHeightClass,
        )}
      >
        {serialized}
      </pre>
    </div>
  );
}
