import { CLIENT_ROUTE_BY_ID, type ErrorCode, type RegionCode } from "@pcr/contracts";
import type { Context, MiddlewareHandler } from "hono";
import {
  createContractRoute,
  jsonContractOk,
  type ServerOpenApiApp,
} from "../../platform/http/openapi-router.ts";
import type { DataExportService } from "../erasure/data-export-service.ts";
import type { CnComplianceComplaintsService } from "../ops-closure/complaints-service.ts";
import { OpsClosureError } from "../ops-closure/errors.ts";
import type { FeedbackService } from "../ops-closure/feedback-service.ts";
import type { ClientConfigBundleService } from "./client-config-service.ts";
import type { DiagnosticsIngestService } from "./diagnostics-ingest-service.ts";
import type { SessionAuthService } from "./session-auth.ts";
import type { SubscriptionSyncService } from "./subscription-sync-service.ts";
import { type AuthVerifier, ClientGatewayError, type ClientGatewayHttpStatus } from "./types.ts";

export interface V14ClientGatewayRouteDeps {
  readonly regionCode: RegionCode;
  readonly authVerifier: AuthVerifier;
  readonly sessionAuth: SessionAuthService;
  readonly bearerAuth: MiddlewareHandler;
  readonly bearerAndHmac: MiddlewareHandler;
  readonly extractBearerToken: (headers: Headers) => string | null;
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

function mapV14Error(c: Context, deps: V14ClientGatewayRouteDeps, err: unknown): Response {
  if (err instanceof ClientGatewayError) {
    return deps.errorJson(c, err.statusCode, err.errorCode, err.message);
  }
  if (err instanceof OpsClosureError) {
    return deps.errorJson(c, err.statusCode, err.errorCode, err.message);
  }
  return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Gateway request failed");
}

function createServiceAvailableGuard(
  isAvailable: () => boolean,
  deps: V14ClientGatewayRouteDeps,
  unavailableMessage: string,
): MiddlewareHandler {
  return async (c, next) => {
    if (!isAvailable()) {
      return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", unavailableMessage);
    }
    await next();
    return undefined;
  };
}

function createCnComplaintRegionGuard(deps: V14ClientGatewayRouteDeps): MiddlewareHandler {
  return async (c, next) => {
    if (deps.regionCode !== "CN-Region") {
      return deps.errorJson(
        c,
        403,
        "COMPLAINT_NOT_SUPPORTED_IN_REGION",
        "Compliance complaints are available in CN-Region only",
      );
    }
    await next();
    return undefined;
  };
}

function registerV14SignedMutationRoutes(
  app: ServerOpenApiApp,
  deps: V14ClientGatewayRouteDeps,
  cnRegionGuard: MiddlewareHandler,
): void {
  const subGuard = createServiceAvailableGuard(
    () => deps.subscriptionSyncService !== undefined,
    deps,
    "Subscription sync service unavailable",
  );
  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_subscription_sync, {
      middleware: [deps.bearerAndHmac, subGuard],
    }),
    async (c) => {
      const service = deps.subscriptionSyncService;
      if (service === undefined) {
        return deps.errorJson(
          c,
          503,
          "SERVICE_UNAVAILABLE",
          "Subscription sync service unavailable",
        );
      }
      const body = c.req.valid("json");
      try {
        const result = await service.syncTransaction(c.get("authenticatedClient"), body);
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.account_subscription_sync, result);
      } catch (err) {
        return mapV14Error(c, deps, err);
      }
    },
  );

  const feedbackGuard = createServiceAvailableGuard(
    () => deps.feedbackService !== undefined,
    deps,
    "Feedback service unavailable",
  );
  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_feedback_submit, {
      middleware: [deps.bearerAndHmac, feedbackGuard],
    }),
    async (c) => {
      const service = deps.feedbackService;
      if (service === undefined) {
        return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Feedback service unavailable");
      }
      const client = c.get("authenticatedClient");
      const body = c.req.valid("json");
      try {
        const res = service.submitFeedback({
          userId: client.userId,
          supportCode: client.supportCode,
          regionCode: deps.regionCode,
          content: body.content,
          appVersion: body.app_version,
          osVersion: body.os_version,
          recentTaskIds: body.recent_task_ids,
        });
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.account_feedback_submit, res);
      } catch (err) {
        return mapV14Error(c, deps, err);
      }
    },
  );

  const complaintServiceGuard = createServiceAvailableGuard(
    () => deps.complaintsService !== undefined,
    deps,
    "Complaints service unavailable",
  );
  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.compliance_complaint_submit, {
      middleware: [deps.bearerAndHmac, cnRegionGuard, complaintServiceGuard],
    }),
    async (c) => {
      const service = deps.complaintsService;
      if (service === undefined) {
        return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Complaints service unavailable");
      }
      const client = c.get("authenticatedClient");
      const body = c.req.valid("json");
      try {
        const item = service.submitClientComplaint({
          userId: client.userId,
          category: body.category,
          taskId: body.task_id,
          description: body.description,
        });
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.compliance_complaint_submit, item);
      } catch (err) {
        return mapV14Error(c, deps, err);
      }
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_data_export_create, {
      middleware: [deps.bearerAndHmac],
    }),
    async (c) => {
      if (deps.dataExportService === undefined) {
        return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Data export service unavailable");
      }
      const client = c.get("authenticatedClient");
      try {
        const record = await deps.dataExportService.createExport(client.userId, deps.regionCode);
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.account_data_export_create, record);
      } catch (err) {
        return mapV14Error(c, deps, err);
      }
    },
  );
}

