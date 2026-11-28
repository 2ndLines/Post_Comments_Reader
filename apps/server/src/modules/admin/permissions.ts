import type { AdminRole, ErrorCode, RegionCode } from "@pcr/contracts";

export type AdminAuthMode = "public" | "session";
export type AdminHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface AdminRoutePermissionRule {
  readonly method: AdminHttpMethod;
  readonly pathPattern: string;
  readonly authMode: AdminAuthMode;
  readonly allowedRoles: readonly AdminRole[];
  readonly requiresReauth: boolean;
  readonly reauthAction?: string;
  readonly requiresReason: boolean;
  readonly supportsMakerChecker: boolean;
  readonly financialFieldsVisibleRoles: readonly AdminRole[];
  readonly cnOnly?: boolean;
  readonly strictRoleSeparation?: boolean;
}

export interface MountedRouteDescriptor {
  readonly method: string;
  readonly path: string;
  readonly handler?: unknown;
}

export class UnregisteredAdminRouteError extends Error {
  readonly errorCode = "UNREGISTERED_ADMIN_ROUTE" as const;
  readonly unregisteredRoutes: readonly string[];

  constructor(unregisteredRoutes: readonly string[]) {
    super(
      `UNREGISTERED_ADMIN_ROUTE: admin-api startup aborted due to unregistered route(s): ${unregisteredRoutes.join(", ")}`,
    );
    this.name = "UnregisteredAdminRouteError";
    this.unregisteredRoutes = unregisteredRoutes;
  }
}

export class DuplicateAdminPermissionRuleError extends Error {
  readonly errorCode = "DUPLICATE_ADMIN_PERMISSION_RULE" as const;

  constructor(routeKey: string) {
    super(`DUPLICATE_ADMIN_PERMISSION_RULE: duplicate permission rule for ${routeKey}`);
    this.name = "DuplicateAdminPermissionRuleError";
  }
}

const ALL_ADMIN_ROLES: readonly AdminRole[] = ["viewer", "ops", "compliance", "owner"];
const OWNER_ONLY: readonly AdminRole[] = ["owner"];

