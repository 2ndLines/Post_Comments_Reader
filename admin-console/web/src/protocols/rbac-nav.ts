import { NAV_GROUP_LABELS, NAV_ITEM_LABELS } from "./copy-dict";
import type {
  AdminRole,
  ApprovalStatus,
  NavGroupKey,
  NavIconName,
  NavItemKey,
  NavRoutePath,
  RuntimeParamGroupKey,
} from "./types";

export interface NavItemDefinition {
  readonly itemKey: NavItemKey;
  readonly label: string;
  readonly routePath: NavRoutePath;
  readonly iconName: NavIconName;
  readonly allowedRoles: readonly AdminRole[];
}

export interface NavGroupDefinition {
  readonly groupKey: NavGroupKey;
  readonly label: string;
  readonly items: readonly NavItemDefinition[];
}

export type MakerCheckerReason =
  | "ALLOWED"
  | "MISSING_APPROVER_ROLE"
  | "SELF_APPROVAL_BLOCKED"
  | "NOT_PENDING_STATUS";

export interface MakerCheckerDecision {
  readonly allowed: boolean;
  readonly reason: MakerCheckerReason;
}

export const NAV_GROUPS: readonly NavGroupDefinition[] = [
  {
    groupKey: "nav.group.ops",
    label: NAV_GROUP_LABELS["nav.group.ops"],
    items: [
      {
        itemKey: "nav.ops.slo_gates",
        label: NAV_ITEM_LABELS["nav.ops.slo_gates"],
        routePath: "/ops/slo-gates",
        iconName: "Activity",
        allowedRoles: ["DEVOPS", "PM", "APPROVER"],
      },
      {
        itemKey: "nav.ops.ai_sanity",
        label: NAV_ITEM_LABELS["nav.ops.ai_sanity"],
        routePath: "/ops/ai-sanity",
        iconName: "ShieldAlert",
        allowedRoles: ["DEVOPS", "PM", "APPROVER"],
      },
      {
        itemKey: "nav.ops.providers_cache",
        label: NAV_ITEM_LABELS["nav.ops.providers_cache"],
        routePath: "/ops/providers-cache",
        iconName: "Network",
        allowedRoles: ["DEVOPS", "APPROVER"],
      },
      {
        itemKey: "nav.ops.domain_health",
        label: NAV_ITEM_LABELS["nav.ops.domain_health"],
        routePath: "/ops/domain-health",
        iconName: "GlobeLock",
        allowedRoles: ["DEVOPS", "PM", "APPROVER"],
      },
      {
        itemKey: "nav.ops.sanitized_logs",
        label: NAV_ITEM_LABELS["nav.ops.sanitized_logs"],
        routePath: "/ops/sanitized-logs",
        iconName: "FileSearch",
        allowedRoles: ["DEVOPS", "APPROVER"],
      },
    ],
  },
  {
    groupKey: "nav.group.business",
    label: NAV_GROUP_LABELS["nav.group.business"],
    items: [
      {
        itemKey: "nav.business.accounts_subs",
        label: NAV_ITEM_LABELS["nav.business.accounts_subs"],
        routePath: "/business/accounts-subscriptions",
        iconName: "Users",
        allowedRoles: ["DEVOPS", "PM", "OPERATIONS", "APPROVER"],
      },
      {
        itemKey: "nav.business.compute_margin",
        label: NAV_ITEM_LABELS["nav.business.compute_margin"],
        routePath: "/business/compute-margin",
        iconName: "Calculator",
        allowedRoles: ["DEVOPS", "PM", "OPERATIONS", "APPROVER"],
      },
      {
        itemKey: "nav.business.quota_analytics",
        label: NAV_ITEM_LABELS["nav.business.quota_analytics"],
        routePath: "/business/quota-analytics",
        iconName: "BarChart3",
        allowedRoles: ["PM", "OPERATIONS", "APPROVER"],
      },
      {
        itemKey: "nav.business.preset_demos",
        label: NAV_ITEM_LABELS["nav.business.preset_demos"],
        routePath: "/business/preset-demos",
        iconName: "FileAudio",
        allowedRoles: ["PM", "OPERATIONS", "APPROVER"],
      },
    ],
  },
  {
    groupKey: "nav.group.product",
    label: NAV_GROUP_LABELS["nav.group.product"],
    items: [
      {
        itemKey: "nav.product.listening",
        label: NAV_ITEM_LABELS["nav.product.listening"],
        routePath: "/product/listening-behavior",
        iconName: "Headphones",
        allowedRoles: ["DEVOPS", "PM", "OPERATIONS", "APPROVER"],
      },
      {
        itemKey: "nav.product.runtime_params",
        label: NAV_ITEM_LABELS["nav.product.runtime_params"],
        routePath: "/product/runtime-params",
        iconName: "SlidersHorizontal",
        allowedRoles: ["DEVOPS", "PM", "OPERATIONS", "APPROVER"],
      },
      {
        itemKey: "nav.product.ab_experiments",
        label: NAV_ITEM_LABELS["nav.product.ab_experiments"],
        routePath: "/product/ab-experiments",
        iconName: "FlaskConical",
        allowedRoles: ["DEVOPS", "PM", "APPROVER"],
      },
    ],
  },
  {
    groupKey: "nav.group.governance",
    label: NAV_GROUP_LABELS["nav.group.governance"],
    items: [
      {
        itemKey: "nav.governance.account_lookup",
        label: NAV_ITEM_LABELS["nav.governance.account_lookup"],
        routePath: "/governance/account-lookup",
        iconName: "SearchCheck",
        allowedRoles: ["SUPPORT", "APPROVER"],
      },
      {
        itemKey: "nav.governance.erasure_tracking",
        label: NAV_ITEM_LABELS["nav.governance.erasure_tracking"],
        routePath: "/governance/erasure-tracking",
        iconName: "Trash2",
        allowedRoles: ["DEVOPS", "SUPPORT", "APPROVER"],
      },
      {
        itemKey: "nav.governance.approvals",
        label: NAV_ITEM_LABELS["nav.governance.approvals"],
        routePath: "/governance/approvals",
        iconName: "CheckCheck",
        allowedRoles: ["DEVOPS", "PM", "OPERATIONS", "SUPPORT", "APPROVER"],
      },
      {
        itemKey: "nav.governance.audit_logs",
        label: NAV_ITEM_LABELS["nav.governance.audit_logs"],
        routePath: "/governance/audit-logs",
        iconName: "ScrollText",
        allowedRoles: ["APPROVER"],
      },
    ],
  },
];

