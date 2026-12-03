import type {
  AdminFeedbackItem,
  AdminFeedbackUpdateRequest,
  AdminRole,
  RegionCode,
} from "@pcr/contracts";
import {
  Badge,
  Button,
  ErrorBoundary,
  LanguageSwitcher,
  LocaleProvider,
  type PcrThemeMode,
  PcrUiProvider,
  RegionBadge,
  RoleSwitcher,
  useT,
} from "@pcr/ui";
import {
  Activity,
  AlertTriangle,
  Ban,
  Coins,
  FileSearch,
  Flag,
  KeyRound,
  MessageSquareText,
  Moon,
  Radio,
  Scale,
  ShieldAlert,
  SlidersHorizontal,
  Sun,
  Users,
} from "lucide-react";
import { type ErrorInfo, lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import {
  type AdminTranslator,
  getAdminRoleLabel,
  getRuntimeFlagLabel,
  translateAdminMessage,
} from "@/i18n/labels.ts";
import { ADMIN_ZH_CN_MESSAGES, type AdminMessageKey } from "@/i18n/zh-CN/index.ts";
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
import {
  canAccessFeedbackView,
  getFeedbackStatusLabel,
  SAMPLE_FEEDBACK_ITEMS,
} from "@/views/feedback/feedback-shared.ts";

const AccountsView = lazy(() =>
  import("@/views/accounts/AccountsView.tsx").then((m) => ({ default: m.AccountsView })),
);
const AlertsView = lazy(() =>
  import("@/views/alerts/AlertsView.tsx").then((m) => ({ default: m.AlertsView })),
);
const AuditLogsView = lazy(() =>
  import("@/views/audit/AuditLogsView.tsx").then((m) => ({ default: m.AuditLogsView })),
);
const CacheDenylistView = lazy(() =>
  import("@/views/cache-denylist/CacheDenylistView.tsx").then((m) => ({
    default: m.CacheDenylistView,
  })),
);
const ComplianceView = lazy(() =>
  import("@/views/compliance/ComplianceView.tsx").then((m) => ({ default: m.ComplianceView })),
);
const ConfigReleasesView = lazy(() =>
  import("@/views/config-releases/ConfigReleasesView.tsx").then((m) => ({
    default: m.ConfigReleasesView,
  })),
);
const DashboardView = lazy(() =>
  import("@/views/dashboard/DashboardView.tsx").then((m) => ({ default: m.DashboardView })),
);
const FeedbackView = lazy(() =>
  import("@/views/feedback/FeedbackView.tsx").then((m) => ({ default: m.FeedbackView })),
);
const RuntimeFlagsView = lazy(() =>
  import("@/views/flags/RuntimeFlagsView.tsx").then((m) => ({ default: m.RuntimeFlagsView })),
);
const IncidentsView = lazy(() =>
  import("@/views/incidents/IncidentsView.tsx").then((m) => ({ default: m.IncidentsView })),
);
const QuotaView = lazy(() =>
  import("@/views/quota/QuotaView.tsx").then((m) => ({ default: m.QuotaView })),
);
const RecommendedFeedView = lazy(() =>
  import("@/views/recommended-feed/RecommendedFeedView.tsx").then((m) => ({
    default: m.RecommendedFeedView,
  })),
);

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
  | "feedback"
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
      message: translateAdminMessage("app.guard_rbac_forbidden", {
        角色: getAdminRoleLabel(input.targetRole),
      }),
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
      message: translateAdminMessage("app.guard_reauth_required"),
    };
  }
  return { allowed: true };
}

interface NavItem {
  readonly id: AdminNavDomain;
  readonly labelKey: AdminMessageKey;
  readonly allowedRoles?: readonly AdminRole[];
}

const NAV_ITEMS: readonly NavItem[] = [
  { id: "dashboard", labelKey: "nav.dashboard" },
  { id: "accounts", labelKey: "nav.accounts" },
  { id: "quota", labelKey: "nav.quota" },
  { id: "recommended-feed", labelKey: "nav.recommended-feed" },
  { id: "config-releases", labelKey: "nav.config-releases" },
  { id: "flags", labelKey: "nav.flags" },
  { id: "alerts", labelKey: "nav.alerts" },
  { id: "incidents", labelKey: "nav.incidents" },
  { id: "cache-denylist", labelKey: "nav.cache-denylist" },
  { id: "compliance", labelKey: "nav.compliance" },
  { id: "feedback", labelKey: "nav.feedback", allowedRoles: ["ops", "owner"] },
  { id: "audit", labelKey: "nav.audit" },
];

export function getVisibleNavItems(activeRole: AdminRole): readonly NavItem[] {
  return NAV_ITEMS.filter(
    (item) => item.allowedRoles === undefined || item.allowedRoles.includes(activeRole),
  );
}

