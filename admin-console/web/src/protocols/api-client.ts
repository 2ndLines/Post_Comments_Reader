import { ADMIN_ERROR_CODE_LABELS } from "./copy-dict";
import { DEFAULT_ADMIN_JWT_TEST_SECRET, signHs256Jwt } from "./hs256-jwt";
import { LocalIsomorphicAdminStore, StoreServiceError } from "./local-demo-store";
import {
  ADMIN_API_ROUTES,
  type AbExperimentItem,
  type AccountLookupRequest,
  type ActionAckResponse,
  type AdminAuditLogEntry,
  type AdminBearerTokenPayload,
  type AdminErrorCode,
  type AdminErrorPayload,
  type AdminLoginRequest,
  type AdminLoginResponse,
  type AdminRole,
  type AdminSessionProfile,
  type AiGuardMetricsResponse,
  type ApprovalStatus,
  type ChangeRequestItem,
  type ComputeCostReportResponse,
  type EmergencyCircuitBreakRequest,
  type ErasureJobStatus,
  type ErasureTrackingJobItem,
  type IngestionHealthResponse,
  type OperationsOverviewResponse,
  type ProductBehaviorInsightsResponse,
  type ProviderAndCacheStatusResponse,
  type ProviderRateCard,
  type PublicCachePurgeRequest,
  type RecommendedFeedImportRequest,
  type RecommendedFeedListResponse,
  type RecommendedFeedRecordDetail,
  type RecommendedFeedStatus,
  type RecommendedFeedTakedownResponse,
  type RecommendedFeedUpdateRequest,
  type RegionCode,
  type RuntimeParamsResponse,
  type SanitizedAccountSupportView,
  type SanitizedExceptionLogExport,
  type SanitizedExceptionRecord,
  type SanitizedLogExportRequest,
  type SanitizedLogSearchQuery,
  type SloSummaryResponse,
  type StaticSamplePostItem,
  type SubmitChangeRequestPayload,
  type UpsertRateCardRequest,
} from "./types";

export type ClientConnectionMode = "LIVE_BACKEND" | "LOCAL_DEMO_FALLBACK";

export class AdminApiError extends Error {
  readonly statusCode: number;
  readonly errorCode: AdminErrorCode;
  readonly traceId: string;

  constructor(statusCode: number, payload: AdminErrorPayload) {
    super(payload.message);
    this.name = "AdminApiError";
    this.statusCode = statusCode;
    this.errorCode = payload.error_code;
    this.traceId = payload.trace_id;
  }
}

export function encodeUtf8Base64Url(plainText: string): string {
  const bytes = new TextEncoder().encode(plainText);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeUtf8Base64Url(encoded: string): string {
  const standard = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (standard.length % 4)) % 4;
  const padded = standard + "=".repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let idx = 0; idx < binary.length; idx += 1) {
    bytes[idx] = binary.charCodeAt(idx);
  }
  return new TextDecoder().decode(bytes);
}

export function encodeAdminBearerToken(
  claims: AdminBearerTokenPayload,
  secret: string = DEFAULT_ADMIN_JWT_TEST_SECRET,
): string {
  const iatSec = Math.floor(claims.last_active_epoch_ms / 1000);
  const canonicalPayload = {
    admin_id: claims.admin_id,
    display_name: claims.display_name,
    bound_region: claims.bound_region,
    roles: [...claims.roles],
    mfa_verified: claims.mfa_verified,
    last_active_epoch_ms: claims.last_active_epoch_ms,
    iat: iatSec,
    exp: iatSec + 8 * 3600,
  };
  return signHs256Jwt(canonicalPayload, secret);
}

function isValidAdminTokenClaims(val: unknown): val is AdminBearerTokenPayload {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  const rec = val as Record<string, unknown>;
  return (
    typeof rec.admin_id === "string" &&
    typeof rec.display_name === "string" &&
    (rec.bound_region === "CN-Region" || rec.bound_region === "Global-Region") &&
    Array.isArray(rec.roles) &&
    typeof rec.mfa_verified === "boolean" &&
    typeof rec.last_active_epoch_ms === "number"
  );
}

