import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import {
  type OpsConfig,
  OpsConfigSchema,
  type QuotasConfig,
  QuotasConfigSchema,
} from "@pcr/config-schema";
import {
  ADMIN_ROUTE_BY_ID,
  type AdminFeedbackUpdateRequest,
  type AdminPasskeyAuthRequest,
  type AdminPasskeyReauthRequest,
  type AdminRoleSwitchRequest,
  AdminSessionProfileSchema,
  type ApiRouteSpec,
  type BatchCompensationRequest,
  BatchCompensationRequestSchema,
  type BatchCompensationResponse,
  BatchCompensationResponseSchema,
  ConfigCanaryPublishRequestSchema,
  type ErrorCode,
  type FeedbackStatus,
  FeedbackStatusSchema,
  PROBE_ROUTE_BY_ID,
  type RegionCode,
  RegionCodeSchema,
  type SupportCodeLookupRequest,
} from "@pcr/contracts";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  ADMIN_ROUTE_PERMISSIONS,
  type AdminAccountRecord,
  AdminAlertNotifier,
  AdminAuditLogger,
  AdminAuthError,
  AdminLimitedDbGuard,
  type AdminPasskeyCredential,
  type AdminRoutePermissionRule,
  type AdminSessionRecord,
  type AlertChannelPort,
  assertAllAdminRoutesRegistered,
  evaluateRouteAccess,
  formatAdminRouteKey,
  InMemoryAlertChannel,
  PasskeyAuthService,
  RecoveryCodeService,
} from "../modules/admin/index.ts";
import { ConfigReleaseService, type TrustedEd25519Key } from "../modules/config-release/index.ts";
import { scrubSecrets } from "../modules/llm-substrate/index.ts";
import {
  CnComplianceComplaintsService,
  FeedbackService,
  IncidentClosureService,
  type ListFeedbackFilter,
  OpsClosureError,
  PublicCacheDenylistService,
  RecommendedFeedAdminService,
  type RecommendedFeedWarmupPort,
} from "../modules/ops-closure/index.ts";
import { computeRemainingMc } from "../modules/quota/index.ts";
import { RuntimeFlagService } from "../modules/runtime-flags/index.ts";
import {
  createContractRoute,
  createOpenApiServerApp,
  type DualDomainCacheRepository,
  InMemoryRedisAdapter,
  InMemoryServerDatabase,
  jsonContractOk,
  loadRegionConfigSet,
  type RedisClientPort,
  type ServerDatabasePort,
  type ServerOpenApiApp,
} from "../platform/index.ts";
import {
  type AdminOpsRouteDeps,
  createAdminSessionGuard,
  executeVerifiedConfigPublish,
  mapOpsRouteError,
  registerAdminOpsClosureRoutes,
} from "./admin-ops-routes.ts";

const DEFAULT_ADMIN_PORT = 8791;
const MAX_ERROR_MESSAGE_CHARS = 500;
const DEFAULT_DEV_AUDIT_HMAC_SECRET = "local-dev-admin-audit-hmac-secret-change-me";
const DEFAULT_DEV_RP_ID = "admin.pcr.local";
const DEFAULT_DEV_ORIGIN = "https://admin.pcr.local";

export class AdminProductionStartupConfigError extends Error {
  readonly errorCode = "ADMIN_PRODUCTION_STARTUP_CONFIG_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "AdminProductionStartupConfigError";
  }
}

export interface ComplianceRecordItem {
  readonly record_id: string;
  readonly region_code: "CN-Region";
  readonly category: string;
  readonly content_sha256: string;
  readonly decision: string;
  readonly created_at_epoch_ms: number;
}

export interface CreateAdminApiOptions {
  readonly regionCode?: RegionCode;
  readonly serviceVersion?: string;
  readonly rpId?: string;
  readonly origin?: string;
  readonly auditHmacSecret?: string;
  readonly db?: ServerDatabasePort;
  readonly redis?: RedisClientPort;
  readonly cacheRepo?: DualDomainCacheRepository;
  readonly alertChannels?: readonly AlertChannelPort[];
  readonly recoveryCodeService?: RecoveryCodeService;
  readonly configReleaseService?: ConfigReleaseService;
  readonly configBundleSigningKeys?: readonly TrustedEd25519Key[];
  readonly gateAttestationPublicKeys?: readonly TrustedEd25519Key[];
  readonly initialActiveConfigVersion?: string;
  readonly runtimeFlagService?: RuntimeFlagService;
  readonly incidentService?: IncidentClosureService;
  readonly publicCacheDenylistService?: PublicCacheDenylistService;
  readonly complaintsService?: CnComplianceComplaintsService;
  readonly feedbackService?: FeedbackService;
  readonly recommendedFeedService?: RecommendedFeedAdminService;
  readonly recommendedFeedWarmupPort?: RecommendedFeedWarmupPort;
  readonly initialAdmins?: readonly AdminAccountRecord[];
  readonly initialCredentials?: readonly AdminPasskeyCredential[];
  readonly opsConfigOverrides?: Partial<OpsConfig>;
  readonly quotasConfigOverrides?: Partial<QuotasConfig>;
  readonly resolveUserIdByAccountScopeHash?: (accountScopeHash: string) => Promise<string | null>;
  readonly complianceInterceptions?: readonly ComplianceRecordItem[];
  readonly complianceComplaints?: readonly ComplianceRecordItem[];
  readonly permissionRules?: readonly AdminRoutePermissionRule[];
  readonly routeExtensions?: (app: Hono) => void;
  readonly nowMs?: () => number;
}

export interface StartAdminApiServerOptions extends CreateAdminApiOptions {
  readonly host?: string;
  readonly port?: number;
}

const ChallengeRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    purpose: z.enum(["login", "reauth"]).default("login"),
  })
  .strict();
type ChallengeRequest = z.infer<typeof ChallengeRequestSchema>;

const RecoveryBindPasskeyRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    admin_id: z.string().min(1).max(128),
    recovery_code: z.string().min(8).max(64),
    new_credential: z
      .object({
        credential_id: z.string().min(1).max(256),
        algorithm: z.enum(["Ed25519", "ES256"]),
        public_key_pem: z.string().min(32).max(4096),
      })
      .strict(),
    reason: z.string().min(4).max(500),
  })
  .strict();
type RecoveryBindPasskeyRequest = z.infer<typeof RecoveryBindPasskeyRequestSchema>;

const ApprovalActionRequestSchema = z
  .object({
    reason: z.string().min(4).max(500),
    reauth_token_id: z.string().min(4).max(128),
  })
  .strict();
type ApprovalActionRequest = z.infer<typeof ApprovalActionRequestSchema>;

function isProductionRuntimeEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const appEnv = env.APP_ENV?.trim().toLowerCase();
  return nodeEnv === "production" || appEnv === "production";
}

function isStrictHttpsOrigin(rawOrigin: string | undefined): boolean {
  const trimmed = rawOrigin?.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.origin === trimmed;
  } catch {
    return false;
  }
}

function collectAdminProductionViolations(options: CreateAdminApiOptions): string[] {
  const violations: string[] = [];
  const trimmedSecret = options.auditHmacSecret?.trim() ?? "";
  if (trimmedSecret.length < 16 || trimmedSecret === DEFAULT_DEV_AUDIT_HMAC_SECRET) {
    violations.push("missing_or_weak:auditHmacSecret");
  }
  if (!options.rpId?.trim()) {
    violations.push("missing:rpId");
  }
  if (!isStrictHttpsOrigin(options.origin)) {
    violations.push("missing_or_insecure:origin");
  }
  if (options.db === undefined) {
    violations.push("missing:db");
  }
  if (!options.alertChannels || options.alertChannels.length === 0) {
    violations.push("missing:alertChannels");
  }
  return violations;
}

export function validateAdminProductionStartupConfig(
  options: CreateAdminApiOptions,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isProductionRuntimeEnv(env)) {
    return;
  }
  const violations = collectAdminProductionViolations(options);
  if (violations.length > 0) {
    throw new AdminProductionStartupConfigError(
      `ADMIN_PRODUCTION_STARTUP_CONFIG_INVALID: ${violations.join(", ")}`,
    );
  }
}

