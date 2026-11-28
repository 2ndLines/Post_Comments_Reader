import {
  ADMIN_ROUTE_BY_ID,
  type AdminComputeCostReport,
  AdminComputeCostReportSchema,
  type AdminFeedbackItem,
  AdminFeedbackItemSchema,
  type AdminFeedbackListResponse,
  AdminFeedbackListResponseSchema,
  type AdminFeedbackUpdateRequest,
  AdminFeedbackUpdateRequestSchema,
  type AdminIncident,
  AdminIncidentSchema,
  type AdminPasskeyReauthRequest,
  AdminPasskeyReauthRequestSchema,
  type AdminPasskeyReauthResponse,
  AdminPasskeyReauthResponseSchema,
  type AdminRoleSwitchRequest,
  AdminRoleSwitchRequestSchema,
  type AdminRoleSwitchResponse,
  AdminRoleSwitchResponseSchema,
  type AdminRouteId,
  type AdminSessionProfile,
  AdminSessionProfileSchema,
  ApiErrorSchema,
  type BatchCompensationRequest,
  BatchCompensationRequestSchema,
  type BatchCompensationResponse,
  BatchCompensationResponseSchema,
  type ConfigCanaryPublishRequest,
  ConfigCanaryPublishRequestSchema,
  type ConfigReleaseState,
  ConfigReleaseStateSchema,
  type ConfigRollbackRequest,
  ConfigRollbackRequestSchema,
  type FeedbackStatus,
  FeedbackStatusSchema,
  type IncidentSeverity,
  IncidentSeveritySchema,
  type IncidentStatus,
  IncidentStatusSchema,
  type PublicCacheDenylistAddRequest,
  PublicCacheDenylistAddRequestSchema,
  type PublicCacheDenylistEntry,
  PublicCacheDenylistEntrySchema,
  type PublicCacheDenylistReason,
  PublicCacheDenylistReasonSchema,
  type RecommendedFeedCurateRequest,
  RecommendedFeedCurateRequestSchema,
  type RecommendedFeedItem,
  RecommendedFeedItemSchema,
  type RegionCode,
  RegionCodeSchema,
  type RuntimeFlagState,
  RuntimeFlagStateSchema,
  type SetRuntimeFlagRequest,
  SetRuntimeFlagRequestSchema,
  Sha256HexSchema,
  type SupportAccountSummary,
  SupportAccountSummarySchema,
  type SupportCodeLookupRequest,
  SupportCodeLookupRequestSchema,
} from "@pcr/contracts";

interface ParseableSchema<T> {
  readonly parse: (input: unknown) => T;
}

export interface ConfigReleaseHistoryItem {
  readonly release_id: string;
  readonly bundle_id: string;
  readonly config_version: string;
  readonly region_code: RegionCode;
  readonly bundle_sha256: string;
  readonly signing_key_id: string;
  readonly attestation_run_id: string | null;
  readonly recorded_at_epoch_ms: number;
}

export interface ConfigReleasesListResponse {
  readonly region_code: RegionCode;
  readonly current: ConfigReleaseState;
  readonly history: readonly ConfigReleaseHistoryItem[];
}

export interface RuntimeFlagsListResponse {
  readonly region_code: RegionCode;
  readonly flag_max_hours: number;
  readonly flag_apply_sec: number;
  readonly flags: readonly RuntimeFlagState[];
}

export interface AdminIncidentDetail {
  readonly incident: AdminIncident;
  readonly linked_compensation_batch_ids: readonly string[];
  readonly source_alert_id: string | null;
  readonly updated_at_epoch_ms: number;
  readonly resolved_at_epoch_ms: number | null;
}

export interface AdminIncidentMutationResponse extends AdminIncidentDetail {
  readonly audit_id: string;
}

export interface AdminIncidentsListResponse {
  readonly region_code: RegionCode;
  readonly incidents: readonly AdminIncidentDetail[];
}

export interface CreateAdminIncidentRequest {
  readonly region_code: RegionCode;
  readonly severity: IncidentSeverity;
  readonly summary: string;
  readonly incident_id?: string;
  readonly source_alert_id?: string;
  readonly reason: string;
  readonly reauth_token_id: string;
}

export interface TransitionIncidentStatusRequest {
  readonly region_code: RegionCode;
  readonly status: IncidentStatus;
  readonly reason: string;
  readonly reauth_token_id: string;
}

export interface CacheDenylistListResponse {
  readonly region_code: RegionCode;
  readonly purge_max_sec: number;
  readonly entries: readonly PublicCacheDenylistEntry[];
}

