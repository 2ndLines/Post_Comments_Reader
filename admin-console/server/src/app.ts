import crypto from "node:crypto";
import type { Context } from "hono";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { LocalGoldenEvalGateAdapter } from "./adapters/local/local-golden-gate.ts";
import { LocalTelemetryAdapter } from "./adapters/local/local-telemetry-adapter.ts";
import { SqliteGovernanceStore } from "./adapters/local/sqlite-governance-store.ts";
import {
  AccountLookupRequestSchema,
  type ActionAckResponse,
  type AdminGovernanceConfig,
  AdminGovernanceConfigSchema,
  AdminLoginRequestSchema,
  type AdminLoginResponse,
  type AdminSessionProfile,
  AuditLogQuerySchema,
  ChangeRequestListQuerySchema,
  DEFAULT_GOVERNANCE_CONFIG,
  DateRangeQuerySchema,
  EmergencyCircuitBreakRequestSchema,
  ErasureJobListQuerySchema,
  LogExportRequestSchema,
  LogSearchQuerySchema,
  type OperationsOverviewResponse,
  PublicCachePurgeRequestSchema,
  ReviewChangeRequestPayloadSchema,
  RuntimeParamsSchema,
  type StaticSamplePostItem,
  SubmitChangeRequestPayloadSchema,
  UpsertRateCardRequestSchema,
  WindowMinutesQuerySchema,
} from "./domain/contracts.ts";
import { calculateComputeCostReport } from "./domain/cost-calculator.ts";
import { buildSanitizedLogExport, sanitizeExceptionRecords } from "./domain/log-sanitizer.ts";
import {
  assertMakerCheckerSeparation,
  canSubmitChangeRequestKind,
  findUnauthorizedRuntimeParamFields,
  getAllowedInitiatorRoles,
  maskComputeCostReportForRoles,
  maskOperationsOverviewForRoles,
  selectActorRole,
} from "./domain/rbac.ts";
import {
  type AdminAppEnv,
  AdminOperatorDirectory,
  AdminSessionActivityRegistry,
  AdminSessionRevocationRegistry,
  DEFAULT_ADMIN_JWT_TEST_SECRET,
  IdempotencyRegistry,
  computeAdminCsrfToken,
  createZeroTrustAuthMiddleware,
  encodeAdminBearerToken,
  jsonAdminError,
  parseStrictJsonBody,
  parseStrictQuery,
  requireAdminRoles,
} from "./pipeline/auth-middleware.ts";
import { evaluateChangeRequestProposal } from "./pipeline/change-request-validator.ts";
import { registerRecommendedFeedProxyRoutes } from "./pipeline/recommended-feed-proxy.ts";
import type {
  DailyGrowthRollupRow,
  GoldenEvalGatePort,
  GovernanceStorePort,
  LiveOperationsDataProvider,
  RegionalTelemetryPort,
} from "./ports/index.ts";

export interface CreateAdminAppOptions {
  config?: Partial<AdminGovernanceConfig>;
  store?: GovernanceStorePort;
  telemetry?: RegionalTelemetryPort;
  goldenGate?: GoldenEvalGatePort;
  liveDataProvider?: LiveOperationsDataProvider;
  clockEpochMs?: () => number;
  bffOrigin?: string;
  bffFetchImpl?: typeof fetch;
  jwtSigningSecret?: string;
  allowedCorsOrigins?: readonly string[];
  operatorPassword?: string;
}

interface AppDependencies {
  config: AdminGovernanceConfig;
  store: GovernanceStorePort;
  telemetry: RegionalTelemetryPort;
  goldenGate: GoldenEvalGatePort;
  liveDataProvider?: LiveOperationsDataProvider | undefined;
  clockEpochMs: () => number;
  idempotency: IdempotencyRegistry;
  jwtSigningSecret: string;
  revocations: AdminSessionRevocationRegistry;
  sessionActivity: AdminSessionActivityRegistry;
  operatorDirectory: AdminOperatorDirectory;
}

const DEFAULT_ALLOWED_CORS_ORIGINS: readonly string[] = [
  "http://127.0.0.1:5178",
  "http://localhost:5178",
];

function resolveAllowedCorsOrigins(explicit?: readonly string[]): ReadonlySet<string> {
  if (explicit !== undefined && explicit.length > 0) {
    return new Set(explicit);
  }
  const envRaw = process.env.ADMIN_CORS_ORIGINS;
  if (envRaw !== undefined && envRaw.trim().length > 0) {
    return new Set(
      envRaw
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    );
  }
  return new Set(DEFAULT_ALLOWED_CORS_ORIGINS);
}

