import type { OpsConfig } from "@pcr/config-schema";
import {
  type ConfigCanaryPublishRequest,
  ConfigCanaryPublishRequestSchema,
  type ConfigReleaseState,
  ConfigReleaseStateSchema,
  ConfigRollbackRequestSchema,
  type ErrorCode,
  IncidentSeveritySchema,
  IncidentStatusSchema,
  PublicCacheDenylistAddRequestSchema,
  PublicCacheDenylistEntrySchema,
  PublicCacheDenylistReasonSchema,
  RecommendedFeedCurateRequestSchema,
  RecommendedFeedItemSchema,
  type RegionCode,
  RegionCodeSchema,
  RuntimeFlagStateSchema,
  SetRuntimeFlagRequestSchema,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  type AdminAlertNotifier,
  type AdminAuditLogger,
  AdminAuthError,
  type AdminSessionRecord,
  type PasskeyAuthService,
} from "../modules/admin/index.ts";
import { ConfigReleaseError, type ConfigReleaseService } from "../modules/config-release/index.ts";
import {
  type CnComplianceComplaintsService,
  type IncidentClosureService,
  OpsClosureError,
  type PublicCacheDenylistService,
  type RecommendedFeedAdminService,
} from "../modules/ops-closure/index.ts";
import { RuntimeFlagError, type RuntimeFlagService } from "../modules/runtime-flags/index.ts";

export interface AuthorizedRouteContext {
  readonly session: AdminSessionRecord;
  readonly financialFieldsVisible: boolean;
}

export type AuthorizeRouteFn = (
  c: Context,
  method: string,
  pathPattern: string,
) => Promise<AuthorizedRouteContext | { readonly errorResponse: Response }>;

export type JsonAdminErrorFn = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 422 | 503,
  errorCode: ErrorCode,
  message: string,
) => Response;

export interface AdminOpsRouteDeps {
  readonly regionCode: RegionCode;
  readonly opsConfig: OpsConfig;
  readonly authService: PasskeyAuthService;
  readonly auditLogger: AdminAuditLogger;
  readonly alertNotifier: AdminAlertNotifier;
  readonly configReleaseService: ConfigReleaseService;
  readonly runtimeFlagService: RuntimeFlagService;
  readonly incidentService: IncidentClosureService;
  readonly publicCacheDenylistService: PublicCacheDenylistService;
  readonly complaintsService: CnComplianceComplaintsService;
  readonly recommendedFeedService: RecommendedFeedAdminService;
  readonly authorizeRoute: AuthorizeRouteFn;
  readonly readJsonBody: (c: Context) => Promise<unknown | null>;
  readonly jsonAdminError: JsonAdminErrorFn;
}

const CreateIncidentRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    severity: IncidentSeveritySchema,
    summary: z.string().min(4).max(500),
    incident_id: z.string().min(4).max(64).optional(),
    source_alert_id: z.string().min(4).max(64).optional(),
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();

const TransitionIncidentStatusRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    status: IncidentStatusSchema,
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();

const ResolveComplianceComplaintRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    resolution_action: z.enum(["TAKEDOWN_PUBLIC_CACHE", "DISMISSED_NO_VIOLATION"]),
    denylist_reason_code: PublicCacheDenylistReasonSchema.optional(),
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();

export function mapOpsRouteError(
  c: Context,
  deps: Pick<AdminOpsRouteDeps, "jsonAdminError">,
  err: unknown,
): Response {
  if (err instanceof AdminAuthError) {
    return deps.jsonAdminError(c, err.statusCode, err.errorCode, err.message);
  }
  if (err instanceof ConfigReleaseError) {
    const apiCode: ErrorCode =
      err.errorCode === "SOAK_WINDOW_NOT_MET" ? "REVISION_CONFLICT" : err.errorCode;
    return deps.jsonAdminError(c, err.statusCode, apiCode, err.message);
  }
  if (err instanceof RuntimeFlagError) {
    return deps.jsonAdminError(c, err.statusCode, err.errorCode, err.message);
  }
  if (err instanceof OpsClosureError) {
    return deps.jsonAdminError(c, err.statusCode, err.errorCode, err.message);
  }
  return deps.jsonAdminError(
    c,
    503,
    "ADMIN_UNAUTHENTICATED",
    "Admin service temporarily unavailable",
  );
}