export const ADMIN_ROUTE_PERMISSIONS: readonly AdminRoutePermissionRule[] = [
  {
    method: "GET",
    pathPattern: "/healthz",
    authMode: "public",
    allowedRoles: [],
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "GET",
    pathPattern: "/readyz",
    authMode: "public",
    allowedRoles: [],
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/auth/challenge",
    authMode: "public",
    allowedRoles: [],
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/auth/passkey-login",
    authMode: "public",
    allowedRoles: [],
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/auth/recovery-bind-passkey",
    authMode: "public",
    allowedRoles: [],
    requiresReauth: false,
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/session/me",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: OWNER_ONLY,
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/auth/reauth",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/session/switch-role",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: true,
    reauthAction: "admin.role.switch",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/accounts/support-lookup",
    authMode: "session",
    allowedRoles: ["ops", "owner"],
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: OWNER_ONLY,
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/metrics/compute-cost",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: OWNER_ONLY,
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/quota/compensate",
    authMode: "session",
    allowedRoles: OWNER_ONLY,
    requiresReauth: true,
    reauthAction: "admin.quota.compensate",
    requiresReason: true,
    supportsMakerChecker: true,
    financialFieldsVisibleRoles: OWNER_ONLY,
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/approvals/:approvalId/approve",
    authMode: "session",
    allowedRoles: ["owner", "ops"],
    requiresReauth: true,
    reauthAction: "admin.approval.approve",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: OWNER_ONLY,
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/compliance/interceptions",
    authMode: "session",
    allowedRoles: ["compliance"],
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
    cnOnly: true,
    strictRoleSeparation: true,
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/compliance/complaints",
    authMode: "session",
    allowedRoles: ["compliance"],
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
    cnOnly: true,
    strictRoleSeparation: true,
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/compliance/complaints/:complaintId/resolve",
    authMode: "session",
    allowedRoles: ["compliance"],
    requiresReauth: true,
    reauthAction: "admin.compliance.complaint.resolve",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
    cnOnly: true,
    strictRoleSeparation: true,
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/config-releases",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/config-releases/publish",
    authMode: "session",
    allowedRoles: OWNER_ONLY,
    requiresReauth: true,
    reauthAction: "admin.config.publish",
    requiresReason: true,
    supportsMakerChecker: true,
    financialFieldsVisibleRoles: OWNER_ONLY,
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/config-releases/rollback",
    authMode: "session",
    allowedRoles: ["owner", "ops"],
    requiresReauth: true,
    reauthAction: "admin.config.rollback",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/flags",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/flags/set",
    authMode: "session",
    allowedRoles: ["owner", "ops"],
    requiresReauth: true,
    reauthAction: "admin.flags.set",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/incidents",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/incidents",
    authMode: "session",
    allowedRoles: ["owner", "ops"],
    requiresReauth: true,
    reauthAction: "admin.incidents.create",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/incidents/:incidentId/status",
    authMode: "session",
    allowedRoles: ["owner", "ops"],
    requiresReauth: true,
    reauthAction: "admin.incidents.status",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/cache-denylist",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/cache-denylist",
    authMode: "session",
    allowedRoles: ["owner", "ops", "compliance"],
    requiresReauth: true,
    reauthAction: "admin.cache_denylist.add",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/recommended-feed",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "POST",
    pathPattern: "/v3/admin/recommended-feed/curate",
    authMode: "session",
    allowedRoles: ["owner", "ops"],
    requiresReauth: true,
    reauthAction: "admin.recommended_feed.curate",
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/audit-logs",
    authMode: "session",
    allowedRoles: ALL_ADMIN_ROLES,
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "GET",
    pathPattern: "/v3/admin/feedback",
    authMode: "session",
    allowedRoles: ["ops", "owner"],
    requiresReauth: false,
    requiresReason: false,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
  {
    method: "PATCH",
    pathPattern: "/v3/admin/feedback/:feedbackId",
    authMode: "session",
    allowedRoles: ["ops", "owner"],
    requiresReauth: false,
    requiresReason: true,
    supportsMakerChecker: false,
    financialFieldsVisibleRoles: [],
  },
];

export function formatAdminRouteKey(method: string, pathPattern: string): string {
  return `${method.trim().toUpperCase()} ${pathPattern.trim()}`;
}

export function buildPermissionRegistryMap(
  rules: readonly AdminRoutePermissionRule[],
): ReadonlyMap<string, AdminRoutePermissionRule> {
  const map = new Map<string, AdminRoutePermissionRule>();
  for (const rule of rules) {
    const key = formatAdminRouteKey(rule.method, rule.pathPattern);
    if (map.has(key)) {
      throw new DuplicateAdminPermissionRuleError(key);
    }
    map.set(key, rule);
  }
  return map;
}

function isForbiddenAuditMutationRoute(route: MountedRouteDescriptor): boolean {
  const method = route.method.toUpperCase();
  return (
    route.path.startsWith("/v3/admin/audit-logs") &&
    (method === "PUT" || method === "PATCH" || method === "DELETE")
  );
}

/**
 * Fail-Startup completeness check: every route mounted on Hono admin-api MUST be
 * registered in the table-driven permission registry with zero duplicates.
 * Only explicitly tracked internal middleware function references may be exempted.
 */
export function assertAllAdminRoutesRegistered(
  mountedRoutes: readonly MountedRouteDescriptor[],
  rules: readonly AdminRoutePermissionRule[] = ADMIN_ROUTE_PERMISSIONS,
  allowedMiddlewareHandlers: ReadonlySet<unknown> = new Set(),
): ReadonlyMap<string, AdminRoutePermissionRule> {
  const registry = buildPermissionRegistryMap(rules);
  const unregistered: string[] = [];

  for (const route of mountedRoutes) {
    if (route.handler !== undefined && allowedMiddlewareHandlers.has(route.handler)) {
      continue;
    }
    const key = formatAdminRouteKey(route.method, route.path);
    if (isForbiddenAuditMutationRoute(route) || !registry.has(key)) {
      unregistered.push(key);
    }
  }

  if (unregistered.length > 0) {
    throw new UnregisteredAdminRouteError(unregistered);
  }
  return registry;
}

export function canViewFinancialFields(
  rule: AdminRoutePermissionRule,
  activeRole: AdminRole,
): boolean {
  return rule.financialFieldsVisibleRoles.includes(activeRole);
}

export type RouteAccessDecision =
  | {
      readonly allowed: true;
      readonly financialFieldsVisible: boolean;
    }
  | {
      readonly allowed: false;
      readonly statusCode: 403;
      readonly errorCode: ErrorCode;
      readonly message: string;
    };

export function evaluateRouteAccess(input: {
  readonly rule: AdminRoutePermissionRule;
  readonly activeRole: AdminRole;
  readonly assignedRoles: readonly AdminRole[];
  readonly regionCode: RegionCode;
}): RouteAccessDecision {
  if (input.rule.cnOnly === true && input.regionCode !== "CN-Region") {
    return {
      allowed: false,
      statusCode: 403,
      errorCode: "ADMIN_REGION_MISMATCH",
      message: "Compliance moderation records are restricted to CN-Region",
    };
  }
  if (input.rule.strictRoleSeparation === true && input.activeRole !== "compliance") {
    return {
      allowed: false,
      statusCode: 403,
      errorCode: "ADMIN_RBAC_FORBIDDEN",
      message:
        "ROLE_SEPARATION_VIOLATION: active role compliance is required for compliance records",
    };
  }
  if (
    !input.rule.allowedRoles.includes(input.activeRole) ||
    !input.assignedRoles.includes(input.activeRole)
  ) {
    return {
      allowed: false,
      statusCode: 403,
      errorCode: "ADMIN_RBAC_FORBIDDEN",
      message: `Active role ${input.activeRole} is not permitted for ${input.rule.pathPattern}`,
    };
  }
  return {
    allowed: true,
    financialFieldsVisible: canViewFinancialFields(input.rule, input.activeRole),
  };
}