function aggregateGrowthOverview(
  rows: readonly DailyGrowthRollupRow[],
  activeSseStreams: number,
): OperationsOverviewResponse {
  let newRegisteredAccounts = 0;
  let freeToPaidConversions = 0;
  let quota402Blocks = 0;
  let quotaHandoverEvents = 0;
  let postExhaustionUpgrades24h = 0;
  let netRevenueSum = 0;

  for (const row of rows) {
    newRegisteredAccounts += row.new_registered_accounts;
    freeToPaidConversions += row.free_to_paid_conversions;
    quota402Blocks += row.quota_402_blocks;
    quotaHandoverEvents += row.quota_handover_events;
    postExhaustionUpgrades24h += row.post_exhaustion_upgrades_24h;
    netRevenueSum += row.net_subscription_revenue;
  }

  const latestRow = rows[rows.length - 1];
  const dauDevices = latestRow?.dau_devices ?? 0;
  const totalExhaustionEvents = Math.max(1, quota402Blocks + quotaHandoverEvents);
  const regDenominator = Math.max(1, newRegisteredAccounts);

  return {
    active_sse_streams: activeSseStreams,
    new_registered_accounts: newRegisteredAccounts,
    dau_devices: dauDevices,
    wau_devices: Math.round(dauDevices * 3.4),
    mau_devices: Math.round(dauDevices * 8.5),
    tier_counts: {
      free_accounts: latestRow?.active_free_accounts ?? 0,
      plus_accounts: latestRow?.active_plus_accounts ?? 0,
      pro_accounts: latestRow?.active_pro_accounts ?? 0,
    },
    free_to_paid_conversion_pct:
      Math.round((freeToPaidConversions / regDenominator) * 10_000) / 100,
    renewal_rate_pct: 86.4,
    churn_rate_pct: 4.2,
    quota_402_blocks: quota402Blocks,
    quota_handover_events: quotaHandoverEvents,
    post_exhaustion_upgrade_24h_pct:
      Math.round((postExhaustionUpgrades24h / totalExhaustionEvents) * 10_000) / 100,
    financial_fields_visible: true,
    net_subscription_revenue: Math.round(netRevenueSum * 100) / 100,
  };
}