function consumeMutationReauth(params: {
  readonly c: Context;
  readonly deps: AdminOpsRouteDeps;
  readonly session: AdminSessionRecord;
  readonly reauthTokenId: string;
  readonly expectedAction: string;
}): Response | null {
  try {
    params.deps.authService.consumeReauthToken({
      reauthTokenId: params.reauthTokenId,
      session: params.session,
      expectedAction: params.expectedAction,
    });
    return null;
  } catch (err) {
    return mapOpsRouteError(params.c, params.deps, err);
  }
}

export async function executeVerifiedConfigPublish(params: {
  readonly deps: AdminOpsRouteDeps;
  readonly actorAdminId: string;
  readonly actorRole: "owner";
  readonly req: ConfigCanaryPublishRequest;
}): Promise<ConfigReleaseState> {
  const beforeState = params.deps.configReleaseService.getState();
  const state = await params.deps.configReleaseService.publishCanary(params.req);
  const audit = await params.deps.auditLogger.append({
    adminId: params.actorAdminId,
    activeRole: params.actorRole,
    action: "CONFIG_RELEASE_PUBLISH",
    targetType: "CONFIG_RELEASE",
    reason: params.req.reason,
    beforeSummary: {
      active_config_version: beforeState.active_config_version,
      canary_config_version: beforeState.canary_config_version,
      canary_percent: beforeState.canary_percent,
    },
    afterSummary: {
      release_id: state.release_id,
      active_config_version: state.active_config_version,
      canary_config_version: state.canary_config_version,
      canary_percent: state.canary_percent,
    },
  });
  await params.deps.alertNotifier.dispatch({
    severity: "WARN",
    eventType: "ADMIN_CONFIG_PUBLISHED",
    regionCode: params.deps.regionCode,
    adminId: params.actorAdminId,
    activeRole: params.actorRole,
    summary: `Published config ${params.req.config_version} (${params.req.canary_percent}% stage) release ${state.release_id}`,
    auditId: audit.auditId,
  });
  return ConfigReleaseStateSchema.parse(state);
}

async function proposeMakerCheckerConfigPublish(params: {
  readonly c: Context;
  readonly deps: AdminOpsRouteDeps;
  readonly session: AdminSessionRecord;
  readonly req: ConfigCanaryPublishRequest;
}): Promise<Response> {
  const ticket = params.deps.authService.createApprovalTicket({
    action: "admin.config.publish",
    requesterSession: params.session,
    requiredApproverRoles: ["owner"],
    payload: params.req,
    reason: params.req.reason,
  });
  const audit = await params.deps.auditLogger.append({
    adminId: params.session.adminId,
    activeRole: params.session.activeRole,
    action: "CONFIG_RELEASE_PROPOSED",
    targetType: "APPROVAL_TICKET",
    reason: params.req.reason,
    afterSummary: {
      approval_id: ticket.approvalId,
      config_version: params.req.config_version,
      canary_percent: params.req.canary_percent,
    },
  });
  await params.deps.alertNotifier.dispatch({
    severity: "INFO",
    eventType: "ADMIN_APPROVAL_CREATED",
    regionCode: params.deps.regionCode,
    adminId: params.session.adminId,
    activeRole: params.session.activeRole,
    summary: `Maker-checker ticket ${ticket.approvalId} created for admin.config.publish`,
    auditId: audit.auditId,
  });
  return params.c.json(
    {
      status: ticket.status,
      approval_id: ticket.approvalId,
      action: ticket.action,
      expires_at_epoch_ms: ticket.expiresAtEpochMs,
      audit_id: audit.auditId,
    },
    202,
  );
}

async function handleConfigReleasesList(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "GET", "/v3/admin/config-releases");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  return c.json({
    region_code: deps.regionCode,
    current: deps.configReleaseService.getState(),
    history: deps.configReleaseService.listHistory(),
  });
}

