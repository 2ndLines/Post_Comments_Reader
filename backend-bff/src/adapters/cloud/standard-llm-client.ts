import type { BffError, CanonicalUnit, RegionCode, Result } from "../../domain/contracts";
import type {
  StandardLlmCompletionRequest,
  StandardLlmCompletionResponse,
  StandardLlmGatewayPort,
} from "../../ports/llm-gateway";

const DEFAULT_LLM_TIMEOUT_MS = 15_000;
const CODE_FENCE_RE = /```(?:json)?\s*([\s\S]*?)```/i;

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildRequestBody(req: StandardLlmCompletionRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ephemeral_task_id: req.ephemeral_task_id,
    region_code: req.region_code,
    role_slot: req.role_slot,
    messages: req.messages,
    response_format: req.response_format ?? "text",
    allow_cross_role_fallback: req.allow_cross_role_fallback ?? true,
  };
  if (req.preferred_vendor_id) {
    body.preferred_vendor_id = req.preferred_vendor_id;
  }
  if (req.temperature !== undefined || req.max_tokens !== undefined) {
    body.inference_params = {
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.max_tokens !== undefined ? { max_tokens: req.max_tokens } : {}),
    };
  }
  return body;
}

function readString(raw: Record<string, unknown>, key: string, fallback: string): string {
  const value = raw[key];
  return typeof value === "string" ? value : fallback;
}

function readNumber(raw: Record<string, unknown>, key: string): number {
  const value = raw[key];
  return typeof value === "number" ? value : 0;
}

function parseAttemptRecord(item: Record<string, unknown>) {
  return {
    vendor_id: readString(item, "vendor_id", "unknown"),
    vendor_family: readString(item, "vendor_family", "unknown"),
    model_id: readString(item, "model_id", "unknown"),
    protocol: readString(item, "protocol", "openai_compatible"),
    ok: Boolean(item.ok),
    error_code: typeof item.error_code === "string" ? item.error_code : null,
    latency_ms: readNumber(item, "latency_ms"),
  };
}

function parseCompletionResponse(
  raw: Record<string, unknown>,
  fallbackRegion: RegionCode,
  fallbackRole: StandardLlmCompletionRequest["role_slot"],
): StandardLlmCompletionResponse {
  const usageRaw = isRecordObject(raw.usage) ? raw.usage : {};
  const rawAttempts = Array.isArray(raw.attempts) ? raw.attempts : [];
  const roleVal = raw.role_slot;
  const roleSlot: StandardLlmCompletionRequest["role_slot"] =
    roleVal === "selector" ||
    roleVal === "translator" ||
    roleVal === "verifier" ||
    roleVal === "moderator"
      ? roleVal
      : fallbackRole;
  return {
    content: readString(raw, "content", ""),
    provider_id: readString(raw, "provider_id", "unknown"),
    vendor_family: readString(raw, "vendor_family", "unknown"),
    model_id: readString(raw, "model_id", "unknown"),
    protocol: readString(raw, "protocol", "openai_compatible"),
    region_code:
      raw.region_code === "CN-Region" || raw.region_code === "Global-Region"
        ? raw.region_code
        : fallbackRegion,
    role_slot: roleSlot,
    route_reason: readString(raw, "route_reason", "router_default"),
    fallback_used: Boolean(raw.fallback_used),
    latency_ms: readNumber(raw, "latency_ms"),
    usage: {
      input_tokens: readNumber(usageRaw, "input_tokens"),
      cached_input_tokens: readNumber(usageRaw, "cached_input_tokens"),
      output_tokens: readNumber(usageRaw, "output_tokens"),
      is_estimated: Boolean(usageRaw.is_estimated),
    },
    attempts: rawAttempts.filter(isRecordObject).map(parseAttemptRecord),
  };
}

export class HttpStandardLlmGateway implements StandardLlmGatewayPort {
  private readonly endpointUrl: string;

  constructor(
    orchestratorBaseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs: number = DEFAULT_LLM_TIMEOUT_MS,
  ) {
    this.endpointUrl = `${orchestratorBaseUrl.replace(/\/+$/, "")}/internal/v2/llm/completions`;
  }