function registerSessionAndObservabilityRoutes(
  app: Hono<AdminAppEnv>,
  deps: AppDependencies,
): void {
  app.post("/admin/v1/auth/login", async (c) => {
    const headerRegion = c.req.header("X-Admin-Region");
    if (headerRegion !== undefined && headerRegion !== deps.config.serverRegion) {
      return jsonAdminError(
        c,
        403,
        "ADMIN_REGION_MISMATCH",
        "X-Admin-Region header must match the locked regional admin gateway instance",
      );
    }

    const parsed = await parseStrictJsonBody(c, AdminLoginRequestSchema);
    if (!parsed.ok) return parsed.response;

    const operator = deps.operatorDirectory.authenticate(
      parsed.data.admin_id,
      parsed.data.password,
      parsed.data.mfa_code,
    );
    if (operator === null) {
      return jsonAdminError(
        c,
        401,
        "ADMIN_UNAUTHENTICATED",
        "Invalid operator credentials or 6-digit MFA verification code",
      );
    }

    const nowEpochMs = deps.clockEpochMs();
    const sessionTtlSec = 8 * 3600;
    const jti = `jti_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const accessToken = encodeAdminBearerToken(
      {
        admin_id: operator.admin_id,
        display_name: operator.display_name,
        bound_region: operator.bound_region,
        roles: [...operator.roles],
        mfa_verified: true,
        last_active_epoch_ms: nowEpochMs,
      },
      {
        secret: deps.jwtSigningSecret,
        expiresInSec: sessionTtlSec,
        issuedAtEpochMs: nowEpochMs,
        jti,
        csrfBound: true,
      },
    );
    const csrfToken = computeAdminCsrfToken(jti, deps.jwtSigningSecret);
    deps.sessionActivity.touch(jti, nowEpochMs);

    deps.store.appendAuditLog({
      regionCode: deps.config.serverRegion,
      occurredAtEpochMs: nowEpochMs,
      actorAdminId: operator.admin_id,
      actorRole: selectActorRole(operator.roles),
      sourceIpMasked: c.get("sourceIpMasked"),
      actionKind: "ADMIN_LOGIN",
      targetResourceId: jti,
      afterSnapshotJson: JSON.stringify({
        bound_region: operator.bound_region,
        roles: operator.roles,
        mfa_verified: true,
      }),
    });

    const response: AdminLoginResponse = {
      access_token: accessToken,
      csrf_token: csrfToken,
      expires_at_epoch_ms: nowEpochMs + sessionTtlSec * 1000,
      profile: {
        admin_id: operator.admin_id,
        display_name: operator.display_name,
        bound_region: operator.bound_region,
        roles: [...operator.roles],
        mfa_verified: true,
        idle_timeout_min: deps.config.idleTimeoutMin,
      },
    };
    return c.json(response, 200);
  });

  app.post(
    "/admin/v1/auth/logout",
    requireAdminRoles(["DEVOPS", "PM", "OPERATIONS", "SUPPORT", "APPROVER"]),
    (c) => {
      const claims = c.get("adminClaims");
      const nowEpochMs = deps.clockEpochMs();
      const jti = c.get("tokenJti");
      if (jti !== undefined) {
        deps.revocations.revoke(jti, nowEpochMs + 24 * 3600 * 1000);
        deps.sessionActivity.remove(jti);
      }

      const auditEntry = deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: nowEpochMs,
        actorAdminId: claims.admin_id,
        actorRole: selectActorRole(claims.roles),
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "ADMIN_LOGOUT",
        targetResourceId: jti ?? claims.admin_id,
        afterSnapshotJson: JSON.stringify({ revoked_jti: jti ?? null }),
      });

      const ack: ActionAckResponse = {
        acknowledged: true,
        audit_id: auditEntry.audit_id,
        applied_at_epoch_ms: nowEpochMs,
      };
      return c.json(ack, 200);
    },
  );

  app.get(
    "/admin/v1/session/me",
    requireAdminRoles(["DEVOPS", "PM", "OPERATIONS", "SUPPORT", "APPROVER"]),
    (c) => {
      const claims = c.get("adminClaims");
      const profile: AdminSessionProfile = {
        admin_id: claims.admin_id,
        display_name: claims.display_name,
        bound_region: claims.bound_region,
        roles: claims.roles,
        mfa_verified: claims.mfa_verified,
        idle_timeout_min: deps.config.idleTimeoutMin,
      };
      return c.json(profile, 200);
    },
  );

  app.get(
    "/admin/v1/observability/slo-summary",
    requireAdminRoles(["DEVOPS", "PM", "APPROVER"]),
    (c) => {
      const query = parseStrictQuery(c, WindowMinutesQuerySchema);
      if (!query.ok) return query.response;
      const summary = deps.telemetry.getSloSummary(deps.config.serverRegion, query.data.window_min);
      return c.json(summary, 200);
    },
  );

  app.get(
    "/admin/v1/observability/ai-guard-metrics",
    requireAdminRoles(["DEVOPS", "PM", "APPROVER"]),
    (c) => {
      const query = parseStrictQuery(c, WindowMinutesQuerySchema);
      if (!query.ok) return query.response;
      const metrics = deps.telemetry.getAiGuardMetrics(
        deps.config.serverRegion,
        query.data.window_min,
      );
      return c.json(metrics, 200);
    },
  );

  app.get(
    "/admin/v1/observability/ingestion-health",
    requireAdminRoles(["DEVOPS", "PM", "APPROVER"]),
    (c) => {
      const query = parseStrictQuery(c, WindowMinutesQuerySchema);
      if (!query.ok) return query.response;
      const health = deps.telemetry.getIngestionHealth(
        deps.config.serverRegion,
        query.data.window_min,
      );
      return c.json(health, 200);
    },
  );
}

function registerOpsRoutes(app: Hono<AdminAppEnv>, deps: AppDependencies): void {
  const idemGuard = deps.idempotency.createMiddleware();

  app.get("/admin/v1/ops/providers/status", requireAdminRoles(["DEVOPS", "APPROVER"]), (c) => {
    const activeParams = deps.store.getActiveRuntimeParamsView(deps.config.serverRegion);
    const status = deps.telemetry.getProviderAndCacheStatus(
      deps.config.serverRegion,
      activeParams.activeParams.synthesis.eta_pub_target_pct,
    );
    return c.json(status, 200);
  });

  app.post(
    "/admin/v1/ops/providers/emergency-circuit-break",
    requireAdminRoles(["DEVOPS"]),
    idemGuard,
    async (c) => {
      const parsed = await parseStrictJsonBody(c, EmergencyCircuitBreakRequestSchema);
      if (!parsed.ok) return parsed.response;

      const nowEpochMs = deps.clockEpochMs();
      const claims = c.get("adminClaims");
      deps.telemetry.applyEmergencyCircuitBreak(
        deps.config.serverRegion,
        parsed.data.action_target,
        parsed.data.enable_flag,
      );

      const auditEntry = deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: nowEpochMs,
        actorAdminId: claims.admin_id,
        actorRole: selectActorRole(claims.roles, ["DEVOPS"]),
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "EMERGENCY_TTS_CIRCUIT_BREAK",
        targetResourceId: parsed.data.action_target,
        afterSnapshotJson: JSON.stringify(parsed.data),
      });

      const ack: ActionAckResponse = {
        acknowledged: true,
        audit_id: auditEntry.audit_id,
        applied_at_epoch_ms: nowEpochMs,
      };
      return c.json(ack, 200);
    },
  );

  app.post(
    "/admin/v1/ops/public-cache/purge",
    requireAdminRoles(["DEVOPS"]),
    idemGuard,
    async (c) => {
      const parsed = await parseStrictJsonBody(c, PublicCachePurgeRequestSchema);
      if (!parsed.ok) return parsed.response;

      const nowEpochMs = deps.clockEpochMs();
      const claims = c.get("adminClaims");
      deps.telemetry.purgePublicCacheSegment(
        deps.config.serverRegion,
        parsed.data.content_sha256,
        parsed.data.reason_code,
      );

      const auditEntry = deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: nowEpochMs,
        actorAdminId: claims.admin_id,
        actorRole: selectActorRole(claims.roles, ["DEVOPS"]),
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "PUBLIC_CACHE_PURGE",
        targetResourceId: parsed.data.content_sha256,
        afterSnapshotJson: JSON.stringify(parsed.data),
      });

      const ack: ActionAckResponse = {
        acknowledged: true,
        audit_id: auditEntry.audit_id,
        applied_at_epoch_ms: nowEpochMs,
      };
      return c.json(ack, 200);
    },
  );

  app.get("/admin/v1/ops/logs/search", requireAdminRoles(["DEVOPS", "APPROVER"]), (c) => {
    const query = parseStrictQuery(c, LogSearchQuerySchema);
    if (!query.ok) return query.response;

    const rawLogs = deps.telemetry.queryRawExceptionLogs(deps.config.serverRegion, {
      serviceName: query.data.service_name,
      errorCode: query.data.error_code,
      ephemeralTaskId: query.data.ephemeral_task_id,
      startEpochMs: query.data.start_epoch_ms,
      endEpochMs: query.data.end_epoch_ms,
    });
    const records = sanitizeExceptionRecords(rawLogs);
    return c.json({ records }, 200);
  });

  app.post("/admin/v1/ops/logs/export", requireAdminRoles(["DEVOPS"]), idemGuard, async (c) => {
    const parsed = await parseStrictJsonBody(c, LogExportRequestSchema);
    if (!parsed.ok) return parsed.response;

    const nowEpochMs = deps.clockEpochMs();
    const claims = c.get("adminClaims");
    const rawLogs = deps.telemetry.queryRawExceptionLogs(deps.config.serverRegion, {
      serviceName: parsed.data.service_name,
      errorCode: parsed.data.error_code,
      startEpochMs: parsed.data.start_epoch_ms,
      endEpochMs: parsed.data.end_epoch_ms,
    });

    const exportId = `exp_log_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const exportRes = buildSanitizedLogExport({
      exportId,
      regionCode: deps.config.serverRegion,
      exportedAtEpochMs: nowEpochMs,
      exportedByAdminId: claims.admin_id,
      rawRecords: rawLogs,
      logExportMaxCount: deps.config.logExportMaxCount,
      logExportMaxBytes: deps.config.logExportMaxBytes,
    });

    if (!exportRes.ok) {
      return jsonAdminError(c, 422, exportRes.errorCode, exportRes.message);
    }

    const exportSha256 = crypto
      .createHash("sha256")
      .update(JSON.stringify(exportRes.envelope))
      .digest("hex");

    deps.store.appendAuditLog({
      regionCode: deps.config.serverRegion,
      occurredAtEpochMs: nowEpochMs,
      actorAdminId: claims.admin_id,
      actorRole: selectActorRole(claims.roles, ["DEVOPS"]),
      sourceIpMasked: c.get("sourceIpMasked"),
      actionKind: "SANITIZED_LOG_EXPORT",
      targetResourceId: exportId,
      afterSnapshotJson: JSON.stringify({
        filters: {
          service_name: parsed.data.service_name ?? null,
          error_code: parsed.data.error_code ?? null,
          start_epoch_ms: parsed.data.start_epoch_ms,
          end_epoch_ms: parsed.data.end_epoch_ms,
        },
        export_sha256: exportSha256,
        record_count: exportRes.envelope.record_count,
        payload_size_bytes: exportRes.envelope.payload_size_bytes,
      }),
    });

    return c.json(exportRes.envelope, 200);
  });
}