function resolveRegionCode(explicitRegion: RegionCode | undefined): RegionCode {
  if (explicitRegion !== undefined) {
    return explicitRegion;
  }
  const envRegion = process.env.PCR_DEPLOY_REGION?.trim();
  return envRegion ? RegionCodeSchema.parse(envRegion) : "Global-Region";
}

function resolveRegionalPolicies(
  regionCode: RegionCode,
  opsOverrides: Partial<OpsConfig> | undefined,
  quotasOverrides: Partial<QuotasConfig> | undefined,
): { readonly ops: OpsConfig; readonly quotas: QuotasConfig } {
  const loaded = loadRegionConfigSet(regionCode);
  const ops = OpsConfigSchema.parse({
    ...loaded.ops,
    ...(opsOverrides ?? {}),
    region_code: regionCode,
  });
  const quotas = QuotasConfigSchema.parse({
    ...loaded.quotas,
    ...(quotasOverrides ?? {}),
    region_code: regionCode,
  });
  return { ops, quotas };
}

function makeTraceId(): string {
  return `trc_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

function jsonAdminError(
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 422 | 503,
  errorCode: ErrorCode,
  message: string,
): Response {
  const safeMsg = scrubSecrets(message).slice(0, MAX_ERROR_MESSAGE_CHARS);
  return c.json(
    {
      error_code: errorCode,
      message: safeMsg.length > 0 ? safeMsg : "Request rejected",
      trace_id: makeTraceId(),
    },
    status,
  );
}

function mapAdminAuthError(c: Context, err: unknown): Response {
  if (err instanceof AdminAuthError) {
    return jsonAdminError(c, err.statusCode, err.errorCode, err.message);
  }
  return jsonAdminError(c, 503, "ADMIN_UNAUTHENTICATED", "Admin service temporarily unavailable");
}

function createAdminRegionHeaderGuard(deployedRegion: RegionCode): MiddlewareHandler {
  return async (c, next) => {
    const headerErr = verifyRegionHeader(c, deployedRegion);
    if (headerErr !== null) {
      return headerErr;
    }
    await next();
    return undefined;
  };
}

function extractBearerToken(headers: Headers): string | null {
  const raw = headers.get("authorization");
  if (!raw) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1] ?? null;
}

function verifyRegionHeader(c: Context, deployedRegion: RegionCode): Response | null {
  const headerRegion = c.req.raw.headers.get("x-admin-region")?.trim();
  if (headerRegion && headerRegion !== deployedRegion) {
    return jsonAdminError(
      c,
      403,
      "ADMIN_REGION_MISMATCH",
      `Header X-Admin-Region ${headerRegion} does not match deployed region ${deployedRegion}`,
    );
  }
  return null;
}

function computeMaskedAccountId(auditHmacSecret: string, userId: string): string {
  const hex = crypto
    .createHmac("sha256", auditHmacSecret)
    .update(`masked:${userId}`, "utf8")
    .digest("hex");
  return `acct_${hex.slice(0, 16)}`;
}

function formatUtcDateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

type CompensationIdempotencyRecord =
  | {
      readonly status: "IN_FLIGHT";
      readonly fingerprint: string;
      readonly promise: Promise<BatchCompensationResponse>;
    }
  | {
      readonly status: "COMPLETED";
      readonly fingerprint: string;
      readonly response: BatchCompensationResponse;
    }
  | {
      readonly status: "PENDING_APPROVAL";
      readonly fingerprint: string;
      readonly approvalId: string;
      readonly expiresAtEpochMs: number;
      readonly auditId: string;
    };

interface AdminRuntimeContext {
  readonly regionCode: RegionCode;
  readonly version: string;
  readonly auditHmacSecret: string;
  readonly opsConfig: OpsConfig;
  readonly quotasConfig: QuotasConfig;
  readonly limitedDb: AdminLimitedDbGuard;
  readonly auditLogger: AdminAuditLogger;
  readonly alertNotifier: AdminAlertNotifier;
  readonly authService: PasskeyAuthService;
  readonly recoveryService: RecoveryCodeService;
  readonly configReleaseService: ConfigReleaseService;
  readonly runtimeFlagService: RuntimeFlagService;
  readonly incidentService: IncidentClosureService;
  readonly publicCacheDenylistService: PublicCacheDenylistService;
  readonly complaintsService: CnComplianceComplaintsService;
  readonly feedbackService: FeedbackService;
  readonly recommendedFeedService: RecommendedFeedAdminService;
  readonly registry: ReadonlyMap<string, AdminRoutePermissionRule>;
  readonly dailyCompMcByAdminDay: Map<string, number>;
  readonly compIdempotencyMap: Map<string, CompensationIdempotencyRecord>;
  readonly inFlightCredentialIds: Set<string>;
  readonly resolveUserIdByAccountScopeHash:
    | ((accountScopeHash: string) => Promise<string | null>)
    | undefined;
  readonly complianceInterceptions: readonly ComplianceRecordItem[];
  readonly complianceComplaints: readonly ComplianceRecordItem[];
  readonly nowMs: () => number;
}

function requireRule(
  registry: ReadonlyMap<string, AdminRoutePermissionRule>,
  method: string,
  pathPattern: string,
): AdminRoutePermissionRule {
  const rule = registry.get(formatAdminRouteKey(method, pathPattern));
  if (!rule) {
    throw new Error(`MISSING_REGISTERED_RULE:${method} ${pathPattern}`);
  }
  return rule;
}

interface AuthorizedRouteOutcome {
  readonly session: AdminSessionRecord;
  readonly rule: AdminRoutePermissionRule;
  readonly financialFieldsVisible: boolean;
}

async function authorizeSessionRoute(
  c: Context,
  ctx: AdminRuntimeContext,
  method: string,
  pathPattern: string,
): Promise<AuthorizedRouteOutcome | { readonly errorResponse: Response }> {
  const headerErr = verifyRegionHeader(c, ctx.regionCode);
  if (headerErr !== null) {
    return { errorResponse: headerErr };
  }
  const token = extractBearerToken(c.req.raw.headers);
  if (token === null) {
    return {
      errorResponse: jsonAdminError(
        c,
        401,
        "ADMIN_UNAUTHENTICATED",
        "Missing admin Bearer session token",
      ),
    };
  }
  let session: AdminSessionRecord;
  try {
    session = ctx.authService.authenticateSession(token);
  } catch (err) {
    return { errorResponse: mapAdminAuthError(c, err) };
  }
  const rule = requireRule(ctx.registry, method, pathPattern);
  const access = evaluateRouteAccess({
    rule,
    activeRole: session.activeRole,
    assignedRoles: session.assignedRoles,
    regionCode: ctx.regionCode,
  });
  if (!access.allowed) {
    return {
      errorResponse: jsonAdminError(c, access.statusCode, access.errorCode, access.message),
    };
  }
  return { session, rule, financialFieldsVisible: access.financialFieldsVisible };
}

function handleChallenge(c: Context, ctx: AdminRuntimeContext, req: ChallengeRequest): Response {
  try {
    const challenge = ctx.authService.issueChallenge(req.region_code, req.purpose);
    return c.json({
      challenge_id: challenge.challengeId,
      challenge_b64url: challenge.challengeB64Url,
      expires_at_epoch_ms: challenge.expiresAtEpochMs,
    });
  } catch (err) {
    return mapAdminAuthError(c, err);
  }
}

async function handlePasskeyLogin(
  c: Context,
  ctx: AdminRuntimeContext,
  req: AdminPasskeyAuthRequest,
): Promise<Response> {
  try {
    const { sessionToken, session } = ctx.authService.loginWithPasskey(
      req.region_code,
      req.assertion,
    );
    await ctx.auditLogger.append({
      adminId: session.adminId,
      activeRole: session.activeRole,
      action: "ADMIN_PASSKEY_LOGIN",
      targetType: "ADMIN_SESSION",
      reason: "Hardware Passkey login established in viewer role",
      afterSummary: { session_id: session.sessionId, active_role: session.activeRole },
    });
    const profile = AdminSessionProfileSchema.parse(ctx.authService.toSessionProfile(session));
    return c.json({ session_token: sessionToken, profile });
  } catch (err) {
    return mapAdminAuthError(c, err);
  }
}

async function handleRecoveryBindFailure(
  c: Context,
  ctx: AdminRuntimeContext,
  adminId: string,
  reason: string,
  recoveryCode: string,
): Promise<Response> {
  const failAudit = await ctx.auditLogger.append({
    adminId,
    activeRole: "viewer",
    action: "RECOVERY_CODE_BIND_FAILED",
    targetType: "ADMIN_PASSKEY",
    reason,
    knownSecrets: [recoveryCode],
  });
  await ctx.alertNotifier.notifyAllChannels({
    severity: "CRITICAL",
    eventType: "ADMIN_RECOVERY_CODE_FAILED",
    regionCode: ctx.regionCode,
    adminId,
    activeRole: null,
    summary: `Failed recovery code attempt for ${adminId}`,
    auditId: failAudit.auditId,
  });
  return jsonAdminError(c, 401, "ADMIN_UNAUTHENTICATED", "Invalid or consumed recovery code");
}

async function handleRecoveryBindPasskey(
  c: Context,
  ctx: AdminRuntimeContext,
  req: RecoveryBindPasskeyRequest,
): Promise<Response> {
  if (req.region_code !== ctx.regionCode) {
    return jsonAdminError(c, 403, "ADMIN_REGION_MISMATCH", "Recovery request region mismatch");
  }
  const credentialId = req.new_credential.credential_id;
  if (ctx.inFlightCredentialIds.has(credentialId)) {
    return jsonAdminError(
      c,
      409,
      "REVISION_CONFLICT",
      "Passkey credential_id is already in flight",
    );
  }
  try {
    ctx.authService.validateNewCredentialForRegistration({
      credentialId,
      adminId: req.admin_id,
      algorithm: req.new_credential.algorithm,
      publicKeyPem: req.new_credential.public_key_pem,
    });
  } catch (err) {
    return mapAdminAuthError(c, err);
  }

  ctx.inFlightCredentialIds.add(credentialId);
  try {
    const consume = await ctx.recoveryService.verifyAndBurnRecoveryCode(
      req.admin_id,
      req.recovery_code,
    );
    if (!consume.verified) {
      return handleRecoveryBindFailure(c, ctx, req.admin_id, req.reason, req.recovery_code);
    }

    ctx.authService.registerCredential({
      credentialId,
      adminId: req.admin_id,
      algorithm: req.new_credential.algorithm,
      publicKeyPem: req.new_credential.public_key_pem,
    });

    const audit = await ctx.auditLogger.append({
      adminId: req.admin_id,
      activeRole: "viewer",
      action: "RECOVERY_CODE_BIND_PASSKEY",
      targetType: "ADMIN_PASSKEY",
      reason: req.reason,
      afterSummary: {
        credential_id: credentialId,
        remaining_recovery_codes: consume.remainingCount,
      },
      knownSecrets: [req.recovery_code],
    });
    await ctx.alertNotifier.notifyAllChannels({
      severity: "CRITICAL",
      eventType: "ADMIN_RECOVERY_CODE_USED",
      regionCode: ctx.regionCode,
      adminId: req.admin_id,
      activeRole: null,
      summary: `Offline recovery code consumed to bind Passkey ${credentialId}`,
      auditId: audit.auditId,
    });
    return c.json({
      bound: true,
      credential_id: credentialId,
      remaining_recovery_codes: consume.remainingCount,
      audit_id: audit.auditId,
    });
  } catch (err) {
    return mapAdminAuthError(c, err);
  } finally {
    ctx.inFlightCredentialIds.delete(credentialId);
  }
}

async function handleReauth(
  c: Context,
  ctx: AdminRuntimeContext,
  req: AdminPasskeyReauthRequest,
): Promise<Response> {
  const auth = c.get("authorizedAdmin");
  try {
    const token = ctx.authService.issueReauthToken({
      session: auth.session,
      regionCode: req.region_code,
      targetAction: req.target_action,
      assertion: req.assertion,
    });
    return jsonContractOk(c, ADMIN_ROUTE_BY_ID.admin_auth_reauth, {
      reauth_token_id: token.reauthTokenId,
      verified_at_epoch_ms: token.verifiedAtEpochMs,
      valid_for_sec: ctx.authService.reauthSec,
    });
  } catch (err) {
    await ctx.alertNotifier.dispatch({
      severity: "WARN",
      eventType: "ADMIN_REAUTH_FAILED",
      regionCode: ctx.regionCode,
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      summary: `Passkey reauth failed for target action ${req.target_action}`,
    });
    return mapAdminAuthError(c, err);
  }
}

async function handleSwitchRole(
  c: Context,
  ctx: AdminRuntimeContext,
  req: AdminRoleSwitchRequest,
): Promise<Response> {
  const auth = c.get("authorizedAdmin");
  try {
    const outcome = ctx.authService.switchActiveRole({
      session: auth.session,
      targetRole: req.target_role,
      reauthTokenId: req.reauth_token_id,
    });
    const audit = await ctx.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: outcome.activeRole,
      action: "ADMIN_ROLE_SWITCH",
      targetType: "ADMIN_SESSION",
      reason: req.reason,
      beforeSummary: { active_role: outcome.previousRole },
      afterSummary: { active_role: outcome.activeRole },
    });
    if (outcome.activeRole === "owner" || outcome.activeRole === "compliance") {
      await ctx.alertNotifier.dispatch({
        severity: "WARN",
        eventType: "ADMIN_ROLE_ELEVATED",
        regionCode: ctx.regionCode,
        adminId: auth.session.adminId,
        activeRole: outcome.activeRole,
        summary: `Admin ${auth.session.adminId} elevated role ${outcome.previousRole} -> ${outcome.activeRole}`,
        auditId: audit.auditId,
      });
    }
    return jsonContractOk(c, ADMIN_ROUTE_BY_ID.admin_session_switch_role, {
      previous_role: outcome.previousRole,
      active_role: outcome.activeRole,
      switched_at_epoch_ms: outcome.switchedAtEpochMs,
      audit_id: audit.auditId,
    });
  } catch (err) {
    return mapAdminAuthError(c, err);
  }
}

async function handleSupportLookup(
  c: Context,
  ctx: AdminRuntimeContext,
  req: SupportCodeLookupRequest,
): Promise<Response> {
  const auth = c.get("authorizedAdmin");
  if (req.region_code !== ctx.regionCode) {
    return jsonAdminError(c, 403, "ADMIN_REGION_MISMATCH", "Support lookup region mismatch");
  }
  if (!req.support_code && !req.exact_masked_account_id && !req.store_transaction_id) {
    return jsonAdminError(
      c,
      422,
      "EXACT_CREDENTIAL_REQUIRED",
      "At least one exact credential (support_code, exact_masked_account_id, store_transaction_id) is required",
    );
  }
  if (!req.support_code) {
    return jsonAdminError(c, 404, "RESOURCE_NOT_FOUND", "Target account not found");
  }

  const found = await ctx.limitedDb.withLimitedTransaction(async (tx) => {
    const user = await tx.findUserMetadataBySupportCode(req.support_code ?? "");
    if (!user || user.homeRegion !== ctx.regionCode) {
      return null;
    }
    const balances = await tx.listQuotaBalancesByUserId(user.userId);
    return { user, latestBalance: balances[0] ?? null };
  });

  if (found === null) {
    return jsonAdminError(c, 404, "RESOURCE_NOT_FOUND", "Target account not found");
  }

  await ctx.auditLogger.append({
    adminId: auth.session.adminId,
    activeRole: auth.session.activeRole,
    action: "SUPPORT_ACCOUNT_LOOKUP",
    targetType: "ACCOUNT",
    subjectUserId: found.user.userId,
    reason: `Support lookup for ticket ${req.ticket_ref_id}`,
    afterSummary: { ticket_ref_id: req.ticket_ref_id, support_code: found.user.supportCode },
  });

  const remainingMc =
    found.latestBalance !== null ? Math.max(0, computeRemainingMc(found.latestBalance)) : 0;
  return jsonContractOk(c, ADMIN_ROUTE_BY_ID.admin_support_lookup, {
    masked_account_id: computeMaskedAccountId(ctx.auditHmacSecret, found.user.userId),
    support_code: found.user.supportCode,
    home_region: found.user.homeRegion,
    tier_code: found.latestBalance?.tier ?? "FREE",
    remaining_mc: remainingMc,
    daily_calls_used: 0,
    last_error_code: null,
    erased: found.user.status === "ERASED",
  });
}

interface ComputeCostTotals {
  readonly llmInputTokens: number;
  readonly llmOutputTokens: number;
  readonly ttsPrimaryChars: number;
  readonly ttsHedgedExtraChars: number;
  readonly ttsHedgedExtraCostMicros: number;
}

function isHedgedTtsRow(stage: string): boolean {
  return stage === "tts_hedged_extra" || stage === "hedged_tts";
}

function aggregateComputeCostRows(
  rows: readonly {
    readonly channel: string;
    readonly stage: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly billedChars: number;
    readonly costMicros: number;
  }[],
): ComputeCostTotals {
  let llmInputTokens = 0;
  let llmOutputTokens = 0;
  let ttsPrimaryChars = 0;
  let ttsHedgedExtraChars = 0;
  let ttsHedgedExtraCostMicros = 0;

  for (const row of rows) {
    llmInputTokens += row.inputTokens;
    llmOutputTokens += row.outputTokens;
    if (row.channel !== "tts") {
      continue;
    }
    if (isHedgedTtsRow(row.stage)) {
      ttsHedgedExtraChars += row.billedChars;
      ttsHedgedExtraCostMicros += row.costMicros;
    } else {
      ttsPrimaryChars += row.billedChars;
    }
  }

  return {
    llmInputTokens,
    llmOutputTokens,
    ttsPrimaryChars,
    ttsHedgedExtraChars,
    ttsHedgedExtraCostMicros,
  };
}

async function handleComputeCost(c: Context, ctx: AdminRuntimeContext): Promise<Response> {
  const auth = c.get("authorizedAdmin");
  const windowHours = Number.parseInt(c.req.query("window_hours") ?? "24", 10);
  if (!Number.isInteger(windowHours) || windowHours < 1 || windowHours > 720) {
    return jsonAdminError(c, 400, "INVALID_PAYLOAD", "window_hours must be an integer 1..720");
  }
  const since = new Date(ctx.nowMs() - windowHours * 3_600_000);
  const rows = await ctx.limitedDb.withLimitedTransaction((tx) =>
    tx.listVendorUsageByRegionSince(ctx.regionCode, since),
  );
  const totals = aggregateComputeCostRows(rows);
  const currency: "CNY" | "USD" = ctx.regionCode === "CN-Region" ? "CNY" : "USD";
  const hedgedCost = auth.financialFieldsVisible
    ? {
        amount_micros: totals.ttsHedgedExtraCostMicros,
        currency,
        extra_chars: totals.ttsHedgedExtraChars,
      }
    : null;

  return jsonContractOk(c, ADMIN_ROUTE_BY_ID.admin_metrics_compute_cost, {
    region_code: ctx.regionCode,
    window_hours: windowHours,
    financial_fields_visible: auth.financialFieldsVisible,
    llm_input_tokens_total: totals.llmInputTokens,
    llm_output_tokens_total: totals.llmOutputTokens,
    tts_primary_chars_total: totals.ttsPrimaryChars,
    tts_hedged_extra_chars_total: totals.ttsHedgedExtraChars,
    tts_hedged_extra_cost: hedgedCost,
  });
}

function computeCompensationFingerprint(req: BatchCompensationRequest): string {
  const canonical = JSON.stringify({
    region_code: req.region_code,
    incident_id: req.incident_id,
    per_account_mc: req.per_account_mc,
    target_account_scope_hashes: [...req.target_account_scope_hashes].sort(),
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

function hasDuplicateScopeHashes(hashes: readonly string[]): boolean {
  return new Set(hashes).size !== hashes.length;
}

interface DailyCapReservation {
  readonly dayKey: string;
  readonly reservedMc: number;
}

function checkPerAccountCap(
  ctx: AdminRuntimeContext,
  req: BatchCompensationRequest,
): string | null {
  if (req.per_account_mc > ctx.quotasConfig.comp_max_mc) {
    return `Per-account compensation ${req.per_account_mc} exceeds comp_max_mc (${ctx.quotasConfig.comp_max_mc})`;
  }
  return null;
}

function reserveDailyCompCap(
  ctx: AdminRuntimeContext,
  adminId: string,
  plannedTotalMc: number,
):
  | { readonly ok: true; readonly reservation: DailyCapReservation }
  | { readonly ok: false; readonly message: string } {
  const dayKey = `${adminId}:${formatUtcDateKey(ctx.nowMs())}`;
  const usedTodayMc = ctx.dailyCompMcByAdminDay.get(dayKey) ?? 0;
  if (usedTodayMc + plannedTotalMc > ctx.quotasConfig.comp_daily_mc) {
    return {
      ok: false,
      message: `Daily cumulative compensation ${usedTodayMc + plannedTotalMc} exceeds comp_daily_mc (${ctx.quotasConfig.comp_daily_mc})`,
    };
  }
  ctx.dailyCompMcByAdminDay.set(dayKey, usedTodayMc + plannedTotalMc);
  return { ok: true, reservation: { dayKey, reservedMc: plannedTotalMc } };
}

function adjustDailyCompCap(
  ctx: AdminRuntimeContext,
  reservation: DailyCapReservation,
  actualUsedMc: number,
): void {
  const deltaMc = actualUsedMc - reservation.reservedMc;
  if (deltaMc === 0) {
    return;
  }
  const current = ctx.dailyCompMcByAdminDay.get(reservation.dayKey) ?? 0;
  ctx.dailyCompMcByAdminDay.set(reservation.dayKey, Math.max(0, current + deltaMc));
}

function releaseReservations(
  ctx: AdminRuntimeContext,
  reservations: readonly DailyCapReservation[],
): void {
  for (const res of reservations) {
    adjustDailyCompCap(ctx, res, 0);
  }
}

async function resolveExistingIdempotentResponse(
  c: Context,
  ctx: AdminRuntimeContext,
  idempotencyKey: string,
  fingerprint: string,
): Promise<Response | null> {
  const existing = ctx.compIdempotencyMap.get(idempotencyKey);
  if (existing === undefined) {
    return null;
  }
  if (existing.fingerprint !== fingerprint) {
    return jsonAdminError(
      c,
      409,
      "REVISION_CONFLICT",
      "Idempotency key already used with different compensation parameters",
    );
  }
  if (existing.status === "COMPLETED") {
    return c.json(existing.response, 200);
  }
  if (existing.status === "IN_FLIGHT") {
    return c.json(await existing.promise, 200);
  }
  return c.json(
    {
      status: "PENDING_APPROVAL",
      approval_id: existing.approvalId,
      action: "admin.quota.compensate",
      expires_at_epoch_ms: existing.expiresAtEpochMs,
      audit_id: existing.auditId,
    },
    202,
  );
}

async function creditSingleTargetAccount(
  ctx: AdminRuntimeContext,
  req: BatchCompensationRequest,
  scopeHash: string,
  nowDate: Date,
): Promise<string | null> {
  if (!ctx.resolveUserIdByAccountScopeHash) {
    return null;
  }
  const userId = await ctx.resolveUserIdByAccountScopeHash(scopeHash);
  if (!userId) {
    return null;
  }
  const newlyCredited = await ctx.limitedDb.withLimitedTransaction(async (tx) => {
    const user = await tx.findUserMetadataById(userId);
    if (!user || user.homeRegion !== ctx.regionCode) {
      return false;
    }
    const latest = (await tx.listQuotaBalancesByUserId(userId))[0];
    if (!latest) {
      return false;
    }
    const entryKey = `${req.idempotency_key}:${scopeHash}`;
    if ((await tx.findQuotaLedgerByIdempotencyKey(entryKey)) !== null) {
      return false;
    }
    await tx.insertQuotaLedgerEntry({
      entryId: `ledger_${crypto.randomUUID()}`,
      userId,
      billingPeriodKey: latest.billingPeriodKey,
      usageId: null,
      idempotencyKey: entryKey,
      stage: "compensation",
      deltaMc: req.per_account_mc,
      reason: req.reason,
      rateVersion: latest.rateVersion,
      createdAt: nowDate,
    });
    const updated = await tx.incrementQuotaBalanceAdjustment(
      userId,
      latest.billingPeriodKey,
      req.per_account_mc,
      nowDate,
    );
    return updated !== null;
  });
  return newlyCredited ? userId : null;
}

async function applyCompensationCredits(
  ctx: AdminRuntimeContext,
  req: BatchCompensationRequest,
): Promise<{ readonly creditedCount: number; readonly resolvedUserIds: readonly string[] }> {
  const nowDate = new Date(ctx.nowMs());
  if (!ctx.resolveUserIdByAccountScopeHash) {
    return { creditedCount: req.target_account_scope_hashes.length, resolvedUserIds: [] };
  }
  const resolvedUserIds: string[] = [];
  for (const scopeHash of req.target_account_scope_hashes) {
    const creditedUserId = await creditSingleTargetAccount(ctx, req, scopeHash, nowDate);
    if (creditedUserId !== null) {
      resolvedUserIds.push(creditedUserId);
    }
  }
  return { creditedCount: resolvedUserIds.length, resolvedUserIds };
}

async function runReservedCompensation(params: {
  readonly ctx: AdminRuntimeContext;
  readonly actorAdminId: string;
  readonly actorRole: "owner";
  readonly req: BatchCompensationRequest;
  readonly fingerprint: string;
  readonly reservations: readonly DailyCapReservation[];
}): Promise<BatchCompensationResponse> {
  const workPromise = (async (): Promise<BatchCompensationResponse> => {
    try {
      const { creditedCount, resolvedUserIds } = await applyCompensationCredits(
        params.ctx,
        params.req,
      );
      const totalCompMc = creditedCount * params.req.per_account_mc;
      for (const res of params.reservations) {
        adjustDailyCompCap(params.ctx, res, totalCompMc);
      }

      const audit = await params.ctx.auditLogger.append({
        adminId: params.actorAdminId,
        activeRole: params.actorRole,
        action: "QUOTA_BATCH_COMPENSATION",
        targetType: "QUOTA_BATCH",
        subjectUserId: resolvedUserIds[0] ?? null,
        reason: params.req.reason,
        afterSummary: {
          incident_id: params.req.incident_id,
          credited_account_count: creditedCount,
          total_comp_mc: totalCompMc,
        },
      });
      await params.ctx.alertNotifier.dispatch({
        severity: "WARN",
        eventType: "ADMIN_QUOTA_COMPENSATED",
        regionCode: params.ctx.regionCode,
        adminId: params.actorAdminId,
        activeRole: params.actorRole,
        summary: `Compensated ${creditedCount} account(s) for ${totalCompMc} mc (incident ${params.req.incident_id})`,
        auditId: audit.auditId,
      });

      const batchId = `comp_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
      params.ctx.incidentService.linkCompensationBatchId(params.req.incident_id, batchId);
      const response = BatchCompensationResponseSchema.parse({
        batch_id: batchId,
        incident_id: params.req.incident_id,
        credited_account_count: creditedCount,
        total_comp_mc: totalCompMc,
        audit_id: audit.auditId,
      });
      params.ctx.compIdempotencyMap.set(params.req.idempotency_key, {
        status: "COMPLETED",
        fingerprint: params.fingerprint,
        response,
      });
      return response;
    } catch (err) {
      releaseReservations(params.ctx, params.reservations);
      params.ctx.compIdempotencyMap.delete(params.req.idempotency_key);
      throw err;
    }
  })();

  params.ctx.compIdempotencyMap.set(params.req.idempotency_key, {
    status: "IN_FLIGHT",
    fingerprint: params.fingerprint,
    promise: workPromise,
  });
  return workPromise;
}

