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

function parseOpenAiUsage(
  payload: Record<string, unknown>,
  systemPrompt: string,
  userPrompt: string,
  replyText: string,
): LlmRawUsage {
  const usage = readRecord(payload.usage);
  if (usage === null) {
    return estimateTokenUsage(systemPrompt, userPrompt, replyText);
  }
  const inputTokens = readNonNegInt(usage.prompt_tokens) ?? readNonNegInt(usage.input_tokens);
  const outputTokens = readNonNegInt(usage.completion_tokens) ?? readNonNegInt(usage.output_tokens);
  if (inputTokens === null || outputTokens === null) {
    return estimateTokenUsage(systemPrompt, userPrompt, replyText);
  }
  const details = readRecord(usage.prompt_tokens_details);
  const directCached = readNonNegInt(usage.prompt_cache_hit_tokens) ?? 0;
  const nestedCached = details !== null ? (readNonNegInt(details.cached_tokens) ?? 0) : 0;
  return {
    inputTokens,
    cachedInputTokens: Math.min(inputTokens, Math.max(directCached, nestedCached)),
    outputTokens,
    isEstimated: false,
  };
}

function extractOpenAiReplyText(payload: Record<string, unknown>, providerId: string): string {
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const firstChoice = readRecord(choices[0]);
  const message = firstChoice !== null ? readRecord(firstChoice.message) : null;
  const content = message !== null ? message.content : null;
  if (typeof content !== "string" || !content.trim()) {
    throw createSanitizedError("LLM_INVALID_RESPONSE", `${providerId}: empty message content`);
  }
  return content.trim();
}

function buildOpenAiRequestBody(
  options: LlmAdapterInvokeOptions,
  systemPrompt: string,
  userPrompt: string,
): Record<string, unknown> {
  const temperature = options.temperature ?? options.provider.temperature ?? 0;
  const body: Record<string, unknown> = {
    model: options.provider.modelId,
    temperature,
    messages: [
      ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
      { role: "user", content: userPrompt },
    ],
  };
  const maxTokens = options.maxTokens ?? options.provider.maxTokens;
  if (maxTokens !== undefined) {
    body.max_tokens = maxTokens;
  }
  const isDeepSeek =
    options.provider.vendorFamily.toLowerCase() === "deepseek" ||
    options.provider.baseUrl.toLowerCase().includes("api.deepseek.com");
  if (isDeepSeek) {
    body.thinking = { type: "disabled" };
  }
  if (options.expectJson) {
    body.response_format = { type: "json_object" };
  }
  return body;
}

export async function invokeOpenAiCompatible(
  options: LlmAdapterInvokeOptions,
): Promise<LlmAdapterResult> {
  const { provider, regionCode } = options;
  assertRegionCompliantProvider(provider, regionCode);
  const cleanKey = provider.apiKey.trim();
  if (!cleanKey) {
    throw createSanitizedError("LLM_MISSING_API_KEY", `${provider.providerId}: missing API key`);
  }

  const { systemPrompt, userPrompt } = compileMessages(options.messages);
  const url = `${normalizeBaseUrl(provider.baseUrl)}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? provider.timeoutMs;
  const startedMs = Date.now();

  const response = await fetchWithTimeout(
    options.fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        "Content-Type": "application/json",
        "X-Ephemeral-Task-Id": options.ephemeralTaskId,
      },
      body: JSON.stringify(buildOpenAiRequestBody(options, systemPrompt, userPrompt)),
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
  const rawText = extractOpenAiReplyText(parsed, provider.providerId);
  const usage = parseOpenAiUsage(parsed, systemPrompt, userPrompt, rawText);
  return { rawText, usage, latencyMs: Math.max(0, Date.now() - startedMs) };
}