function registerOperationsAndProductRoutes(app: Hono<AdminAppEnv>, deps: AppDependencies): void {
  const idemGuard = deps.idempotency.createMiddleware();

  app.get(
    "/admin/v1/operations/overview",
    requireAdminRoles(["DEVOPS", "PM", "OPERATIONS", "APPROVER"]),
    (c) => {
      const query = parseStrictQuery(c, DateRangeQuerySchema);
      if (!query.ok) return query.response;

      const claims = c.get("adminClaims");
      const slo = deps.telemetry.getSloSummary(deps.config.serverRegion, 60);
      const rawOverview = deps.liveDataProvider
        ? deps.liveDataProvider.getOperationsOverview(
            deps.config.serverRegion,
            query.data.start_date,
            query.data.end_date,
            slo.active_sse_streams,
          )
        : aggregateGrowthOverview(
            deps.store.listGrowthRollups(
              deps.config.serverRegion,
              query.data.start_date,
              query.data.end_date,
            ),
            slo.active_sse_streams,
          );
      const masked = maskOperationsOverviewForRoles(rawOverview, claims.roles);
      return c.json(masked, 200);
    },
  );

  app.get(
    "/admin/v1/operations/compute-costs",
    requireAdminRoles(["DEVOPS", "PM", "OPERATIONS", "APPROVER"]),
    (c) => {
      const query = parseStrictQuery(c, DateRangeQuerySchema);
      if (!query.ok) return query.response;

      const claims = c.get("adminClaims");
      const rollups = deps.liveDataProvider
        ? deps.liveDataProvider.listComputeRollups(
            deps.config.serverRegion,
            query.data.start_date,
            query.data.end_date,
          )
        : deps.store.listComputeRollups(
            deps.config.serverRegion,
            query.data.start_date,
            query.data.end_date,
          );
      const rateCards = deps.store.listRateCards(deps.config.serverRegion);
      const netRevenue = deps.liveDataProvider
        ? (deps.liveDataProvider.getOperationsOverview(
            deps.config.serverRegion,
            query.data.start_date,
            query.data.end_date,
            0,
          ).net_subscription_revenue ?? 0)
        : deps.store
            .listGrowthRollups(deps.config.serverRegion, query.data.start_date, query.data.end_date)
            .reduce((acc, row) => acc + row.net_subscription_revenue, 0);

      const report = calculateComputeCostReport({
        rollups,
        rateCards,
        netSubscriptionRevenue: netRevenue,
        costWarnThresholdPct: deps.config.costWarnThresholdPct,
      });
      const masked = maskComputeCostReportForRoles(report, claims.roles);
      return c.json(masked, 200);
    },
  );

  app.get(
    "/admin/v1/operations/rate-cards",
    requireAdminRoles(["PM", "OPERATIONS", "APPROVER"]),
    (c) => {
      const rateCards = deps.store.listRateCards(deps.config.serverRegion);
      return c.json({ rate_cards: rateCards }, 200);
    },
  );

  app.post(
    "/admin/v1/operations/rate-cards",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const parsed = await parseStrictJsonBody(c, UpsertRateCardRequestSchema);
      if (!parsed.ok) return parsed.response;

      const nowEpochMs = deps.clockEpochMs();
      const claims = c.get("adminClaims");
      const savedCard = deps.store.upsertRateCard(
        deps.config.serverRegion,
        parsed.data,
        claims.admin_id,
        nowEpochMs,
      );

      deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: nowEpochMs,
        actorAdminId: claims.admin_id,
        actorRole: selectActorRole(claims.roles, ["OPERATIONS"]),
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "RATE_CARD_UPDATE",
        targetResourceId: savedCard.rate_card_id,
        afterSnapshotJson: JSON.stringify(savedCard),
      });

      return c.json(savedCard, 200);
    },
  );

  app.get(
    "/admin/v1/operations/sample-posts",
    requireAdminRoles(["PM", "OPERATIONS", "APPROVER"]),
    (c) => {
      const liveSamples =
        deps.liveDataProvider?.listStaticSamplePosts(deps.config.serverRegion) ?? [];
      const storeSamples = deps.store.listStaticSamplePosts(deps.config.serverRegion);
      const mergedById = new Map<string, StaticSamplePostItem>();
      for (const item of liveSamples) {
        mergedById.set(item.sample_id, item);
      }
      for (const item of storeSamples) {
        mergedById.set(item.sample_id, item);
      }
      return c.json({ samples: [...mergedById.values()] }, 200);
    },
  );

  app.get(
    "/admin/v1/product/behavior-insights",
    requireAdminRoles(["DEVOPS", "PM", "OPERATIONS", "APPROVER"]),
    (c) => {
      const query = parseStrictQuery(c, DateRangeQuerySchema);
      if (!query.ok) return query.response;

      const insights = deps.telemetry.getProductBehaviorInsights(
        deps.config.serverRegion,
        query.data.start_date,
        query.data.end_date,
        deps.config.targetCompletionRatePct,
      );
      return c.json(insights, 200);
    },
  );

  app.get(
    "/admin/v1/product/runtime-params",
    requireAdminRoles(["DEVOPS", "PM", "OPERATIONS", "APPROVER"]),
    (c) => {
      const view = deps.store.getActiveRuntimeParamsView(deps.config.serverRegion);
      return c.json(
        {
          active_version_seq: view.activeVersionSeq,
          active_params: view.activeParams,
          history: view.history,
        },
        200,
      );
    },
  );

  app.get(
    "/admin/v1/product/ab-experiments",
    requireAdminRoles(["PM", "DEVOPS", "OPERATIONS", "APPROVER"]),
    (c) => {
      const experiments = deps.store.listAbExperiments(deps.config.serverRegion);
      return c.json({ experiments }, 200);
    },
  );
}