export function decodeAdminBearerToken(token: string): AdminBearerTokenPayload {
  const segments = token.split(".");
  if (segments.length !== 3 || !segments[1]) {
    throw new Error("Invalid AdminBearerTokenPayload JWT structure");
  }
  const rawJson = decodeUtf8Base64Url(segments[1]);
  const parsed: unknown = JSON.parse(rawJson);
  if (!isValidAdminTokenClaims(parsed)) {
    throw new Error("Invalid AdminBearerTokenPayload structure");
  }
  return {
    admin_id: parsed.admin_id,
    display_name: parsed.display_name,
    bound_region: parsed.bound_region,
    roles: [...parsed.roles],
    mfa_verified: parsed.mfa_verified,
    last_active_epoch_ms: parsed.last_active_epoch_ms,
  };
}

export function createDemoAdminPersonas(region: RegionCode): readonly AdminBearerTokenPayload[] {
  const now = Date.now();
  return [
    {
      admin_id: "adm_devops_lin",
      display_name: "林值班",
      bound_region: region,
      roles: ["DEVOPS"] satisfies readonly AdminRole[],
      mfa_verified: true,
      last_active_epoch_ms: now,
    },
    {
      admin_id: "adm_pm_zhou",
      display_name: "周产品",
      bound_region: region,
      roles: ["PM"] satisfies readonly AdminRole[],
      mfa_verified: true,
      last_active_epoch_ms: now,
    },
    {
      admin_id: "adm_ops_chen",
      display_name: "陈运营",
      bound_region: region,
      roles: ["OPERATIONS"] satisfies readonly AdminRole[],
      mfa_verified: true,
      last_active_epoch_ms: now,
    },
    {
      admin_id: "adm_sup_wang",
      display_name: "王客服",
      bound_region: region,
      roles: ["SUPPORT"] satisfies readonly AdminRole[],
      mfa_verified: true,
      last_active_epoch_ms: now,
    },
    {
      admin_id: "adm_sec_zhao",
      display_name: "赵安全官",
      bound_region: region,
      roles: ["APPROVER"] satisfies readonly AdminRole[],
      mfa_verified: true,
      last_active_epoch_ms: now,
    },
    {
      admin_id: "adm_sec_sun",
      display_name: "孙治理官",
      bound_region: region,
      roles: ["APPROVER"] satisfies readonly AdminRole[],
      mfa_verified: true,
      last_active_epoch_ms: now,
    },
  ];
}

function generateIdempotencyKey(): string {
  const rand = Math.random().toString(36).slice(2, 12);
  return `idem-${Date.now()}-${rand}`;
}

function isAdminErrorPayload(data: unknown): data is AdminErrorPayload {
  if (typeof data !== "object" || data === null) {
    return false;
  }
  const rec = data as Record<string, unknown>;
  return (
    typeof rec.error_code === "string" &&
    rec.error_code in ADMIN_ERROR_CODE_LABELS &&
    typeof rec.message === "string" &&
    typeof rec.trace_id === "string"
  );
}

function mapStatusToFallbackErrorCode(status: number): AdminErrorCode {
  if (status === 401) return "ADMIN_UNAUTHENTICATED";
  if (status === 403) return "ADMIN_RBAC_FORBIDDEN";
  if (status === 404) return "RESOURCE_NOT_FOUND";
  return "SCHEMA_INVARIANT_VIOLATION";
}

function mapStoreError(err: unknown): never {
  if (err instanceof StoreServiceError) {
    throw new AdminApiError(err.statusCode, {
      error_code: err.errorCode,
      message: err.message,
      trace_id: err.traceId,
    });
  }
  throw err;
}

export interface AdminApiClientOptions {
  readonly deploymentRegion: RegionCode;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly initialPersona?: AdminBearerTokenPayload;
  readonly disableLocalFallback?: boolean;
}

export interface AdminSessionLifecycleHandlers {
  readonly onServerActivity?: (() => void) | undefined;
  readonly onUnauthorized?: ((err: AdminApiError) => void) | undefined;
}