export type ComplianceResolutionAction = "TAKEDOWN_PUBLIC_CACHE" | "DISMISSED_NO_VIOLATION";

export interface ComplianceComplaintRecord {
  readonly complaint_id: string;
  readonly record_id: string;
  readonly region_code: "CN-Region";
  readonly category: string;
  readonly content_sha256: string;
  readonly status: "OPEN" | "RESOLVED";
  readonly decision: string;
  readonly resolution_action: ComplianceResolutionAction | null;
  readonly resolved_by_admin_id: string | null;
  readonly resolved_at_epoch_ms: number | null;
  readonly created_at_epoch_ms: number;
}

export interface ComplianceComplaintsListResponse {
  readonly region_code: RegionCode;
  readonly kind: "complaints";
  readonly records: readonly ComplianceComplaintRecord[];
}

export interface ResolveComplianceComplaintRequest {
  readonly region_code: RegionCode;
  readonly resolution_action: ComplianceResolutionAction;
  readonly denylist_reason_code?: PublicCacheDenylistReason;
  readonly reason: string;
  readonly reauth_token_id: string;
}

export interface ResolveComplianceComplaintResponse {
  readonly complaint: ComplianceComplaintRecord;
  readonly denylist_entry: PublicCacheDenylistEntry | null;
  readonly audit_id: string;
}

export interface RecommendedFeedListResponse {
  readonly region_code: RegionCode;
  readonly items: readonly RecommendedFeedItem[];
}

export interface AdminFeedbackListFilter {
  readonly status?: FeedbackStatus;
  readonly supportCode?: string;
  readonly taskId?: string;
  readonly sinceEpochMs?: number;
  readonly untilEpochMs?: number;
}

export interface AdminApiClientOptions {
  readonly adminApiBaseUrl?: string;
  readonly regionCode: RegionCode;
  readonly sessionToken?: string;
  readonly fetchImpl?: typeof fetch;
}

export class AdminApiClientError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;
  readonly traceId: string;

  constructor(statusCode: number, errorCode: string, message: string, traceId: string) {
    super(message);
    this.name = "AdminApiClientError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.traceId = traceId;
  }
}

function asRecord(input: unknown, label: string): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new TypeError(`${label} must be an object`);
  }
  return input as Record<string, unknown>;
}

function requireString(val: unknown, label: string, minLen = 1): string {
  if (typeof val !== "string" || val.trim().length < minLen) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return val;
}

function requireNullableString(val: unknown, label: string): string | null {
  if (val === null) {
    return null;
  }
  return requireString(val, label);
}

function requireSafeNonNegativeInt(val: unknown, label: string): number {
  if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 0) {
    throw new TypeError(`${label} must be a non-negative safe integer`);
  }
  return val;
}

function requireNullableEpochMs(val: unknown, label: string): number | null {
  if (val === null) {
    return null;
  }
  return requireSafeNonNegativeInt(val, label);
}

function requireStringArray(val: unknown, label: string): string[] {
  if (!Array.isArray(val)) {
    throw new TypeError(`${label} must be an array`);
  }
  return val.map((item, idx) => requireString(item, `${label}[${idx}]`));
}

function parseHistoryItem(input: unknown): ConfigReleaseHistoryItem {
  const rec = asRecord(input, "historyItem");
  return {
    release_id: requireString(rec.release_id, "release_id"),
    bundle_id: requireString(rec.bundle_id, "bundle_id"),
    config_version: requireString(rec.config_version, "config_version"),
    region_code: RegionCodeSchema.parse(rec.region_code),
    bundle_sha256: Sha256HexSchema.parse(rec.bundle_sha256),
    signing_key_id: requireString(rec.signing_key_id, "signing_key_id"),
    attestation_run_id: requireNullableString(rec.attestation_run_id, "attestation_run_id"),
    recorded_at_epoch_ms: requireSafeNonNegativeInt(
      rec.recorded_at_epoch_ms,
      "recorded_at_epoch_ms",
    ),
  };
}

function parseIncidentDetail(input: unknown): AdminIncidentDetail {
  const rec = asRecord(input, "incidentDetail");
  return {
    incident: AdminIncidentSchema.parse(rec.incident),
    linked_compensation_batch_ids: requireStringArray(
      rec.linked_compensation_batch_ids,
      "linked_compensation_batch_ids",
    ),
    source_alert_id: requireNullableString(rec.source_alert_id, "source_alert_id"),
    updated_at_epoch_ms: requireSafeNonNegativeInt(rec.updated_at_epoch_ms, "updated_at_epoch_ms"),
    resolved_at_epoch_ms: requireNullableEpochMs(rec.resolved_at_epoch_ms, "resolved_at_epoch_ms"),
  };
}