async function handleConfigReleasePublish(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "POST", "/v3/admin/config-releases/publish");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const parsed = ConfigCanaryPublishRequestSchema.safeParse(await deps.readJsonBody(c));
  if (!parsed.success) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Invalid config release publish payload");
  }
  const req = parsed.data;
  const reauthErr = consumeMutationReauth({
    c,
    deps,
    session: auth.session,
    reauthTokenId: req.reauth_token_id,
    expectedAction: "admin.config.publish",
  });
  if (reauthErr !== null) {
    return reauthErr;
  }
  try {
    deps.configReleaseService.verifyPublishEligibility(req);
    if (deps.opsConfig.require_maker_checker) {
      return proposeMakerCheckerConfigPublish({ c, deps, session: auth.session, req });
    }
    const state = await executeVerifiedConfigPublish({
      deps,
      actorAdminId: auth.session.adminId,
      actorRole: "owner",
      req,
    });
    return c.json(state);
  } catch (err) {
    return mapOpsRouteError(c, deps, err);
  }
}

async function handleConfigReleaseRollback(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "POST", "/v3/admin/config-releases/rollback");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const parsed = ConfigRollbackRequestSchema.safeParse(await deps.readJsonBody(c));
  if (!parsed.success) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Invalid config rollback payload");
  }
  const req = parsed.data;
  const reauthErr = consumeMutationReauth({
    c,
    deps,
    session: auth.session,
    reauthTokenId: req.reauth_token_id,
    expectedAction: "admin.config.rollback",
  });
  if (reauthErr !== null) {
    return reauthErr;
  }
  try {
    const outcome = await deps.configReleaseService.rollback(req);
    if (outcome.incidentId !== null) {
      deps.incidentService.linkReleaseId(outcome.incidentId, outcome.state.release_id);
    }
    const audit = await deps.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      action: "CONFIG_RELEASE_ROLLBACK",
      targetType: "CONFIG_RELEASE",
      reason: req.reason,
      beforeSummary: { active_config_version: outcome.previousActiveConfigVersion },
      afterSummary: {
        release_id: outcome.state.release_id,
        active_config_version: outcome.state.active_config_version,
        incident_id: outcome.incidentId,
      },
    });
    await deps.alertNotifier.dispatch({
      severity: "CRITICAL",
      eventType: "ADMIN_CONFIG_ROLLBACK",
      regionCode: deps.regionCode,
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      summary: `Rolled back config to ${outcome.state.active_config_version} (release ${outcome.state.release_id})`,
      auditId: audit.auditId,
    });
    return c.json(ConfigReleaseStateSchema.parse(outcome.state));
  } catch (err) {
    return mapOpsRouteError(c, deps, err);
  }
}

async function handleRuntimeFlagsList(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "GET", "/v3/admin/flags");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  return c.json({
    region_code: deps.regionCode,
    flag_max_hours: deps.runtimeFlagService.flagMaxHours,
    flag_apply_sec: deps.runtimeFlagService.flagApplySec,
    flags: deps.runtimeFlagService.listFlags(),
  });
}

async function handleRuntimeFlagSet(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "POST", "/v3/admin/flags/set");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const parsed = SetRuntimeFlagRequestSchema.safeParse(await deps.readJsonBody(c));
  if (!parsed.success) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Invalid runtime flag payload");
  }
  const req = parsed.data;
  const reauthErr = consumeMutationReauth({
    c,
    deps,
    session: auth.session,
    reauthTokenId: req.reauth_token_id,
    expectedAction: "admin.flags.set",
  });
  if (reauthErr !== null) {
    return reauthErr;
  }
  try {
    const state = await deps.runtimeFlagService.setFlag({
      region_code: req.region_code,
      flag_key: req.flag_key,
      enabled: req.enabled,
      ttl_hours: req.ttl_hours,
      incident_id: req.incident_id,
    });
    if (req.incident_id !== undefined) {
      deps.incidentService.linkFlagKey(req.incident_id, req.flag_key);
    }
    const audit = await deps.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      action: "RUNTIME_FLAG_SET",
      targetType: "RUNTIME_FLAG",
      reason: req.reason,
      afterSummary: {
        flag_key: state.flag_key,
        enabled: state.enabled,
        expires_at_epoch_ms: state.expires_at_epoch_ms,
        applied_instance_count: state.applied_instance_count,
        incident_id: req.incident_id ?? null,
      },
    });
    await deps.alertNotifier.dispatch({
      severity: "WARN",
      eventType: "ADMIN_RUNTIME_FLAG_UPDATED",
      regionCode: deps.regionCode,
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      summary: `Runtime flag ${state.flag_key}=${String(state.enabled)} applied to ${state.applied_instance_count} instance(s)`,
      auditId: audit.auditId,
    });
    return c.json(RuntimeFlagStateSchema.parse(state));
  } catch (err) {
    return mapOpsRouteError(c, deps, err);
  }
}