export class AdminApiClient {
  private readonly deploymentRegion: RegionCode;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly disableLocalFallback: boolean;
  private readonly localStore: LocalIsomorphicAdminStore;
  private activePersona: AdminBearerTokenPayload;
  private signedBearerToken: string | null = null;
  private csrfToken: string | null = null;
  private connectionMode: ClientConnectionMode = "LIVE_BACKEND";
  private lifecycleHandlers: AdminSessionLifecycleHandlers = {};

  constructor(options: AdminApiClientOptions) {
    this.deploymentRegion = options.deploymentRegion;
    this.baseUrl = options.baseUrl ?? "";
    this.fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.disableLocalFallback = options.disableLocalFallback === true;
    this.localStore = new LocalIsomorphicAdminStore();
    const defaultPersonas = createDemoAdminPersonas(options.deploymentRegion);
    this.activePersona = options.initialPersona ??
      defaultPersonas[0] ?? {
        admin_id: "adm_devops_lin",
        display_name: "林值班",
        bound_region: options.deploymentRegion,
        roles: ["DEVOPS"],
        mfa_verified: true,
        last_active_epoch_ms: Date.now(),
      };
  }

  getDeploymentRegion(): RegionCode {
    return this.deploymentRegion;
  }

  getConnectionMode(): ClientConnectionMode {
    return this.connectionMode;
  }

  getActivePersona(): AdminBearerTokenPayload {
    return this.activePersona;
  }

  hasSignedSession(): boolean {
    return this.signedBearerToken !== null;
  }

  setSignedSession(accessToken: string, csrfToken: string, profile: AdminSessionProfile): void {
    this.signedBearerToken = accessToken;
    this.csrfToken = csrfToken;
    this.activePersona = {
      admin_id: profile.admin_id,
      display_name: profile.display_name,
      bound_region: profile.bound_region,
      roles: [...profile.roles],
      mfa_verified: profile.mfa_verified,
      last_active_epoch_ms: Date.now(),
    };
  }

  clearSignedSession(): void {
    this.signedBearerToken = null;
    this.csrfToken = null;
  }

  setSessionLifecycleHandlers(handlers: AdminSessionLifecycleHandlers): void {
    this.lifecycleHandlers = handlers;
  }

  setActivePersona(persona: AdminBearerTokenPayload): void {
    this.signedBearerToken = null;
    this.csrfToken = null;
    this.activePersona = {
      ...persona,
      roles: [...persona.roles],
    };
  }

  touchActivity(epochMs: number = Date.now()): void {
    this.activePersona = {
      ...this.activePersona,
      last_active_epoch_ms: epochMs,
    };
  }

  async loginWithCredentials(payload: AdminLoginRequest): Promise<AdminLoginResponse> {
    const resp = await this.fetchFn(`${this.baseUrl}${ADMIN_API_ROUTES.authLogin}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Admin-Region": this.deploymentRegion,
      },
      body: JSON.stringify(payload),
    });
    const loginData = await this.parseLiveResponse<AdminLoginResponse>(resp);
    this.setSignedSession(loginData.access_token, loginData.csrf_token, loginData.profile);
    return loginData;
  }

  async logoutSession(): Promise<ActionAckResponse> {
    try {
      return await this.requestLiveEndpoint<ActionAckResponse>(ADMIN_API_ROUTES.authLogout, {
        method: "POST",
      });
    } finally {
      this.clearSignedSession();
    }
  }

  private buildHeaders(
    withIdempotency: boolean,
    hasJsonBody: boolean,
    method: "GET" | "POST" = "GET",
  ): Record<string, string> {
    const bearerToken = this.signedBearerToken ?? encodeAdminBearerToken(this.activePersona);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${bearerToken}`,
      "X-Admin-Region": this.deploymentRegion,
      Accept: "application/json",
    };
    if (method !== "GET" && this.csrfToken !== null) {
      headers["X-Admin-CSRF"] = this.csrfToken;
    }
    if (withIdempotency) {
      headers["X-Idempotency-Key"] = generateIdempotencyKey();
    }
    if (hasJsonBody) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }

