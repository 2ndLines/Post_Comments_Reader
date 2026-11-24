import type {
  AdminRole,
  ChangeRequestKind,
  ComputeCostReportResponse,
  OperationsOverviewResponse,
  RuntimeParams,
} from "./contracts.ts";

const CHANGE_REQUEST_INITIATOR_ROLES: Readonly<Record<ChangeRequestKind, readonly AdminRole[]>> = {
  RUNTIME_PARAMS: ["DEVOPS", "PM", "OPERATIONS"],
  PROVIDER_ROUTING: ["DEVOPS"],
  CLOUD_DEGRADE_SWITCH: ["DEVOPS"],
  STATIC_SAMPLE_POST: ["OPERATIONS"],
  AB_EXPERIMENT: ["PM"],
  QUOTA_COMPENSATION: ["SUPPORT"],
};

const FINANCIAL_AUTHORIZED_ROLES: readonly AdminRole[] = ["PM", "OPERATIONS", "APPROVER"];

const PM_SYNTHESIS_PAUSE_FIELDS = new Set([
  "pause_turn_ms",
  "pause_topic_ms",
  "pause_narrative_ms",
]);

function getAuthorizedRolesForRuntimeParamField(
  group: keyof RuntimeParams,
  field: string,
): readonly AdminRole[] {
  if (group === "selection" || group === "reranker") {
    return ["PM"];
  }
  if (group === "commercial") {
    return ["OPERATIONS"];
  }
  if (group === "synthesis") {
    return PM_SYNTHESIS_PAUSE_FIELDS.has(field) ? ["PM"] : ["DEVOPS"];
  }
  return ["DEVOPS"];
}

export function findUnauthorizedRuntimeParamFields(
  callerRoles: readonly AdminRole[],
  beforeParams: RuntimeParams,
  afterParams: RuntimeParams,
): string[] {
  const unauthorized: string[] = [];
  const groups = [
    "selection",
    "ingestion",
    "reranker",
    "synthesis",
    "client_limits",
    "commercial",
  ] as const;

  for (const group of groups) {
    const beforeGroup = beforeParams[group] as Record<string, number>;
    const afterGroup = afterParams[group] as Record<string, number>;
    for (const field of Object.keys(afterGroup)) {
      if (beforeGroup[field] !== afterGroup[field]) {
        const allowedRoles = getAuthorizedRolesForRuntimeParamField(group, field);
        if (!hasAnyRequiredRole(callerRoles, allowedRoles)) {
          unauthorized.push(`${group}.${field}`);
        }
      }
    }
  }
  return unauthorized;
}

export function hasAnyRequiredRole(
  callerRoles: readonly AdminRole[],
  requiredRoles: readonly AdminRole[],
): boolean {
  return callerRoles.some((role) => requiredRoles.includes(role));
}

export function getAllowedInitiatorRoles(kind: ChangeRequestKind): readonly AdminRole[] {
  return CHANGE_REQUEST_INITIATOR_ROLES[kind];
}

export function canSubmitChangeRequestKind(
  callerRoles: readonly AdminRole[],
  kind: ChangeRequestKind,
): boolean {
  return hasAnyRequiredRole(callerRoles, CHANGE_REQUEST_INITIATOR_ROLES[kind]);
}

export function selectActorRole(
  callerRoles: readonly AdminRole[],
  preferredRoles?: readonly AdminRole[],
): AdminRole {
  if (preferredRoles !== undefined) {
    const matched = callerRoles.find((role) => preferredRoles.includes(role));
    if (matched !== undefined) {
      return matched;
    }
  }
  const firstRole = callerRoles[0];
  return firstRole ?? "DEVOPS";
}

export type MakerCheckerCheckResult =
  | { ok: true }
  | { ok: false; errorCode: "MAKER_CHECKER_VIOLATION"; message: string };

export function assertMakerCheckerSeparation(
  proposedByAdminId: string,
  approverAdminId: string,
): MakerCheckerCheckResult {
  if (proposedByAdminId === approverAdminId) {
    return {
      ok: false,
      errorCode: "MAKER_CHECKER_VIOLATION",
      message:
        "Maker-Checker policy violation: approver_admin_id must differ from proposed_by_admin_id",
    };
  }
  return { ok: true };
}

export function canViewFinancialFields(callerRoles: readonly AdminRole[]): boolean {
  return hasAnyRequiredRole(callerRoles, FINANCIAL_AUTHORIZED_ROLES);
}

export function maskOperationsOverviewForRoles(
  overview: OperationsOverviewResponse,
  callerRoles: readonly AdminRole[],
): OperationsOverviewResponse {
  if (canViewFinancialFields(callerRoles)) {
    return {
      ...overview,
      financial_fields_visible: true,
    };
  }
  return {
    ...overview,
    financial_fields_visible: false,
    net_subscription_revenue: null,
  };
}

export function maskComputeCostReportForRoles(
  report: ComputeCostReportResponse,
  callerRoles: readonly AdminRole[],
): ComputeCostReportResponse {
  if (canViewFinancialFields(callerRoles)) {
    return {
      ...report,
      financial_fields_visible: true,
    };
  }
  return {
    ...report,
    financial_fields_visible: false,
    estimated_total_cost: null,
    estimated_hedged_extra_cost: null,
    estimated_cache_saved_cost: null,
    cost_to_revenue_ratio_pct: null,
    cost_warn_threshold_pct: null,
    cost_warn_triggered: false,
  };
}
