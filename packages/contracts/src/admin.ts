import { z } from "zod";
import {
  CallerSourceSchema,
  CurrencyCodeSchema,
  RegionCodeSchema,
  Sha256HexSchema,
  TargetLanguageCodeSchema,
  TierCodeSchema,
} from "./common.ts";

export const AdminRoleSchema = z.enum(["viewer", "ops", "compliance", "owner"]);
export type AdminRole = z.infer<typeof AdminRoleSchema>;

export const PasskeyAssertionSchema = z
  .object({
    credential_id: z.string().min(1).max(256),
    client_data_json_b64: z.string().min(1).max(4096),
    authenticator_data_b64: z.string().min(1).max(4096),
    signature_b64: z.string().min(1).max(4096),
    challenge_id: z.string().min(4).max(128),
  })
  .strict();
export type PasskeyAssertion = z.infer<typeof PasskeyAssertionSchema>;

export const AdminPasskeyAuthRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    assertion: PasskeyAssertionSchema,
  })
  .strict();
export type AdminPasskeyAuthRequest = z.infer<typeof AdminPasskeyAuthRequestSchema>;

export const AdminPasskeyReauthRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    target_action: z.string().min(2).max(128),
    assertion: PasskeyAssertionSchema,
  })
  .strict();
export type AdminPasskeyReauthRequest = z.infer<typeof AdminPasskeyReauthRequestSchema>;

export const AdminPasskeyReauthResponseSchema = z
  .object({
    reauth_token_id: z.string().min(4).max(128),
    verified_at_epoch_ms: z.number().int().min(0),
    valid_for_sec: z.number().int().min(1),
  })
  .strict();
export type AdminPasskeyReauthResponse = z.infer<typeof AdminPasskeyReauthResponseSchema>;

export const AdminSessionProfileSchema = z
  .object({
    admin_id: z.string().min(1).max(128),
    display_name: z.string().min(1).max(128),
    bound_region: RegionCodeSchema,
    assigned_roles: z.array(AdminRoleSchema).min(1),
    active_role: AdminRoleSchema,
    reauth_valid_until_epoch_ms: z.number().int().min(0).nullable(),
    idle_timeout_sec: z.number().int().min(60),
  })
  .strict();
export type AdminSessionProfile = z.infer<typeof AdminSessionProfileSchema>;

export const AdminRoleSwitchRequestSchema = z
  .object({
    target_role: AdminRoleSchema,
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();
export type AdminRoleSwitchRequest = z.infer<typeof AdminRoleSwitchRequestSchema>;

export const AdminRoleSwitchResponseSchema = z
  .object({
    previous_role: AdminRoleSchema,
    active_role: AdminRoleSchema,
    switched_at_epoch_ms: z.number().int().min(0),
    audit_id: z.string().min(1).max(128),
  })
  .strict();
export type AdminRoleSwitchResponse = z.infer<typeof AdminRoleSwitchResponseSchema>;

export const SupportCodeLookupBaseSchema = z
  .object({
    region_code: RegionCodeSchema,
    ticket_ref_id: z.string().min(4).max(64),
    support_code: z.string().min(6).max(64).optional(),
    exact_masked_account_id: z.string().min(6).max(64).optional(),
    store_transaction_id: z.string().min(6).max(128).optional(),
  })
  .strict();

export const SupportCodeLookupRequestSchema = SupportCodeLookupBaseSchema.superRefine(
  (val, ctx) => {
    const hasExactKey =
      val.support_code !== undefined ||
      val.exact_masked_account_id !== undefined ||
      val.store_transaction_id !== undefined;
    if (!hasExactKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At least one exact credential is required for support lookup",
      });
    }
  },
);
export type SupportCodeLookupRequest = z.infer<typeof SupportCodeLookupRequestSchema>;

export const SupportAccountSummarySchema = z
  .object({
    masked_account_id: z.string().min(6).max(64),
    support_code: z.string().min(6).max(64),
    home_region: RegionCodeSchema,
    tier_code: TierCodeSchema,
    remaining_mc: z.number().int().min(0),
    daily_calls_used: z.number().int().min(0),
    last_error_code: z.string().min(1).max(64).nullable(),
    erased: z.boolean(),
  })
  .strict();
export type SupportAccountSummary = z.infer<typeof SupportAccountSummarySchema>;

export const QuotaLedgerStageSchema = z.enum([
  "grant",
  "text",
  "tts",
  "cache_hit",
  "compensation",
  "period_reset",
  "refund",
]);
export type QuotaLedgerStage = z.infer<typeof QuotaLedgerStageSchema>;

