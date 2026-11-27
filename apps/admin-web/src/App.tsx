import {
  type AdminAuditRecordView,
  INITIAL_ADMIN_SESSION,
  SAMPLE_ACCOUNTS,
  SAMPLE_ALERTS,
  SAMPLE_AUDIT_LOGS,
  SAMPLE_BASE_EPOCH_MS,
  SAMPLE_CACHE_DENYLIST,
  SAMPLE_COMPLIANCE_COMPLAINTS,
  SAMPLE_COMPLIANCE_INTERCEPTIONS,
  SAMPLE_COMPUTE_COST_BY_REGION,
  SAMPLE_CONFIG_RELEASE_BY_REGION,
  SAMPLE_INCIDENTS,
  SAMPLE_QUOTA_LEDGER,
  SAMPLE_RECOMMENDED_FEED,
  SAMPLE_RUNTIME_FLAGS,
} from "@/lib/sample-admin-state.ts";
import { AccountsView } from "@/views/accounts/AccountsView.tsx";
import { AlertsView } from "@/views/alerts/AlertsView.tsx";
import { AuditLogsView } from "@/views/audit/AuditLogsView.tsx";
import { CacheDenylistView } from "@/views/cache-denylist/CacheDenylistView.tsx";
import { ComplianceView } from "@/views/compliance/ComplianceView.tsx";
import { ConfigReleasesView } from "@/views/config-releases/ConfigReleasesView.tsx";
import { DashboardView } from "@/views/dashboard/DashboardView.tsx";
import { RuntimeFlagsView } from "@/views/flags/RuntimeFlagsView.tsx";
import { IncidentsView } from "@/views/incidents/IncidentsView.tsx";
import { QuotaView } from "@/views/quota/QuotaView.tsx";
import { RecommendedFeedView } from "@/views/recommended-feed/RecommendedFeedView.tsx";
import type { AdminRole, RegionCode } from "@pcr/contracts";
import { Badge, Button, RegionBadge, RoleSwitcher } from "@pcr/ui";
import {
  Activity,
  AlertTriangle,
  Ban,
  Coins,
  FileSearch,
  Flag,
  KeyRound,
  Moon,
  Radio,
  Scale,
  ShieldAlert,
  SlidersHorizontal,
  Sun,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";

export type AdminNavDomain =
  | "dashboard"
  | "accounts"
  | "quota"
  | "recommended-feed"
  | "config-releases"
  | "flags"
  | "alerts"
  | "incidents"
  | "cache-denylist"
  | "compliance"
  | "audit";

export interface RoleSwitchGuardInput {
  readonly currentRole: AdminRole;
  readonly targetRole: AdminRole;
  readonly assignedRoles: readonly AdminRole[];
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs: number;
}

export type RoleSwitchGuardResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly errorCode: "ADMIN_RBAC_FORBIDDEN" | "ADMIN_REAUTH_REQUIRED";
      readonly message: string;
    };

export function evaluateRoleSwitchGuard(input: RoleSwitchGuardInput): RoleSwitchGuardResult {
  if (!input.assignedRoles.includes(input.targetRole)) {
    return {
      allowed: false,
      errorCode: "ADMIN_RBAC_FORBIDDEN",
      message: `ADMIN_RBAC_FORBIDDEN：当前账号未分配 ${input.targetRole} 角色`,
    };
  }
  if (input.targetRole === "viewer" || input.targetRole === input.currentRole) {
    return { allowed: true };
  }
  const validUntil = input.reauthValidUntilEpochMs;
  const hasValidReauth =
    validUntil !== null &&
    Number.isFinite(validUntil) &&
    Number.isFinite(input.nowMs) &&
    validUntil > input.nowMs;
  if (!hasValidReauth) {
    return {
      allowed: false,
      errorCode: "ADMIN_REAUTH_REQUIRED",
      message: "ADMIN_REAUTH_REQUIRED：切换高权限角色前请先完成 Passkey 重验",
    };
  }
  return { allowed: true };
}

interface NavItem {
  readonly id: AdminNavDomain;
  readonly label: string;
}

