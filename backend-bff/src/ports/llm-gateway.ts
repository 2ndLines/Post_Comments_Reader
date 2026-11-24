import type { BffError, RegionCode, Result } from "../domain/contracts";

export type StandardLlmMessageRole = "system" | "user" | "assistant";
export type StandardLlmRoleSlot = "selector" | "translator" | "verifier" | "moderator";
export type StandardLlmResponseFormat = "text" | "json_object";

export interface StandardLlmMessage {
  readonly role: StandardLlmMessageRole;
  readonly content: string;
}

export interface StandardLlmUsage {
  readonly input_tokens: number;
  readonly cached_input_tokens: number;
  readonly output_tokens: number;
  readonly is_estimated: boolean;
}

export interface StandardLlmAttempt {
  readonly vendor_id: string;
  readonly vendor_family: string;
  readonly model_id: string;
  readonly protocol: string;
  readonly ok: boolean;
  readonly error_code: string | null;
  readonly latency_ms: number;
}

export interface StandardLlmCompletionRequest {
  readonly ephemeral_task_id: string;
  readonly region_code: RegionCode;
  readonly role_slot: StandardLlmRoleSlot;
  readonly messages: readonly StandardLlmMessage[];
  readonly response_format?: StandardLlmResponseFormat;
  readonly preferred_vendor_id?: string;
  readonly allow_cross_role_fallback?: boolean;
  readonly temperature?: number;
  readonly max_tokens?: number;
}

export interface StandardLlmCompletionResponse {
  readonly content: string;
  readonly provider_id: string;
  readonly vendor_family: string;
  readonly model_id: string;
  readonly protocol: string;
  readonly region_code: RegionCode;
  readonly role_slot: StandardLlmRoleSlot;
  readonly route_reason: string;
  readonly fallback_used: boolean;
  readonly latency_ms: number;
  readonly usage: StandardLlmUsage;
  readonly attempts: readonly StandardLlmAttempt[];
}

export interface StandardLlmGatewayPort {
  complete(
    req: StandardLlmCompletionRequest,
    traceId: string,
  ): Promise<Result<StandardLlmCompletionResponse, BffError>>;
}
