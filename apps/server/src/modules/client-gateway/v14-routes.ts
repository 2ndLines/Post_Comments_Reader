import {
  CLIENT_ROUTE_BY_ID,
  ClientComplaintSubmitRequestSchema,
  ClientFeedbackSubmitRequestSchema,
  type ErrorCode,
  type RegionCode,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import type { DataExportService } from "../erasure/data-export-service.ts";
import type { CnComplianceComplaintsService } from "../ops-closure/complaints-service.ts";
import { OpsClosureError } from "../ops-closure/errors.ts";
import type { FeedbackService } from "../ops-closure/feedback-service.ts";
import type { ClientConfigBundleService } from "./client-config-service.ts";
import type { DiagnosticsIngestService } from "./diagnostics-ingest-service.ts";
import type { SessionAuthService } from "./session-auth.ts";
import type { SubscriptionSyncService } from "./subscription-sync-service.ts";
import {
  type AuthenticatedClient,
  type AuthVerifier,
  ClientGatewayError,
  type ClientGatewayHttpStatus,
} from "./types.ts";

export interface V14ClientGatewayRouteDeps {
  readonly regionCode: RegionCode;
  readonly authVerifier: AuthVerifier;
  readonly sessionAuth: SessionAuthService;
  readonly authenticate: (
    c: Context,
  ) => Promise<{ readonly client: AuthenticatedClient } | { readonly errorResponse: Response }>;
  readonly extractBearerToken: (headers: Headers) => string | null;
  readonly verifyHmac?: (
    c: Context,
    client: AuthenticatedClient,
    rawBody: string,
  ) => Promise<Response | null>;
  readonly errorJson: (
    c: Context,
    status: ClientGatewayHttpStatus,
    code: ErrorCode,
    message: string,
  ) => Response;
  readonly subscriptionSyncService?: SubscriptionSyncService;
  readonly feedbackService?: FeedbackService;
  readonly complaintsService?: CnComplianceComplaintsService;
  readonly dataExportService?: DataExportService;
  readonly clientConfigService?: ClientConfigBundleService;
  readonly diagnosticsIngestService?: DiagnosticsIngestService;
  readonly nowMs?: () => number;
}

function parseJsonString(raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function mapV14Error(c: Context, deps: V14ClientGatewayRouteDeps, err: unknown): Response {
  if (err instanceof ClientGatewayError) {
    return deps.errorJson(c, err.statusCode, err.errorCode, err.message);
  }
  if (err instanceof OpsClosureError) {
    return deps.errorJson(c, err.statusCode, err.errorCode, err.message);
  }
  return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Gateway request failed");
}

async function authenticateAndVerifyHmac(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<
  { readonly client: AuthenticatedClient; readonly rawBody: string } | { readonly error: Response }
> {
  const auth = await deps.authenticate(c);
  if ("errorResponse" in auth) {
    return { error: auth.errorResponse };
  }
  const rawBody = await c.req.text();
  if (deps.verifyHmac !== undefined) {
    const hmacErr = await deps.verifyHmac(c, auth.client, rawBody);
    if (hmacErr !== null) {
      return { error: hmacErr };
    }
  }
  return { client: auth.client, rawBody };
}

async function handleAuthRefresh(c: Context, deps: V14ClientGatewayRouteDeps): Promise<Response> {
  const auth = await deps.authenticate(c);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const token = deps.extractBearerToken(c.req.raw.headers);
  if (token === null) {
    return deps.errorJson(c, 401, "AUTH_UNAUTHENTICATED", "Missing Bearer token");
  }
  try {
    return c.json(await deps.sessionAuth.refreshSession(token));
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

async function handleSubscriptionSync(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<Response> {
  const verified = await authenticateAndVerifyHmac(c, deps);
  if ("error" in verified) {
    return verified.error;
  }
  if (deps.subscriptionSyncService === undefined) {
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Subscription sync service unavailable");
  }
  const body = parseJsonString(verified.rawBody);
  try {
    return c.json(await deps.subscriptionSyncService.syncTransaction(verified.client, body));
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

async function handleFeedbackSubmit(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<Response> {
  const verified = await authenticateAndVerifyHmac(c, deps);
  if ("error" in verified) {
    return verified.error;
  }
  if (deps.feedbackService === undefined) {
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Feedback service unavailable");
  }
  const parsed = ClientFeedbackSubmitRequestSchema.safeParse(parseJsonString(verified.rawBody));
  if (!parsed.success) {
    return deps.errorJson(c, 400, "INVALID_PAYLOAD", "Invalid feedback payload");
  }
  try {
    const res = deps.feedbackService.submitFeedback({
      userId: verified.client.userId,
      supportCode: verified.client.supportCode,
      regionCode: deps.regionCode,
      content: parsed.data.content,
      appVersion: parsed.data.app_version,
      osVersion: parsed.data.os_version,
      recentTaskIds: parsed.data.recent_task_ids,
    });
    return c.json(res);
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

async function handleComplaintSubmit(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<Response> {
  const verified = await authenticateAndVerifyHmac(c, deps);
  if ("error" in verified) {
    return verified.error;
  }
  if (deps.regionCode !== "CN-Region") {
    return deps.errorJson(
      c,
      403,
      "COMPLAINT_NOT_SUPPORTED_IN_REGION",
      "Compliance complaints are available in CN-Region only",
    );
  }
  if (deps.complaintsService === undefined) {
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Complaints service unavailable");
  }
  const parsed = ClientComplaintSubmitRequestSchema.safeParse(parseJsonString(verified.rawBody));
  if (!parsed.success) {
    return deps.errorJson(c, 400, "INVALID_PAYLOAD", "Invalid complaint payload");
  }
  try {
    const item = deps.complaintsService.submitClientComplaint({
      userId: verified.client.userId,
      category: parsed.data.category,
      taskId: parsed.data.task_id,
      description: parsed.data.description,
    });
    return c.json(item);
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

async function handleComplaintsList(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<Response> {
  const auth = await deps.authenticate(c);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  if (deps.regionCode !== "CN-Region") {
    return deps.errorJson(
      c,
      403,
      "COMPLAINT_NOT_SUPPORTED_IN_REGION",
      "Compliance complaints are available in CN-Region only",
    );
  }
  if (deps.complaintsService === undefined) {
    return c.json({ items: [] });
  }
  try {
    return c.json(deps.complaintsService.listClientComplaints(auth.client.userId));
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

async function handleDataExportCreate(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<Response> {
  const verified = await authenticateAndVerifyHmac(c, deps);
  if ("error" in verified) {
    return verified.error;
  }
  if (deps.dataExportService === undefined) {
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Data export service unavailable");
  }
  try {
    const record = await deps.dataExportService.createExport(
      verified.client.userId,
      deps.regionCode,
    );
    return c.json(record);
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

async function handleDataExportLatest(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<Response> {
  const auth = await deps.authenticate(c);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  if (deps.dataExportService === undefined) {
    return deps.errorJson(c, 404, "RESOURCE_NOT_FOUND", "No data export request found");
  }
  try {
    const latest = await deps.dataExportService.getLatestExport(auth.client.userId);
    if (latest === null) {
      return deps.errorJson(c, 404, "RESOURCE_NOT_FOUND", "No data export request found");
    }
    return c.json(latest);
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

async function handleDataExportDownload(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<Response> {
  const auth = await deps.authenticate(c);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  if (deps.dataExportService === undefined) {
    return deps.errorJson(c, 404, "RESOURCE_NOT_FOUND", "Data export archive not found");
  }
  const exportId = c.req.param("exportId")?.trim() ?? "";
  try {
    const bytes = await deps.dataExportService.downloadExport(auth.client.userId, exportId);
    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "cache-control": "private, no-store",
      },
    });
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

function handleClientConfigBundle(c: Context, deps: V14ClientGatewayRouteDeps): Response {
  if (deps.clientConfigService === undefined) {
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Client config bundle unavailable");
  }
  const clientVersion = c.req.query("client_version")?.trim() || undefined;
  try {
    return c.json(
      deps.clientConfigService.getBundle(clientVersion !== undefined ? { clientVersion } : {}),
    );
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

async function handleDiagnosticsBatch(
  c: Context,
  deps: V14ClientGatewayRouteDeps,
): Promise<Response> {
  const auth = await deps.authenticate(c);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  if (deps.diagnosticsIngestService === undefined) {
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Diagnostics ingest unavailable");
  }
  const rawBody = await c.req.text();
  try {
    return c.json(
      deps.diagnosticsIngestService.ingestBatch(deps.regionCode, parseJsonString(rawBody)),
    );
  } catch (err) {
    return mapV14Error(c, deps, err);
  }
}

export function registerV14ClientRoutes(app: Hono, deps: V14ClientGatewayRouteDeps): void {
  app.post(CLIENT_ROUTE_BY_ID.auth_refresh.path, (c) => handleAuthRefresh(c, deps));
  app.post(CLIENT_ROUTE_BY_ID.account_subscription_sync.path, (c) =>
    handleSubscriptionSync(c, deps),
  );
  app.post(CLIENT_ROUTE_BY_ID.account_feedback_submit.path, (c) => handleFeedbackSubmit(c, deps));
  app.post(CLIENT_ROUTE_BY_ID.compliance_complaint_submit.path, (c) =>
    handleComplaintSubmit(c, deps),
  );
  app.get(CLIENT_ROUTE_BY_ID.compliance_complaints_list.path, (c) => handleComplaintsList(c, deps));
  app.post(CLIENT_ROUTE_BY_ID.account_data_export_create.path, (c) =>
    handleDataExportCreate(c, deps),
  );
  app.get(CLIENT_ROUTE_BY_ID.account_data_export_latest.path, (c) =>
    handleDataExportLatest(c, deps),
  );
  app.get(CLIENT_ROUTE_BY_ID.account_data_export_download.path, (c) =>
    handleDataExportDownload(c, deps),
  );
  app.get(CLIENT_ROUTE_BY_ID.client_config_bundle.path, (c) => handleClientConfigBundle(c, deps));
  app.post(CLIENT_ROUTE_BY_ID.client_diagnostics_batch.path, (c) =>
    handleDiagnosticsBatch(c, deps),
  );
}
