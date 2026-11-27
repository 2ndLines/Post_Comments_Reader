import type { RegionCode } from "@pcr/contracts";
import { invokeAnthropicNative } from "./adapters/anthropic.ts";
import { invokeGeminiNative } from "./adapters/gemini.ts";
import { invokeOpenAiCompatible } from "./adapters/openai-compatible.ts";
import {
  assertRegionCompliantProvider,
  createSanitizedError,
  extractJsonObjectText,
  isProviderRegionEligible,
} from "./adapters/shared.ts";
import { type CircuitBreakerOptions, LlmCircuitBreaker } from "./circuit-breaker.ts";
import {
  type FetchLike,
  type LlmAdapterInvokeOptions,
  type LlmAdapterResult,
  type LlmAttemptRecord,
  type LlmCallRequest,
  type LlmCallResult,
  type LlmProviderConfig,
  type LlmRoleSlot,
  LlmSubstrateError,
  type LlmTextCallRequest,
} from "./types.ts";

export interface LlmSubstrateOptions extends CircuitBreakerOptions {
  readonly providers: readonly LlmProviderConfig[];
  readonly fetchImpl?: FetchLike;
  readonly circuitBreaker?: LlmCircuitBreaker;
}

function compareProviders(a: LlmProviderConfig, b: LlmProviderConfig): number {
  if (a.priority !== b.priority) {
    return a.priority - b.priority;
  }
  return a.providerId.localeCompare(b.providerId);
}

function invokeProtocolAdapter(options: LlmAdapterInvokeOptions): Promise<LlmAdapterResult> {
  switch (options.provider.protocol) {
    case "openai_compatible":
      return invokeOpenAiCompatible(options);
    case "anthropic_native":
      return invokeAnthropicNative(options);
    case "gemini_native":
      return invokeGeminiNative(options);
  }
}

function buildAdapterOptions(
  req: LlmTextCallRequest,
  provider: LlmProviderConfig,
  expectJson: boolean,
  fetchImpl: FetchLike,
): LlmAdapterInvokeOptions {
  return {
    provider,
    regionCode: req.regionCode,
    ephemeralTaskId: req.ephemeralTaskId,
    messages: req.messages,
    expectJson,
    fetchImpl,
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    ...(req.maxTokens !== undefined ? { maxTokens: req.maxTokens } : {}),
    ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
    ...(req.signal !== undefined ? { signal: req.signal } : {}),
  };
}

function filterEligibleProviders(
  providers: readonly LlmProviderConfig[],
  regionCode: RegionCode,
  roleSlot: LlmRoleSlot,
  excludeFamilies: ReadonlySet<string>,
): LlmProviderConfig[] {
  const baseEligible = providers
    .filter(
      (p) =>
        p.enabled &&
        p.apiKey.trim().length > 0 &&
        p.supportedRoles.includes(roleSlot) &&
        isProviderRegionEligible(p, regionCode),
    )
    .sort(compareProviders);

  if (excludeFamilies.size === 0) {
    return baseEligible;
  }
  const preferred = baseEligible.filter((p) => !excludeFamilies.has(p.vendorFamily.toLowerCase()));
  return preferred.length > 0 ? preferred : baseEligible;
}

function parseStructuredOutput<T>(
  rawText: string,
  req: LlmCallRequest<T>,
  provider: LlmProviderConfig,
): T {
  const jsonText = extractJsonObjectText(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw createSanitizedError(
      "LLM_SCHEMA_VALIDATION_FAILED",
      `${provider.providerId}: invalid JSON (${msg})`,
      [provider.apiKey],
    );
  }
  const validated = req.schema.safeParse(parsedJson);
  if (!validated.success) {
    throw createSanitizedError(
      "LLM_SCHEMA_VALIDATION_FAILED",
      `${provider.providerId}: schema mismatch (${validated.error.issues[0]?.message ?? "invalid"})`,
      [provider.apiKey],
    );
  }
  return validated.data;
}

function isCallerAbortedError(signal: AbortSignal | undefined, err: unknown): boolean {
  if (signal?.aborted) {
    return true;
  }
  return err instanceof LlmSubstrateError && err.code === "LLM_ABORTED";
}

export class LlmSubstrate {
  private readonly providers: readonly LlmProviderConfig[];
  private readonly fetchImpl: FetchLike;
  readonly circuitBreaker: LlmCircuitBreaker;

  constructor(options: LlmSubstrateOptions) {
    this.providers = [...options.providers];
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.circuitBreaker = options.circuitBreaker ?? new LlmCircuitBreaker(options);
  }

  resolveCandidates(req: LlmTextCallRequest): LlmProviderConfig[] {
    const excludeSet = new Set((req.excludeVendorFamilies ?? []).map((f) => f.toLowerCase()));
    const eligible = filterEligibleProviders(
      this.providers,
      req.regionCode,
      req.roleSlot,
      excludeSet,
    );
    if (!req.preferredProviderId) {
      return eligible;
    }
    const explicit = this.providers.find((p) => p.providerId === req.preferredProviderId);
    if (explicit !== undefined) {
      assertRegionCompliantProvider(explicit, req.regionCode);
    }
    const ordered = eligible.filter((p) => p.providerId !== req.preferredProviderId);
    const matched = eligible.find((p) => p.providerId === req.preferredProviderId);
    return matched !== undefined ? [matched, ...ordered] : ordered;
  }