const REAUTH_WINDOW_SEC = 300;
const REAUTH_TICK_INTERVAL_MS = 1000;
const COMP_MAX_MC = 50_000;
const FLAG_MAX_HOURS = 24;
const REPRO_URL_PATTERN = /https?:\/\/[^\s"'<>()[\]]+/gi;

function applyLocalFeedbackUpdate(
  items: readonly AdminFeedbackItem[],
  feedbackId: string,
  payload: AdminFeedbackUpdateRequest,
  nowEpochMs: number,
): readonly AdminFeedbackItem[] {
  return items.map((item) => {
    if (item.feedback_id !== feedbackId) {
      return item;
    }
    const shouldRedact = payload.redact_repro_url === true;
    const nextContent = shouldRedact
      ? item.content.replace(REPRO_URL_PATTERN, "[REDACTED_URL]")
      : item.content;
    return {
      ...item,
      content: nextContent,
      status: payload.status ?? item.status,
      internal_note:
        payload.internal_note !== undefined ? payload.internal_note : item.internal_note,
      external_ticket_ref:
        payload.external_ticket_ref !== undefined
          ? payload.external_ticket_ref
          : item.external_ticket_ref,
      repro_url_redacted: shouldRedact ? true : item.repro_url_redacted,
      updated_at_epoch_ms: nowEpochMs,
    };
  });
}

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
    case "feedback":
      return <MessageSquareText className="size-3.5 shrink-0" aria-hidden="true" />;
    case "audit":
      return <FileSearch className="size-3.5 shrink-0" aria-hidden="true" />;
  }
}

interface ActiveViewProps {
  readonly t: AdminTranslator;
  readonly activeDomain: AdminNavDomain;
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs: number;
  readonly auditLogs: readonly AdminAuditRecordView[];
  readonly feedbackItems: readonly AdminFeedbackItem[];
  readonly onUpdateFeedback: (feedbackId: string, payload: AdminFeedbackUpdateRequest) => void;
  readonly onNavigateDomain: (domain: AdminNavDomain) => void;
  readonly onRequestReauth: () => void;
  readonly onRecordStatus: (message: string) => void;
}

function ActiveDomainPanel({
  t,
  activeDomain,
  activeRole,
  regionCode,
  reauthValidUntilEpochMs,
  nowMs,
  auditLogs,
  feedbackItems,
  onUpdateFeedback,
  onNavigateDomain,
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
          onLookup={(req) => onRecordStatus(t("app.status_lookup", { 工单号: req.ticket_ref_id }))}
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
            onRecordStatus(t("app.status_comp", { 事件单: p.incidentId, 毫点: p.perAccountMc }))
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
          onCurate={(p) => onRecordStatus(t("app.status_curate", { 编号: p.postId }))}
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
          onPublishCanary={(p) => onRecordStatus(t("app.status_canary", { 比例: p.canaryPercent }))}
          onRollback={(p) =>
            onRecordStatus(t("app.status_rollback", { 版本: p.targetConfigVersion }))
          }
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
            onRecordStatus(
              t("app.status_flag", {
                开关: getRuntimeFlagLabel(t, p.flagKey),
                小时: p.ttlHours,
              }),
            )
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
          onAddDenylist={(p) =>
            onRecordStatus(t("app.status_denylist", { 摘要: p.contentSha256.slice(0, 12) }))
          }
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
    case "feedback":
      return (
        <FeedbackView
          activeRole={activeRole}
          regionCode={regionCode}
          items={feedbackItems}
          onUpdateFeedback={onUpdateFeedback}
          onJumpToSupportLookup={() => onNavigateDomain("accounts")}
        />
      );
    case "audit":
      return <AuditLogsView logs={auditLogs} />;
  }
}