function registerV14DataAndDiagnosticsRoutes(
  app: ServerOpenApiApp,
  deps: V14ClientGatewayRouteDeps,
  cnRegionGuard: MiddlewareHandler,
): void {
  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.auth_refresh, { middleware: [deps.bearerAuth] }),
    async (c) => {
      const token = deps.extractBearerToken(c.req.raw.headers);
      if (token === null) {
        return deps.errorJson(c, 401, "AUTH_UNAUTHENTICATED", "Missing Bearer token");
      }
      try {
        const result = await deps.sessionAuth.refreshSession(token);
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.auth_refresh, result);
      } catch (err) {
        return mapV14Error(c, deps, err);
      }
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.compliance_complaints_list, {
      middleware: [deps.bearerAuth, cnRegionGuard],
    }),
    async (c) => {
      if (deps.complaintsService === undefined) {
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.compliance_complaints_list, { items: [] });
      }
      try {
        const result = deps.complaintsService.listClientComplaints(
          c.get("authenticatedClient").userId,
        );
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.compliance_complaints_list, result);
      } catch (err) {
        return mapV14Error(c, deps, err);
      }
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_data_export_latest, {
      middleware: [deps.bearerAuth],
    }),
    async (c) => {
      if (deps.dataExportService === undefined) {
        return deps.errorJson(c, 404, "RESOURCE_NOT_FOUND", "No data export request found");
      }
      try {
        const latest = await deps.dataExportService.getLatestExport(
          c.get("authenticatedClient").userId,
        );
        if (latest === null) {
          return deps.errorJson(c, 404, "RESOURCE_NOT_FOUND", "No data export request found");
        }
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.account_data_export_latest, latest);
      } catch (err) {
        return mapV14Error(c, deps, err);
      }
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_data_export_download, {
      middleware: [deps.bearerAuth],
    }),
    async (c) => {
      if (deps.dataExportService === undefined) {
        return deps.errorJson(c, 404, "RESOURCE_NOT_FOUND", "Data export archive not found");
      }
      const { exportId } = c.req.valid("param");
      try {
        const bytes = await deps.dataExportService.downloadExport(
          c.get("authenticatedClient").userId,
          exportId.trim(),
        );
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
    },
  );

  app.openapi(createContractRoute(CLIENT_ROUTE_BY_ID.client_config_bundle), (c) => {
    if (deps.clientConfigService === undefined) {
      return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Client config bundle unavailable");
    }
    const clientVersion = c.req.query("client_version")?.trim() || undefined;
    try {
      const bundle = deps.clientConfigService.getBundle(
        clientVersion !== undefined ? { clientVersion } : {},
      );
      return jsonContractOk(c, CLIENT_ROUTE_BY_ID.client_config_bundle, bundle);
    } catch (err) {
      return mapV14Error(c, deps, err);
    }
  });

  const diagGuard = createServiceAvailableGuard(
    () => deps.diagnosticsIngestService !== undefined,
    deps,
    "Diagnostics ingest unavailable",
  );
  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.client_diagnostics_batch, {
      middleware: [deps.bearerAuth, diagGuard],
    }),
    async (c) => {
      const service = deps.diagnosticsIngestService;
      if (service === undefined) {
        return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Diagnostics ingest unavailable");
      }
      const body = c.req.valid("json");
      try {
        const res = service.ingestBatch(deps.regionCode, body);
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.client_diagnostics_batch, res);
      } catch (err) {
        return mapV14Error(c, deps, err);
      }
    },
  );
}

export function registerV14ClientRoutes(
  app: ServerOpenApiApp,
  deps: V14ClientGatewayRouteDeps,
): void {
  const cnRegionGuard = createCnComplaintRegionGuard(deps);
  registerV14SignedMutationRoutes(app, deps, cnRegionGuard);
  registerV14DataAndDiagnosticsRoutes(app, deps, cnRegionGuard);
}