async function handleIncidentsList(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "GET", "/v3/admin/incidents");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  return c.json({
    region_code: deps.regionCode,
    incidents: deps.incidentService.listIncidents(),
  });
}

async function handleIncidentCreate(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "POST", "/v3/admin/incidents");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const parsed = CreateIncidentRequestSchema.safeParse(await deps.readJsonBody(c));
  if (!parsed.success) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Invalid create incident payload");
  }
  const req = parsed.data;
  const reauthErr = consumeMutationReauth({
    c,
    deps,
    session: auth.session,
    reauthTokenId: req.reauth_token_id,
    expectedAction: "admin.incidents.create",
  });
  if (reauthErr !== null) {
    return reauthErr;
  }
  try {
    const created = deps.incidentService.createIncident({
      regionCode: req.region_code,
      severity: req.severity,
      summary: req.summary,
      incidentId: req.incident_id,
      sourceAlertId: req.source_alert_id,
    });
    const audit = await deps.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      action: "INCIDENT_CREATED",
      targetType: "INCIDENT",
      reason: req.reason,
      afterSummary: {
        incident_id: created.incident.incident_id,
        severity: created.incident.severity,
        status: created.incident.status,
      },
    });
    await deps.alertNotifier.dispatch({
      severity: created.incident.severity === "P0" ? "CRITICAL" : "WARN",
      eventType: "ADMIN_INCIDENT_CREATED",
      regionCode: deps.regionCode,
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      summary: `Created ${created.incident.severity} incident ${created.incident.incident_id}`,
      auditId: audit.auditId,
    });
    return c.json({ ...created, audit_id: audit.auditId }, 201);
  } catch (err) {
    return mapOpsRouteError(c, deps, err);
  }
}

async function handleIncidentStatusTransition(
  c: Context,
  deps: AdminOpsRouteDeps,
): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "POST", "/v3/admin/incidents/:incidentId/status");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const incidentId = c.req.param("incidentId")?.trim() ?? "";
  if (incidentId.length === 0) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Missing incidentId path parameter");
  }
  const parsed = TransitionIncidentStatusRequestSchema.safeParse(await deps.readJsonBody(c));
  if (!parsed.success) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Invalid incident status payload");
  }
  const req = parsed.data;
  if (req.region_code !== deps.regionCode) {
    return deps.jsonAdminError(c, 403, "ADMIN_REGION_MISMATCH", "Incident region mismatch");
  }
  const reauthErr = consumeMutationReauth({
    c,
    deps,
    session: auth.session,
    reauthTokenId: req.reauth_token_id,
    expectedAction: "admin.incidents.status",
  });
  if (reauthErr !== null) {
    return reauthErr;
  }
  try {
    const before = deps.incidentService.getIncident(incidentId);
    const updated = deps.incidentService.transitionStatus(incidentId, req.status);
    const audit = await deps.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      action: "INCIDENT_STATUS_TRANSITION",
      targetType: "INCIDENT",
      reason: req.reason,
      beforeSummary: before ? { status: before.incident.status } : null,
      afterSummary: {
        incident_id: updated.incident.incident_id,
        status: updated.incident.status,
      },
    });
    await deps.alertNotifier.dispatch({
      severity: "INFO",
      eventType: "ADMIN_INCIDENT_UPDATED",
      regionCode: deps.regionCode,
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      summary: `Incident ${incidentId} transitioned to ${updated.incident.status}`,
      auditId: audit.auditId,
    });
    return c.json({ ...updated, audit_id: audit.auditId });
  } catch (err) {
    return mapOpsRouteError(c, deps, err);
  }
}