function hasRoleIntersection(
  userRoles: readonly AdminRole[],
  allowedRoles: readonly AdminRole[],
): boolean {
  for (const role of userRoles) {
    if (allowedRoles.includes(role)) {
      return true;
    }
  }
  return false;
}

export function filterNavGroupsForRoles(
  roles: readonly AdminRole[],
): readonly NavGroupDefinition[] {
  const result: NavGroupDefinition[] = [];
  for (const group of NAV_GROUPS) {
    const visibleItems = group.items.filter((item) =>
      hasRoleIntersection(roles, item.allowedRoles),
    );
    if (visibleItems.length > 0) {
      result.push({
        groupKey: group.groupKey,
        label: group.label,
        items: visibleItems,
      });
    }
  }
  return result;
}

export function getVisibleRoutePaths(roles: readonly AdminRole[]): readonly NavRoutePath[] {
  const groups = filterNavGroupsForRoles(roles);
  const routes: NavRoutePath[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      routes.push(item.routePath);
    }
  }
  return routes;
}

export function findNavContextByPath(
  routePath: string,
): { readonly group: NavGroupDefinition; readonly item: NavItemDefinition } | null {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.routePath === routePath) {
        return { group, item };
      }
    }
  }
  return null;
}

export function canAccessRoute(roles: readonly AdminRole[], routePath: string): boolean {
  const found = findNavContextByPath(routePath);
  if (!found) {
    return false;
  }
  return hasRoleIntersection(roles, found.item.allowedRoles);
}

export function canApproveChangeRequest(params: {
  readonly approverAdminId: string;
  readonly approverRoles: readonly AdminRole[];
  readonly proposedByAdminId: string;
  readonly approvalStatus?: ApprovalStatus;
}): MakerCheckerDecision {
  if (params.approvalStatus !== undefined && params.approvalStatus !== "PENDING_APPROVAL") {
    return { allowed: false, reason: "NOT_PENDING_STATUS" };
  }
  if (!params.approverRoles.includes("APPROVER")) {
    return { allowed: false, reason: "MISSING_APPROVER_ROLE" };
  }
  if (
    params.approverAdminId.trim().length === 0 ||
    params.approverAdminId === params.proposedByAdminId
  ) {
    return { allowed: false, reason: "SELF_APPROVAL_BLOCKED" };
  }
  return { allowed: true, reason: "ALLOWED" };
}

export function canViewFinancialMetrics(roles: readonly AdminRole[]): boolean {
  return hasRoleIntersection(roles, ["PM", "OPERATIONS", "APPROVER"]);
}

const PM_SYNTHESIS_PAUSE_FIELDS = new Set([
  "pause_turn_ms",
  "pause_topic_ms",
  "pause_narrative_ms",
]);

export function canEditRuntimeParamField(
  roles: readonly AdminRole[],
  group: RuntimeParamGroupKey,
  field: string,
): boolean {
  if (group === "selection" || group === "reranker") {
    return roles.includes("PM");
  }
  if (group === "ingestion" || group === "client_limits") {
    return roles.includes("DEVOPS");
  }
  if (group === "commercial") {
    return roles.includes("OPERATIONS");
  }
  if (roles.includes("DEVOPS")) {
    return true;
  }
  return roles.includes("PM") && PM_SYNTHESIS_PAUSE_FIELDS.has(field);
}

export const EXPERIMENT_WHITELIST_FIELDS = [
  "reranker.w_u",
  "reranker.w_d",
  "reranker.w_s",
  "reranker.w_t",
  "reranker.theta_brief",
  "reranker.theta_junk",
  "synthesis.pause_turn_ms",
  "synthesis.pause_topic_ms",
  "synthesis.pause_narrative_ms",
] as const;