  private async requestWithFallback<T>(
    pathAndQuery: string,
    init: {
      readonly method: "GET" | "POST";
      readonly withIdempotency?: boolean;
      readonly bodyObj?: unknown;
    },
    fallbackFn: (
      deploymentRegion: RegionCode,
      headerRegion: RegionCode,
      claims: AdminBearerTokenPayload,
    ) => T,
  ): Promise<T> {
    const hasBody = init.bodyObj !== undefined;
    const headers = this.buildHeaders(Boolean(init.withIdempotency), hasBody, init.method);
    const fetchInit: RequestInit = {
      method: init.method,
      headers,
      ...(hasBody ? { body: JSON.stringify(init.bodyObj) } : {}),
    };

    let resp: Response;
    try {
      resp = await this.fetchFn(`${this.baseUrl}${pathAndQuery}`, fetchInit);
    } catch (networkErr) {
      if (this.disableLocalFallback) {
        throw networkErr;
      }
      return this.executeLocalFallback(fallbackFn);
    }

    return this.parseLiveResponse<T>(resp);
  }

  private async parseLiveResponse<T>(resp: Response): Promise<T> {
    this.connectionMode = "LIVE_BACKEND";
    const rawText = await resp.text();

    if (!resp.ok) {
      this.throwHttpErrorFromBody(resp.status, rawText);
    }

    if (this.signedBearerToken !== null) {
      this.lifecycleHandlers.onServerActivity?.();
    }

    try {
      return JSON.parse(rawText) as T;
    } catch {
      throw new AdminApiError(502, {
        error_code: "SCHEMA_INVARIANT_VIOLATION",
        message: "Admin API returned malformed non-JSON payload",
        trace_id: "trc_invalid_json",
      });
    }
  }

