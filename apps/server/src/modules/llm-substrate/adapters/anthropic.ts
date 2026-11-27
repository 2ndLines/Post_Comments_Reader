import type { LlmAdapterInvokeOptions, LlmAdapterResult, LlmRawUsage } from "../types.ts";
import {
  assertRegionCompliantProvider,
  compileMessages,
  createSanitizedError,
  estimateTokenUsage,
  fetchWithTimeout,
  normalizeBaseUrl,
  parseJsonResponseRecord,
  readNonNegInt,
  readRecord,
  readSanitizedErrorSnippet,
} from "./shared.ts";

const ANTHROPIC_API_VERSION = "2023-06-01";
const DEFAULT_ANTHROPIC_MAX_TOKENS = 2048;

function parseAnthropicUsage(
  payload: Record<string, unknown>,
  systemPrompt: string,
  userPrompt: string,
  replyText: string,
): LlmRawUsage {
  const usage = readRecord(payload.usage);
  if (usage === null) {
    return estimateTokenUsage(systemPrompt, userPrompt, replyText);
  }
  const baseInput = readNonNegInt(usage.input_tokens);
  const outputTokens = readNonNegInt(usage.output_tokens);
  if (baseInput === null || outputTokens === null) {
    return estimateTokenUsage(systemPrompt, userPrompt, replyText);
  }
  const cachedTokens = readNonNegInt(usage.cache_read_input_tokens) ?? 0;
  return {
    inputTokens: baseInput + cachedTokens,
    cachedInputTokens: cachedTokens,
    outputTokens,
    isEstimated: false,
  };
}

function extractAnthropicText(payload: Record<string, unknown>, providerId: string): string {
  const blocks = Array.isArray(payload.content) ? payload.content : [];
  const textParts: string[] = [];
  for (const item of blocks) {
    const rec = readRecord(item);
    if (rec !== null && rec.type === "text" && typeof rec.text === "string") {
      textParts.push(rec.text);
    }
  }
  const joined = textParts.join("").trim();
  if (!joined) {
    throw createSanitizedError("LLM_INVALID_RESPONSE", `${providerId}: empty Anthropic content`);
  }
  return joined;
}

export async function invokeAnthropicNative(
  options: LlmAdapterInvokeOptions,
): Promise<LlmAdapterResult> {
  const { provider, regionCode } = options;
  assertRegionCompliantProvider(provider, regionCode);
  const cleanKey = provider.apiKey.trim();
  if (!cleanKey) {
    throw createSanitizedError("LLM_MISSING_API_KEY", `${provider.providerId}: missing API key`);
  }

  const { systemPrompt, userPrompt } = compileMessages(options.messages);
  const url = `${normalizeBaseUrl(provider.baseUrl)}/v1/messages`;
  const timeoutMs = options.timeoutMs ?? provider.timeoutMs;
  const startedMs = Date.now();

  const body: Record<string, unknown> = {
    model: provider.modelId,
    max_tokens: options.maxTokens ?? provider.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS,
    temperature: options.temperature ?? provider.temperature ?? 0,
    messages: [{ role: "user", content: userPrompt }],
  };
  if (systemPrompt) {
    body.system = systemPrompt;
  }

  const response = await fetchWithTimeout(
    options.fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        "x-api-key": cleanKey,
        "anthropic-version": ANTHROPIC_API_VERSION,
        "Content-Type": "application/json",
        "X-Ephemeral-Task-Id": options.ephemeralTaskId,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
    options.signal,
    [cleanKey],
  );

  if (!response.ok) {
    const snippet = await readSanitizedErrorSnippet(response, [cleanKey]);
    throw createSanitizedError(
      "LLM_HTTP_ERROR",
      `${provider.providerId} HTTP ${response.status}: ${snippet}`,
      [cleanKey],
    );
  }

  const parsed = await parseJsonResponseRecord(response, provider.providerId, [cleanKey]);
  const rawText = extractAnthropicText(parsed, provider.providerId);
  const usage = parseAnthropicUsage(parsed, systemPrompt, userPrompt, rawText);
  return { rawText, usage, latencyMs: Math.max(0, Date.now() - startedMs) };
}