function parseResolutionAction(val: unknown): ComplianceResolutionAction | null {
  if (val === null) {
    return null;
  }
  if (val === "TAKEDOWN_PUBLIC_CACHE" || val === "DISMISSED_NO_VIOLATION") {
    return val;
  }
  throw new TypeError("Invalid resolution_action");
}

function parseComplaintStatus(val: unknown): "OPEN" | "RESOLVED" {
  if (val === "OPEN" || val === "RESOLVED") {
    return val;
  }
  throw new TypeError("Invalid complaint status");
}

function parseComplaintRecord(input: unknown): ComplianceComplaintRecord {
  const rec = asRecord(input, "complaintRecord");
  if (rec.region_code !== "CN-Region") {
    throw new TypeError("CN compliance complaint must belong to CN-Region");
  }
  return {
    complaint_id: requireString(rec.complaint_id, "complaint_id"),
    record_id: requireString(rec.record_id, "record_id"),
    region_code: "CN-Region",
    category: requireString(rec.category, "category"),
    content_sha256: Sha256HexSchema.parse(rec.content_sha256),
    status: parseComplaintStatus(rec.status),
    decision: requireString(rec.decision, "decision"),
    resolution_action: parseResolutionAction(rec.resolution_action),
    resolved_by_admin_id: requireNullableString(rec.resolved_by_admin_id, "resolved_by_admin_id"),
    resolved_at_epoch_ms: requireNullableEpochMs(rec.resolved_at_epoch_ms, "resolved_at_epoch_ms"),
    created_at_epoch_ms: requireSafeNonNegativeInt(rec.created_at_epoch_ms, "created_at_epoch_ms"),
  };
}

const ConfigReleasesListParser: ParseableSchema<ConfigReleasesListResponse> = {
  parse(input: unknown): ConfigReleasesListResponse {
    const rec = asRecord(input, "ConfigReleasesListResponse");
    if (!Array.isArray(rec.history)) {
      throw new TypeError("history must be an array");
    }
    return {
      region_code: RegionCodeSchema.parse(rec.region_code),
      current: ConfigReleaseStateSchema.parse(rec.current),
      history: rec.history.map(parseHistoryItem),
    };
  },
};

const RuntimeFlagsListParser: ParseableSchema<RuntimeFlagsListResponse> = {
  parse(input: unknown): RuntimeFlagsListResponse {
    const rec = asRecord(input, "RuntimeFlagsListResponse");
    if (!Array.isArray(rec.flags)) {
      throw new TypeError("flags must be an array");
    }
    return {
      region_code: RegionCodeSchema.parse(rec.region_code),
      flag_max_hours: requireSafeNonNegativeInt(rec.flag_max_hours, "flag_max_hours"),
      flag_apply_sec: requireSafeNonNegativeInt(rec.flag_apply_sec, "flag_apply_sec"),
      flags: rec.flags.map((flag) => RuntimeFlagStateSchema.parse(flag)),
    };
  },
};

const IncidentsListParser: ParseableSchema<AdminIncidentsListResponse> = {
  parse(input: unknown): AdminIncidentsListResponse {
    const rec = asRecord(input, "AdminIncidentsListResponse");
    if (!Array.isArray(rec.incidents)) {
      throw new TypeError("incidents must be an array");
    }
    return {
      region_code: RegionCodeSchema.parse(rec.region_code),
      incidents: rec.incidents.map(parseIncidentDetail),
    };
  },
};

const IncidentMutationParser: ParseableSchema<AdminIncidentMutationResponse> = {
  parse(input: unknown): AdminIncidentMutationResponse {
    const rec = asRecord(input, "AdminIncidentMutationResponse");
    return {
      ...parseIncidentDetail(rec),
      audit_id: requireString(rec.audit_id, "audit_id"),
    };
  },
};

const CacheDenylistListParser: ParseableSchema<CacheDenylistListResponse> = {
  parse(input: unknown): CacheDenylistListResponse {
    const rec = asRecord(input, "CacheDenylistListResponse");
    if (!Array.isArray(rec.entries)) {
      throw new TypeError("entries must be an array");
    }
    return {
      region_code: RegionCodeSchema.parse(rec.region_code),
      purge_max_sec: requireSafeNonNegativeInt(rec.purge_max_sec, "purge_max_sec"),
      entries: rec.entries.map((entry) => PublicCacheDenylistEntrySchema.parse(entry)),
    };
  },
};