const NAV_ITEMS: readonly NavItem[] = [
  { id: "dashboard", label: "运行总览与成本" },
  { id: "accounts", label: "账号支持码查账" },
  { id: "quota", label: "配额账本与补偿" },
  { id: "recommended-feed", label: "公开推荐流策展" },
  { id: "config-releases", label: "签名配置灰度发布" },
  { id: "flags", label: "限时应急开关" },
  { id: "alerts", label: "告警与通道升级" },
  { id: "incidents", label: "故障事件闭环" },
  { id: "cache-denylist", label: "公共缓存禁读下架" },
  { id: "compliance", label: "合规与投诉队列" },
  { id: "audit", label: "只追加审计日志" },
];

const REAUTH_WINDOW_SEC = 300;
const REAUTH_TICK_INTERVAL_MS = 1000;
const COMP_MAX_MC = 50_000;
const FLAG_MAX_HOURS = 24;

function NavIcon({ id }: { readonly id: AdminNavDomain }) {
  switch (id) {
    case "dashboard":
      return <Activity className="size-3.5 shrink-0" aria-hidden="true" />;
    case "accounts":
      return <Users className="size-3.5 shrink-0" aria-hidden="true" />;
    case "quota":
      return <Coins className="size-3.5 shrink-0" aria-hidden="true" />;
    case "recommended-feed":
      return <Radio className="size-3.5 shrink-0" aria-hidden="true" />;
    case "config-releases":
      return <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />;
    case "flags":
      return <Flag className="size-3.5 shrink-0" aria-hidden="true" />;
    case "alerts":
      return <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />;
    case "incidents":
      return <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />;
    case "cache-denylist":
      return <Ban className="size-3.5 shrink-0" aria-hidden="true" />;
    case "compliance":
      return <Scale className="size-3.5 shrink-0" aria-hidden="true" />;
    case "audit":
      return <FileSearch className="size-3.5 shrink-0" aria-hidden="true" />;
  }
}

interface ActiveViewProps {
  readonly activeDomain: AdminNavDomain;
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs: number;
  readonly auditLogs: readonly AdminAuditRecordView[];
  readonly onRequestReauth: () => void;
  readonly onRecordStatus: (message: string) => void;
}

function ActiveDomainPanel({
  activeDomain,
  activeRole,
  regionCode,
  reauthValidUntilEpochMs,
  nowMs,
  auditLogs,
  onRequestReauth,
  onRecordStatus,
}: ActiveViewProps) {
  switch (activeDomain) {
    case "dashboard":
      return (
        <DashboardView
          activeRole={activeRole}
          regionCode={regionCode}
          costReport={SAMPLE_COMPUTE_COST_BY_REGION[regionCode]}
        />
      );
    case "accounts":
      return (
        <AccountsView
          activeRole={activeRole}
          regionCode={regionCode}
          accounts={SAMPLE_ACCOUNTS}
          onLookup={(req) => onRecordStatus(`已提交精确查账工单 ${req.ticket_ref_id}`)}
        />
      );
    case "quota":
      return (
        <QuotaView
          activeRole={activeRole}
          regionCode={regionCode}
          entries={SAMPLE_QUOTA_LEDGER}
          compMaxMc={COMP_MAX_MC}
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          nowMs={nowMs}
          onRequestReauth={onRequestReauth}
          onSubmitCompensation={(p) =>
            onRecordStatus(`已创建事件 ${p.incidentId} 批量补偿申请（${p.perAccountMc} mc）`)
          }
        />
      );
    case "recommended-feed":
      return (
        <RecommendedFeedView
          activeRole={activeRole}
          regionCode={regionCode}
          items={SAMPLE_RECOMMENDED_FEED}
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          nowMs={nowMs}
          onRequestReauth={onRequestReauth}
          onCurate={(p) => onRecordStatus(`已提交 PUBLIC 策展条目 ${p.postId}`)}
        />
      );
    case "config-releases":
      return (
        <ConfigReleasesView
          activeRole={activeRole}
          regionCode={regionCode}
          release={SAMPLE_CONFIG_RELEASE_BY_REGION[regionCode]}
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          nowMs={nowMs}
          onRequestReauth={onRequestReauth}
          onPublishCanary={(p) => onRecordStatus(`已推进灰度比例至 ${p.canaryPercent}%`)}
          onRollback={(p) => onRecordStatus(`已触发一键回滚至 ${p.targetConfigVersion}`)}
        />
      );
    case "flags":
      return (
        <RuntimeFlagsView
          activeRole={activeRole}
          regionCode={regionCode}
          flags={SAMPLE_RUNTIME_FLAGS}
          flagMaxHours={FLAG_MAX_HOURS}
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          nowMs={nowMs}
          onRequestReauth={onRequestReauth}
          onUpdateFlag={(p) =>
            onRecordStatus(`已广播限时开关 ${p.flagKey}（ttl=${p.ttlHours} hours）`)
          }
        />
      );
    case "alerts":
      return <AlertsView regionCode={regionCode} alerts={SAMPLE_ALERTS} />;
    case "incidents":
      return <IncidentsView regionCode={regionCode} incidents={SAMPLE_INCIDENTS} />;
    case "cache-denylist":
      return (
        <CacheDenylistView
          activeRole={activeRole}
          regionCode={regionCode}
          entries={SAMPLE_CACHE_DENYLIST}
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          nowMs={nowMs}
          onRequestReauth={onRequestReauth}
          onAddDenylist={(p) => onRecordStatus(`已同步禁读缓存 ${p.contentSha256.slice(0, 12)}...`)}
        />
      );
    case "compliance":
      return (
        <ComplianceView
          activeRole={activeRole}
          regionCode={regionCode}
          interceptions={SAMPLE_COMPLIANCE_INTERCEPTIONS}
          complaints={SAMPLE_COMPLIANCE_COMPLAINTS}
        />
      );
    case "audit":
      return <AuditLogsView logs={auditLogs} />;
  }
}

