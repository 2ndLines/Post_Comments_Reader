import {
  type AdminComputeCostReport,
  AdminComputeCostReportSchema,
  type AdminPasskeyReauthRequest,
  AdminPasskeyReauthRequestSchema,
  type AdminPasskeyReauthResponse,
  AdminPasskeyReauthResponseSchema,
  type AdminRoleSwitchRequest,
  AdminRoleSwitchRequestSchema,
  type AdminRoleSwitchResponse,
  AdminRoleSwitchResponseSchema,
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
  type PublicCacheDenylistAddRequest,
  PublicCacheDenylistAddRequestSchema,
  type PublicCacheDenylistEntry,
  PublicCacheDenylistEntrySchema,
  type RecommendedFeedCurateRequest,
  RecommendedFeedCurateRequestSchema,
  type RecommendedFeedItem,
  RecommendedFeedItemSchema,
  type RegionCode,
  type RuntimeFlagState,
  RuntimeFlagStateSchema,
  type SetRuntimeFlagRequest,
  SetRuntimeFlagRequestSchema,
  type SupportAccountSummary,
  SupportAccountSummarySchema,
  type SupportCodeLookupRequest,
  SupportCodeLookupRequestSchema,
} from "@pcr/contracts";

interface ParseableSchema<T> {
  readonly parse: (input: unknown) => T;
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

export function createAdminApiClient(options: AdminApiClientOptions) {
  const baseUrl = (options.adminApiBaseUrl ?? "").replace(/\/+$/, "");
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  async function requestJson<TResponse>(
    method: "GET" | "POST",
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
      return requestJson("GET", "/v3/admin/session/me", AdminSessionProfileSchema);
    },
    reauthPasskey(input: AdminPasskeyReauthRequest): Promise<AdminPasskeyReauthResponse> {
      const body = AdminPasskeyReauthRequestSchema.parse(input);
      return requestJson("POST", "/v3/admin/auth/reauth", AdminPasskeyReauthResponseSchema, body);
    },
    switchRole(input: AdminRoleSwitchRequest): Promise<AdminRoleSwitchResponse> {
      const body = AdminRoleSwitchRequestSchema.parse(input);
      return requestJson(
        "POST",
        "/v3/admin/session/switch-role",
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
      return requestJson(
        "GET",
        `/v3/admin/metrics/compute-cost?window_hours=${encodeURIComponent(String(windowHours))}`,
        AdminComputeCostReportSchema,
      );
    },
    lookupAccount(input: SupportCodeLookupRequest): Promise<SupportAccountSummary> {
      const body = SupportCodeLookupRequestSchema.parse(input);
      return requestJson(
        "POST",
        "/v3/admin/accounts/support-lookup",
        SupportAccountSummarySchema,
        body,
      );
    },
    submitBatchCompensation(input: BatchCompensationRequest): Promise<BatchCompensationResponse> {
      const body = BatchCompensationRequestSchema.parse(input);
      return requestJson(
        "POST",
        "/v3/admin/quota/compensate",
        BatchCompensationResponseSchema,
        body,
      );
    },
    curateRecommendedFeed(input: RecommendedFeedCurateRequest): Promise<RecommendedFeedItem> {
      const body = RecommendedFeedCurateRequestSchema.parse(input);
      return requestJson(
        "POST",
        "/v3/admin/recommended-feed/curate",
        RecommendedFeedItemSchema,
        body,
      );
    },
    publishConfigCanary(input: ConfigCanaryPublishRequest): Promise<ConfigReleaseState> {
      const body = ConfigCanaryPublishRequestSchema.parse(input);
      return requestJson(
        "POST",
        "/v3/admin/config-releases/canary",
        ConfigReleaseStateSchema,
        body,
      );
    },
    rollbackConfig(input: ConfigRollbackRequest): Promise<ConfigReleaseState> {
      const body = ConfigRollbackRequestSchema.parse(input);
      return requestJson(
        "POST",
        "/v3/admin/config-releases/rollback",
        ConfigReleaseStateSchema,
        body,
      );
    },
    setRuntimeFlag(input: SetRuntimeFlagRequest): Promise<RuntimeFlagState> {
      const body = SetRuntimeFlagRequestSchema.parse(input);
      return requestJson("POST", "/v3/admin/runtime-flags", RuntimeFlagStateSchema, body);
    },
    addCacheDenylist(input: PublicCacheDenylistAddRequest): Promise<PublicCacheDenylistEntry> {
      const body = PublicCacheDenylistAddRequestSchema.parse(input);
      return requestJson("POST", "/v3/admin/cache-denylist", PublicCacheDenylistEntrySchema, body);
    },
  };
}

export type AdminApiClient = ReturnType<typeof createAdminApiClient>;