async function proposeMakerCheckerCompensation(params: {
  readonly c: Context;
  readonly ctx: AdminRuntimeContext;
  readonly session: AdminSessionRecord;
  readonly req: BatchCompensationRequest;
  readonly fingerprint: string;
}): Promise<Response> {
  const plannedTotalMc = params.req.per_account_mc * params.req.target_account_scope_hashes.length;
  const dayKey = `${params.session.adminId}:${formatUtcDateKey(params.ctx.nowMs())}`;
  const usedTodayMc = params.ctx.dailyCompMcByAdminDay.get(dayKey) ?? 0;
  if (usedTodayMc + plannedTotalMc > params.ctx.quotasConfig.comp_daily_mc) {
    return jsonAdminError(
      params.c,
      422,
      "COMPENSATION_CAP_EXCEEDED",
      `Daily cumulative compensation ${usedTodayMc + plannedTotalMc} exceeds comp_daily_mc (${params.ctx.quotasConfig.comp_daily_mc})`,
    );
  }

  const ticket = params.ctx.authService.createApprovalTicket({
    action: "admin.quota.compensate",
    requesterSession: params.session,
    requiredApproverRoles: ["owner"],
    payload: params.req,
    reason: params.req.reason,
  });
  // Register PENDING_APPROVAL synchronously before awaiting audit so concurrent retries return the same approval_id.
  params.ctx.compIdempotencyMap.set(params.req.idempotency_key, {
    status: "PENDING_APPROVAL",
    fingerprint: params.fingerprint,
    approvalId: ticket.approvalId,
    expiresAtEpochMs: ticket.expiresAtEpochMs,
    auditId: "",
  });
  const audit = await params.ctx.auditLogger.append({
    adminId: params.session.adminId,
    activeRole: params.session.activeRole,
    action: "QUOTA_COMPENSATION_PROPOSED",
    targetType: "APPROVAL_TICKET",
    reason: params.req.reason,
    afterSummary: { approval_id: ticket.approvalId, incident_id: params.req.incident_id },
  });
  const currentEntry = params.ctx.compIdempotencyMap.get(params.req.idempotency_key);
  if (
    currentEntry?.status === "PENDING_APPROVAL" &&
    currentEntry.approvalId === ticket.approvalId
  ) {
    params.ctx.compIdempotencyMap.set(params.req.idempotency_key, {
      ...currentEntry,
      auditId: audit.auditId,
    });
  }
  await params.ctx.alertNotifier.dispatch({
    severity: "INFO",
    eventType: "ADMIN_APPROVAL_CREATED",
    regionCode: params.ctx.regionCode,
    adminId: params.session.adminId,
    activeRole: params.session.activeRole,
    summary: `Maker-checker ticket ${ticket.approvalId} created for ${ticket.action}`,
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

async function handleQuotaCompensate(
  c: Context,
  ctx: AdminRuntimeContext,
  req: BatchCompensationRequest,
): Promise<Response> {
  const auth = c.get("authorizedAdmin");
  if (req.region_code !== ctx.regionCode) {
    return jsonAdminError(c, 403, "ADMIN_REGION_MISMATCH", "Compensation region mismatch");
  }
  if (hasDuplicateScopeHashes(req.target_account_scope_hashes)) {
    return jsonAdminError(
      c,
      400,
      "INVALID_PAYLOAD",
      "Duplicate target_account_scope_hashes are not allowed",
    );
  }
  try {
    ctx.authService.consumeReauthToken({
      reauthTokenId: req.reauth_token_id,
      session: auth.session,
      expectedAction: "admin.quota.compensate",
    });
  } catch (err) {
    return mapAdminAuthError(c, err);
  }

  const fingerprint = computeCompensationFingerprint(req);
  const idempotentResponse = await resolveExistingIdempotentResponse(
    c,
    ctx,
    req.idempotency_key,
    fingerprint,
  );
  if (idempotentResponse !== null) {
    return idempotentResponse;
  }

  const perAccountErr = checkPerAccountCap(ctx, req);
  if (perAccountErr !== null) {
    return jsonAdminError(c, 422, "COMPENSATION_CAP_EXCEEDED", perAccountErr);
  }
  if (ctx.opsConfig.require_maker_checker) {
    return proposeMakerCheckerCompensation({
      c,
      ctx,
      session: auth.session,
      req,
      fingerprint,
    });
  }

  const plannedTotalMc = req.per_account_mc * req.target_account_scope_hashes.length;
  const reservation = reserveDailyCompCap(ctx, auth.session.adminId, plannedTotalMc);
  if (!reservation.ok) {
    return jsonAdminError(c, 422, "COMPENSATION_CAP_EXCEEDED", reservation.message);
  }
  const result = await runReservedCompensation({
    ctx,
    actorAdminId: auth.session.adminId,
    actorRole: "owner",
    req,
    fingerprint,
    reservations: [reservation.reservation],
  });
  return jsonContractOk(c, ADMIN_ROUTE_BY_ID.admin_quota_compensate, result);
}

function reserveDualMakerCheckerCaps(params: {
  readonly ctx: AdminRuntimeContext;
  readonly requesterAdminId: string;
  readonly approverAdminId: string;
  readonly compReq: BatchCompensationRequest;
}):
  | { readonly ok: true; readonly reservations: readonly DailyCapReservation[] }
  | { readonly ok: false; readonly message: string } {
  const perAccountErr = checkPerAccountCap(params.ctx, params.compReq);
  if (perAccountErr !== null) {
    return { ok: false, message: perAccountErr };
  }
  const plannedTotalMc =
    params.compReq.per_account_mc * params.compReq.target_account_scope_hashes.length;
  const reqRes = reserveDailyCompCap(params.ctx, params.requesterAdminId, plannedTotalMc);
  if (!reqRes.ok) {
    return { ok: false, message: reqRes.message };
  }
  const appRes = reserveDailyCompCap(params.ctx, params.approverAdminId, plannedTotalMc);
  if (!appRes.ok) {
    releaseReservations(params.ctx, [reqRes.reservation]);
    return { ok: false, message: appRes.message };
  }
  return { ok: true, reservations: [reqRes.reservation, appRes.reservation] };
}

function buildAdminOpsRouteDeps(ctx: AdminRuntimeContext): AdminOpsRouteDeps {
  return {
    regionCode: ctx.regionCode,
    opsConfig: ctx.opsConfig,
    authService: ctx.authService,
    auditLogger: ctx.auditLogger,
    alertNotifier: ctx.alertNotifier,
    configReleaseService: ctx.configReleaseService,
    runtimeFlagService: ctx.runtimeFlagService,
    incidentService: ctx.incidentService,
    publicCacheDenylistService: ctx.publicCacheDenylistService,
    complaintsService: ctx.complaintsService,
    recommendedFeedService: ctx.recommendedFeedService,
    authorizeRoute: (c, method, pathPattern) => authorizeSessionRoute(c, ctx, method, pathPattern),
    jsonAdminError,
  };
}

async function handleApproveConfigPublishTicket(params: {
  readonly c: Context;
  readonly ctx: AdminRuntimeContext;
  readonly approvalId: string;
  readonly approverSession: AdminSessionRecord;
  readonly reauthTokenId: string;
  readonly reason: string;
  readonly ticketPayload: unknown;
}): Promise<Response> {
  const opsDeps = buildAdminOpsRouteDeps(params.ctx);
  const publishReq = ConfigCanaryPublishRequestSchema.parse(params.ticketPayload);
  try {
    params.ctx.configReleaseService.verifyPublishEligibility(publishReq);
    const approvedTicket = params.ctx.authService.approveTicket({
      approvalId: params.approvalId,
      approverSession: params.approverSession,
      reauthTokenId: params.reauthTokenId,
    });
    const result = await executeVerifiedConfigPublish({
      deps: opsDeps,
      actorAdminId: params.approverSession.adminId,
      actorRole: "owner",
      req: publishReq,
    });
    const audit = await params.ctx.auditLogger.append({
      adminId: params.approverSession.adminId,
      activeRole: params.approverSession.activeRole,
      action: "MAKER_CHECKER_APPROVED",
      targetType: "APPROVAL_TICKET",
      reason: params.reason,
      afterSummary: {
        approval_id: approvedTicket.approvalId,
        requester: approvedTicket.requesterAdminId,
      },
    });
    return params.c.json({
      approval_id: approvedTicket.approvalId,
      status: approvedTicket.status,
      result,
      audit_id: audit.auditId,
    });
  } catch (err) {
    return mapOpsRouteError(params.c, opsDeps, err);
  }
}

async function handleApproveTicket(
  c: Context,
  ctx: AdminRuntimeContext,
  rawApprovalId: string,
  req: ApprovalActionRequest,
): Promise<Response> {
  const auth = c.get("authorizedAdmin");
  const approvalId = rawApprovalId.trim();
  if (approvalId.length === 0) {
    return jsonAdminError(c, 400, "INVALID_PAYLOAD", "Missing approvalId path parameter");
  }

  let eligibleTicket: ReturnType<PasskeyAuthService["validateApprovalEligibility"]>;
  try {
    eligibleTicket = ctx.authService.validateApprovalEligibility({
      approvalId,
      approverSession: auth.session,
    });
  } catch (err) {
    if (err instanceof AdminAuthError && err.errorCode === "MAKER_CHECKER_VIOLATION") {
      await ctx.alertNotifier.dispatch({
        severity: "CRITICAL",
        eventType: "ADMIN_MAKER_CHECKER_VIOLATION",
        regionCode: ctx.regionCode,
        adminId: auth.session.adminId,
        activeRole: auth.session.activeRole,
        summary: `Self-approval blocked on ticket ${approvalId}`,
      });
    }
    return mapAdminAuthError(c, err);
  }

  if (eligibleTicket.action === "admin.config.publish") {
    return handleApproveConfigPublishTicket({
      c,
      ctx,
      approvalId,
      approverSession: auth.session,
      reauthTokenId: req.reauth_token_id,
      reason: req.reason,
      ticketPayload: eligibleTicket.payload,
    });
  }

  if (eligibleTicket.action !== "admin.quota.compensate") {
    return jsonAdminError(
      c,
      400,
      "INVALID_PAYLOAD",
      `Unsupported approval ticket action: ${eligibleTicket.action}`,
    );
  }
  const compReq = BatchCompensationRequestSchema.parse(eligibleTicket.payload);
  const dualCaps = reserveDualMakerCheckerCaps({
    ctx,
    requesterAdminId: eligibleTicket.requesterAdminId,
    approverAdminId: auth.session.adminId,
    compReq,
  });
  if (!dualCaps.ok) {
    return jsonAdminError(c, 422, "COMPENSATION_CAP_EXCEEDED", dualCaps.message);
  }

  let approvedTicket: ReturnType<PasskeyAuthService["approveTicket"]>;
  try {
    approvedTicket = ctx.authService.approveTicket({
      approvalId,
      approverSession: auth.session,
      reauthTokenId: req.reauth_token_id,
    });
  } catch (err) {
    releaseReservations(ctx, dualCaps.reservations);
    return mapAdminAuthError(c, err);
  }

  const fingerprint = computeCompensationFingerprint(compReq);
  const result = await runReservedCompensation({
    ctx,
    actorAdminId: auth.session.adminId,
    actorRole: "owner",
    req: compReq,
    fingerprint,
    reservations: dualCaps.reservations,
  });
  const audit = await ctx.auditLogger.append({
    adminId: auth.session.adminId,
    activeRole: auth.session.activeRole,
    action: "MAKER_CHECKER_APPROVED",
    targetType: "APPROVAL_TICKET",
    reason: req.reason,
    afterSummary: {
      approval_id: approvedTicket.approvalId,
      requester: approvedTicket.requesterAdminId,
    },
  });
  return c.json({
    approval_id: approvedTicket.approvalId,
    status: approvedTicket.status,
    result,
    audit_id: audit.auditId,
  });
}

async function handleComplianceList(
  c: Context,
  ctx: AdminRuntimeContext,
  kind: "interceptions" | "complaints",
): Promise<Response> {
  const auth = c.get("authorizedAdmin");
  await ctx.auditLogger.append({
    adminId: auth.session.adminId,
    activeRole: auth.session.activeRole,
    action:
      kind === "interceptions" ? "COMPLIANCE_INTERCEPTIONS_READ" : "COMPLIANCE_COMPLAINTS_READ",
    targetType: "COMPLIANCE_QUEUE",
    reason: `Compliance operator read ${kind} records`,
  });
  const records =
    kind === "interceptions"
      ? [...ctx.complianceInterceptions]
      : [...ctx.complaintsService.listComplaints()];
  return c.json({ region_code: ctx.regionCode, kind, records });
}

async function handleAuditLogsList(c: Context, ctx: AdminRuntimeContext): Promise<Response> {
  const subjectRef = c.req.query("subject_ref")?.trim();
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Math.max(1, Math.min(200, Number.parseInt(limitRaw, 10) || 100)) : 100;
  const rows = await ctx.auditLogger.list({
    ...(subjectRef ? { subjectRef } : {}),
    limit,
  });
  return c.json({
    region_code: ctx.regionCode,
    entries: rows.map((row) => ({
      audit_id: row.auditId,
      admin_id: row.adminId,
      active_role: row.activeRole,
      action: row.action,
      target_type: row.targetType,
      subject_ref: row.subjectRef,
      reason: row.reason,
      before_json: row.beforeJson,
      after_json: row.afterJson,
      trace_id: row.traceId,
      created_at_epoch_ms: row.createdAt.getTime(),
    })),
  });
}

function parseOptionalEpochQuery(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new OpsClosureError(400, "INVALID_PAYLOAD", `${label} must be a non-negative integer`);
  }
  return parsed;
}

function parseFeedbackListQuery(c: Context): ListFeedbackFilter {
  const statusRaw = c.req.query("status")?.trim();
  let status: FeedbackStatus | undefined;
  if (statusRaw && statusRaw.length > 0) {
    const parsedStatus = FeedbackStatusSchema.safeParse(statusRaw);
    if (!parsedStatus.success) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Invalid feedback status filter");
    }
    status = parsedStatus.data;
  }
  const supportCode = c.req.query("support_code")?.trim() || undefined;
  const taskId = c.req.query("task_id")?.trim() || undefined;
  const sinceEpochMs = parseOptionalEpochQuery(c.req.query("since_epoch_ms"), "since_epoch_ms");
  const untilEpochMs = parseOptionalEpochQuery(c.req.query("until_epoch_ms"), "until_epoch_ms");
  return { status, supportCode, taskId, sinceEpochMs, untilEpochMs };
}

function handleFeedbackList(c: Context, ctx: AdminRuntimeContext): Response {
  try {
    const filter = parseFeedbackListQuery(c);
    const result = ctx.feedbackService.listFeedback(filter);
    return jsonContractOk(c, ADMIN_ROUTE_BY_ID.admin_feedback_list, result);
  } catch (err) {
    if (err instanceof OpsClosureError) {
      return jsonAdminError(c, err.statusCode, err.errorCode, err.message);
    }
    return jsonAdminError(c, 503, "ADMIN_UNAUTHENTICATED", "Admin service temporarily unavailable");
  }
}

async function handleFeedbackUpdate(
  c: Context,
  ctx: AdminRuntimeContext,
  rawFeedbackId: string,
  req: AdminFeedbackUpdateRequest,
): Promise<Response> {
  const auth = c.get("authorizedAdmin");
  const feedbackId = rawFeedbackId.trim();
  if (feedbackId.length === 0) {
    return jsonAdminError(c, 400, "INVALID_PAYLOAD", "Missing feedbackId path parameter");
  }
  const before = ctx.feedbackService.getFeedback(feedbackId);
  try {
    const updated = ctx.feedbackService.updateFeedback(feedbackId, req, {
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
    });
    await ctx.auditLogger.append({
      adminId: auth.session.adminId,
      activeRole: auth.session.activeRole,
      action: "ADMIN_FEEDBACK_UPDATED",
      targetType: "USER_FEEDBACK",
      reason: req.reason,
      beforeSummary: before
        ? {
            feedback_id: before.feedback_id,
            status: before.status,
            repro_url_redacted: before.repro_url_redacted,
            has_internal_note: before.internal_note !== null,
            external_ticket_ref: before.external_ticket_ref,
          }
        : null,
      afterSummary: {
        feedback_id: updated.feedback_id,
        status: updated.status,
        repro_url_redacted: updated.repro_url_redacted,
        has_internal_note: updated.internal_note !== null,
        external_ticket_ref: updated.external_ticket_ref,
      },
    });
    return jsonContractOk(c, ADMIN_ROUTE_BY_ID.admin_feedback_update, updated);
  } catch (err) {
    if (err instanceof OpsClosureError) {
      return jsonAdminError(c, err.statusCode, err.errorCode, err.message);
    }
    return jsonAdminError(c, 503, "ADMIN_UNAUTHENTICATED", "Admin service temporarily unavailable");
  }
}

function createPasskeyAuthFromOptions(
  options: CreateAdminApiOptions,
  regionCode: RegionCode,
  ops: OpsConfig,
  nowMs: () => number,
): PasskeyAuthService {
  return new PasskeyAuthService({
    deployedRegion: regionCode,
    rpId: options.rpId ?? DEFAULT_DEV_RP_ID,
    origin: options.origin ?? DEFAULT_DEV_ORIGIN,
    reauthSec: ops.reauth_sec,
    idleTimeoutSec: ops.admin_idle_sec,
    nowMs,
    ...(options.initialAdmins !== undefined ? { initialAdmins: options.initialAdmins } : {}),
    ...(options.initialCredentials !== undefined
      ? { initialCredentials: options.initialCredentials }
      : {}),
  });
}

function buildDefaultConfigReleaseService(
  options: CreateAdminApiOptions,
  regionCode: RegionCode,
  redis: RedisClientPort,
  nowMs: () => number,
): ConfigReleaseService {
  if (options.configReleaseService !== undefined) {
    return options.configReleaseService;
  }
  return new ConfigReleaseService({
    regionCode,
    redis,
    nowMs,
    ...(options.initialActiveConfigVersion !== undefined
      ? { initialActiveVersion: options.initialActiveConfigVersion }
      : {}),
    ...(options.configBundleSigningKeys !== undefined
      ? { bundleSigningKeys: options.configBundleSigningKeys }
      : {}),
    ...(options.gateAttestationPublicKeys !== undefined
      ? { attestationPublicKeys: options.gateAttestationPublicKeys }
      : {}),
  });
}

function buildOpsClosureServices(params: {
  readonly options: CreateAdminApiOptions;
  readonly regionCode: RegionCode;
  readonly ops: OpsConfig;
  readonly nowMs: () => number;
}) {
  const { options, regionCode, ops, nowMs } = params;
  const redis = options.redis ?? new InMemoryRedisAdapter({ nowMs });
  const configReleaseService = buildDefaultConfigReleaseService(options, regionCode, redis, nowMs);
  const runtimeFlagService =
    options.runtimeFlagService ??
    new RuntimeFlagService({
      regionCode,
      flagMaxHours: ops.flag_max_hours,
      flagApplySec: ops.flag_apply_sec,
      redis,
      nowMs,
    });
  const incidentService =
    options.incidentService ?? new IncidentClosureService({ regionCode, nowMs });
  const publicCacheDenylistService =
    options.publicCacheDenylistService ??
    new PublicCacheDenylistService({
      regionCode,
      purgeMaxSec: ops.purge_max_sec,
      redis,
      ...(options.cacheRepo !== undefined ? { cacheRepo: options.cacheRepo } : {}),
      nowMs,
    });
  if (options.cacheRepo !== undefined && options.publicCacheDenylistService === undefined) {
    options.cacheRepo.attachPublicDenylistChecker((hash) =>
      publicCacheDenylistService.isDenylisted(hash),
    );
  }
  const initialComplaints = (options.complianceComplaints ?? []).map((item) => ({
    complaintId: item.record_id,
    category: item.category,
    contentSha256: item.content_sha256,
    createdAtEpochMs: item.created_at_epoch_ms,
  }));
  const complaintsService =
    options.complaintsService ??
    new CnComplianceComplaintsService({
      regionCode,
      cacheDenylistService: publicCacheDenylistService,
      initialComplaints,
      nowMs,
    });
  const feedbackService =
    options.feedbackService ??
    new FeedbackService({
      regionCode,
      nowMs,
    });
  const recommendedFeedService =
    options.recommendedFeedService ??
    new RecommendedFeedAdminService({
      regionCode,
      ...(options.recommendedFeedWarmupPort !== undefined
        ? { warmupPort: options.recommendedFeedWarmupPort }
        : {}),
      nowMs,
    });
  return {
    configReleaseService,
    runtimeFlagService,
    incidentService,
    publicCacheDenylistService,
    complaintsService,
    feedbackService,
    recommendedFeedService,
  };
}

function buildAdminRuntimeContext(options: CreateAdminApiOptions): AdminRuntimeContext {
  const regionCode = resolveRegionCode(options.regionCode);
  const { ops, quotas } = resolveRegionalPolicies(
    regionCode,
    options.opsConfigOverrides,
    options.quotasConfigOverrides,
  );
  const nowMs = options.nowMs ?? (() => Date.now());
  const auditHmacSecret = options.auditHmacSecret ?? DEFAULT_DEV_AUDIT_HMAC_SECRET;
  const limitedDb = new AdminLimitedDbGuard(options.db ?? new InMemoryServerDatabase());
  const auditLogger = new AdminAuditLogger({ limitedDb, auditHmacSecret, nowMs });
  const alertNotifier = new AdminAlertNotifier({
    channels: options.alertChannels ?? [new InMemoryAlertChannel()],
    nowMs,
  });
  const authService = createPasskeyAuthFromOptions(options, regionCode, ops, nowMs);
  const recoveryService = options.recoveryCodeService ?? new RecoveryCodeService({ nowMs });
  const opsServices = buildOpsClosureServices({ options, regionCode, ops, nowMs });
  const registry = assertAllAdminRoutesRegistered(
    [],
    options.permissionRules ?? ADMIN_ROUTE_PERMISSIONS,
  );

  return {
    regionCode,
    version: options.serviceVersion ?? "1.0.0",
    auditHmacSecret,
    opsConfig: ops,
    quotasConfig: quotas,
    limitedDb,
    auditLogger,
    alertNotifier,
    authService,
    recoveryService,
    ...opsServices,
    registry,
    dailyCompMcByAdminDay: new Map(),
    compIdempotencyMap: new Map(),
    inFlightCredentialIds: new Set(),
    resolveUserIdByAccountScopeHash: options.resolveUserIdByAccountScopeHash,
    complianceInterceptions: options.complianceInterceptions ?? [],
    complianceComplaints: options.complianceComplaints ?? [],
    nowMs,
  };
}

function registerAdminCoreRoutes(app: ServerOpenApiApp, ctx: AdminRuntimeContext): void {
  const regionHeaderGuard = createAdminRegionHeaderGuard(ctx.regionCode);
  const guard = (spec: Pick<ApiRouteSpec, "method" | "path">) =>
    createAdminSessionGuard(spec, (c, method, pathPattern) =>
      authorizeSessionRoute(c, ctx, method, pathPattern),
    );

  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_auth_challenge, {
      requestSchemaOverride: ChallengeRequestSchema,
      middleware: [regionHeaderGuard],
    }),
    (c) => handleChallenge(c, ctx, c.req.valid("json")),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_auth_passkey_login, {
      middleware: [regionHeaderGuard],
    }),
    (c) => handlePasskeyLogin(c, ctx, c.req.valid("json")),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_auth_recovery_bind_passkey, {
      requestSchemaOverride: RecoveryBindPasskeyRequestSchema,
      middleware: [regionHeaderGuard],
    }),
    (c) => handleRecoveryBindPasskey(c, ctx, c.req.valid("json")),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_session_me, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_session_me)],
    }),
    (c) =>
      jsonContractOk(
        c,
        ADMIN_ROUTE_BY_ID.admin_session_me,
        ctx.authService.toSessionProfile(c.get("authorizedAdmin").session),
      ),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_auth_reauth, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_auth_reauth)],
    }),
    (c) => handleReauth(c, ctx, c.req.valid("json")),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_session_switch_role, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_session_switch_role)],
    }),
    (c) => handleSwitchRole(c, ctx, c.req.valid("json")),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_support_lookup, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_support_lookup)],
    }),
    (c) => handleSupportLookup(c, ctx, c.req.valid("json")),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_metrics_compute_cost, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_metrics_compute_cost)],
    }),
    (c) => handleComputeCost(c, ctx),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_quota_compensate, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_quota_compensate)],
    }),
    (c) => handleQuotaCompensate(c, ctx, c.req.valid("json")),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_approval_approve, {
      requestSchemaOverride: ApprovalActionRequestSchema,
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_approval_approve)],
    }),
    (c) => handleApproveTicket(c, ctx, c.req.valid("param").approvalId, c.req.valid("json")),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_compliance_interceptions, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_compliance_interceptions)],
    }),
    (c) => handleComplianceList(c, ctx, "interceptions"),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_compliance_complaints, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_compliance_complaints)],
    }),
    (c) => handleComplianceList(c, ctx, "complaints"),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_audit_logs, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_audit_logs)],
    }),
    (c) => handleAuditLogsList(c, ctx),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_feedback_list, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_feedback_list)],
    }),
    (c) => handleFeedbackList(c, ctx),
  );
  app.openapi(
    createContractRoute(ADMIN_ROUTE_BY_ID.admin_feedback_update, {
      middleware: [guard(ADMIN_ROUTE_BY_ID.admin_feedback_update)],
    }),
    (c) => handleFeedbackUpdate(c, ctx, c.req.valid("param").feedbackId, c.req.valid("json")),
  );
}