  private throwHttpErrorFromBody(status: number, rawText: string): never {
    let apiErr: AdminApiError | null = null;
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (isAdminErrorPayload(parsed)) {
        apiErr = new AdminApiError(status, parsed);
      }
    } catch {
      // Fallback below
    }
    if (apiErr === null) {
      const fallbackCode = mapStatusToFallbackErrorCode(status);
      const cleanMsg = rawText.trim().slice(0, 240) || ADMIN_ERROR_CODE_LABELS[fallbackCode];
      apiErr = new AdminApiError(status, {
        error_code: fallbackCode,
        message: cleanMsg,
        trace_id: `trc_http_${status}`,
      });
    }
    if (status === 401 && this.signedBearerToken !== null) {
      this.lifecycleHandlers.onUnauthorized?.(apiErr);
    }
    throw apiErr;
  }

  private executeLocalFallback<T>(
    fallbackFn: (
      deploymentRegion: RegionCode,
      headerRegion: RegionCode,
      claims: AdminBearerTokenPayload,
    ) => T,
  ): T {
    this.connectionMode = "LOCAL_DEMO_FALLBACK";
    try {
      return fallbackFn(this.deploymentRegion, this.deploymentRegion, this.activePersona);
    } catch (err) {
      mapStoreError(err);
    }
  }

  getSessionMe(): Promise<AdminSessionProfile> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.sessionMe,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getSessionMe(dep, hdr, claims),
    );
  }

  getSloSummary(windowMin = 60): Promise<SloSummaryResponse> {
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.sloSummary}?window_min=${windowMin}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getSloSummary(dep, hdr, claims, windowMin),
    );
  }

  getAiGuardMetrics(windowMin = 60): Promise<AiGuardMetricsResponse> {
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.aiGuardMetrics}?window_min=${windowMin}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getAiGuardMetrics(dep, hdr, claims, windowMin),
    );
  }

  getIngestionHealth(windowMin = 60): Promise<IngestionHealthResponse> {
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.ingestionHealth}?window_min=${windowMin}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getIngestionHealth(dep, hdr, claims, windowMin),
    );
  }

  getProviderAndCacheStatus(): Promise<ProviderAndCacheStatusResponse> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.providersStatus,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getProviderAndCacheStatus(dep, hdr, claims),
    );
  }

  triggerEmergencyCircuitBreak(payload: EmergencyCircuitBreakRequest): Promise<ActionAckResponse> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.emergencyCircuitBreak,
      { method: "POST", withIdempotency: true, bodyObj: payload },
      (dep, hdr, claims) => this.localStore.triggerEmergencyCircuitBreak(dep, hdr, claims, payload),
    );
  }

  purgePublicCache(payload: PublicCachePurgeRequest): Promise<ActionAckResponse> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.publicCachePurge,
      { method: "POST", withIdempotency: true, bodyObj: payload },
      (dep, hdr, claims) => this.localStore.purgePublicCache(dep, hdr, claims, payload),
    );
  }

  searchSanitizedLogs(
    query: SanitizedLogSearchQuery,
  ): Promise<{ readonly records: readonly SanitizedExceptionRecord[] }> {
    const search = new URLSearchParams({
      start_epoch_ms: String(query.start_epoch_ms),
      end_epoch_ms: String(query.end_epoch_ms),
    });
    if (query.service_name) search.set("service_name", query.service_name);
    if (query.error_code) search.set("error_code", query.error_code);
    if (query.ephemeral_task_id) search.set("ephemeral_task_id", query.ephemeral_task_id);

    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.logsSearch}?${search.toString()}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.searchSanitizedLogs(dep, hdr, claims, query),
    );
  }

  exportSanitizedLogs(payload: SanitizedLogExportRequest): Promise<SanitizedExceptionLogExport> {
    const strictBody: Record<string, string | number> = {
      start_epoch_ms: payload.start_epoch_ms,
      end_epoch_ms: payload.end_epoch_ms,
    };
    if (payload.service_name) strictBody.service_name = payload.service_name;
    if (payload.error_code) strictBody.error_code = payload.error_code;

    return this.requestWithFallback(
      ADMIN_API_ROUTES.logsExport,
      { method: "POST", withIdempotency: true, bodyObj: strictBody },
      (dep, hdr, claims) => this.localStore.exportSanitizedLogs(dep, hdr, claims, payload),
    );
  }

  getOperationsOverview(startDate: string, endDate: string): Promise<OperationsOverviewResponse> {
    const search = new URLSearchParams({ start_date: startDate, end_date: endDate });
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.operationsOverview}?${search.toString()}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getOperationsOverview(dep, hdr, claims),
    );
  }

  getComputeCosts(startDate: string, endDate: string): Promise<ComputeCostReportResponse> {
    const search = new URLSearchParams({ start_date: startDate, end_date: endDate });
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.computeCosts}?${search.toString()}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getComputeCosts(dep, hdr, claims),
    );
  }

  getRateCards(): Promise<{ readonly rate_cards: readonly ProviderRateCard[] }> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.rateCards,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getRateCards(dep, hdr, claims),
    );
  }

  upsertRateCard(payload: UpsertRateCardRequest): Promise<ProviderRateCard> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.rateCards,
      { method: "POST", withIdempotency: true, bodyObj: payload },
      (dep, hdr, claims) => this.localStore.upsertRateCard(dep, hdr, claims, payload),
    );
  }

  getSamplePosts(): Promise<{ readonly samples: readonly StaticSamplePostItem[] }> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.samplePosts,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getSamplePosts(dep, hdr, claims),
    );
  }

  getBehaviorInsights(
    startDate: string,
    endDate: string,
  ): Promise<ProductBehaviorInsightsResponse> {
    const search = new URLSearchParams({ start_date: startDate, end_date: endDate });
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.behaviorInsights}?${search.toString()}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getBehaviorInsights(dep, hdr, claims),
    );
  }

  getRuntimeParams(): Promise<RuntimeParamsResponse> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.runtimeParams,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getRuntimeParams(dep, hdr, claims),
    );
  }

  getAbExperiments(): Promise<{ readonly experiments: readonly AbExperimentItem[] }> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.abExperiments,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.getAbExperiments(dep, hdr, claims),
    );
  }

  listChangeRequests(
    approvalStatus?: ApprovalStatus,
  ): Promise<{ readonly requests: readonly ChangeRequestItem[] }> {
    const suffix = approvalStatus ? `?approval_status=${encodeURIComponent(approvalStatus)}` : "";
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.changeRequests}${suffix}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.listChangeRequests(dep, hdr, claims, approvalStatus),
    );
  }

  submitChangeRequest(payload: SubmitChangeRequestPayload): Promise<ChangeRequestItem> {
    const strictBody: Record<string, unknown> = {
      request_kind: payload.request_kind,
      after_payload: payload.after_payload,
    };
    if (payload.ticket_ref_id && payload.ticket_ref_id.trim().length > 0) {
      strictBody.ticket_ref_id = payload.ticket_ref_id.trim();
    }
    return this.requestWithFallback(
      ADMIN_API_ROUTES.changeRequests,
      { method: "POST", withIdempotency: true, bodyObj: strictBody },
      (dep, hdr, claims) => this.localStore.submitChangeRequest(dep, hdr, claims, payload),
    );
  }

  approveChangeRequest(requestId: string, reviewComment: string): Promise<ChangeRequestItem> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.approveChangeRequest(requestId),
      { method: "POST", withIdempotency: true, bodyObj: { review_comment: reviewComment } },
      (dep, hdr, claims) =>
        this.localStore.approveChangeRequest(dep, hdr, claims, requestId, reviewComment),
    );
  }

  rejectChangeRequest(requestId: string, reviewComment: string): Promise<ChangeRequestItem> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.rejectChangeRequest(requestId),
      { method: "POST", withIdempotency: true, bodyObj: { review_comment: reviewComment } },
      (dep, hdr, claims) =>
        this.localStore.rejectChangeRequest(dep, hdr, claims, requestId, reviewComment),
    );
  }

  lookupAccount(payload: AccountLookupRequest): Promise<SanitizedAccountSupportView> {
    const strictBody: Record<string, string> = {
      ticket_ref_id: payload.ticket_ref_id.trim(),
    };
    if (payload.exact_masked_account_id && payload.exact_masked_account_id.trim().length > 0) {
      strictBody.exact_masked_account_id = payload.exact_masked_account_id.trim();
    }
    if (payload.store_transaction_id && payload.store_transaction_id.trim().length > 0) {
      strictBody.store_transaction_id = payload.store_transaction_id.trim();
    }
    return this.requestWithFallback(
      ADMIN_API_ROUTES.supportAccountLookup,
      { method: "POST", bodyObj: strictBody },
      (dep, hdr, claims) => this.localStore.lookupAccount(dep, hdr, claims, payload),
    );
  }

  listErasureJobs(
    jobStatus?: ErasureJobStatus,
  ): Promise<{ readonly jobs: readonly ErasureTrackingJobItem[] }> {
    const suffix = jobStatus ? `?job_status=${encodeURIComponent(jobStatus)}` : "";
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.erasureJobs}${suffix}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.listErasureJobs(dep, hdr, claims, jobStatus),
    );
  }

  retryErasureJob(jobId: string): Promise<ErasureTrackingJobItem> {
    return this.requestWithFallback(
      ADMIN_API_ROUTES.retryErasureJob(jobId),
      { method: "POST", withIdempotency: true },
      (dep, hdr, claims) => this.localStore.retryErasureJob(dep, hdr, claims, jobId),
    );
  }

  listAuditLogs(limit = 50): Promise<{ readonly entries: readonly AdminAuditLogEntry[] }> {
    return this.requestWithFallback(
      `${ADMIN_API_ROUTES.auditLogs}?limit=${limit}`,
      { method: "GET" },
      (dep, hdr, claims) => this.localStore.listAuditLogs(dep, hdr, claims, limit),
    );
  }

  private async requestLiveEndpoint<T>(
    pathAndQuery: string,
    init: {
      readonly method: "GET" | "POST";
      readonly withIdempotency?: boolean;
      readonly bodyObj?: unknown;
    },
  ): Promise<T> {
    const hasBody = init.bodyObj !== undefined;
    const headers = this.buildHeaders(Boolean(init.withIdempotency), hasBody, init.method);
    const resp = await this.fetchFn(`${this.baseUrl}${pathAndQuery}`, {
      method: init.method,
      headers,
      ...(hasBody ? { body: JSON.stringify(init.bodyObj) } : {}),
    });
    return this.parseLiveResponse<T>(resp);
  }

  listRecommendedFeedPosts(params?: {
    readonly region?: RegionCode;
    readonly status?: RecommendedFeedStatus;
  }): Promise<RecommendedFeedListResponse> {
    const search = new URLSearchParams();
    if (params?.region) search.set("region", params.region);
    if (params?.status) search.set("status", params.status);
    const qs = search.toString();
    return this.requestLiveEndpoint<RecommendedFeedListResponse>(
      `${ADMIN_API_ROUTES.recommendedFeed}${qs ? `?${qs}` : ""}`,
      { method: "GET" },
    );
  }

  getRecommendedFeedPost(postId: string): Promise<{ readonly item: RecommendedFeedRecordDetail }> {
    return this.requestLiveEndpoint<{ readonly item: RecommendedFeedRecordDetail }>(
      ADMIN_API_ROUTES.recommendedFeedPost(postId),
      { method: "GET" },
    );
  }

  importRecommendedFeedPost(
    payload: RecommendedFeedImportRequest,
  ): Promise<{ readonly item: RecommendedFeedRecordDetail }> {
    return this.requestLiveEndpoint<{ readonly item: RecommendedFeedRecordDetail }>(
      ADMIN_API_ROUTES.recommendedFeedImport,
      { method: "POST", withIdempotency: true, bodyObj: payload },
    );
  }

  updateRecommendedFeedPost(
    postId: string,
    payload: RecommendedFeedUpdateRequest,
  ): Promise<{ readonly item: RecommendedFeedRecordDetail }> {
    return this.requestLiveEndpoint<{ readonly item: RecommendedFeedRecordDetail }>(
      ADMIN_API_ROUTES.recommendedFeedUpdate(postId),
      { method: "POST", withIdempotency: true, bodyObj: payload },
    );
  }

  warmupRecommendedFeedPost(
    postId: string,
    options?: string | { readonly targetLang?: string; readonly maxChars?: number },
  ): Promise<{ readonly item: RecommendedFeedRecordDetail }> {
    const targetLang = typeof options === "string" ? options : options?.targetLang;
    const maxChars = typeof options === "string" ? undefined : options?.maxChars;
    return this.requestLiveEndpoint<{ readonly item: RecommendedFeedRecordDetail }>(
      ADMIN_API_ROUTES.recommendedFeedWarmup(postId),
      {
        method: "POST",
        withIdempotency: true,
        bodyObj: {
          ...(targetLang ? { target_lang: targetLang } : {}),
          ...(maxChars !== undefined ? { max_chars: maxChars } : {}),
        },
      },
    );
  }

  summarizeRecommendedFeedPost(
    postId: string,
    summaryLang?: string,
  ): Promise<{ readonly item: RecommendedFeedRecordDetail }> {
    return this.requestLiveEndpoint<{ readonly item: RecommendedFeedRecordDetail }>(
      ADMIN_API_ROUTES.recommendedFeedSummarize(postId),
      {
        method: "POST",
        withIdempotency: true,
        bodyObj: summaryLang ? { summary_lang: summaryLang } : {},
      },
    );
  }

  deleteRecommendedFeedPost(postId: string): Promise<{
    readonly deleted: true;
    readonly post_id: string;
    readonly removed_cache_entries: number;
  }> {
    return this.requestLiveEndpoint<{
      readonly deleted: true;
      readonly post_id: string;
      readonly removed_cache_entries: number;
    }>(ADMIN_API_ROUTES.recommendedFeedDelete(postId), {
      method: "POST",
      withIdempotency: true,
      bodyObj: {},
    });
  }

  takedownRecommendedFeedPost(
    postId: string,
    reason: string,
  ): Promise<RecommendedFeedTakedownResponse> {
    return this.requestLiveEndpoint<RecommendedFeedTakedownResponse>(
      ADMIN_API_ROUTES.recommendedFeedTakedown(postId),
      {
        method: "POST",
        withIdempotency: true,
        bodyObj: { reason },
      },
    );
  }

  async fetchRecommendedFeedAudioBlobUrl(cacheKey: string): Promise<string> {
    const headers = this.buildHeaders(false, false);
    headers.Accept = "audio/*";
    const resp = await this.fetchFn(
      `${this.baseUrl}${ADMIN_API_ROUTES.recommendedFeedAudio(cacheKey)}`,
      {
        method: "GET",
        headers,
      },
    );
    if (!resp.ok) {
      const rawText = await resp.text();
      this.throwHttpErrorFromBody(resp.status, rawText);
    }
    const blob = await resp.blob();
    return URL.createObjectURL(blob);
  }
}