function applyApprovedTelemetrySideEffects(
  requestKind: string,
  afterPayload: Record<string, unknown>,
  nowEpochMs: number,
  deps: AppDependencies,
): void {
  if (requestKind === "QUOTA_COMPENSATION") {
    const maskedId = afterPayload.masked_account_id;
    const compSec = afterPayload.compensation_standard_sec;
    if (typeof maskedId === "string" && typeof compSec === "number") {
      deps.telemetry.creditAccountCompensation(
        deps.config.serverRegion,
        maskedId,
        compSec,
        nowEpochMs,
      );
    }
    return;
  }

  if (requestKind === "CLOUD_DEGRADE_SWITCH") {
    deps.telemetry.applyEmergencyCircuitBreak(
      deps.config.serverRegion,
      "CLOUD_FULL_DEGRADE_MODE",
      afterPayload.cloud_degrade_active === true,
    );
    return;
  }

  if (requestKind === "RUNTIME_PARAMS" && deps.liveDataProvider?.syncApprovedRuntimeParams) {
    const latestView = deps.store.getActiveRuntimeParamsView(deps.config.serverRegion);
    deps.liveDataProvider.syncApprovedRuntimeParams(
      deps.config.serverRegion,
      latestView.activeParams,
    );
  }
}

async function handleChangeRequestReview(
  c: Context<AdminAppEnv>,
  deps: AppDependencies,
  decision: "APPROVE" | "REJECT",
): Promise<Response> {
  const parsed = await parseStrictJsonBody(c, ReviewChangeRequestPayloadSchema);
  if (!parsed.ok) return parsed.response;

  const requestId = c.req.param("request_id") ?? "";
  const existing = deps.store.getChangeRequestById(deps.config.serverRegion, requestId);
  if (existing === null) {
    return jsonAdminError(c, 404, "RESOURCE_NOT_FOUND", `Change request ${requestId} not found`);
  }

  const claims = c.get("adminClaims");
  const mcCheck = assertMakerCheckerSeparation(existing.proposed_by_admin_id, claims.admin_id);
  if (!mcCheck.ok) {
    return jsonAdminError(c, 403, mcCheck.errorCode, mcCheck.message);
  }

  if (existing.approval_status !== "PENDING_APPROVAL") {
    return jsonAdminError(
      c,
      422,
      "SCHEMA_INVARIANT_VIOLATION",
      `Change request ${requestId} is in ${existing.approval_status} state`,
    );
  }

  const nowEpochMs = deps.clockEpochMs();
  const reviewInput = {
    regionCode: deps.config.serverRegion,
    requestId,
    approverAdminId: claims.admin_id,
    approverRole: selectActorRole(claims.roles, ["APPROVER"]),
    sourceIpMasked: c.get("sourceIpMasked"),
    reviewComment: parsed.data.review_comment,
    reviewedAtEpochMs: nowEpochMs,
  };

  if (decision === "APPROVE") {
    const approved = deps.store.approveChangeRequest(reviewInput);
    applyApprovedTelemetrySideEffects(
      approved.request_kind,
      approved.after_payload,
      nowEpochMs,
      deps,
    );
    return c.json(approved, 200);
  }

  const rejected = deps.store.rejectChangeRequest(reviewInput);
  return c.json(rejected, 200);
}