/**
 * Standalone admin-api Hono application factory.
 * Enforces Fail-Startup permission registry completeness, Passkey multi-role reauth,
 * admin_limited DB physical isolation, and append-only HMAC-pseudonymized auditing.
 */
export function createAdminApiApp(options: CreateAdminApiOptions = {}): ServerOpenApiApp {
  const ctx = buildAdminRuntimeContext(options);
  const permissionRules = options.permissionRules ?? ADMIN_ROUTE_PERMISSIONS;
  const app = createOpenApiServerApp({
    validationError: (c, message) => jsonAdminError(c, 400, "INVALID_PAYLOAD", message),
    httpExceptionError: (c, status, _code, message) => {
      const adminCode: ErrorCode =
        status === 401
          ? "ADMIN_UNAUTHENTICATED"
          : status === 403
            ? "ADMIN_RBAC_FORBIDDEN"
            : "INVALID_PAYLOAD";
      return jsonAdminError(c, status, adminCode, message);
    },
    unexpectedError: (c) =>
      jsonAdminError(c, 503, "ADMIN_UNAUTHENTICATED", "Admin service temporarily unavailable"),
  });

  app.openapi(createContractRoute(PROBE_ROUTE_BY_ID.healthz), (c) =>
    jsonContractOk(c, PROBE_ROUTE_BY_ID.healthz, {
      status: "ok",
      service: "pcr-server-admin-api",
      region_code: ctx.regionCode,
      version: ctx.version,
    }),
  );

  app.openapi(createContractRoute(PROBE_ROUTE_BY_ID.readyz), (c) => {
    if (
      isProductionRuntimeEnv(process.env) &&
      collectAdminProductionViolations(options).length > 0
    ) {
      return c.json(
        {
          status: "not_ready",
          service: "pcr-server-admin-api",
          region_code: ctx.regionCode,
          version: ctx.version,
          reason: "PRODUCTION_DEPS_UNCONFIGURED",
        },
        503,
      );
    }
    return jsonContractOk(c, PROBE_ROUTE_BY_ID.readyz, {
      status: "ready",
      service: "pcr-server-admin-api",
      region_code: ctx.regionCode,
      version: ctx.version,
    });
  });

  const productionFailClosedGuard: MiddlewareHandler = async (c, next) => {
    if (
      isProductionRuntimeEnv(process.env) &&
      collectAdminProductionViolations(options).length > 0
    ) {
      return jsonAdminError(
        c,
        503,
        "ADMIN_UNAUTHENTICATED",
        "Admin API production configuration is incomplete (fail-closed)",
      );
    }
    await next();
  };
  const allowedMiddlewareHandlers = new Set<unknown>([productionFailClosedGuard]);
  const adminWildcardPrefix = `${ADMIN_ROUTE_BY_ID.admin_session_me.path.split("/").slice(0, 3).join("/")}/*`;
  app.use(adminWildcardPrefix, productionFailClosedGuard);

  registerAdminCoreRoutes(app, ctx);
  registerAdminOpsClosureRoutes(app, buildAdminOpsRouteDeps(ctx));

  options.routeExtensions?.(app);

  // Fail-Startup verification: throws UnregisteredAdminRouteError if any route lacks a rule.
  assertAllAdminRoutesRegistered(app.routes, permissionRules, allowedMiddlewareHandlers);

  return app;
}

export function startAdminApiServer(
  options: StartAdminApiServerOptions = {},
): ReturnType<typeof serve> {
  validateAdminProductionStartupConfig(options);
  const app = createAdminApiApp(options);
  const hostname = options.host ?? process.env.PCR_ADMIN_HOST ?? "127.0.0.1";
  const port =
    options.port ?? Number.parseInt(process.env.PCR_ADMIN_PORT ?? String(DEFAULT_ADMIN_PORT), 10);
  return serve({ fetch: app.fetch, hostname, port });
}

function isDirectEntrypoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  return path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectEntrypoint()) {
  startAdminApiServer();
}