export const QuotaLedgerEntrySchema = z
  .object({
    ledger_id: z.string().min(1).max(128),
    account_scope_hash: Sha256HexSchema,
    region_code: RegionCodeSchema,
    stage: QuotaLedgerStageSchema,
    delta_mc: z.number().int(),
    balance_after_mc: z.number().int().min(0),
    vendor_cost_micros: z.number().int().min(0),
    caller_source: CallerSourceSchema,
    created_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type QuotaLedgerEntry = z.infer<typeof QuotaLedgerEntrySchema>;

export const QuotaLedgerQueryResponseSchema = z
  .object({
    account_scope_hash: Sha256HexSchema,
    current_balance_mc: z.number().int().min(0),
    entries: z.array(QuotaLedgerEntrySchema),
  })
  .strict();
export type QuotaLedgerQueryResponse = z.infer<typeof QuotaLedgerQueryResponseSchema>;

export const ConfigCanaryPublishRequestSchema = z
  .object({
    bundle_id: z.string().min(4).max(128),
    config_version: z.string().min(1).max(64),
    region_code: RegionCodeSchema,
    bundle_sha256: Sha256HexSchema,
    signature_b64: z.string().min(8).max(512),
    signing_key_id: z.string().min(1).max(128),
    gate_attestation_jws: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
    canary_percent: z.number().int().min(1).max(100),
    min_observation_sec: z.number().int().min(60),
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();
export type ConfigCanaryPublishRequest = z.infer<typeof ConfigCanaryPublishRequestSchema>;

export const ConfigRollbackRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    target_config_version: z.string().min(1).max(64),
    incident_id: z.string().min(4).max(64).optional(),
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();
export type ConfigRollbackRequest = z.infer<typeof ConfigRollbackRequestSchema>;

export const ConfigReleaseStateSchema = z
  .object({
    release_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    active_config_version: z.string().min(1).max(64),
    canary_config_version: z.string().min(1).max(64).nullable(),
    canary_percent: z.number().int().min(0).max(100),
    min_observation_sec: z.number().int().min(0),
    updated_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type ConfigReleaseState = z.infer<typeof ConfigReleaseStateSchema>;

export const RuntimeEmergencyFlagKeySchema = z.enum([
  "cloud_degrade_active",
  "charge_shared_cache_hit",
  "disable_primary_tts",
  "disable_hedged_tts",
  "pause_new_streams",
]);
export type RuntimeEmergencyFlagKey = z.infer<typeof RuntimeEmergencyFlagKeySchema>;

export const SetRuntimeFlagRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    flag_key: RuntimeEmergencyFlagKeySchema,
    enabled: z.boolean(),
    ttl_hours: z.number().int().min(1).max(168),
    incident_id: z.string().min(4).max(64).optional(),
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();
export type SetRuntimeFlagRequest = z.infer<typeof SetRuntimeFlagRequestSchema>;

export const RuntimeFlagStateSchema = z
  .object({
    flag_key: RuntimeEmergencyFlagKeySchema,
    region_code: RegionCodeSchema,
    enabled: z.boolean(),
    expires_at_epoch_ms: z.number().int().min(0),
    applied_instance_count: z.number().int().min(0),
    apply_latency_sec: z.number().min(0),
  })
  .strict();
export type RuntimeFlagState = z.infer<typeof RuntimeFlagStateSchema>;

export const IncidentSeveritySchema = z.enum(["P0", "P1", "P2"]);
export type IncidentSeverity = z.infer<typeof IncidentSeveritySchema>;

export const IncidentStatusSchema = z.enum(["OPEN", "MITIGATED", "RESOLVED"]);
export type IncidentStatus = z.infer<typeof IncidentStatusSchema>;

export const AdminIncidentSchema = z
  .object({
    incident_id: z.string().min(4).max(64),
    region_code: RegionCodeSchema,
    severity: IncidentSeveritySchema,
    status: IncidentStatusSchema,
    summary: z.string().min(4).max(500),
    linked_flag_keys: z.array(RuntimeEmergencyFlagKeySchema),
    linked_release_id: z.string().min(1).max(128).nullable(),
    created_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type AdminIncident = z.infer<typeof AdminIncidentSchema>;

export const BatchCompensationRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    incident_id: z.string().min(4).max(64),
    idempotency_key: z.string().min(8).max(128),
    per_account_mc: z.number().int().min(1),
    target_account_scope_hashes: z.array(Sha256HexSchema).min(1).max(1000),
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();
export type BatchCompensationRequest = z.infer<typeof BatchCompensationRequestSchema>;

export const BatchCompensationResponseSchema = z
  .object({
    batch_id: z.string().min(1).max(128),
    incident_id: z.string().min(4).max(64),
    credited_account_count: z.number().int().min(0),
    total_comp_mc: z.number().int().min(0),
    audit_id: z.string().min(1).max(128),
  })
  .strict();
export type BatchCompensationResponse = z.infer<typeof BatchCompensationResponseSchema>;

export const PublicCacheDenylistReasonSchema = z.enum([
  "COMPLIANCE_TAKEDOWN",
  "COPYRIGHT_CLAIM",
  "CORRUPTED_AUDIO",
  "LOUDNESS_OUT_OF_SPEC",
]);
export type PublicCacheDenylistReason = z.infer<typeof PublicCacheDenylistReasonSchema>;

export const PublicCacheDenylistAddRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    content_sha256: Sha256HexSchema,
    reason_code: PublicCacheDenylistReasonSchema,
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();
export type PublicCacheDenylistAddRequest = z.infer<typeof PublicCacheDenylistAddRequestSchema>;

export const PublicCacheDenylistEntrySchema = z
  .object({
    content_sha256: Sha256HexSchema,
    region_code: RegionCodeSchema,
    reason_code: PublicCacheDenylistReasonSchema,
    enforced_at_epoch_ms: z.number().int().min(0),
    purge_sla_sec: z.number().int().min(1),
  })
  .strict();
export type PublicCacheDenylistEntry = z.infer<typeof PublicCacheDenylistEntrySchema>;

export const RecommendedFeedItemSchema = z
  .object({
    post_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    title: z.string().min(1).max(200),
    source_domain: z.string().regex(/^[a-z0-9.-]+$/),
    target_lang: TargetLanguageCodeSchema,
    estimated_duration_sec: z.number().int().min(1),
    warmed_audio_ready: z.boolean(),
    published: z.boolean(),
  })
  .strict();
export type RecommendedFeedItem = z.infer<typeof RecommendedFeedItemSchema>;

export const RecommendedFeedCurateRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    post_id: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    source_domain: z.string().regex(/^[a-z0-9.-]+$/),
    target_lang: TargetLanguageCodeSchema,
    estimated_duration_sec: z.number().int().min(1),
    publish: z.boolean(),
    trigger_audio_warmup: z.boolean(),
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();
export type RecommendedFeedCurateRequest = z.infer<typeof RecommendedFeedCurateRequestSchema>;

export const TtsHedgedExtraCostSchema = z
  .object({
    amount_micros: z.number().int().min(0),
    currency: CurrencyCodeSchema,
    extra_chars: z.number().int().min(0),
  })
  .strict();
export type TtsHedgedExtraCost = z.infer<typeof TtsHedgedExtraCostSchema>;

export const AdminComputeCostReportSchema = z
  .object({
    region_code: RegionCodeSchema,
    window_hours: z.number().int().min(1),
    financial_fields_visible: z.boolean(),
    llm_input_tokens_total: z.number().int().min(0),
    llm_output_tokens_total: z.number().int().min(0),
    tts_primary_chars_total: z.number().int().min(0),
    tts_hedged_extra_chars_total: z.number().int().min(0),
    tts_hedged_extra_cost: TtsHedgedExtraCostSchema.nullable(),
  })
  .strict();
export type AdminComputeCostReport = z.infer<typeof AdminComputeCostReportSchema>;

export const FeedbackStatusSchema = z.enum(["OPEN", "IN_PROGRESS", "CLOSED"]);
export type FeedbackStatus = z.infer<typeof FeedbackStatusSchema>;

export const AdminFeedbackItemSchema = z
  .object({
    feedback_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    support_code: z.string().min(6).max(64).nullable(),
    content: z.string().min(1).max(500),
    app_version: z.string().min(1).max(64),
    os_version: z.string().min(1).max(64),
    recent_task_ids: z.array(z.string().min(1).max(128)).max(5),
    status: FeedbackStatusSchema,
    internal_note: z.string().max(1000).nullable(),
    external_ticket_ref: z.string().max(128).nullable(),
    repro_url_redacted: z.boolean(),
    created_at_epoch_ms: z.number().int().min(0),
    updated_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type AdminFeedbackItem = z.infer<typeof AdminFeedbackItemSchema>;

export const AdminFeedbackListResponseSchema = z
  .object({
    items: z.array(AdminFeedbackItemSchema),
  })
  .strict();
export type AdminFeedbackListResponse = z.infer<typeof AdminFeedbackListResponseSchema>;

export const AdminFeedbackUpdateRequestSchema = z
  .object({
    status: FeedbackStatusSchema.optional(),
    internal_note: z.string().max(1000).nullable().optional(),
    external_ticket_ref: z.string().max(128).nullable().optional(),
    redact_repro_url: z.boolean().optional(),
    reason: z.string().min(2).max(500),
  })
  .strict();
export type AdminFeedbackUpdateRequest = z.infer<typeof AdminFeedbackUpdateRequestSchema>;