async function handleCacheDenylistList(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "GET", "/v3/admin/cache-denylist");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  return c.json({
    region_code: deps.regionCode,
    purge_max_sec: deps.publicCacheDenylistService.purgeMaxSec,
    entries: deps.publicCacheDenylistService.listEntries(),
  });
}

async function handleCacheDenylistAdd(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "POST", "/v3/admin/cache-denylist");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const parsed = PublicCacheDenylistAddRequestSchema.safeParse(await deps.readJsonBody(c));
  if (!parsed.success) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Invalid cache denylist payload");
  }
  const req = parsed.data;
  const reauthErr = consumeMutationReauth({
    c,
    deps,
    session: auth.session,
    reauthTokenId: req.reauth_token_id,
    expectedAction: "admin.cache_denylist.add",
  });
  if (reauthErr !== null) {
    return reauthErr;
  }
  try {
    const outcome = await deps.publicCacheDenylistService.addEntry({
      region_code: req.region_code,
      content_sha256: req.content_sha256,
      reason_code: req.reason_code,
    });
    const audit = await deps.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      action: "PUBLIC_CACHE_DENYLIST_ADD",
      targetType: "PUBLIC_CACHE",
      reason: req.reason,
      afterSummary: {
        content_sha256: outcome.entry.content_sha256,
        reason_code: outcome.entry.reason_code,
        deleted_object_count: outcome.purgeResult.deletedObjectCount,
        deleted_index_count: outcome.purgeResult.deletedIndexCount,
      },
    });
    await deps.alertNotifier.dispatch({
      severity: "WARN",
      eventType: "ADMIN_CACHE_DENYLIST_ADDED",
      regionCode: deps.regionCode,
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      summary: `Public cache denylisted ${outcome.entry.content_sha256.slice(0, 12)} (${outcome.entry.reason_code})`,
      auditId: audit.auditId,
    });
    return c.json(PublicCacheDenylistEntrySchema.parse(outcome.entry));
  } catch (err) {
    return mapOpsRouteError(c, deps, err);
  }
}

async function handleComplianceComplaintResolve(
  c: Context,
  deps: AdminOpsRouteDeps,
): Promise<Response> {
  const auth = await deps.authorizeRoute(
    c,
    "POST",
    "/v3/admin/compliance/complaints/:complaintId/resolve",
  );
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const complaintId = c.req.param("complaintId")?.trim() ?? "";
  if (complaintId.length === 0) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Missing complaintId path parameter");
  }
  const parsed = ResolveComplianceComplaintRequestSchema.safeParse(await deps.readJsonBody(c));
  if (!parsed.success) {
    return deps.jsonAdminError(c, 400, "INVALID_PAYLOAD", "Invalid complaint resolve payload");
  }
  const req = parsed.data;
  if (req.region_code !== deps.regionCode) {
    return deps.jsonAdminError(c, 403, "ADMIN_REGION_MISMATCH", "Compliance region mismatch");
  }
  const reauthErr = consumeMutationReauth({
    c,
    deps,
    session: auth.session,
    reauthTokenId: req.reauth_token_id,
    expectedAction: "admin.compliance.complaint.resolve",
  });
  if (reauthErr !== null) {
    return reauthErr;
  }
  try {
    const outcome = await deps.complaintsService.resolveComplaint({
      complaintId,
      resolutionAction: req.resolution_action,
      resolvedByAdminId: auth.session.adminId,
      denylistReasonCode: req.denylist_reason_code,
    });
    const audit = await deps.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      action: "COMPLIANCE_COMPLAINT_RESOLVED",
      targetType: "COMPLIANCE_COMPLAINT",
      reason: req.reason,
      afterSummary: {
        complaint_id: outcome.complaint.complaint_id,
        resolution_action: outcome.complaint.resolution_action,
        content_sha256: outcome.complaint.content_sha256,
      },
    });
    await deps.alertNotifier.dispatch({
      severity: "WARN",
      eventType: "ADMIN_COMPLIANCE_COMPLAINT_RESOLVED",
      regionCode: deps.regionCode,
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      summary: `Resolved CN complaint ${complaintId} (${req.resolution_action})`,
      auditId: audit.auditId,
    });
    return c.json({
      complaint: outcome.complaint,
      denylist_entry: outcome.denylistEntry,
      audit_id: audit.auditId,
    });
  } catch (err) {
    return mapOpsRouteError(c, deps, err);
  }
}

