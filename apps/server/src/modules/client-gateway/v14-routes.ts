import crypto from "node:crypto";
import {
  CLIENT_ROUTE_BY_ID,
  ClientComplaintSubmitRequestSchema,
  ClientComplaintsListResponseSchema,
  ClientConfigBundleResponseSchema,
  ClientDiagnosticsBatchRequestSchema,
  ClientDiagnosticsBatchResponseSchema,
  ClientFeedbackSubmitRequestSchema,
  ClientFeedbackSubmitResponseSchema,
  ClientSubscriptionSyncRequestSchema,
  type RegionCode,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import type { AuthVerifier } from "./types.ts";

export interface V14ClientGatewayRouteDeps {
  readonly regionCode: RegionCode;
  readonly authVerifier: AuthVerifier;
  readonly authenticate: (
    c: Context,
  ) => Promise<
    { readonly client: { readonly userId: string } } | { readonly errorResponse: Response }
  >;
  readonly errorJson: (
    c: Context,
    status: 400 | 401 | 403 | 404 | 409 | 503,
    code:
      | "INVALID_PAYLOAD"
      | "RESOURCE_NOT_FOUND"
      | "SERVICE_UNAVAILABLE"
      | "COMPLAINT_NOT_SUPPORTED_IN_REGION",
    message: string,
  ) => Response;
  readonly nowMs?: () => number;
}

async function readJsonSafely(c: Context): Promise<unknown | null> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

export function registerV14ClientRoutes(app: Hono, deps: V14ClientGatewayRouteDeps): void {
  const nowMs = deps.nowMs ?? (() => Date.now());

  app.post(CLIENT_ROUTE_BY_ID.auth_refresh.path, async (c) => {
    const auth = await deps.authenticate(c);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Session refresh handler pending Wave 2");
  });

  app.post(CLIENT_ROUTE_BY_ID.account_subscription_sync.path, async (c) => {
    const auth = await deps.authenticate(c);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    const parsed = ClientSubscriptionSyncRequestSchema.safeParse(await readJsonSafely(c));
    if (!parsed.success) {
      return deps.errorJson(c, 400, "INVALID_PAYLOAD", "Invalid subscription sync payload");
    }
    return deps.errorJson(
      c,
      503,
      "SERVICE_UNAVAILABLE",
      "Subscription sync handler pending Wave 2",
    );
  });

  app.post(CLIENT_ROUTE_BY_ID.account_feedback_submit.path, async (c) => {
    const auth = await deps.authenticate(c);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    const parsed = ClientFeedbackSubmitRequestSchema.safeParse(await readJsonSafely(c));
    if (!parsed.success) {
      return deps.errorJson(c, 400, "INVALID_PAYLOAD", "Invalid feedback payload");
    }
    return c.json(
      ClientFeedbackSubmitResponseSchema.parse({
        feedback_id: `fbk_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        submitted_at_epoch_ms: nowMs(),
      }),
    );
  });

  app.post(CLIENT_ROUTE_BY_ID.compliance_complaint_submit.path, async (c) => {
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
    const parsed = ClientComplaintSubmitRequestSchema.safeParse(await readJsonSafely(c));
    if (!parsed.success) {
      return deps.errorJson(c, 400, "INVALID_PAYLOAD", "Invalid complaint payload");
    }
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Complaint submission pending Wave 2");
  });

  app.get(CLIENT_ROUTE_BY_ID.compliance_complaints_list.path, async (c) => {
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
    return c.json(ClientComplaintsListResponseSchema.parse({ items: [] }));
  });

  app.post(CLIENT_ROUTE_BY_ID.account_data_export_create.path, async (c) => {
    const auth = await deps.authenticate(c);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    return deps.errorJson(c, 503, "SERVICE_UNAVAILABLE", "Data export creation pending Wave 2");
  });

  app.get(CLIENT_ROUTE_BY_ID.account_data_export_latest.path, async (c) => {
    const auth = await deps.authenticate(c);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    return deps.errorJson(c, 404, "RESOURCE_NOT_FOUND", "No data export request found");
  });

  app.get(CLIENT_ROUTE_BY_ID.account_data_export_download.path, async (c) => {
    const auth = await deps.authenticate(c);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    return deps.errorJson(c, 404, "RESOURCE_NOT_FOUND", "Data export archive not found");
  });

  app.get(CLIENT_ROUTE_BY_ID.client_config_bundle.path, (c) =>
    c.json(
      ClientConfigBundleResponseSchema.parse({
        region_code: deps.regionCode,
        bundle_version: "2026.11.28-default",
        min_supported_version: "1.0.0",
        recommended_version: "2.6.0",
        upgrade_policy: "NONE",
        service_maintenance: false,
        cross_lang_disabled: false,
        disabled_site_rule_ids: [],
        signed_bundle_jws: "eyJhbGciOiJFZERTQSJ9.eyJ2ZXJzaW9uIjoiMjAyNi4xMS4yOCJ9.default_sig",
        issued_at_epoch_ms: nowMs(),
      }),
    ),
  );

  app.post(CLIENT_ROUTE_BY_ID.client_diagnostics_batch.path, async (c) => {
    const auth = await deps.authenticate(c);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    const parsed = ClientDiagnosticsBatchRequestSchema.safeParse(await readJsonSafely(c));
    if (!parsed.success) {
      return deps.errorJson(c, 400, "INVALID_PAYLOAD", "Invalid diagnostics batch payload");
    }
    return c.json(
      ClientDiagnosticsBatchResponseSchema.parse({
        accepted_count: parsed.data.events.length,
      }),
    );
  });
}
