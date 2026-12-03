import { z } from "zod";
import {
  AdminComputeCostReportSchema,
  AdminFeedbackItemSchema,
  AdminFeedbackListResponseSchema,
  AdminFeedbackUpdateRequestSchema,
  AdminPasskeyAuthRequestSchema,
  AdminPasskeyReauthRequestSchema,
  AdminPasskeyReauthResponseSchema,
  AdminRoleSwitchRequestSchema,
  AdminRoleSwitchResponseSchema,
  AdminSessionProfileSchema,
  BatchCompensationRequestSchema,
  BatchCompensationResponseSchema,
  ConfigCanaryPublishRequestSchema,
  ConfigReleaseStateSchema,
  ConfigRollbackRequestSchema,
  PublicCacheDenylistAddRequestSchema,
  PublicCacheDenylistEntrySchema,
  RecommendedFeedCurateRequestSchema,
  RecommendedFeedItemSchema,
  RuntimeFlagStateSchema,
  SetRuntimeFlagRequestSchema,
  SupportAccountSummarySchema,
  SupportCodeLookupBaseSchema,
} from "./admin.ts";
import { CacheDomainSchema, RegionCodeSchema, Sha256HexSchema, TierCodeSchema } from "./common.ts";
import {
  CanonicalUnitSchema,
  DirectorPrefsSchema,
  LanguagePrefsSchema,
  OnboardingSamplesResponseSchema,
  OrchestrateStreamRequestSchema,
  StreamEventUnionSchema,
  VideoChapterDescriptorSchema,
} from "./streams.ts";
import {
  GateAttestationPayloadSchema,
  TestbenchRunReportSchema,
  TestbenchRunRequestBaseSchema,
} from "./testbench.ts";
import type { AnyZodSchema } from "./zod-introspection.ts";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type RouteAuthKind = "none" | "bearer" | "admin_bearer" | "webhook_signature" | "testbench";

export interface ApiRouteSpec {
  readonly id: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly summary: string;
  readonly auth: RouteAuthKind;
  readonly hmacRequired: boolean;
  readonly debugOnly?: boolean;
  readonly requestSchema?: AnyZodSchema;
  readonly responseSchema: AnyZodSchema;
  readonly responseContentType?:
    | "application/json"
    | "text/event-stream"
    | "application/octet-stream";
  /**
   * Statuses this route returns beyond the 400 / 401 / 403 every route may answer, each with an
   * `ApiError` body. Declare only what the server handler actually returns.
   */
  readonly errorStatuses?: readonly RouteErrorStatus[];
}

/** Route-specific error statuses (see `ApiRouteSpec.errorStatuses`). */
export type RouteErrorStatus = 402 | 404 | 409 | 429;

export const GenericJsonPayloadSchema = z.object({});
export type GenericJsonPayload = z.infer<typeof GenericJsonPayloadSchema>;

export const ProbeResponseSchema = z
  .object({
    status: z.string().min(1).max(32),
    service: z.string().min(1).max(64),
    region_code: RegionCodeSchema,
    version: z.string().min(1).max(64),
    reason: z.string().min(1).max(128).optional(),
  })
  .strict();
export type ProbeResponse = z.infer<typeof ProbeResponseSchema>;

export const StorefrontCountryCodeSchema = z.string().regex(/^[A-Z]{2,3}$/);
export type StorefrontCountryCode = z.infer<typeof StorefrontCountryCodeSchema>;

export const SendEmailCodeRequestSchema = z
  .object({
    email: z.string().min(3).max(320),
    home_region: RegionCodeSchema,
    storefront_country_code: StorefrontCountryCodeSchema.optional(),
  })
  .strict();
export type SendEmailCodeRequest = z.infer<typeof SendEmailCodeRequestSchema>;

export const SendEmailCodeResponseSchema = z
  .object({
    resend_cooldown_sec: z.number().int().min(1),
    issued_at_epoch_ms: z.number().int().min(0),
    dev_preview_code: z.string().min(4).max(16).optional(),
  })
  .strict();
export type SendEmailCodeResponse = z.infer<typeof SendEmailCodeResponseSchema>;

export const VerifyEmailCodeRequestSchema = z
  .object({
    email: z.string().min(3).max(320),
    code: z.string().min(4).max(16),
    home_region: RegionCodeSchema,
    storefront_country_code: StorefrontCountryCodeSchema.optional(),
  })
  .strict();
export type VerifyEmailCodeRequest = z.infer<typeof VerifyEmailCodeRequestSchema>;

export const AppleSignInRequestSchema = z
  .object({
    identity_token: z.string().min(1).max(8192),
    authorization_code: z.string().min(1).max(4096),
    home_region: RegionCodeSchema,
    storefront_country_code: StorefrontCountryCodeSchema.optional(),
  })
  .strict();
export type AppleSignInRequest = z.infer<typeof AppleSignInRequestSchema>;

export const DebugPasswordLoginRequestSchema = z
  .object({
    email: z.string().min(3).max(320),
    password: z.string().min(1).max(256),
  })
  .strict();
export type DebugPasswordLoginRequest = z.infer<typeof DebugPasswordLoginRequestSchema>;