async function handleRecommendedFeedList(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "GET", "/v3/admin/recommended-feed");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  return c.json({
    region_code: deps.regionCode,
    items: deps.recommendedFeedService.listItems(),
  });
}

async function handleRecommendedFeedCurate(c: Context, deps: AdminOpsRouteDeps): Promise<Response> {
  const auth = await deps.authorizeRoute(c, "POST", "/v3/admin/recommended-feed/curate");
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const parsed = RecommendedFeedCurateRequestSchema.safeParse(await deps.readJsonBody(c));
  if (!parsed.success) {
    return deps.jsonAdminError(
      c,
      400,
      "INVALID_PAYLOAD",
      "Invalid recommended feed curation payload",
    );
  }
  const req = parsed.data;
  const reauthErr = consumeMutationReauth({
    c,
    deps,
    session: auth.session,
    reauthTokenId: req.reauth_token_id,
    expectedAction: "admin.recommended_feed.curate",
  });
  if (reauthErr !== null) {
    return reauthErr;
  }
  try {
    const item = await deps.recommendedFeedService.curateItem(req);
    const audit = await deps.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      action: "RECOMMENDED_FEED_CURATED",
      targetType: "RECOMMENDED_FEED",
      reason: req.reason,
      afterSummary: {
        post_id: item.post_id,
        source_domain: item.source_domain,
        published: item.published,
        warmed_audio_ready: item.warmed_audio_ready,
      },
    });
    await deps.alertNotifier.dispatch({
      severity: "INFO",
      eventType: "ADMIN_RECOMMENDED_FEED_UPDATED",
      regionCode: deps.regionCode,
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      summary: `Curated public recommended-feed item ${item.post_id} (published=${String(item.published)})`,
      auditId: audit.auditId,
    });
    return c.json(RecommendedFeedItemSchema.parse(item));
  } catch (err) {
    return mapOpsRouteError(c, deps, err);
  }
}

export function registerAdminOpsClosureRoutes(app: Hono, deps: AdminOpsRouteDeps): void {
  app.get("/v3/admin/config-releases", (c) => handleConfigReleasesList(c, deps));
  app.post("/v3/admin/config-releases/publish", (c) => handleConfigReleasePublish(c, deps));
  app.post("/v3/admin/config-releases/rollback", (c) => handleConfigReleaseRollback(c, deps));
  app.get("/v3/admin/flags", (c) => handleRuntimeFlagsList(c, deps));
  app.post("/v3/admin/flags/set", (c) => handleRuntimeFlagSet(c, deps));
  app.get("/v3/admin/incidents", (c) => handleIncidentsList(c, deps));
  app.post("/v3/admin/incidents", (c) => handleIncidentCreate(c, deps));
  app.post("/v3/admin/incidents/:incidentId/status", (c) =>
    handleIncidentStatusTransition(c, deps),
  );
  app.get("/v3/admin/cache-denylist", (c) => handleCacheDenylistList(c, deps));
  app.post("/v3/admin/cache-denylist", (c) => handleCacheDenylistAdd(c, deps));
  app.post("/v3/admin/compliance/complaints/:complaintId/resolve", (c) =>
    handleComplianceComplaintResolve(c, deps),
  );
  app.get("/v3/admin/recommended-feed", (c) => handleRecommendedFeedList(c, deps));
  app.post("/v3/admin/recommended-feed/curate", (c) => handleRecommendedFeedCurate(c, deps));
}
