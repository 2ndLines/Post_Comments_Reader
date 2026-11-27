import type { RegionCode, SupportCodeLookupRequest } from "@pcr/contracts";

const WILDCARD_CREDENTIAL_PATTERN = /[*%?]/;

export type ValidationOutcome =
  | { readonly valid: true }
  | { readonly valid: false; readonly message: string };

export interface QuotaCompensationValidationInput {
  readonly incidentId: string;
  readonly perAccountMc: number;
  readonly targetAccountCount: number;
  readonly compMaxMc: number;
}

export function validateQuotaCompensationInput(
  input: QuotaCompensationValidationInput,
): ValidationOutcome {
  if (input.incidentId.trim().length < 4) {
    return { valid: false, message: "关联事件单 ID 至少需要 4 个字符。" };
  }
  if (
    !Number.isSafeInteger(input.perAccountMc) ||
    input.perAccountMc < 1 ||
    input.perAccountMc > input.compMaxMc
  ) {
    return {
      valid: false,
      message: `COMPENSATION_CAP_EXCEEDED：单账号补偿额须为 1 至 ${input.compMaxMc} mc 的整数。`,
    };
  }
  if (
    !Number.isSafeInteger(input.targetAccountCount) ||
    input.targetAccountCount < 1 ||
    input.targetAccountCount > 1000
  ) {
    return { valid: false, message: "受影响账号数须为 1 至 1000 之间的整数。" };
  }
  return { valid: true };
}

export function validateRuntimeFlagTtl(ttlHours: number, flagMaxHours: number): ValidationOutcome {
  if (
    !Number.isSafeInteger(ttlHours) ||
    !Number.isSafeInteger(flagMaxHours) ||
    ttlHours < 1 ||
    ttlHours > flagMaxHours
  ) {
    return {
      valid: false,
      message: `FLAG_DURATION_EXCEEDED：ttl_hours 必须为 1 至 ${flagMaxHours} hours 的整数。`,
    };
  }
  return { valid: true };
}

export interface SupportLookupValidationInput {
  readonly canLookup: boolean;
  readonly regionCode: RegionCode;
  readonly ticketRefId: string;
  readonly supportCode: string;
  readonly maskedAccountId: string;
}

export type SupportLookupValidationResult =
  | { readonly valid: true; readonly request: SupportCodeLookupRequest }
  | { readonly valid: false; readonly message: string };

export function validateSupportLookupInput(
  input: SupportLookupValidationInput,
): SupportLookupValidationResult {
  if (!input.canLookup) {
    return { valid: false, message: "ADMIN_RBAC_FORBIDDEN：当前角色无精确查账权限。" };
  }
  const trimmedTicket = input.ticketRefId.trim();
  const trimmedSupport = input.supportCode.trim();
  const trimmedMasked = input.maskedAccountId.trim();

  if (trimmedTicket.length < 4) {
    return { valid: false, message: "工单号 ticket_ref_id 至少需要 4 个字符。" };
  }
  if (
    WILDCARD_CREDENTIAL_PATTERN.test(trimmedSupport) ||
    WILDCARD_CREDENTIAL_PATTERN.test(trimmedMasked)
  ) {
    return {
      valid: false,
      message: "EXACT_CREDENTIAL_REQUIRED：禁止使用通配符（*、%、?）进行模糊扫表。",
    };
  }
  if (trimmedSupport.length < 6 && trimmedMasked.length < 6) {
    return {
      valid: false,
      message: "EXACT_CREDENTIAL_REQUIRED：必须提供完整支持码或脱敏账号 ID，禁止模糊扫表。",
    };
  }
  return {
    valid: true,
    request: {
      region_code: input.regionCode,
      ticket_ref_id: trimmedTicket,
      ...(trimmedSupport.length >= 6 ? { support_code: trimmedSupport } : {}),
      ...(trimmedMasked.length >= 6 ? { exact_masked_account_id: trimmedMasked } : {}),
    },
  };
}

export interface ConfigCanaryValidationInput {
  readonly canaryPercent: number;
  readonly minObservationSec: number;
  readonly ed25519Verified: boolean;
  readonly gateAttestationVerified: boolean;
}

export function validateConfigCanaryInput(input: ConfigCanaryValidationInput): ValidationOutcome {
  if (!input.ed25519Verified || !input.gateAttestationVerified) {
    return { valid: false, message: "缺少有效 Ed25519 签名或台架 JWS 门禁证明，已阻断发布。" };
  }
  if (
    !Number.isSafeInteger(input.canaryPercent) ||
    input.canaryPercent < 1 ||
    input.canaryPercent > 100
  ) {
    return { valid: false, message: "灰度分桶比例须为 1 至 100 之间的整数。" };
  }
  if (!Number.isSafeInteger(input.minObservationSec) || input.minObservationSec < 60) {
    return { valid: false, message: "最短观察期 min_observation_sec 须为不少于 60 sec 的整数。" };
  }
  return { valid: true };
}
