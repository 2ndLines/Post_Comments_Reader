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

const GEMINI_INTERACTIONS_API_REVISION = "2026-05-20";
const GEMINI_SUFFIXES = ["/v1beta/interactions", "/v1/interactions", "/v1beta", "/v1"] as const;

function resolveGeminiInteractionsUrl(baseUrl: string): string {
  let normalized = normalizeBaseUrl(baseUrl);
  for (const suffix of GEMINI_SUFFIXES) {
    if (normalized.endsWith(suffix)) {
      normalized = normalized.slice(0, -suffix.length);
      break;
    }
  }
  return `${normalized}/v1/interactions`;
}

function firstIntField(raw: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const val = readNonNegInt(raw[key]);
    if (val !== null) {
      return val;
    }
  }
  return null;
}

function parseGeminiUsage(
  payload: Record<string, unknown>,
  systemPrompt: string,
  userPrompt: string,
  replyText: string,
): LlmRawUsage {
  const raw =
    readRecord(payload.usage) ??
    readRecord(payload.usage_metadata) ??
    readRecord(payload.usageMetadata);
  if (raw === null) {
    return estimateTokenUsage(systemPrompt, userPrompt, replyText);
  }
  const inputTokens = firstIntField(raw, [
    "input_tokens",
    "prompt_token_count",
    "promptTokenCount",
  ]);
  const outputTokens = firstIntField(raw, [
    "output_tokens",
    "candidates_token_count",
    "candidatesTokenCount",
  ]);
  if (inputTokens === null || outputTokens === null) {
    return estimateTokenUsage(systemPrompt, userPrompt, replyText);
  }
  const cachedTokens =
    firstIntField(raw, [
      "cached_tokens",
      "cached_content_token_count",
      "cachedContentTokenCount",
    ]) ?? 0;
  return {
    inputTokens,
    cachedInputTokens: Math.min(inputTokens, cachedTokens),
    outputTokens,
    isEstimated: false,
  };
}

function extractStepOutputChunks(stepItem: unknown): string[] {
  const step = readRecord(stepItem);
  if (step === null || step.type !== "model_output") {
    return [];
  }
  const contentList = Array.isArray(step.content) ? step.content : [];
  const chunks: string[] = [];
  for (const partItem of contentList) {
    const part = readRecord(partItem);
    if (part !== null && part.type === "text" && typeof part.text === "string") {
      chunks.push(part.text);
    }
  }
  return chunks;
}

function extractStepsText(payload: Record<string, unknown>): string {
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  return steps.flatMap(extractStepOutputChunks).join("").trim();
}

function extractCandidatesText(payload: Record<string, unknown>): string {
  const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
  const first = readRecord(candidates[0]);
  const content = first !== null ? readRecord(first.content) : null;
  const parts = content !== null && Array.isArray(content.parts) ? content.parts : [];
  const chunks: string[] = [];
  for (const partItem of parts) {
    const part = readRecord(partItem);
    if (part !== null && typeof part.text === "string") {
      chunks.push(part.text);
    }
  }
  return chunks.join("").trim();
}

function buildGeminiBody(
  options: LlmAdapterInvokeOptions,
  systemPrompt: string,
  userPrompt: string,
): Record<string, unknown> {
  const modelId = options.provider.modelId.replace(/^models\//, "");
  const body: Record<string, unknown> = {
    model: modelId,
    input: userPrompt,
    store: false,
  };
  if (systemPrompt) {
    body.system_instruction = systemPrompt;
  }
  if (options.expectJson) {
    body.response_format = { type: "text", mime_type: "application/json" };
  }
  const temperature = options.temperature ?? options.provider.temperature;
  const maxTokens = options.maxTokens ?? options.provider.maxTokens;
  if (temperature !== undefined || maxTokens !== undefined) {
    const genCfg: Record<string, unknown> = {};
    if (temperature !== undefined) {
      genCfg.temperature = temperature;
    }
    if (maxTokens !== undefined) {
      genCfg.max_output_tokens = maxTokens;
    }
    body.generation_config = genCfg;
  }
  return body;
}

export async function invokeGeminiNative(
  options: LlmAdapterInvokeOptions,
): Promise<LlmAdapterResult> {
  const { provider, regionCode } = options;
  assertRegionCompliantProvider(provider, regionCode);
  const cleanKey = provider.apiKey.trim();
  if (!cleanKey) {
    throw createSanitizedError("LLM_MISSING_API_KEY", `${provider.providerId}: missing API key`);
  }

  const { systemPrompt, userPrompt } = compileMessages(options.messages);
  const url = resolveGeminiInteractionsUrl(provider.baseUrl);
  const timeoutMs = options.timeoutMs ?? provider.timeoutMs;
  const startedMs = Date.now();

  const response = await fetchWithTimeout(
    options.fetchImpl,
    url,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": cleanKey,
        "Content-Type": "application/json",
        "Api-Revision": GEMINI_INTERACTIONS_API_REVISION,
        "X-Ephemeral-Task-Id": options.ephemeralTaskId,
      },
      body: JSON.stringify(buildGeminiBody(options, systemPrompt, userPrompt)),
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
  const rawText = extractStepsText(parsed) || extractCandidatesText(parsed);
  if (!rawText) {
    throw createSanitizedError(
      "LLM_INVALID_RESPONSE",
      `${provider.providerId}: empty Gemini text output`,
      [cleanKey],
    );
  }
  const usage = parseGeminiUsage(parsed, systemPrompt, userPrompt, rawText);
  return { rawText, usage, latencyMs: Math.max(0, Date.now() - startedMs) };
}