  hasEligibleProvider(regionCode: RegionCode, roleSlot: LlmRoleSlot): boolean {
    return filterEligibleProviders(this.providers, regionCode, roleSlot, new Set()).length > 0;
  }

  private async runSequential<T>(
    req: LlmTextCallRequest,
    expectJson: boolean,
    transform: (rawText: string, provider: LlmProviderConfig) => T,
  ): Promise<LlmCallResult<T>> {
    if (req.signal?.aborted) {
      throw new LlmSubstrateError("LLM_ABORTED", "LLM request aborted by caller");
    }
    const candidates = this.resolveCandidates(req);
    if (candidates.length === 0) {
      throw new LlmSubstrateError(
        "LLM_NO_AVAILABLE_PROVIDER",
        `No region-compliant LLM provider available for region=${req.regionCode} role=${req.roleSlot}`,
      );
    }

    const attempts: LlmAttemptRecord[] = [];
    let primaryFailedId: string | null = null;
    const allSecrets = candidates.map((c) => c.apiKey);

    for (const provider of candidates) {
      if (req.signal?.aborted) {
        throw new LlmSubstrateError("LLM_ABORTED", "LLM request aborted by caller", attempts);
      }
      if (!this.circuitBreaker.canExecute(req.callerSource, provider.providerId)) {
        primaryFailedId = primaryFailedId ?? provider.providerId;
        attempts.push({
          providerId: provider.providerId,
          modelId: provider.modelId,
          protocol: provider.protocol,
          ok: false,
          latencyMs: 0,
          errorCode: "CIRCUIT_OPEN",
          skippedByCircuitBreaker: true,
        });
        continue;
      }

      const attemptResult: {
        readonly result: LlmCallResult<T> | null;
        readonly primaryFailedId: string | null;
      } = await this.executeProviderAttempt(
        req,
        provider,
        expectJson,
        transform,
        attempts,
        primaryFailedId,
      );
      if (attemptResult.result !== null) {
        return attemptResult.result;
      }
      primaryFailedId = attemptResult.primaryFailedId;
    }

    const failErr = createSanitizedError(
      "LLM_ALL_PROVIDERS_FAILED",
      `All ${candidates.length} candidate LLM providers failed for region=${req.regionCode} role=${req.roleSlot}`,
      allSecrets,
    );
    throw new LlmSubstrateError(failErr.code, failErr.message, attempts);
  }

  private async executeProviderAttempt<T>(
    req: LlmTextCallRequest,
    provider: LlmProviderConfig,
    expectJson: boolean,
    transform: (rawText: string, provider: LlmProviderConfig) => T,
    attempts: LlmAttemptRecord[],
    primaryFailedId: string | null,
  ): Promise<{
    readonly result: LlmCallResult<T> | null;
    readonly primaryFailedId: string | null;
  }> {
    const attemptStartMs = Date.now();
    try {
      const adapterOpts = buildAdapterOptions(req, provider, expectJson, this.fetchImpl);
      const adapterRes = await invokeProtocolAdapter(adapterOpts);
      const data = transform(adapterRes.rawText, provider);
      this.circuitBreaker.recordSuccess(req.callerSource, provider.providerId);
      attempts.push({
        providerId: provider.providerId,
        modelId: provider.modelId,
        protocol: provider.protocol,
        ok: true,
        latencyMs: adapterRes.latencyMs,
      });
      return {
        result: {
          data,
          rawText: adapterRes.rawText,
          providerId: provider.providerId,
          vendorFamily: provider.vendorFamily,
          modelId: provider.modelId,
          inputTokens: adapterRes.usage.inputTokens,
          outputTokens: adapterRes.usage.outputTokens,
          cachedInputTokens: adapterRes.usage.cachedInputTokens,
          isEstimated: adapterRes.usage.isEstimated,
          latencyMs: adapterRes.latencyMs,
          failoverFrom: primaryFailedId,
          attempts,
        },
        primaryFailedId,
      };
    } catch (err) {
      if (isCallerAbortedError(req.signal, err)) {
        throw new LlmSubstrateError("LLM_ABORTED", "LLM request aborted by caller", attempts);
      }
      this.circuitBreaker.recordFailure(req.callerSource, provider.providerId);
      const errCode = err instanceof LlmSubstrateError ? err.code : "LLM_HTTP_ERROR";
      attempts.push({
        providerId: provider.providerId,
        modelId: provider.modelId,
        protocol: provider.protocol,
        ok: false,
        latencyMs: Math.max(0, Date.now() - attemptStartMs),
        errorCode: errCode,
      });
      return { result: null, primaryFailedId: primaryFailedId ?? provider.providerId };
    }
  }

  generateStructured<T>(req: LlmCallRequest<T>): Promise<LlmCallResult<T>> {
    return this.runSequential(req, true, (rawText, provider) =>
      parseStructuredOutput(rawText, req, provider),
    );
  }

  generateText(req: LlmTextCallRequest): Promise<LlmCallResult<string>> {
    return this.runSequential(req, false, (rawText) => rawText);
  }
}
