import type { RegionCode, SupportCodeLookupRequest } from "@pcr/contracts";
import { translateAdminMessage } from "@/i18n/labels.ts";

const WILDCARD_CREDENTIAL_PATTERN = /[*%?]/;

export type ValidationOutcome =
  | { readonly valid: true }
  | { readonly valid: false; readonly errorCode?: string; readonly message: string };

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
    return { valid: false, message: translateAdminMessage("validator.comp_incident_min") };
  }
  if (
    !Number.isSafeInteger(input.perAccountMc) ||
    input.perAccountMc < 1 ||
    input.perAccountMc > input.compMaxMc
  ) {
    return {
      valid: false,
      errorCode: "COMPENSATION_CAP_EXCEEDED",
      message: translateAdminMessage("validator.comp_cap_exceeded", {
        上限: input.compMaxMc,
      }),
    };
  }
  if (
    !Number.isSafeInteger(input.targetAccountCount) ||
    input.targetAccountCount < 1 ||
    input.targetAccountCount > 1000
  ) {
    return { valid: false, message: translateAdminMessage("validator.comp_account_count") };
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
      errorCode: "FLAG_DURATION_EXCEEDED",
      message: translateAdminMessage("validator.flag_duration_exceeded", {
        上限: flagMaxHours,
      }),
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
  | { readonly valid: false; readonly errorCode: string; readonly message: string };

export function validateSupportLookupInput(
  input: SupportLookupValidationInput,
): SupportLookupValidationResult {
  if (!input.canLookup) {
    return {
      valid: false,
      errorCode: "ADMIN_RBAC_FORBIDDEN",
      message: translateAdminMessage("validator.rbac_forbidden"),
    };
  }
  const trimmedTicket = input.ticketRefId.trim();
  const trimmedSupport = input.supportCode.trim();
  const trimmedMasked = input.maskedAccountId.trim();

  if (trimmedTicket.length < 4) {
    return {
      valid: false,
      errorCode: "INVALID_TICKET_REF",
      message: translateAdminMessage("validator.ticket_ref_min"),
    };
  }
  if (
    WILDCARD_CREDENTIAL_PATTERN.test(trimmedSupport) ||
    WILDCARD_CREDENTIAL_PATTERN.test(trimmedMasked)
  ) {
    return {
      valid: false,
      errorCode: "EXACT_CREDENTIAL_REQUIRED",
      message: translateAdminMessage("validator.exact_credential_wildcard"),
    };
  }
  if (trimmedSupport.length < 6 && trimmedMasked.length < 6) {
    return {
      valid: false,
      errorCode: "EXACT_CREDENTIAL_REQUIRED",
      message: translateAdminMessage("validator.exact_credential_missing"),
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
    return { valid: false, message: translateAdminMessage("validator.release_signature_missing") };
  }
  if (
    !Number.isSafeInteger(input.canaryPercent) ||
    input.canaryPercent < 1 ||
    input.canaryPercent > 100
  ) {
    return { valid: false, message: translateAdminMessage("validator.release_canary_percent") };
  }
  if (!Number.isSafeInteger(input.minObservationSec) || input.minObservationSec < 60) {
    return { valid: false, message: translateAdminMessage("validator.release_min_observation") };
  }
  return { valid: true };
}