const ComplianceComplaintsListParser: ParseableSchema<ComplianceComplaintsListResponse> = {
  parse(input: unknown): ComplianceComplaintsListResponse {
    const rec = asRecord(input, "ComplianceComplaintsListResponse");
    if (rec.kind !== "complaints" || !Array.isArray(rec.records)) {
      throw new TypeError("Invalid compliance complaints response");
    }
    return {
      region_code: RegionCodeSchema.parse(rec.region_code),
      kind: "complaints",
      records: rec.records.map(parseComplaintRecord),
    };
  },
};

const ResolveComplianceComplaintParser: ParseableSchema<ResolveComplianceComplaintResponse> = {
  parse(input: unknown): ResolveComplianceComplaintResponse {
    const rec = asRecord(input, "ResolveComplianceComplaintResponse");
    return {
      complaint: parseComplaintRecord(rec.complaint),
      denylist_entry:
        rec.denylist_entry === null
          ? null
          : PublicCacheDenylistEntrySchema.parse(rec.denylist_entry),
      audit_id: requireString(rec.audit_id, "audit_id"),
    };
  },
};

const RecommendedFeedListParser: ParseableSchema<RecommendedFeedListResponse> = {
  parse(input: unknown): RecommendedFeedListResponse {
    const rec = asRecord(input, "RecommendedFeedListResponse");
    if (!Array.isArray(rec.items)) {
      throw new TypeError("items must be an array");
    }
    return {
      region_code: RegionCodeSchema.parse(rec.region_code),
      items: rec.items.map((item) => RecommendedFeedItemSchema.parse(item)),
    };
  },
};

function validateCreateIncidentBody(input: CreateAdminIncidentRequest): CreateAdminIncidentRequest {
  RegionCodeSchema.parse(input.region_code);
  IncidentSeveritySchema.parse(input.severity);
  requireString(input.summary, "summary", 4);
  requireString(input.reason, "reason", 4);
  requireString(input.reauth_token_id, "reauth_token_id", 4);
  return {
    region_code: input.region_code,
    severity: input.severity,
    summary: input.summary,
    ...(input.incident_id !== undefined
      ? { incident_id: requireString(input.incident_id, "incident_id", 4) }
      : {}),
    ...(input.source_alert_id !== undefined
      ? { source_alert_id: requireString(input.source_alert_id, "source_alert_id", 4) }
      : {}),
    reason: input.reason,
    reauth_token_id: input.reauth_token_id,
  };
}

function validateTransitionIncidentBody(
  input: TransitionIncidentStatusRequest,
): TransitionIncidentStatusRequest {
  RegionCodeSchema.parse(input.region_code);
  IncidentStatusSchema.parse(input.status);
  requireString(input.reason, "reason", 4);
  requireString(input.reauth_token_id, "reauth_token_id", 4);
  return {
    region_code: input.region_code,
    status: input.status,
    reason: input.reason,
    reauth_token_id: input.reauth_token_id,
  };
}

function validateResolveComplaintBody(
  input: ResolveComplianceComplaintRequest,
): ResolveComplianceComplaintRequest {
  RegionCodeSchema.parse(input.region_code);
  if (
    input.resolution_action !== "TAKEDOWN_PUBLIC_CACHE" &&
    input.resolution_action !== "DISMISSED_NO_VIOLATION"
  ) {
    throw new TypeError("Invalid resolution_action");
  }
  requireString(input.reason, "reason", 4);
  requireString(input.reauth_token_id, "reauth_token_id", 4);
  return {
    region_code: input.region_code,
    resolution_action: input.resolution_action,
    ...(input.denylist_reason_code !== undefined
      ? { denylist_reason_code: PublicCacheDenylistReasonSchema.parse(input.denylist_reason_code) }
      : {}),
    reason: input.reason,
    reauth_token_id: input.reauth_token_id,
  };
}

function buildRequestHeaders(
  regionCode: RegionCode,
  sessionToken: string | undefined,
  hasBody: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-Admin-Region": regionCode,
  };
  if (hasBody) {
    headers["Content-Type"] = "application/json";
  }
  if (sessionToken && sessionToken.trim().length > 0) {
    headers.Authorization = `Bearer ${sessionToken.trim()}`;
  }
  return headers;
}