export const ClientAccountSummarySchema = z
  .object({
    account_id: z.string().min(1).max(128),
    support_code: z.string().min(6).max(64),
    display_name: z.string().min(1).max(128),
    home_region: RegionCodeSchema,
    tier: TierCodeSchema,
    remaining_mc: z.number().int().min(0),
    granted_mc: z.number().int().min(0),
    remaining_quota_pct: z.number().int().min(0).max(100),
    quota_reset_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type ClientAccountSummary = z.infer<typeof ClientAccountSummarySchema>;

export const ClientSessionCredentialsSchema = z
  .object({
    access_token: z.string().min(16).max(512),
    home_region: RegionCodeSchema,
    hmac_signing_key: z.string().min(16).max(256),
  })
  .strict();
export type ClientSessionCredentials = z.infer<typeof ClientSessionCredentialsSchema>;

export const ClientAuthOutcomeSchema = z
  .object({
    account: ClientAccountSummarySchema,
    session: ClientSessionCredentialsSchema,
  })
  .strict();
export type ClientAuthOutcome = z.infer<typeof ClientAuthOutcomeSchema>;

export const ClientLogoutResponseSchema = z
  .object({
    logged_out: z.literal(true),
  })
  .strict();
export type ClientLogoutResponse = z.infer<typeof ClientLogoutResponseSchema>;

export const ClientIosPrefsSchema = z
  .object({
    language_prefs: LanguagePrefsSchema.nullable(),
    director_prefs: DirectorPrefsSchema.nullable(),
  })
  .strict();
export type ClientIosPrefs = z.infer<typeof ClientIosPrefsSchema>;

export const QuotaReferenceRateItemSchema = z
  .object({
    category: z.enum(["TEXT_GENERATION", "TRANSLATION", "TTS", "NEURAL_TTS"]),
    points_per_unit: z.number().min(0),
    unit_key: z.enum(["PER_AUDIO_MIN", "PER_1K_CHARS", "PER_POST"]),
  })
  .strict();
export type QuotaReferenceRateItem = z.infer<typeof QuotaReferenceRateItemSchema>;

export const AccountMeResponseSchema = z
  .object({
    account: ClientAccountSummarySchema,
    ios_prefs: ClientIosPrefsSchema.nullable(),
    quota_reference_rates: z.array(QuotaReferenceRateItemSchema),
  })
  .strict();
export type AccountMeResponse = z.infer<typeof AccountMeResponseSchema>;

export const UpdateAccountPreferencesRequestSchema = z
  .object({
    language_prefs: LanguagePrefsSchema.optional(),
    director_prefs: DirectorPrefsSchema.optional(),
  })
  .strict();
export type UpdateAccountPreferencesRequest = z.infer<typeof UpdateAccountPreferencesRequestSchema>;

export const UpdateAccountPreferencesResponseSchema = z
  .object({
    ios_prefs: ClientIosPrefsSchema,
  })
  .strict();
export type UpdateAccountPreferencesResponse = z.infer<
  typeof UpdateAccountPreferencesResponseSchema
>;

export const AccountErasureResponseSchema = z
  .object({
    receipt_id: z.string().min(1).max(128),
    account_scope_hash: Sha256HexSchema,
    region_code: RegionCodeSchema,
    status: z.string().min(1).max(32),
    destroyed_dek: z.boolean(),
    deleted_private_objects: z.number().int().min(0),
    revoked_sessions: z.number().int().min(0),
    completed_at: z.string().min(1).max(64),
  })
  .strict();
export type AccountErasureResponse = z.infer<typeof AccountErasureResponseSchema>;

export const FeedMediaKindSchema = z.enum(["NONE", "IMAGE", "VIDEO"]);
export type FeedMediaKind = z.infer<typeof FeedMediaKindSchema>;

export const FeedPostCardSchema = z
  .object({
    post_id: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    source_domain: z.string().min(1).max(255),
    source_url: z.string().url().max(2048),
    excerpt: z.string().max(1000),
    media_kind: FeedMediaKindSchema,
    is_sample: z.boolean(),
    is_favorite: z.boolean(),
    estimated_duration_sec: z.number().int().min(1).nullable().optional(),
  })
  .strict();
export type FeedPostCard = z.infer<typeof FeedPostCardSchema>;

export const FeedPostsListResponseSchema = z
  .object({
    items: z.array(FeedPostCardSchema),
  })
  .strict();
export type FeedPostsListResponse = z.infer<typeof FeedPostsListResponseSchema>;

export const ClientCanonicalPostSchema = z
  .object({
    post_id: z.string().min(1).max(128),
    source_url: z.string().url().max(2048),
    source_domain: z.string().min(1).max(255),
    client_cache_domain: CacheDomainSchema,
    detected_source_lang: z.string().min(2).max(16).nullable(),
    video_chapter: VideoChapterDescriptorSchema,
    units: z.array(CanonicalUnitSchema).min(1),
  })
  .strict();
export type ClientCanonicalPost = z.infer<typeof ClientCanonicalPostSchema>;

export const AppleIapWebhookRequestSchema = z
  .object({
    notification_uuid: z.string().min(1).max(128),
    original_transaction_id: z.string().min(1).max(128),
    transaction_id: z.string().min(1).max(128),
    product_id: z.string().min(1).max(128),
    notification_type: z.string().min(1).max(64),
    environment: z.enum(["Sandbox", "Production"]),
    account_scope_hash: z.string().min(1).max(128).optional(),
  })
  .strict();
export type AppleIapWebhookRequest = z.infer<typeof AppleIapWebhookRequestSchema>;

export const AppleIapWebhookResponseSchema = z
  .object({
    accepted: z.boolean(),
    idempotent_replay: z.boolean(),
    transaction_id: z.string().min(1).max(128),
    granted_mc: z.number().int().min(0),
  })
  .strict();
export type AppleIapWebhookResponse = z.infer<typeof AppleIapWebhookResponseSchema>;

export const ClientSubscriptionSyncRequestSchema = z
  .object({
    signed_transaction_jws: z.string().min(16).max(16384),
    product_id: z.string().min(1).max(128),
    transaction_id: z.string().min(1).max(128),
    environment: z.enum(["Sandbox", "Production"]),
  })
  .strict();
export type ClientSubscriptionSyncRequest = z.infer<typeof ClientSubscriptionSyncRequestSchema>;

export const ClientSubscriptionSyncResponseSchema = z
  .object({
    synced: z.boolean(),
    idempotent_replay: z.boolean(),
    account: ClientAccountSummarySchema,
  })
  .strict();
export type ClientSubscriptionSyncResponse = z.infer<typeof ClientSubscriptionSyncResponseSchema>;

export const ClientFeedbackSubmitRequestSchema = z
  .object({
    content: z.string().trim().min(1).max(500),
    app_version: z.string().min(1).max(64),
    os_version: z.string().min(1).max(64),
    recent_task_ids: z.array(z.string().min(1).max(128)).max(5).optional(),
  })
  .strict();
export type ClientFeedbackSubmitRequest = z.infer<typeof ClientFeedbackSubmitRequestSchema>;

export const ClientFeedbackSubmitResponseSchema = z
  .object({
    feedback_id: z.string().min(1).max(128),
    submitted_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type ClientFeedbackSubmitResponse = z.infer<typeof ClientFeedbackSubmitResponseSchema>;

export const ComplianceComplaintCategorySchema = z.enum([
  "ILLEGAL_CONTENT",
  "INFRINGEMENT",
  "SYNTHESIS_LABEL",
  "OTHER",
]);
export type ComplianceComplaintCategory = z.infer<typeof ComplianceComplaintCategorySchema>;

export const ComplianceComplaintStatusSchema = z.enum(["RECEIVED", "IN_REVIEW", "RESOLVED"]);
export type ComplianceComplaintStatus = z.infer<typeof ComplianceComplaintStatusSchema>;

export const ClientComplaintSubmitRequestSchema = z
  .object({
    category: ComplianceComplaintCategorySchema,
    task_id: z.string().min(1).max(128).optional(),
    description: z.string().trim().max(500).optional(),
  })
  .strict();
export type ClientComplaintSubmitRequest = z.infer<typeof ClientComplaintSubmitRequestSchema>;

export const ClientComplaintItemSchema = z
  .object({
    complaint_id: z.string().min(1).max(128),
    category: ComplianceComplaintCategorySchema,
    task_id: z.string().min(1).max(128).nullable(),
    status: ComplianceComplaintStatusSchema,
    resolution_summary: z.string().max(500).nullable(),
    submitted_at_epoch_ms: z.number().int().min(0),
    updated_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type ClientComplaintItem = z.infer<typeof ClientComplaintItemSchema>;

export const ClientComplaintsListResponseSchema = z
  .object({
    items: z.array(ClientComplaintItemSchema),
  })
  .strict();
export type ClientComplaintsListResponse = z.infer<typeof ClientComplaintsListResponseSchema>;

export const DataExportStatusSchema = z.enum(["PENDING", "READY", "EXPIRED", "FAILED"]);
export type DataExportStatus = z.infer<typeof DataExportStatusSchema>;

export const DataExportRecordSchema = z
  .object({
    export_id: z.string().min(1).max(128),
    status: DataExportStatusSchema,
    requested_at_epoch_ms: z.number().int().min(0),
    ready_at_epoch_ms: z.number().int().min(0).nullable(),
    expires_at_epoch_ms: z.number().int().min(0).nullable(),
  })
  .strict();
export type DataExportRecord = z.infer<typeof DataExportRecordSchema>;

export const ClientUpgradePolicySchema = z.enum(["NONE", "RECOMMENDED", "FORCE"]);
export type ClientUpgradePolicy = z.infer<typeof ClientUpgradePolicySchema>;

export const ClientConfigBundleResponseSchema = z
  .object({
    region_code: RegionCodeSchema,
    bundle_version: z.string().min(1).max(64),
    min_supported_version: z.string().min(1).max(32),
    recommended_version: z.string().min(1).max(32),
    upgrade_policy: ClientUpgradePolicySchema,
    service_maintenance: z.boolean(),
    cross_lang_disabled: z.boolean(),
    disabled_site_rule_ids: z.array(z.string().min(1).max(128)),
    signed_bundle_jws: z.string().min(16).max(32768),
    issued_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type ClientConfigBundleResponse = z.infer<typeof ClientConfigBundleResponseSchema>;

export const DiagnosticEventKindSchema = z.enum([
  "CAPTURE_RESULT",
  "INTEGRITY_RESULT",
  "PLAYBACK_PROGRESS",
  "FALLBACK",
]);
export type DiagnosticEventKind = z.infer<typeof DiagnosticEventKindSchema>;

export const ClientDiagnosticEventItemSchema = z
  .object({
    event_id: z.string().min(1).max(128),
    kind: DiagnosticEventKindSchema,
    occurred_at_epoch_ms: z.number().int().min(0),
    result_code: z.string().min(1).max(64),
    site_rule_id: z.string().min(1).max(128).optional(),
    duration_ms: z.number().int().min(0).optional(),
    foreground: z.boolean().optional(),
    ephemeral_task_id: z.string().min(1).max(128).optional(),
    unit_seq: z.number().int().min(0).optional(),
    progress_bucket_pct: z.enum(["25", "50", "75", "100"]).optional(),
    playback_source: z.enum(["CLOUD_TTS", "LOCAL_TTS"]).optional(),
  })
  .strict();
export type ClientDiagnosticEventItem = z.infer<typeof ClientDiagnosticEventItemSchema>;

export const ClientDiagnosticsBatchRequestSchema = z
  .object({
    events: z.array(ClientDiagnosticEventItemSchema).min(1).max(100),
  })
  .strict();
export type ClientDiagnosticsBatchRequest = z.infer<typeof ClientDiagnosticsBatchRequestSchema>;

export const ClientDiagnosticsBatchResponseSchema = z
  .object({
    accepted_count: z.number().int().min(0),
  })
  .strict();
export type ClientDiagnosticsBatchResponse = z.infer<typeof ClientDiagnosticsBatchResponseSchema>;

export const CLIENT_API_ROUTES = [
  {
    id: "auth_email_code_send",
    method: "POST",
    path: "/v3/auth/email-code/send",
    summary: "Request email verification login code",
    auth: "none",
    hmacRequired: false,
    requestSchema: SendEmailCodeRequestSchema,
    responseSchema: SendEmailCodeResponseSchema,
    errorStatuses: [429],
  },
  {
    id: "auth_email_code_verify",
    method: "POST",
    path: "/v3/auth/email-code/verify",
    summary: "Verify email login code and issue regional session",
    auth: "none",
    hmacRequired: false,
    requestSchema: VerifyEmailCodeRequestSchema,
    responseSchema: ClientAuthOutcomeSchema,
    errorStatuses: [429],
  },
  {
    id: "auth_apple",
    method: "POST",
    path: "/v3/auth/apple",
    summary: "Authenticate with Sign in with Apple identity",
    auth: "none",
    hmacRequired: false,
    requestSchema: AppleSignInRequestSchema,
    responseSchema: ClientAuthOutcomeSchema,
  },
  {
    id: "auth_login",
    method: "POST",
    path: "/v3/auth/login",
    summary: "Local debug password login for development seed accounts",
    auth: "none",
    hmacRequired: false,
    debugOnly: true,
    requestSchema: DebugPasswordLoginRequestSchema,
    responseSchema: ClientAuthOutcomeSchema,
  },
  {
    id: "auth_logout",
    method: "POST",
    path: "/v3/auth/logout",
    summary: "Revoke current regional client session",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: ClientLogoutResponseSchema,
  },
  {
    id: "auth_refresh",
    method: "POST",
    path: "/v3/auth/refresh",
    summary: "Silently renew active regional client session credentials",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: ClientAuthOutcomeSchema,
  },
  {
    id: "account_me",
    method: "GET",
    path: "/v3/account/me",
    summary: "Get authenticated client account summary and synced preferences",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: AccountMeResponseSchema,
  },
  {
    id: "account_subscription_sync",
    method: "POST",
    path: "/v3/account/subscription/sync",
    summary: "Synchronize StoreKit 2 signed subscription transaction for immediate tier update",
    auth: "bearer",
    hmacRequired: true,
    requestSchema: ClientSubscriptionSyncRequestSchema,
    responseSchema: ClientSubscriptionSyncResponseSchema,
    errorStatuses: [409],
  },
  {
    id: "account_feedback_submit",
    method: "POST",
    path: "/v3/account/feedback",
    summary: "Submit in-app user feedback directly to regional backend for admin review",
    auth: "bearer",
    hmacRequired: true,
    requestSchema: ClientFeedbackSubmitRequestSchema,
    responseSchema: ClientFeedbackSubmitResponseSchema,
  },
  {
    id: "compliance_complaint_submit",
    method: "POST",
    path: "/v3/compliance/complaints",
    summary: "Submit CN-Region compliance complaint",
    auth: "bearer",
    hmacRequired: true,
    requestSchema: ClientComplaintSubmitRequestSchema,
    responseSchema: ClientComplaintItemSchema,
  },
  {
    id: "compliance_complaints_list",
    method: "GET",
    path: "/v3/compliance/complaints",
    summary: "List authenticated user CN-Region compliance complaints",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: ClientComplaintsListResponseSchema,
  },
  {
    id: "account_data_export_create",
    method: "POST",
    path: "/v3/account/data-exports",
    summary: "Request personal data export package (single in-flight per account)",
    auth: "bearer",
    hmacRequired: true,
    responseSchema: DataExportRecordSchema,
    errorStatuses: [409],
  },
  {
    id: "account_data_export_latest",
    method: "GET",
    path: "/v3/account/data-exports/latest",
    summary: "Query latest personal data export status for authenticated account",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: DataExportRecordSchema,
    errorStatuses: [404],
  },
  {
    id: "account_data_export_download",
    method: "GET",
    path: "/v3/account/data-exports/:exportId/download",
    summary: "Download personal data export archive owned by authenticated account",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
    responseContentType: "application/octet-stream",
    errorStatuses: [404, 409],
  },
  {
    id: "client_config_bundle",
    method: "GET",
    path: "/v3/client/config-bundle",
    summary: "Fetch signed client config bundle, upgrade gate policy, and runtime flags",
    auth: "none",
    hmacRequired: false,
    responseSchema: ClientConfigBundleResponseSchema,
  },
  {
    id: "client_diagnostics_batch",
    method: "POST",
    path: "/v3/diagnostics/events",
    summary: "Submit content-free whitelisted diagnostic and integrity events in batch",
    auth: "bearer",
    hmacRequired: false,
    requestSchema: ClientDiagnosticsBatchRequestSchema,
    responseSchema: ClientDiagnosticsBatchResponseSchema,
  },
  {
    id: "account_preferences",
    method: "PATCH",
    path: "/v3/account/preferences",
    summary: "Update account language and director preferences",
    auth: "bearer",
    hmacRequired: false,
    requestSchema: UpdateAccountPreferencesRequestSchema,
    responseSchema: UpdateAccountPreferencesResponseSchema,
  },
  {
    id: "account_erasure",
    method: "DELETE",
    path: "/v3/account/erasure",
    summary: "Cryptographically erase account DEK, private objects, preferences, and sessions",
    auth: "bearer",
    hmacRequired: true,
    responseSchema: AccountErasureResponseSchema,
  },
  {
    id: "account_posts",
    method: "GET",
    path: "/v3/account/posts",
    summary: "List account library posts",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: FeedPostsListResponseSchema,
  },
  {
    id: "account_post_canonical",
    method: "GET",
    path: "/v3/account/posts/:postId/canonical",
    summary: "Fetch canonical post payload for an account library post",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: ClientCanonicalPostSchema,
    errorStatuses: [404],
  },
  {
    id: "feed_recommended",
    method: "GET",
    path: "/v3/feed/recommended",
    summary: "List regional recommended feed posts without counts or rankings",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: FeedPostsListResponseSchema,
  },
  {
    id: "feed_post_canonical",
    method: "GET",
    path: "/v3/feed/posts/:postId/canonical",
    summary: "Fetch canonical post payload for a recommended feed post",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: ClientCanonicalPostSchema,
    errorStatuses: [404],
  },
  {
    id: "onboarding_samples",
    method: "GET",
    path: "/v3/onboarding/samples",
    summary: "Fetch static public onboarding sample posts",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: OnboardingSamplesResponseSchema,
  },
  {
    id: "streams_orchestrate",
    method: "POST",
    path: "/v3/streams/orchestrate",
    summary: "Initiate or resume versioned sliding-window SSE audio orchestration",
    auth: "bearer",
    hmacRequired: true,
    requestSchema: OrchestrateStreamRequestSchema,
    responseSchema: StreamEventUnionSchema,
    responseContentType: "text/event-stream",
    errorStatuses: [402, 409],
  },
  {
    id: "stream_audio_fetch",
    method: "GET",
    path: "/v3/streams/audio/:cacheKey",
    summary: "Fetch region-bound verified audio slice bytes for active playback",
    auth: "bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
    responseContentType: "application/octet-stream",
    errorStatuses: [404],
  },
] as const satisfies readonly ApiRouteSpec[];

export const WEBHOOK_API_ROUTES = [
  {
    id: "apple_iap_webhook",
    method: "POST",
    path: "/v3/webhooks/apple-iap",
    summary: "Verify Apple IAP server notification and grant idempotent millicredits",
    auth: "webhook_signature",
    hmacRequired: false,
    requestSchema: AppleIapWebhookRequestSchema,
    responseSchema: AppleIapWebhookResponseSchema,
  },
] as const satisfies readonly ApiRouteSpec[];

export const PROBE_ROUTES = [
  {
    id: "healthz",
    method: "GET",
    path: "/healthz",
    summary: "Service liveness probe",
    auth: "none",
    hmacRequired: false,
    responseSchema: ProbeResponseSchema,
  },
  {
    id: "readyz",
    method: "GET",
    path: "/readyz",
    summary: "Service readiness probe",
    auth: "none",
    hmacRequired: false,
    responseSchema: ProbeResponseSchema,
  },
] as const satisfies readonly ApiRouteSpec[];

export const ADMIN_API_ROUTES = [
  {
    id: "admin_auth_challenge",
    method: "POST",
    path: "/v3/admin/auth/challenge",
    summary: "Issue Passkey challenge for admin authentication or reauth",
    auth: "none",
    hmacRequired: false,
    requestSchema: GenericJsonPayloadSchema,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_auth_passkey_login",
    method: "POST",
    path: "/v3/admin/auth/passkey-login",
    summary: "Authenticate admin session via Passkey",
    auth: "none",
    hmacRequired: false,
    requestSchema: AdminPasskeyAuthRequestSchema,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_auth_recovery_bind_passkey",
    method: "POST",
    path: "/v3/admin/auth/recovery-bind-passkey",
    summary: "Bind new Passkey credential using offline recovery code",
    auth: "none",
    hmacRequired: false,
    requestSchema: GenericJsonPayloadSchema,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_session_me",
    method: "GET",
    path: "/v3/admin/session/me",
    summary: "Get current admin session profile",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: AdminSessionProfileSchema,
  },
  {
    id: "admin_auth_reauth",
    method: "POST",
    path: "/v3/admin/auth/reauth",
    summary: "Verify hardware Passkey re-authentication window",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: AdminPasskeyReauthRequestSchema,
    responseSchema: AdminPasskeyReauthResponseSchema,
  },
  {
    id: "admin_session_switch_role",
    method: "POST",
    path: "/v3/admin/session/switch-role",
    summary: "Switch active single-operator multi-role session",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: AdminRoleSwitchRequestSchema,
    responseSchema: AdminRoleSwitchResponseSchema,
  },
  {
    id: "admin_support_lookup",
    method: "POST",
    path: "/v3/admin/accounts/support-lookup",
    summary: "Exact support-code or masked-account lookup",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: SupportCodeLookupBaseSchema,
    responseSchema: SupportAccountSummarySchema,
  },
  {
    id: "admin_metrics_compute_cost",
    method: "GET",
    path: "/v3/admin/metrics/compute-cost",
    summary: "Query regional compute costs including tts_hedged_extra_cost",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: AdminComputeCostReportSchema,
  },
  {
    id: "admin_quota_compensate",
    method: "POST",
    path: "/v3/admin/quota/compensate",
    summary: "Issue incident-linked batch millicredit compensation",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: BatchCompensationRequestSchema,
    responseSchema: BatchCompensationResponseSchema,
  },
  {
    id: "admin_approval_approve",
    method: "POST",
    path: "/v3/admin/approvals/:approvalId/approve",
    summary: "Approve maker-checker ticket",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: GenericJsonPayloadSchema,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_compliance_interceptions",
    method: "GET",
    path: "/v3/admin/compliance/interceptions",
    summary: "List CN compliance interception records",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_compliance_complaints",
    method: "GET",
    path: "/v3/admin/compliance/complaints",
    summary: "List CN compliance complaint records",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_audit_logs",
    method: "GET",
    path: "/v3/admin/audit-logs",
    summary: "List admin HMAC audit logs",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_config_releases_list",
    method: "GET",
    path: "/v3/admin/config-releases",
    summary: "List active and historical regional config releases",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_config_releases_publish",
    method: "POST",
    path: "/v3/admin/config-releases/publish",
    summary: "Publish Ed25519-signed config bundle with JWS gate attestation",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: ConfigCanaryPublishRequestSchema,
    responseSchema: ConfigReleaseStateSchema,
  },
  {
    id: "admin_config_releases_rollback",
    method: "POST",
    path: "/v3/admin/config-releases/rollback",
    summary: "Atomically roll back active regional config bundle",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: ConfigRollbackRequestSchema,
    responseSchema: ConfigReleaseStateSchema,
  },
  {
    id: "admin_flags_list",
    method: "GET",
    path: "/v3/admin/flags",
    summary: "List regional runtime emergency flags",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_flags_set",
    method: "POST",
    path: "/v3/admin/flags/set",
    summary: "Toggle time-bounded runtime emergency flag",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: SetRuntimeFlagRequestSchema,
    responseSchema: RuntimeFlagStateSchema,
  },
  {
    id: "admin_incidents_list",
    method: "GET",
    path: "/v3/admin/incidents",
    summary: "List regional incidents",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_incidents_create",
    method: "POST",
    path: "/v3/admin/incidents",
    summary: "Create regional incident",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: GenericJsonPayloadSchema,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_incident_status_transition",
    method: "POST",
    path: "/v3/admin/incidents/:incidentId/status",
    summary: "Transition incident status",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: GenericJsonPayloadSchema,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_cache_denylist_list",
    method: "GET",
    path: "/v3/admin/cache-denylist",
    summary: "List regional public cache denylist entries",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_cache_denylist_add",
    method: "POST",
    path: "/v3/admin/cache-denylist",
    summary: "Add content digest to regional public cache denylist",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: PublicCacheDenylistAddRequestSchema,
    responseSchema: PublicCacheDenylistEntrySchema,
  },
  {
    id: "admin_compliance_complaint_resolve",
    method: "POST",
    path: "/v3/admin/compliance/complaints/:complaintId/resolve",
    summary: "Resolve CN compliance complaint",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: GenericJsonPayloadSchema,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_recommended_feed_list",
    method: "GET",
    path: "/v3/admin/recommended-feed",
    summary: "List curated regional recommended feed items",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: GenericJsonPayloadSchema,
  },
  {
    id: "admin_recommended_feed_curate",
    method: "POST",
    path: "/v3/admin/recommended-feed/curate",
    summary: "Curate public recommended feed entry and trigger audio warmup",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: RecommendedFeedCurateRequestSchema,
    responseSchema: RecommendedFeedItemSchema,
  },
  {
    id: "admin_feedback_list",
    method: "GET",
    path: "/v3/admin/feedback",
    summary: "List regional in-app user feedback submissions for ops and owner review",
    auth: "admin_bearer",
    hmacRequired: false,
    responseSchema: AdminFeedbackListResponseSchema,
  },
  {
    id: "admin_feedback_update",
    method: "PATCH",
    path: "/v3/admin/feedback/:feedbackId",
    summary: "Update regional user feedback status, internal note, or redact repro link",
    auth: "admin_bearer",
    hmacRequired: false,
    requestSchema: AdminFeedbackUpdateRequestSchema,
    responseSchema: AdminFeedbackItemSchema,
  },
] as const satisfies readonly ApiRouteSpec[];

function tbGet(
  id: string,
  path: string,
  summary: string,
  responseSchema: AnyZodSchema = GenericJsonPayloadSchema,
): ApiRouteSpec {
  return {
    id,
    method: "GET",
    path,
    summary,
    auth: "testbench",
    hmacRequired: false,
    responseSchema,
  };
}

function tbPost(
  id: string,
  path: string,
  summary: string,
  requestSchema: AnyZodSchema = GenericJsonPayloadSchema,
  responseSchema: AnyZodSchema = GenericJsonPayloadSchema,
): ApiRouteSpec {
  return {
    id,
    method: "POST",
    path,
    summary,
    auth: "testbench",
    hmacRequired: false,
    requestSchema,
    responseSchema,
  };
}

function tbPut(
  id: string,
  path: string,
  summary: string,
  requestSchema: AnyZodSchema = GenericJsonPayloadSchema,
  responseSchema: AnyZodSchema = GenericJsonPayloadSchema,
): ApiRouteSpec {
  return {
    id,
    method: "PUT",
    path,
    summary,
    auth: "testbench",
    hmacRequired: false,
    requestSchema,
    responseSchema,
  };
}

export const TESTBENCH_API_ROUTES: readonly ApiRouteSpec[] = [
  tbGet("tb_run_artifact_get", "/api/runs/:id/artifacts/:key", "Get or download run artifact"),
  tbGet("tb_artifact_get", "/api/artifacts/:key", "Download signed artifact"),
  tbPost("tb_inspect_run", "/api/inspect/run", "Run inspect pipeline"),
  tbPost("tb_e2e_run", "/api/e2e/run", "Run e2e pipeline"),
  tbPost(
    "tb_runs_create",
    "/api/runs",
    "Trigger testbench pipeline run",
    TestbenchRunRequestBaseSchema,
    TestbenchRunReportSchema,
  ),
  tbPost("tb_run_rerun", "/api/runs/:id/rerun", "Rerun testbench run"),
  tbGet("tb_runs_list", "/api/runs", "List testbench runs"),
  tbGet("tb_v1_runs_list", "/api/v1/runs", "List testbench runs (v1)"),
  tbGet("tb_run_detail", "/api/runs/:id", "Get testbench run detail"),
  tbGet("tb_v1_run_detail", "/api/v1/runs/:runId", "Get testbench run detail (v1)"),
  tbGet("tb_run_step_detail", "/api/runs/:id/steps/:step", "Get run step detail"),
  tbGet("tb_v1_run_step_detail", "/api/v1/runs/:runId/steps/:stepName", "Get run step detail (v1)"),
  tbGet("tb_v1_run_artifacts_list", "/api/v1/runs/:runId/artifacts", "List run artifacts (v1)"),
  tbGet("tb_suites_list", "/api/suites", "List suite runs"),
  tbGet("tb_v1_suites_list", "/api/v1/suites", "List suite runs (v1)"),
  tbGet("tb_suite_detail", "/api/suites/:runId", "Get suite run detail"),
  tbGet("tb_v1_suite_detail", "/api/v1/suites/:suiteRunId", "Get suite run detail (v1)"),
  tbPost("tb_suite_launch", "/api/suites/:name/run", "Launch named suite"),
  tbPost("tb_suite_cancel", "/api/suites/:runId/cancel", "Cancel suite run"),
  tbGet("tb_compare_get", "/api/compare", "Compare runs or suites"),
  tbPost("tb_v1_compare_post", "/api/v1/compare", "Compare runs or suites (v1)"),
  tbPost("tb_local_prompt_compare", "/local/prompt-compare", "Compare local prompt variants"),
  tbGet("tb_v1_fixtures_list", "/api/v1/fixtures", "List fixtures (v1)"),
  tbGet("tb_fixtures_list", "/api/fixtures", "List fixtures"),
  tbGet("tb_v1_fixture_detail", "/api/v1/fixtures/:fixtureId", "Get fixture detail (v1)"),
  tbGet("tb_fixture_detail", "/api/fixtures/:fixtureId", "Get fixture detail"),
  tbPost("tb_gates_run", "/api/gates/run", "Run gate evaluation"),
  tbPost("tb_v1_gates_run", "/api/v1/gates/run", "Run gate evaluation (v1)"),
  tbGet("tb_gates_dashboard", "/api/gates/dashboard", "Get gates dashboard"),
  tbGet("tb_v1_gates_dashboard", "/api/v1/gates/dashboard", "Get gates dashboard (v1)"),
  tbGet("tb_gate_report_get", "/api/gates/reports/:id", "Get gate report"),
  tbGet("tb_v1_gate_report_get", "/api/v1/gates/reports/:id", "Get gate report (v1)"),
  tbGet(
    "tb_v1_attestations_list",
    "/api/v1/attestations",
    "List gate attestations (v1)",
    GateAttestationPayloadSchema,
  ),
  tbGet("tb_attestations_list", "/api/attestations", "List gate attestations"),
  tbGet("tb_v1_attestation_detail", "/api/v1/attestations/:attestationId", "Get attestation (v1)"),
  tbGet("tb_attestation_detail", "/api/attestations/:attestationId", "Get attestation"),
  tbPost("tb_v1_attestations_issue", "/api/v1/attestations/issue", "Issue attestation (v1)"),
  tbPost("tb_attestations_issue", "/api/attestations/issue", "Issue attestation"),
  tbPost("tb_v1_attestations_verify", "/api/v1/attestations/verify", "Verify attestation (v1)"),
  tbPost("tb_attestations_verify", "/api/attestations/verify", "Verify attestation"),
  tbGet("tb_v1_gate_status", "/api/v1/gate-status", "Get gate status (v1)"),
  tbGet("tb_gate_status", "/api/gate-status", "Get gate status"),
  tbGet("tb_v1_client_results_list", "/api/v1/client-results", "List client results (v1)"),
  tbGet("tb_client_results_list", "/api/client-results", "List client results"),
  tbPost("tb_v1_client_results_import", "/api/v1/client-results", "Import client results (v1)"),
  tbPost("tb_client_results_import", "/api/client-results", "Import client results"),
  tbGet("tb_v1_failures_list", "/api/v1/failures", "List failures"),
  tbGet("tb_v1_failures_overdue", "/api/v1/failures/overdue", "List overdue failures"),
  tbPost("tb_v1_failures_ingest", "/api/v1/failures/ingest", "Ingest failure"),
  tbPost("tb_v1_failure_claim", "/api/v1/failures/:failureId/claim", "Claim failure"),
  tbPost("tb_v1_failure_triage", "/api/v1/failures/:failureId/triage", "Triage failure"),
  tbPost("tb_v1_failure_close", "/api/v1/failures/:failureId/close", "Close failure"),
  tbGet("tb_v1_waivers_list", "/api/v1/waivers", "List waivers"),
  tbPost("tb_v1_waivers_create", "/api/v1/waivers", "Create waiver"),
  tbPost("tb_v1_waiver_decision", "/api/v1/waivers/:waiverId/decision", "Decide waiver"),
  tbPost("tb_v1_waiver_retest", "/api/v1/waivers/:waiverId/retest", "Retest waiver"),
  tbGet("tb_v1_baselines_list", "/api/v1/baselines", "List baselines"),
  tbPost("tb_v1_baselines_create", "/api/v1/baselines", "Create baseline"),
  tbPost(
    "tb_v1_baselines_regression_check",
    "/api/v1/baselines/regression-check",
    "Check regression",
  ),
  tbGet("tb_v1_recordings_list", "/api/v1/recordings", "List recordings"),
  tbPost(
    "tb_v1_recordings_rerecord",
    "/api/v1/recordings/rerecord",
    "Trigger monthly vendor rerecord",
  ),
  tbGet("tb_v1_reviews_list", "/api/v1/reviews", "List reviews"),
  tbGet("tb_v1_review_detail", "/api/v1/reviews/:taskId", "Get review detail"),
  tbPost("tb_v1_reviews_create", "/api/v1/reviews", "Create review task"),
  tbPost("tb_v1_review_scores_submit", "/api/v1/reviews/:taskId/scores", "Submit review scores"),
  tbPost("tb_v1_thresholds_calibrate", "/api/v1/thresholds/calibrate", "Calibrate thresholds"),
  tbGet("tb_v1_audit_list", "/api/v1/audit", "List testbench audit entries"),
  tbGet("tb_v1_sample_packs_list", "/api/v1/sample-packs", "List sample packs"),
  tbGet("tb_v1_sample_pack_detail", "/api/v1/sample-packs/:packId", "Get sample pack detail"),
  tbGet(
    "tb_v1_sample_pack_download",
    "/api/v1/sample-packs/:packId/download",
    "Download sample pack",
  ),
  tbPost("tb_v1_sample_packs_generate", "/api/v1/sample-packs", "Generate sample pack"),
  tbGet("tb_v1_qual_list", "/api/v1/qual", "List qual records"),
  tbPost("tb_v1_qual_create", "/api/v1/qual", "Create qual record"),
  tbGet("tb_v1_budget_ledger", "/api/v1/budget/ledger", "Get budget ledger"),
  tbGet("tb_v1_budget_overrides_list", "/api/v1/budget/overrides", "List budget overrides"),
  tbPost("tb_v1_budget_overrides_create", "/api/v1/budget/overrides", "Create budget override"),
  tbGet("tb_v1_cost_breakdown", "/api/v1/cost/breakdown", "Get cost breakdown"),
  tbGet("tb_v1_reconciliation_list", "/api/v1/reconciliation", "List reconciliations"),
  tbPost("tb_v1_reconciliation_submit", "/api/v1/reconciliation", "Submit reconciliation"),
  tbPost("tb_calibrator_voices", "/api/calibrator/voices", "Inspect calibrator voices"),
  tbPost(
    "tb_calibrator_voices_compare",
    "/api/calibrator/voices/compare",
    "Compare calibrator voices",
  ),
  tbPost("tb_asr_backcheck", "/api/asr/backcheck", "Run ASR backcheck"),
  tbPost(
    "tb_local_export_to_config",
    "/local/export-to-config",
    "Export local overrides to config",
  ),
  tbGet("tb_v1_thresholds_list", "/api/v1/thresholds", "List thresholds"),
  tbPost("tb_v1_threshold_approve", "/api/v1/thresholds/:thresholdId/approve", "Approve threshold"),
  tbGet(
    "tb_v1_vendors_catalog",
    "/api/v1/vendors/catalog",
    "Get region vendor catalog and pricing (read-only)",
  ),
  tbGet("tb_local_vendors_get", "/local/vendors", "Get local vendor config and secret status"),
  tbPut(
    "tb_local_vendor_secrets_put",
    "/local/vendors/secrets",
    "Update local vendor secrets file (.workbench.secrets.json)",
  ),
  tbPost("tb_local_vendor_probe", "/local/vendor-probe", "Probe vendor model connectivity (local)"),
];

export type ClientRouteId = (typeof CLIENT_API_ROUTES)[number]["id"];
export type WebhookRouteId = (typeof WEBHOOK_API_ROUTES)[number]["id"];
export type ProbeRouteId = (typeof PROBE_ROUTES)[number]["id"];
export type AdminRouteId = (typeof ADMIN_API_ROUTES)[number]["id"];

export type RouteMapById<TRoute extends ApiRouteSpec> = {
  readonly [R in TRoute as R["id"]]: R;
};

function indexRoutesById<TRoute extends ApiRouteSpec>(
  routes: readonly TRoute[],
): RouteMapById<TRoute> {
  const mapped: Record<string, TRoute> = {};
  for (const route of routes) {
    mapped[route.id] = route;
  }
  return mapped as unknown as RouteMapById<TRoute>;
}

export const CLIENT_ROUTE_BY_ID = indexRoutesById(CLIENT_API_ROUTES);
export const WEBHOOK_ROUTE_BY_ID = indexRoutesById(WEBHOOK_API_ROUTES);
export const PROBE_ROUTE_BY_ID = indexRoutesById(PROBE_ROUTES);
export const ADMIN_ROUTE_BY_ID = indexRoutesById(ADMIN_API_ROUTES);
export const TESTBENCH_ROUTE_BY_ID: Readonly<Record<string, ApiRouteSpec>> =
  indexRoutesById(TESTBENCH_API_ROUTES);

export const ALL_CONTRACT_ROUTES: readonly ApiRouteSpec[] = [
  ...PROBE_ROUTES,
  ...CLIENT_API_ROUTES,
  ...WEBHOOK_API_ROUTES,
  ...ADMIN_API_ROUTES,
  ...TESTBENCH_API_ROUTES,
];
