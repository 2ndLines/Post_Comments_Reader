import type {
  AdminRole,
  ChangeRequestKind,
  ComputeCostReportResponse,
  OperationsOverviewResponse,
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
