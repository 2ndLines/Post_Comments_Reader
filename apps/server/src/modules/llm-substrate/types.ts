import type { RegionCode } from "@pcr/contracts";
import type { z } from "zod";
import type { PipelineCallerSource } from "./circuit-breaker.ts";

export type LlmProtocolKind = "openai_compatible" | "anthropic_native" | "gemini_native";
export type VendorRegionScope = "CN-Region" | "Global-Region" | "ALL-Regions";
export type LlmRoleSlot = "selector" | "translator" | "verifier" | "moderator";

export interface LlmProviderConfig {
  readonly providerId: string;
  readonly vendorFamily: string;
  readonly region: VendorRegionScope;
  readonly protocol: LlmProtocolKind;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly enabled: boolean;
  readonly priority: number;
  readonly supportedRoles: readonly LlmRoleSlot[];
  readonly timeoutMs: number;
  readonly temperature?: number;
  readonly maxTokens?: number;
}

export interface LlmMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

export interface LlmRawUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly isEstimated: boolean;
}

export interface LlmAdapterResult {
  readonly rawText: string;
  readonly usage: LlmRawUsage;
  readonly latencyMs: number;
}

export interface LlmAdapterInvokeOptions {
  readonly provider: LlmProviderConfig;
  readonly regionCode: RegionCode;
  readonly ephemeralTaskId: string;
  readonly messages: readonly LlmMessage[];
  readonly expectJson: boolean;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fetchImpl: FetchLike;
}

export interface LlmAttemptRecord {
  readonly providerId: string;
  readonly modelId: string;
  readonly protocol: LlmProtocolKind;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly errorCode?: string;
  readonly skippedByCircuitBreaker?: boolean;
}

export interface LlmTextCallRequest {
  readonly ephemeralTaskId: string;
  readonly callerSource: PipelineCallerSource;
  readonly regionCode: RegionCode;
  readonly roleSlot: LlmRoleSlot;
  readonly messages: readonly LlmMessage[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly preferredProviderId?: string;
  readonly excludeVendorFamilies?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface LlmCallRequest<T> extends LlmTextCallRequest {
  readonly schema: z.ZodType<T>;
}

export interface LlmCallResult<T> {
  readonly data: T;
  readonly rawText: string;
  readonly providerId: string;
  readonly vendorFamily: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly isEstimated: boolean;
  readonly latencyMs: number;
  readonly failoverFrom: string | null;
  readonly attempts: readonly LlmAttemptRecord[];
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type LlmSubstrateErrorCode =
  | "REGION_COMPLIANCE_BLOCKED"
  | "LLM_MISSING_API_KEY"
  | "LLM_ABORTED"
  | "LLM_TIMEOUT"
  | "LLM_HTTP_ERROR"
  | "LLM_INVALID_RESPONSE"
  | "LLM_SCHEMA_VALIDATION_FAILED"
  | "LLM_NO_AVAILABLE_PROVIDER"
  | "LLM_ALL_PROVIDERS_FAILED";

export class LlmSubstrateError extends Error {
  readonly code: LlmSubstrateErrorCode;
  readonly attempts: readonly LlmAttemptRecord[];

  constructor(
    code: LlmSubstrateErrorCode,
    message: string,
    attempts: readonly LlmAttemptRecord[] = [],
  ) {
    super(message);
    this.name = "LlmSubstrateError";
    this.code = code;
    this.attempts = attempts;
  }
}