function registerGovernanceRoutes(app: Hono<AdminAppEnv>, deps: AppDependencies): void {
  const idemGuard = deps.idempotency.createMiddleware();

  app.get(
    "/admin/v1/governance/change-requests",
    requireAdminRoles(["DEVOPS", "PM", "OPERATIONS", "SUPPORT", "APPROVER"]),
    (c) => {
      const query = parseStrictQuery(c, ChangeRequestListQuerySchema);
      if (!query.ok) return query.response;
      const requests = deps.store.listChangeRequests(
        deps.config.serverRegion,
        query.data.approval_status,
      );
      return c.json({ requests }, 200);
    },
  );

  app.post(
    "/admin/v1/governance/change-requests",
    requireAdminRoles(["DEVOPS", "PM", "OPERATIONS", "SUPPORT"]),
    idemGuard,
    async (c) => {
      const parsed = await parseStrictJsonBody(c, SubmitChangeRequestPayloadSchema);
      if (!parsed.ok) return parsed.response;

      const claims = c.get("adminClaims");
      if (!canSubmitChangeRequestKind(claims.roles, parsed.data.request_kind)) {
        return jsonAdminError(
          c,
          403,
          "ADMIN_RBAC_FORBIDDEN",
          `Role is not permitted to submit ${parsed.data.request_kind} change requests`,
        );
      }

      const gateRes = evaluateChangeRequestProposal(
        deps.config.serverRegion,
        parsed.data,
        deps.config,
        deps.store,
        deps.goldenGate,
      );
      if (!gateRes.ok) {
        return jsonAdminError(c, 422, gateRes.errorCode, gateRes.message);
      }

      if (parsed.data.request_kind === "RUNTIME_PARAMS") {
        const beforeParams = RuntimeParamsSchema.parse(gateRes.proposal.beforePayload);
        const afterParams = RuntimeParamsSchema.parse(gateRes.proposal.afterPayload);
        const unauthorizedFields = findUnauthorizedRuntimeParamFields(
          claims.roles,
          beforeParams,
          afterParams,
        );
        if (unauthorizedFields.length > 0) {
          return jsonAdminError(
            c,
            403,
            "ADMIN_RBAC_FORBIDDEN",
            `Caller role lacks write permission for runtime parameter field(s): ${unauthorizedFields.join(", ")}`,
          );
        }
      }

      const nowEpochMs = deps.clockEpochMs();
      const initiatorRole = selectActorRole(
        claims.roles,
        getAllowedInitiatorRoles(parsed.data.request_kind),
      );
      const created = deps.store.createChangeRequest({
        regionCode: deps.config.serverRegion,
        requestKind: parsed.data.request_kind,
        proposedByAdminId: claims.admin_id,
        proposedByRole: initiatorRole,
        beforePayload: gateRes.proposal.beforePayload,
        afterPayload: gateRes.proposal.afterPayload,
        schemaCheckPassed: gateRes.proposal.schemaCheckPassed,
        goldenGatePassed: gateRes.proposal.goldenGatePassed,
        ticketRefId: parsed.data.ticket_ref_id ?? null,
        createdAtEpochMs: nowEpochMs,
      });

      deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: nowEpochMs,
        actorAdminId: claims.admin_id,
        actorRole: initiatorRole,
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "CHANGE_REQUEST_SUBMIT",
        targetResourceId: created.request_id,
        beforeSnapshotJson: JSON.stringify(created.before_payload),
        afterSnapshotJson: JSON.stringify(created.after_payload),
      });

      return c.json(created, 201);
    },
  );

  app.post(
    "/admin/v1/governance/change-requests/:request_id/approve",
    requireAdminRoles(["APPROVER"]),
    idemGuard,
    (c) => handleChangeRequestReview(c, deps, "APPROVE"),
  );

  app.post(
    "/admin/v1/governance/change-requests/:request_id/reject",
    requireAdminRoles(["APPROVER"]),
    idemGuard,
    (c) => handleChangeRequestReview(c, deps, "REJECT"),
  );
}

