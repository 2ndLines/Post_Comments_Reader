import type { AdminRole } from "@pcr/contracts";
import { KeyRound } from "lucide-react";
import { cn } from "../lib/cn.ts";

const ALL_ADMIN_ROLES: readonly AdminRole[] = ["viewer", "ops", "compliance", "owner"];

const ROLE_LABELS: Readonly<Record<AdminRole, string>> = {
  viewer: "Viewer · 只读",
  ops: "Ops · 运维",
  compliance: "Compliance · 合规",
  owner: "Owner · 财务/全局",
};

export interface RoleSwitcherProps {
  readonly activeRole: AdminRole;
  readonly assignedRoles: readonly AdminRole[];
  readonly onSelectRole: (targetRole: AdminRole) => void;
  readonly disabled?: boolean;
  readonly className?: string;
}

function isElevationTarget(activeRole: AdminRole, role: AdminRole): boolean {
  return role !== activeRole && role !== "viewer";
}

function resolveRoleTitle(role: AdminRole, isAssigned: boolean, requiresReauth: boolean): string {
  if (!isAssigned) {
    return `当前账号未分配 ${role} 角色`;
  }
  if (requiresReauth) {
    return `切换至 ${role} 角色需 Passkey 重验`;
  }
  return `当前或降权切换至 ${role}`;
}

interface RoleOptionButtonProps {
  readonly role: AdminRole;
  readonly isActive: boolean;
  readonly isAssigned: boolean;
  readonly requiresReauth: boolean;
  readonly disabled: boolean;
  readonly onSelect: (role: AdminRole) => void;
}

function RoleOptionButton({
  role,
  isActive,
  isAssigned,
  requiresReauth,
  disabled,
  onSelect,
}: RoleOptionButtonProps) {
  const buttonDisabled = disabled || !isAssigned;
  const showReauthIcon = requiresReauth && isAssigned;

  return (
    <button
      type="button"
      data-role={role}
      data-active={isActive ? "true" : "false"}
      data-assigned={isAssigned ? "true" : "false"}
      data-requires-reauth={requiresReauth ? "true" : "false"}
      aria-pressed={isActive}
      disabled={buttonDisabled}
      title={resolveRoleTitle(role, isAssigned, requiresReauth)}
      onClick={() => {
        if (!buttonDisabled && !isActive) {
          onSelect(role);
        }
      }}
      className={cn(
        "inline-flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40",
        isActive
          ? "bg-primary text-primary-foreground shadow-xs"
          : "text-ink-2 hover:bg-surface hover:text-ink",
      )}
    >
      <span>{ROLE_LABELS[role]}</span>
      {showReauthIcon ? (
        <KeyRound className="size-3 shrink-0 opacity-80" aria-hidden="true" />
      ) : null}
    </button>
  );
}

export function RoleSwitcher({
  activeRole,
  assignedRoles,
  onSelectRole,
  disabled = false,
  className,
}: RoleSwitcherProps) {
  return (
    <fieldset
      data-slot="role-switcher"
      aria-label="管理员角色切换器"
      className={cn(
        "m-0 inline-flex flex-wrap items-center gap-1 rounded-[10px] border border-rule-2 bg-paper-2 p-1",
        className,
      )}
    >
      {ALL_ADMIN_ROLES.map((role) => (
        <RoleOptionButton
          key={role}
          role={role}
          isActive={role === activeRole}
          isAssigned={assignedRoles.includes(role)}
          requiresReauth={isElevationTarget(activeRole, role)}
          disabled={disabled}
          onSelect={onSelectRole}
        />
      ))}
    </fieldset>
  );
}
