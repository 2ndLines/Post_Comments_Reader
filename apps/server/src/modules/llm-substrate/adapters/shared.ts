import type { RegionCode } from "@pcr/contracts";
import {
  type FetchLike,
  type LlmMessage,
  type LlmProviderConfig,
  type LlmRawUsage,
  LlmSubstrateError,
  type LlmSubstrateErrorCode,
} from "../types.ts";

const GLOBAL_ONLY_VENDOR_FAMILIES: ReadonlySet<string> = new Set(["openai", "gemini", "anthropic"]);

const GLOBAL_ONLY_PROTOCOLS: ReadonlySet<string> = new Set(["gemini_native", "anthropic_native"]);

const GLOBAL_ONLY_HOST_MARKERS: readonly string[] = [
  "api.openai.com",
  "api.anthropic.com",
  "generativelanguage.googleapis.com",
];

const SECRET_TOKEN_PATTERNS: readonly RegExp[] = [
  /(?:sk-|AIza)[A-Za-z0-9_-]{6,}/g,
  /Bearer\s+[A-Za-z0-9._-]{8,}/gi,
  /(?:x-api-key|x-goog-api-key|api[_-]?key)["']?\s*[:=]\s*["']?[A-Za-z0-9._-]{6,}/gi,
];

const CODE_FENCE_PATTERN = /```(?:json)?\s*([\s\S]*?)```/i;

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export function isGlobalOnlyProvider(provider: LlmProviderConfig): boolean {
  const family = provider.vendorFamily.trim().toLowerCase();
  if (GLOBAL_ONLY_VENDOR_FAMILIES.has(family)) {
    return true;
  }
  if (GLOBAL_ONLY_PROTOCOLS.has(provider.protocol)) {
    return true;
  }
  const loweredUrl = provider.baseUrl.trim().toLowerCase();
  return GLOBAL_ONLY_HOST_MARKERS.some((marker) => loweredUrl.includes(marker));
}

export function isProviderRegionEligible(
  provider: LlmProviderConfig,
  regionCode: RegionCode,
): boolean {
  if (regionCode === "CN-Region" && isGlobalOnlyProvider(provider)) {
    return false;
  }
  return provider.region === regionCode || provider.region === "ALL-Regions";
}

export function assertRegionCompliantProvider(
  provider: LlmProviderConfig,
  regionCode: RegionCode,
): void {
  if (!isProviderRegionEligible(provider, regionCode)) {
    throw createSanitizedError(
      "REGION_COMPLIANCE_BLOCKED",
      `Provider ${provider.providerId} is not compliant for ${regionCode}`,
      [provider.apiKey],
    );
  }
}

export function scrubSecrets(text: string, knownSecrets: readonly string[] = []): string {
  let scrubbed = text;
  for (const rawSecret of knownSecrets) {
    const trimmed = rawSecret.trim();
    if (trimmed.length >= 4) {
      scrubbed = scrubbed.split(trimmed).join("[REDACTED]");
    }
  }
  for (const pattern of SECRET_TOKEN_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, "[REDACTED]");
  }
  return scrubbed;
}

export function createSanitizedError(
  code: LlmSubstrateErrorCode,
  rawMessage: string,
  knownSecrets: readonly string[] = [],
): LlmSubstrateError {
  const cleanMessage = scrubSecrets(rawMessage, knownSecrets);
  const error = new LlmSubstrateError(code, cleanMessage);
  if (typeof error.stack === "string") {
    error.stack = scrubSecrets(error.stack, knownSecrets);
  }
  return error;
}

export function compileMessages(messages: readonly LlmMessage[]): {
  readonly systemPrompt: string;
  readonly userPrompt: string;
} {
  const systemParts: string[] = [];
  const dialogueParts: string[] = [];
  for (const msg of messages) {
    const trimmed = msg.content.trim();
    if (!trimmed) {
      continue;
    }
    if (msg.role === "system") {
      systemParts.push(trimmed);
    } else if (msg.role === "assistant") {
      dialogueParts.push(`[Assistant]\n${trimmed}`);
    } else {
      dialogueParts.push(trimmed);
    }
  }
  const systemPrompt = systemParts.join("\n\n");
  const userPrompt = dialogueParts.join("\n\n") || systemPrompt;
  return { systemPrompt, userPrompt };
}