function ViewLoadingFallback({ label }: { readonly label: string }) {
  return (
    <output
      data-slot="view-loading"
      aria-live="polite"
      className="block rounded-[var(--radius-card)] border border-rule bg-surface px-4 py-6 text-xs text-ink-2"
    >
      {label}
    </output>
  );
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

interface AdminAppShellProps {
  readonly darkMode: boolean;
  readonly onToggleDarkMode: () => void;
}

function AdminAppShell({ darkMode, onToggleDarkMode }: AdminAppShellProps) {
  const t = useT(ADMIN_ZH_CN_MESSAGES);
  const [regionCode, setRegionCode] = useState<RegionCode>(INITIAL_ADMIN_SESSION.bound_region);
  const [activeRole, setActiveRole] = useState<AdminRole>(INITIAL_ADMIN_SESSION.active_role);
  const [activeDomain, setActiveDomain] = useState<AdminNavDomain>("dashboard");
  const [nowMs, setNowMs] = useState(SAMPLE_BASE_EPOCH_MS);
  const [reauthValidUntilEpochMs, setReauthValidUntilEpochMs] = useState<number | null>(
    INITIAL_ADMIN_SESSION.reauth_valid_until_epoch_ms,
  );
  const [statusBanner, setStatusBanner] = useState<StatusBannerState | null>(null);
  const [feedbackItems, setFeedbackItems] =
    useState<readonly AdminFeedbackItem[]>(SAMPLE_FEEDBACK_ITEMS);

  const remainingReauthSec = computeRemainingReauthSec(reauthValidUntilEpochMs, nowMs);
  const visibleNavItems = getVisibleNavItems(activeRole);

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
      message: t("app.status_reauth_refreshed", { 秒数: REAUTH_WINDOW_SEC }),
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
    if (activeDomain === "feedback" && !canAccessFeedbackView(targetRole)) {
      setActiveDomain("dashboard");
    }
    setStatusBanner({
      tone: "ok",
      message: t("app.status_role_switched", { 角色: getAdminRoleLabel(targetRole) }),
    });
  }

  function handleUpdateFeedback(feedbackId: string, payload: AdminFeedbackUpdateRequest) {
    const liveNowMs = Date.now();
    setFeedbackItems((prev) => applyLocalFeedbackUpdate(prev, feedbackId, payload, liveNowMs));
    const statusLabel = getFeedbackStatusLabel(t, payload.status ?? "OPEN");
    setStatusBanner({
      tone: "ok",
      message: t("app.status_feedback_updated", { 编号: feedbackId, 状态: statusLabel }),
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
            <RegionBadge regionCode={regionCode} localizedOnly />
            <h1 className="font-heading text-sm font-semibold tracking-tight text-ink">
              {t("app.title")}
            </h1>
            <select
              aria-label={t("app.region_select_label")}
              value={regionCode}
              onChange={(e) => setRegionCode(e.target.value as RegionCode)}
              className="h-7 rounded-[8px] border border-rule-2 bg-surface px-2 text-xs text-ink"
            >
              <option value="CN-Region">{t("region.CN-Region")}</option>
              <option value="Global-Region">{t("region.Global-Region")}</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <RoleSwitcher
              activeRole={activeRole}
              assignedRoles={INITIAL_ADMIN_SESSION.assigned_roles}
              localizedOnly
              onSelectRole={handleRoleSwitch}
            />
            <LanguageSwitcher />
            <Badge variant={remainingReauthSec > 0 ? "ok" : "warn"} data-slot="reauth-countdown">
              <KeyRound className="size-3" aria-hidden="true" />
              <span>
                {remainingReauthSec > 0
                  ? t("app.reauth_valid", { 秒数: remainingReauthSec })
                  : t("app.reauth_required")}
              </span>
            </Badge>
            <Button size="sm" variant="outline" onClick={handleTriggerReauth}>
              {t("app.reauth_button")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={darkMode ? t("app.theme_light") : t("app.theme_dark")}
              onClick={onToggleDarkMode}
            >
              {darkMode ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1440px] grid-cols-1 gap-5 px-4 py-5 lg:grid-cols-[240px_minmax(0,1fr)] lg:px-6">
        <aside className="min-w-0 lg:sticky lg:top-16 lg:h-[calc(100svh-5rem)] lg:overflow-y-auto">
          <nav
            aria-label={t("app.nav_label")}
            className="flex flex-row gap-1 overflow-x-auto rounded-[var(--radius-card)] border border-rule bg-surface p-2 lg:flex-col"
          >
            {visibleNavItems.map((item) => {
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
                  <span>{t(item.labelKey)}</span>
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

          <ErrorBoundary key={activeDomain}>
            <Suspense fallback={<ViewLoadingFallback label={t("app.view_loading")} />}>
              <ActiveDomainPanel
                t={t}
                activeDomain={activeDomain}
                activeRole={activeRole}
                regionCode={regionCode}
                reauthValidUntilEpochMs={reauthValidUntilEpochMs}
                nowMs={nowMs}
                auditLogs={SAMPLE_AUDIT_LOGS}
                feedbackItems={feedbackItems}
                onUpdateFeedback={handleUpdateFeedback}
                onNavigateDomain={setActiveDomain}
                onRequestReauth={handleTriggerReauth}
                onRecordStatus={(message) => setStatusBanner({ tone: "ok", message })}
              />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}

export interface AdminRootProviderProps {
  readonly children: ReactNode;
  readonly themeMode?: PcrThemeMode;
  readonly onError?: (error: Error, errorInfo: ErrorInfo) => void;
  readonly onReset?: () => void;
}

export function AdminRootProvider({
  children,
  themeMode = "light",
  onError,
  onReset,
}: AdminRootProviderProps) {
  return (
    <PcrUiProvider themeMode={themeMode}>
      <LocaleProvider messages={ADMIN_ZH_CN_MESSAGES}>
        <ErrorBoundary {...(onError ? { onError } : {})} {...(onReset ? { onReset } : {})}>
          {children}
        </ErrorBoundary>
      </LocaleProvider>
    </PcrUiProvider>
  );
}

export function App() {
  const [darkMode, setDarkMode] = useState(false);

  return (
    <AdminRootProvider themeMode={darkMode ? "dark" : "light"}>
      <AdminAppShell darkMode={darkMode} onToggleDarkMode={() => setDarkMode((prev) => !prev)} />
    </AdminRootProvider>
  );
}

export default App;