async function parseErrorResponse(response: Response): Promise<AdminApiClientError> {
  try {
    const raw: unknown = await response.json();
    const parsed = ApiErrorSchema.safeParse(raw);
    if (parsed.success) {
      return new AdminApiClientError(
        response.status,
        parsed.data.error_code,
        parsed.data.message,
        parsed.data.trace_id,
      );
    }
  } catch {
    // Fall back to HTTP status text when error body is not JSON.
  }
  return new AdminApiClientError(
    response.status,
    "HTTP_REQUEST_FAILED",
    `Admin API returned HTTP ${response.status}`,
    "trc_client_unknown",
  );
}

function adminRoutePath(id: AdminRouteId, params?: Readonly<Record<string, string>>): string {
  let resolved: string = ADMIN_ROUTE_BY_ID[id].path;
  if (!params) {
    return resolved;
  }
  for (const [key, value] of Object.entries(params)) {
    resolved = resolved.replace(`:${key}`, encodeURIComponent(value));
  }
  return resolved;
}

function buildFeedbackQueryString(filter?: AdminFeedbackListFilter): string {
  if (!filter) {
    return "";
  }
  const params = new URLSearchParams();
  if (filter.status !== undefined) {
    params.set("status", FeedbackStatusSchema.parse(filter.status));
  }
  if (filter.supportCode !== undefined && filter.supportCode.trim().length > 0) {
    params.set("support_code", filter.supportCode.trim());
  }
  if (filter.taskId !== undefined && filter.taskId.trim().length > 0) {
    params.set("task_id", filter.taskId.trim());
  }
  if (filter.sinceEpochMs !== undefined) {
    params.set(
      "since_epoch_ms",
      String(requireSafeNonNegativeInt(filter.sinceEpochMs, "sinceEpochMs")),
    );
  }
  if (filter.untilEpochMs !== undefined) {
    params.set(
      "until_epoch_ms",
      String(requireSafeNonNegativeInt(filter.untilEpochMs, "untilEpochMs")),
    );
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

export function createAdminApiClient(options: AdminApiClientOptions) {
  const baseUrl = (options.adminApiBaseUrl ?? "").replace(/\/+$/, "");
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  async function requestJson<TResponse>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    responseSchema: ParseableSchema<TResponse>,
    body?: unknown,
  ): Promise<TResponse> {
    const init: RequestInit = {
      method,
      headers: buildRequestHeaders(options.regionCode, options.sessionToken, body !== undefined),
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const response = await fetchFn(`${baseUrl}${path}`, init);
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    const payload: unknown = await response.json();
    return responseSchema.parse(payload);
  }

  return {
    getSessionMe(): Promise<AdminSessionProfile> {
      return requestJson("GET", adminRoutePath("admin_session_me"), AdminSessionProfileSchema);
    },
    reauthPasskey(input: AdminPasskeyReauthRequest): Promise<AdminPasskeyReauthResponse> {
      const body = AdminPasskeyReauthRequestSchema.parse(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_auth_reauth"),
        AdminPasskeyReauthResponseSchema,
        body,
      );
    },
    switchRole(input: AdminRoleSwitchRequest): Promise<AdminRoleSwitchResponse> {
      const body = AdminRoleSwitchRequestSchema.parse(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_session_switch_role"),
        AdminRoleSwitchResponseSchema,
        body,
      );
    },
    getComputeCostReport(windowHours: number): Promise<AdminComputeCostReport> {
      if (!Number.isSafeInteger(windowHours) || windowHours < 1 || windowHours > 720) {
        throw new RangeError(
          `INVALID_WINDOW_HOURS: windowHours must be a safe integer in [1, 720] (got ${String(windowHours)})`,
        );
      }
      const routePath = adminRoutePath("admin_metrics_compute_cost");
      return requestJson(
        "GET",
        `${routePath}?window_hours=${encodeURIComponent(String(windowHours))}`,
        AdminComputeCostReportSchema,
      );
    },
    lookupAccount(input: SupportCodeLookupRequest): Promise<SupportAccountSummary> {
      const body = SupportCodeLookupRequestSchema.parse(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_support_lookup"),
        SupportAccountSummarySchema,
        body,
      );
    },
    submitBatchCompensation(input: BatchCompensationRequest): Promise<BatchCompensationResponse> {
      const body = BatchCompensationRequestSchema.parse(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_quota_compensate"),
        BatchCompensationResponseSchema,
        body,
      );
    },
    getRecommendedFeed(): Promise<RecommendedFeedListResponse> {
      return requestJson(
        "GET",
        adminRoutePath("admin_recommended_feed_list"),
        RecommendedFeedListParser,
      );
    },
    curateRecommendedFeed(input: RecommendedFeedCurateRequest): Promise<RecommendedFeedItem> {
      const body = RecommendedFeedCurateRequestSchema.parse(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_recommended_feed_curate"),
        RecommendedFeedItemSchema,
        body,
      );
    },
    getConfigReleases(): Promise<ConfigReleasesListResponse> {
      return requestJson(
        "GET",
        adminRoutePath("admin_config_releases_list"),
        ConfigReleasesListParser,
      );
    },
    publishConfigCanary(input: ConfigCanaryPublishRequest): Promise<ConfigReleaseState> {
      const body = ConfigCanaryPublishRequestSchema.parse(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_config_releases_publish"),
        ConfigReleaseStateSchema,
        body,
      );
    },
    rollbackConfig(input: ConfigRollbackRequest): Promise<ConfigReleaseState> {
      const body = ConfigRollbackRequestSchema.parse(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_config_releases_rollback"),
        ConfigReleaseStateSchema,
        body,
      );
    },
    getRuntimeFlags(): Promise<RuntimeFlagsListResponse> {
      return requestJson("GET", adminRoutePath("admin_flags_list"), RuntimeFlagsListParser);
    },
    setRuntimeFlag(input: SetRuntimeFlagRequest): Promise<RuntimeFlagState> {
      const body = SetRuntimeFlagRequestSchema.parse(input);
      return requestJson("POST", adminRoutePath("admin_flags_set"), RuntimeFlagStateSchema, body);
    },
    getIncidents(): Promise<AdminIncidentsListResponse> {
      return requestJson("GET", adminRoutePath("admin_incidents_list"), IncidentsListParser);
    },
    createIncident(input: CreateAdminIncidentRequest): Promise<AdminIncidentMutationResponse> {
      const body = validateCreateIncidentBody(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_incidents_create"),
        IncidentMutationParser,
        body,
      );
    },
    transitionIncidentStatus(
      incidentId: string,
      input: TransitionIncidentStatusRequest,
    ): Promise<AdminIncidentMutationResponse> {
      const normalizedId = requireString(incidentId, "incidentId", 4);
      const body = validateTransitionIncidentBody(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_incident_status_transition", { incidentId: normalizedId }),
        IncidentMutationParser,
        body,
      );
    },
    getCacheDenylist(): Promise<CacheDenylistListResponse> {
      return requestJson(
        "GET",
        adminRoutePath("admin_cache_denylist_list"),
        CacheDenylistListParser,
      );
    },
    addCacheDenylist(input: PublicCacheDenylistAddRequest): Promise<PublicCacheDenylistEntry> {
      const body = PublicCacheDenylistAddRequestSchema.parse(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_cache_denylist_add"),
        PublicCacheDenylistEntrySchema,
        body,
      );
    },
    getComplianceComplaints(): Promise<ComplianceComplaintsListResponse> {
      return requestJson(
        "GET",
        adminRoutePath("admin_compliance_complaints"),
        ComplianceComplaintsListParser,
      );
    },
    resolveComplianceComplaint(
      complaintId: string,
      input: ResolveComplianceComplaintRequest,
    ): Promise<ResolveComplianceComplaintResponse> {
      const normalizedId = requireString(complaintId, "complaintId", 4);
      const body = validateResolveComplaintBody(input);
      return requestJson(
        "POST",
        adminRoutePath("admin_compliance_complaint_resolve", { complaintId: normalizedId }),
        ResolveComplianceComplaintParser,
        body,
      );
    },
    listFeedback(filter?: AdminFeedbackListFilter): Promise<AdminFeedbackListResponse> {
      const query = buildFeedbackQueryString(filter);
      return requestJson(
        "GET",
        `${adminRoutePath("admin_feedback_list")}${query}`,
        AdminFeedbackListResponseSchema,
      );
    },
    updateFeedback(
      feedbackId: string,
      input: AdminFeedbackUpdateRequest,
    ): Promise<AdminFeedbackItem> {
      const normalizedId = requireString(feedbackId, "feedbackId", 4);
      const body = AdminFeedbackUpdateRequestSchema.parse(input);
      return requestJson(
        "PATCH",
        adminRoutePath("admin_feedback_update", { feedbackId: normalizedId }),
        AdminFeedbackItemSchema,
        body,
      );
    },
  };
}

export type AdminApiClient = ReturnType<typeof createAdminApiClient>;