export function estimateTokenUsage(
  systemPrompt: string,
  userPrompt: string,
  replyText: string,
): LlmRawUsage {
  const inputChars = systemPrompt.length + userPrompt.length;
  const outputChars = replyText.length;
  return {
    inputTokens: Math.max(1, Math.floor((inputChars + 3) / 4)),
    cachedInputTokens: 0,
    outputTokens: Math.max(1, Math.floor((outputChars + 3) / 4)),
    isEstimated: true,
  };
}

export function readNonNegInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  return null;
}

export function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function extractJsonObjectText(rawText: string): string {
  let cleaned = rawText.trim();
  const fenceMatch = CODE_FENCE_PATTERN.exec(cleaned);
  if (fenceMatch?.[1] !== undefined) {
    cleaned = fenceMatch[1].trim();
  }
  const startIdx = cleaned.indexOf("{");
  const endIdx = cleaned.lastIndexOf("}");
  if (startIdx >= 0 && endIdx > startIdx) {
    return cleaned.slice(startIdx, endIdx + 1);
  }
  return cleaned;
}

export async function readSanitizedErrorSnippet(
  response: Response,
  knownSecrets: readonly string[],
): Promise<string> {
  const rawBody = await response.text().catch(() => "");
  const scrubbed = scrubSecrets(rawBody, knownSecrets);
  return scrubbed.replace(/\s+/g, " ").trim().slice(0, 180);
}

export async function parseJsonResponseRecord(
  response: Response,
  providerId: string,
  knownSecrets: readonly string[],
): Promise<Record<string, unknown>> {
  const rawBody = await response.text().catch(() => "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw createSanitizedError(
      "LLM_INVALID_RESPONSE",
      `${providerId}: malformed JSON payload (${msg}) body=${rawBody.slice(0, 120)}`,
      knownSecrets,
    );
  }
  const record = readRecord(parsed);
  if (record === null) {
    throw createSanitizedError(
      "LLM_INVALID_RESPONSE",
      `${providerId}: invalid JSON payload`,
      knownSecrets,
    );
  }
  return record;
}

function normalizeTimeoutMs(timeoutMs: number): number {
  return Number.isFinite(timeoutMs) ? Math.max(1, Math.trunc(timeoutMs)) : 1;
}

function composeFetchSignal(
  externalSignal: AbortSignal | undefined,
  initSignal: AbortSignal | null | undefined,
  timeoutSignal: AbortSignal,
): AbortSignal {
  const signals: AbortSignal[] = [timeoutSignal];
  if (externalSignal !== undefined) {
    signals.unshift(externalSignal);
  }
  if (initSignal !== undefined && initSignal !== null) {
    signals.push(initSignal);
  }
  return signals.length === 1 ? timeoutSignal : AbortSignal.any(signals);
}

function classifyFetchErrorCode(
  externalSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
  composedSignal: AbortSignal,
): LlmSubstrateErrorCode {
  if (
    externalSignal?.aborted &&
    (!timeoutSignal.aborted || composedSignal.reason === externalSignal.reason)
  ) {
    return "LLM_ABORTED";
  }
  return timeoutSignal.aborted ? "LLM_TIMEOUT" : "LLM_HTTP_ERROR";
}

export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  knownSecrets: readonly string[],
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw createSanitizedError("LLM_ABORTED", "Upstream request aborted by caller", knownSecrets);
  }
  const timeoutSignal = AbortSignal.timeout(normalizeTimeoutMs(timeoutMs));
  const composedSignal = composeFetchSignal(externalSignal, init.signal, timeoutSignal);

  try {
    return await fetchImpl(url, { ...init, signal: composedSignal });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const code = classifyFetchErrorCode(externalSignal, timeoutSignal, composedSignal);
    throw createSanitizedError(code, `Upstream request failed: ${rawMsg}`, knownSecrets);
  }
}