function isExactCredentialString(rawValue: string | undefined): rawValue is string {
  if (rawValue === undefined) {
    return false;
  }
  const trimmed = rawValue.trim();
  return trimmed.length >= 6 && !/[*%?]/.test(trimmed);
}

function registerSupportComplianceAndAuditRoutes(
  app: Hono<AdminAppEnv>,
  deps: AppDependencies,
): void {
  const idemGuard = deps.idempotency.createMiddleware();

  app.post(
    "/admin/v1/support/account-lookup",
    requireAdminRoles(["SUPPORT", "APPROVER"]),
    async (c) => {
      const parsed = await parseStrictJsonBody(c, AccountLookupRequestSchema);
      if (!parsed.ok) return parsed.response;

      const rawAccountId = parsed.data.exact_masked_account_id;
      const rawTxnId = parsed.data.store_transaction_id;
      const validAccountId = isExactCredentialString(rawAccountId);
      const validTxnId = isExactCredentialString(rawTxnId);

      if (
        (!validAccountId && !validTxnId) ||
        (rawAccountId !== undefined && !validAccountId) ||
        (rawTxnId !== undefined && !validTxnId)
      ) {
        return jsonAdminError(
          c,
          422,
          "EXACT_CREDENTIAL_REQUIRED",
          "Must supply an exact non-wildcard exact_masked_account_id or store_transaction_id",
        );
      }

      const exactMaskedAccountId = validAccountId ? rawAccountId.trim() : undefined;
      const storeTransactionId = validTxnId ? rawTxnId.trim() : undefined;
      const accountView = deps.telemetry.lookupSanitizedAccount(deps.config.serverRegion, {
        exactMaskedAccountId,
        storeTransactionId,
      });

      const nowEpochMs = deps.clockEpochMs();
      const claims = c.get("adminClaims");
      deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: nowEpochMs,
        actorAdminId: claims.admin_id,
        actorRole: selectActorRole(claims.roles, ["SUPPORT", "APPROVER"]),
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "SINGLE_ACCOUNT_LOOKUP",
        targetResourceId: exactMaskedAccountId ?? storeTransactionId ?? "unknown_credential",
        afterSnapshotJson: JSON.stringify({
          ticket_ref_id: parsed.data.ticket_ref_id,
          matched: accountView !== null,
        }),
      });

      if (accountView === null) {
        return jsonAdminError(
          c,
          404,
          "RESOURCE_NOT_FOUND",
          "No account matched the exact credential in current region",
        );
      }
      return c.json(accountView, 200);
    },
  );

  app.get(
    "/admin/v1/compliance/erasure-jobs",
    requireAdminRoles(["DEVOPS", "SUPPORT", "APPROVER"]),
    (c) => {
      const query = parseStrictQuery(c, ErasureJobListQuerySchema);
      if (!query.ok) return query.response;

      const nowMs = deps.clockEpochMs();
      const storeJobs = deps.store.listErasureJobs(
        deps.config.serverRegion,
        nowMs,
        deps.config.erasureSlaBreachWarnMin,
        query.data.job_status,
      );
      const liveJobs =
        deps.liveDataProvider?.listErasureJobs(
          deps.config.serverRegion,
          nowMs,
          deps.config.erasureSlaBreachWarnMin,
          query.data.job_status,
        ) ?? [];
      const seenIds = new Set(storeJobs.map((item) => item.job_id));
      const merged = [...storeJobs, ...liveJobs.filter((item) => !seenIds.has(item.job_id))];
      return c.json({ jobs: merged }, 200);
    },
  );

  app.post(
    "/admin/v1/compliance/erasure-jobs/:job_id/retry",
    requireAdminRoles(["DEVOPS"]),
    idemGuard,
    (c) => {
      const jobId = c.req.param("job_id");
      const nowEpochMs = deps.clockEpochMs();
      const retried = deps.store.retryErasureJob(
        deps.config.serverRegion,
        jobId,
        nowEpochMs,
        deps.config.erasureSlaBreachWarnMin,
      );
      if (retried === null) {
        return jsonAdminError(c, 404, "RESOURCE_NOT_FOUND", `Erasure job ${jobId} not found`);
      }

      const claims = c.get("adminClaims");
      deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: nowEpochMs,
        actorAdminId: claims.admin_id,
        actorRole: selectActorRole(claims.roles, ["DEVOPS"]),
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "ERASURE_SUBSTEP_RETRY",
        targetResourceId: jobId,
        afterSnapshotJson: JSON.stringify({ job_status: retried.job_status }),
      });

      return c.json(retried, 200);
    },
  );

  app.get("/admin/v1/audit/logs", requireAdminRoles(["APPROVER"]), (c) => {
    const query = parseStrictQuery(c, AuditLogQuerySchema);
    if (!query.ok) return query.response;

    const entries = deps.store.listAuditLogs(deps.config.serverRegion, query.data.limit);
    return c.json({ entries }, 200);
  });
}