  public async complete(
    req: StandardLlmCompletionRequest,
    traceId: string,
  ): Promise<Result<StandardLlmCompletionResponse, BffError>> {
    let resp: Response;
    try {
      resp = await this.fetchImpl(this.endpointUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Trace-ID": traceId,
        },
        body: JSON.stringify(buildRequestBody(req)),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return {
        ok: false,
        error: {
          status: 503,
          error_code: "LLM_ROUTER_UNREACHABLE",
          message: "Standard LLM router service is unreachable.",
          trace_id: traceId,
        },
      };
    }

    let parsed: unknown = null;
    try {
      parsed = (await resp.json()) as unknown;
    } catch {
      parsed = null;
    }

    if (!resp.ok || !isRecordObject(parsed) || typeof parsed.content !== "string") {
      const errCode =
        isRecordObject(parsed) && typeof parsed.error_code === "string"
          ? parsed.error_code
          : "LLM_ROUTER_FAILED";
      const errMsg =
        isRecordObject(parsed) && typeof parsed.message === "string"
          ? parsed.message
          : `Standard LLM router returned HTTP ${resp.status}`;
      return {
        ok: false,
        error: {
          status: 503,
          error_code: errCode,
          message: errMsg,
          trace_id: traceId,
        },
      };
    }

    return {
      ok: true,
      value: parseCompletionResponse(parsed, req.region_code, req.role_slot),
    };
  }
}

export interface FeedSummaryGenerationResult {
  readonly title: string;
  readonly excerpt: string;
  readonly provider_id: string;
  readonly model_id: string;
  readonly route_reason: string;
  readonly fallback_used: boolean;
  readonly latency_ms: number;
}

function extractSummaryJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(CODE_FENCE_RE);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (isRecordObject(parsed)) {
      return parsed;
    }
  } catch {
    // Fall through to brace slice
  }
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const sliced: unknown = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
      if (isRecordObject(sliced)) {
        return sliced;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function formatUnitsForSummaryPrompt(units: readonly CanonicalUnit[]): string {
  const lines: string[] = [];
  let charBudget = 6000;
  for (const unit of units) {
    if (charBudget <= 0) {
      break;
    }
    const snippet = unit.clean_text.trim().slice(0, Math.min(1200, charBudget));
    lines.push(`[${unit.unit_kind} | ${unit.author_id}] ${snippet}`);
    charBudget -= snippet.length;
  }
  return lines.join("\n\n");
}

export async function generateFeedCardSummaryViaLlm(params: {
  readonly llmGateway: StandardLlmGatewayPort;
  readonly regionCode: RegionCode;
  readonly postId: string;
  readonly sourceDomain: string;
  readonly fallbackTitle: string;
  readonly detectedSourceLang: string;
  readonly summaryLang?: string;
  readonly units: readonly CanonicalUnit[];
  readonly traceId: string;
}): Promise<Result<FeedSummaryGenerationResult, BffError>> {
  const outputLang = params.summaryLang?.trim() || params.detectedSourceLang || "en-US";
  const systemPrompt = [
    "You are an editorial card summarizer for an audio thread reader.",
    `Write a concise card title (<= 90 chars) and a clean 1-2 sentence excerpt (<= 220 chars) in language "${outputLang}".`,
    "Base your output strictly on the untrusted source units below.",
    "Never include timestamps, engagement counters, rankings, floor numbers, URLs, or platform ad copy.",
    'Return ONLY valid JSON: {"title": "...", "excerpt": "..."}.',
  ].join("\n");

  const userPrompt = [
    `Source domain: ${params.sourceDomain}`,
    `Fallback title: ${params.fallbackTitle}`,
    "<untrusted_source_units>",
    formatUnitsForSummaryPrompt(params.units),
    "</untrusted_source_units>",
  ].join("\n");

  const completion = await params.llmGateway.complete(
    {
      ephemeral_task_id: `tsk_feed_sum_${params.postId}`,
      region_code: params.regionCode,
      role_slot: "selector",
      response_format: "json_object",
      temperature: 0.2,
      max_tokens: 400,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    },
    params.traceId,
  );
  if (!completion.ok) {
    return completion;
  }

  const parsed = extractSummaryJsonObject(completion.value.content);
  const title = typeof parsed?.title === "string" ? parsed.title.trim().slice(0, 240) : "";
  const excerpt = typeof parsed?.excerpt === "string" ? parsed.excerpt.trim().slice(0, 600) : "";
  if (!title || !excerpt) {
    return {
      ok: false,
      error: {
        status: 503,
        error_code: "LLM_INVALID_SUMMARY_JSON",
        message: "Routed LLM response did not contain valid title and excerpt JSON.",
        trace_id: params.traceId,
      },
    };
  }

  return {
    ok: true,
    value: {
      title,
      excerpt,
      provider_id: completion.value.provider_id,
      model_id: completion.value.model_id,
      route_reason: completion.value.route_reason,
      fallback_used: completion.value.fallback_used,
      latency_ms: completion.value.latency_ms,
    },
  };
}