interface StatusBannerState {
  readonly tone: "ok" | "error";
  readonly message: string;
}

function computeRemainingReauthSec(validUntilEpochMs: number | null, nowMs: number): number {
  if (
    validUntilEpochMs === null ||
    !Number.isFinite(validUntilEpochMs) ||
    !Number.isFinite(nowMs) ||
    validUntilEpochMs <= nowMs
  ) {
    return 0;
  }
  return Math.ceil((validUntilEpochMs - nowMs) / 1000);
}

export function App() {
  const [regionCode, setRegionCode] = useState<RegionCode>(INITIAL_ADMIN_SESSION.bound_region);
  const [activeRole, setActiveRole] = useState<AdminRole>(INITIAL_ADMIN_SESSION.active_role);
  const [activeDomain, setActiveDomain] = useState<AdminNavDomain>("dashboard");
  const [darkMode, setDarkMode] = useState(false);
  const [nowMs, setNowMs] = useState(SAMPLE_BASE_EPOCH_MS);
  const [reauthValidUntilEpochMs, setReauthValidUntilEpochMs] = useState<number | null>(
    INITIAL_ADMIN_SESSION.reauth_valid_until_epoch_ms,
  );
  const [statusBanner, setStatusBanner] = useState<StatusBannerState | null>(null);

  const remainingReauthSec = computeRemainingReauthSec(reauthValidUntilEpochMs, nowMs);

  useEffect(() => {
    if (reauthValidUntilEpochMs === null || !Number.isFinite(reauthValidUntilEpochMs)) {
      return;
    }
    const timer = globalThis.setInterval(() => {
      setNowMs(Date.now());
    }, REAUTH_TICK_INTERVAL_MS);
    return () => {
      globalThis.clearInterval(timer);
    };
  }, [reauthValidUntilEpochMs]);

  function handleTriggerReauth() {
    const currentMs = Date.now();
    setNowMs(currentMs);
    setReauthValidUntilEpochMs(currentMs + REAUTH_WINDOW_SEC * 1000);
    setStatusBanner({
      tone: "ok",
      message: `Passkey 重验已刷新，有效期 ${REAUTH_WINDOW_SEC} sec。`,
    });
  }

  function handleRoleSwitch(targetRole: AdminRole) {
    const liveNowMs = Date.now();
    setNowMs(liveNowMs);
    const decision = evaluateRoleSwitchGuard({
      currentRole: activeRole,
      targetRole,
      assignedRoles: INITIAL_ADMIN_SESSION.assigned_roles,
      reauthValidUntilEpochMs,
      nowMs: liveNowMs,
    });
    if (!decision.allowed) {
      setStatusBanner({ tone: "error", message: decision.message });
      return;
    }
    setActiveRole(targetRole);
    setStatusBanner({
      tone: "ok",
      message: `已切换活跃角色至 ${targetRole}（操作留痕已记录）。`,
    });
  }

  return (
    <div
      data-mode={darkMode ? "dark" : "light"}
      className={`min-h-screen bg-paper text-ink ${darkMode ? "dark" : ""}`}
    >
      <header className="admin-toolbar sticky top-0 z-30">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 lg:px-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <RegionBadge regionCode={regionCode} />
            <h1 className="font-heading text-sm font-semibold tracking-tight text-ink">
              PCR 收敛管理后台
            </h1>
            <select
              aria-label="切换隔离运营区域"
              value={regionCode}
              onChange={(e) => setRegionCode(e.target.value as RegionCode)}
              className="h-7 rounded-[8px] border border-rule-2 bg-surface px-2 font-mono text-[11px] text-ink"
            >
              <option value="CN-Region">CN-Region</option>
              <option value="Global-Region">Global-Region</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <RoleSwitcher
              activeRole={activeRole}
              assignedRoles={INITIAL_ADMIN_SESSION.assigned_roles}
              onSelectRole={handleRoleSwitch}
            />
            <Badge variant={remainingReauthSec > 0 ? "ok" : "warn"} data-slot="reauth-countdown">
              <KeyRound className="size-3" aria-hidden="true" />
              <span>
                {remainingReauthSec > 0 ? `重验有效 ${remainingReauthSec} sec` : "需 Passkey 重验"}
              </span>
            </Badge>
            <Button size="sm" variant="outline" onClick={handleTriggerReauth}>
              重验
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={darkMode ? "切换至浅色模式" : "切换至深色模式"}
              onClick={() => setDarkMode((prev) => !prev)}
            >
              {darkMode ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1440px] grid-cols-1 gap-5 px-4 py-5 lg:grid-cols-[240px_minmax(0,1fr)] lg:px-6">
        <aside className="min-w-0 lg:sticky lg:top-16 lg:h-[calc(100svh-5rem)] lg:overflow-y-auto">
          <nav
            aria-label="管理后台业务域导航"
            className="flex flex-row gap-1 overflow-x-auto rounded-[var(--radius-card)] border border-rule bg-surface p-2 lg:flex-col"
          >
            {NAV_ITEMS.map((item) => {
              const isCurrent = item.id === activeDomain;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-nav-domain={item.id}
                  aria-current={isCurrent ? "page" : undefined}
                  onClick={() => setActiveDomain(item.id)}
                  className={`flex shrink-0 items-center gap-2 rounded-[8px] px-3 py-2 text-left text-xs font-medium whitespace-nowrap transition-colors ${
                    isCurrent
                      ? "bg-primary text-primary-foreground"
                      : "text-ink-2 hover:bg-paper-2 hover:text-ink"
                  }`}
                >
                  <NavIcon id={item.id} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="min-w-0 space-y-4">
          {statusBanner ? (
            <div
              className={
                statusBanner.tone === "error"
                  ? "rounded-lg border border-bad/30 bg-bad-soft px-3.5 py-2 text-xs text-bad"
                  : "rounded-lg border border-ok/30 bg-ok-soft px-3.5 py-2 text-xs text-ok"
              }
            >
              {statusBanner.message}
            </div>
          ) : null}

          <ActiveDomainPanel
            activeDomain={activeDomain}
            activeRole={activeRole}
            regionCode={regionCode}
            reauthValidUntilEpochMs={reauthValidUntilEpochMs}
            nowMs={nowMs}
            auditLogs={SAMPLE_AUDIT_LOGS}
            onRequestReauth={handleTriggerReauth}
            onRecordStatus={(message) => setStatusBanner({ tone: "ok", message })}
          />
        </main>
      </div>
    </div>
  );
}

export default App;