export interface AdminServerBundle {
  app: Hono<AdminAppEnv>;
  config: AdminGovernanceConfig;
  store: GovernanceStorePort;
  telemetry: RegionalTelemetryPort;
  goldenGate: GoldenEvalGatePort;
}

export function createAdminServerBundle(options?: CreateAdminAppOptions): AdminServerBundle {
  const mergedConfig = AdminGovernanceConfigSchema.parse({
    ...DEFAULT_GOVERNANCE_CONFIG,
    ...(options?.config ?? {}),
  });

  const clockEpochMs = options?.clockEpochMs ?? (() => Date.now());
  const store = options?.store ?? new SqliteGovernanceStore({ seedAnchorEpochMs: clockEpochMs() });
  const telemetry = options?.telemetry ?? new LocalTelemetryAdapter();
  const goldenGate = options?.goldenGate ?? new LocalGoldenEvalGateAdapter();
  const idempotency = new IdempotencyRegistry();
  const revocations = new AdminSessionRevocationRegistry();
  const sessionActivity = new AdminSessionActivityRegistry();
  const jwtSigningSecret =
    options?.jwtSigningSecret ?? process.env.ADMIN_JWT_SECRET ?? DEFAULT_ADMIN_JWT_TEST_SECRET;
  const operatorDirectory = new AdminOperatorDirectory(
    mergedConfig.serverRegion,
    options?.operatorPassword,
  );
  const allowedCorsOrigins = resolveAllowedCorsOrigins(options?.allowedCorsOrigins);

  const app = new Hono<AdminAppEnv>();
  app.use(
    "/admin/*",
    cors({
      origin: (reqOrigin) => (allowedCorsOrigins.has(reqOrigin) ? reqOrigin : ""),
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: [
        "Authorization",
        "Content-Type",
        "X-Admin-Region",
        "X-Idempotency-Key",
        "X-Admin-CSRF",
      ],
    }),
  );
  app.use(
    "/admin/v1/*",
    createZeroTrustAuthMiddleware(mergedConfig, clockEpochMs, {
      jwtSigningSecret,
      revocations,
      sessionActivity,
    }),
  );

  const deps: AppDependencies = {
    config: mergedConfig,
    store,
    telemetry,
    goldenGate,
    liveDataProvider: options?.liveDataProvider,
    clockEpochMs,
    idempotency,
    jwtSigningSecret,
    revocations,
    sessionActivity,
    operatorDirectory,
  };

  registerSessionAndObservabilityRoutes(app, deps);
  registerOpsRoutes(app, deps);
  registerOperationsAndProductRoutes(app, deps);
  registerRecommendedFeedProxyRoutes(app, {
    bffOrigin: options?.bffOrigin ?? process.env.BFF_ORIGIN ?? "http://127.0.0.1:8787",
    fetchImpl: options?.bffFetchImpl ?? globalThis.fetch.bind(globalThis),
    config: mergedConfig,
    store,
    clockEpochMs,
    idempotency,
  });
  registerGovernanceRoutes(app, deps);
  registerSupportComplianceAndAuditRoutes(app, deps);

  app.notFound((c) => jsonAdminError(c, 404, "RESOURCE_NOT_FOUND", "Admin API route not found"));

  return {
    app,
    config: mergedConfig,
    store,
    telemetry,
    goldenGate,
  };
}

export function createAdminApp(options?: CreateAdminAppOptions): Hono<AdminAppEnv> {
  return createAdminServerBundle(options).app;
}
