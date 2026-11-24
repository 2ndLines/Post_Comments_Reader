import { ShieldX } from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ComplianceRegionBanner,
  CrossRegionMismatchFullScreen,
  GlobalStatusTopbar,
  IdleExpiredModal,
  QuickCommandPalette,
  RbacSidebar,
  SidebarProvider,
} from "./components/app-shell";
import { AlertBanner, EmptyStateBox } from "./components/ui-primitives";
import {
  AdminApiClient,
  type ClientConnectionMode,
  createDemoAdminPersonas,
} from "./protocols/api-client";
import {
  type ResolvedColorScheme,
  subscribeColorSchemeChanges,
  syncColorSchemeFromStorage,
  toggleColorScheme,
} from "./protocols/color-scheme";
import { ADMIN_ERROR_CODE_LABELS } from "./protocols/copy-dict";
import { DEFAULT_GOVERNANCE_THRESHOLDS } from "./protocols/invariants";
import { canAccessRoute, getVisibleRoutePaths } from "./protocols/rbac-nav";
import type { AdminBearerTokenPayload, NavRoutePath, RegionCode } from "./protocols/types";
import {
  AccountsSubscriptionsView,
  ComputeMarginView,
  PresetDemosView,
  QuotaAnalyticsView,
} from "./views/business-views";
import {
  AccountLookupView,
  ApprovalsView,
  AuditLogsView,
  ErasureTrackingView,
} from "./views/governance-views";
import {
  AiSanityView,
  DomainHealthView,
  ProvidersCacheView,
  SanitizedLogsView,
  SloGatesView,
  type ViewCommonProps,
} from "./views/ops-views";
import { AbExperimentsView, ListeningBehaviorView, RuntimeParamsView } from "./views/product-views";

const ROUTE_COMPONENTS: Record<NavRoutePath, ComponentType<ViewCommonProps>> = {
  "/ops/slo-gates": SloGatesView,
  "/ops/ai-sanity": AiSanityView,
  "/ops/providers-cache": ProvidersCacheView,
  "/ops/domain-health": DomainHealthView,
  "/ops/sanitized-logs": SanitizedLogsView,
  "/business/accounts-subscriptions": AccountsSubscriptionsView,
  "/business/compute-margin": ComputeMarginView,
  "/business/quota-analytics": QuotaAnalyticsView,
  "/business/preset-demos": PresetDemosView,
  "/product/listening-behavior": ListeningBehaviorView,
  "/product/runtime-params": RuntimeParamsView,
  "/product/ab-experiments": AbExperimentsView,
  "/governance/account-lookup": AccountLookupView,
  "/governance/erasure-tracking": ErasureTrackingView,
  "/governance/approvals": ApprovalsView,
  "/governance/audit-logs": AuditLogsView,
};

function resolveInstanceRegion(): RegionCode {
  const params = new URLSearchParams(window.location.search);
  const paramRegion = params.get("instance_region");
  if (paramRegion === "CN-Region" || paramRegion === "Global-Region") {
    return paramRegion;
  }
  const metaEnv = (import.meta as { readonly env?: Record<string, string | undefined> }).env;
  return metaEnv?.VITE_ADMIN_REGION === "CN-Region" ? "CN-Region" : "Global-Region";
}

function resolveInitialRoute(defaultRoute: NavRoutePath): string {
  const path = window.location.pathname;
  if (path === "/" || path.trim().length === 0) {
    return defaultRoute;
  }
  return path;
}

function formatCurrentClock(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function ForbiddenRouteGuardView(props: {
  readonly currentPath: string;
  readonly fallbackRoute: NavRoutePath;
  readonly onGoAuthorized: (route: NavRoutePath) => void;
}): ReactNode {
  return (
    <EmptyStateBox
      icon={<ShieldX size={20} strokeWidth={1.75} aria-hidden="true" />}
      title={`403 ADMIN_RBAC_FORBIDDEN · ${ADMIN_ERROR_CODE_LABELS.ADMIN_RBAC_FORBIDDEN}`}
      description={`当前登录管理员角色无权访问路径 ${props.currentPath}。侧边栏已按最小权限原则物理隐藏未授权模块。`}
      action={
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => props.onGoAuthorized(props.fallbackRoute)}
        >
          返回当前角色默认授权首页 ({props.fallbackRoute})
        </button>
      }
    />
  );
}

export function App(): ReactNode {
  const instanceRegion = useMemo(resolveInstanceRegion, []);
  const personas = useMemo(() => createDemoAdminPersonas(instanceRegion), [instanceRegion]);
  const defaultPersona = personas[0] ?? {
    admin_id: "adm_super_admin",
    display_name: "超级管理员",
    bound_region: instanceRegion,
    roles: ["DEVOPS", "PM", "OPERATIONS", "SUPPORT", "APPROVER"],
    mfa_verified: true,
    last_active_epoch_ms: Date.now(),
  };

  const client = useMemo(
    () =>
      new AdminApiClient({
        deploymentRegion: instanceRegion,
        initialPersona: defaultPersona,
        disableLocalFallback: true,
      }),
    [instanceRegion, defaultPersona],
  );

  const [currentPersona, setCurrentPersona] = useState<AdminBearerTokenPayload>(defaultPersona);
  const [activeRoute, setActiveRoute] = useState<string>(() =>
    resolveInitialRoute(getVisibleRoutePaths(defaultPersona.roles)[0] ?? "/ops/slo-gates"),
  );
  const [themeMode, setThemeMode] = useState<ResolvedColorScheme>(syncColorSchemeFromStorage);
  const [refreshToken, setRefreshToken] = useState(1);
  const [cmdOpen, setCmdOpen] = useState(false);

  useEffect(() => {
    const onShortcut = (ev: globalThis.KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);
  const [lastRefreshText, setLastRefreshText] = useState(formatCurrentClock);
  const [connMode, setConnMode] = useState<ClientConnectionMode>("LIVE_BACKEND");
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [idleTimeoutMin, setIdleTimeoutMin] = useState(
    DEFAULT_GOVERNANCE_THRESHOLDS.t_admin_idle_min,
  );
  const [remainingIdleSec, setRemainingIdleSec] = useState(
    DEFAULT_GOVERNANCE_THRESHOLDS.t_admin_idle_min * 60,
  );

  useEffect(() => subscribeColorSchemeChanges(setThemeMode), []);

  const syncSession = useCallback(async () => {
    try {
      const me = await client.getSessionMe();
      setIdleTimeoutMin(me.idle_timeout_min);
      setConnMode(client.getConnectionMode());
      setSessionError(null);
    } catch (err: unknown) {
      setConnMode(client.getConnectionMode());
      setSessionError(err instanceof Error ? err.message : "区域治理后端服务暂时不可达");
    }
  }, [client]);

  useEffect(() => {
    void syncSession();
  }, [syncSession]);

  useEffect(() => {
    const onPop = () => setActiveRoute(window.location.pathname || "/ops/slo-gates");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    const resetIdle = () => {
      client.touchActivity();
      setRemainingIdleSec(idleTimeoutMin * 60);
    };
    window.addEventListener("keydown", resetIdle);
    window.addEventListener("pointerdown", resetIdle);
    const timer = window.setInterval(() => {
      setRemainingIdleSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => {
      window.removeEventListener("keydown", resetIdle);
      window.removeEventListener("pointerdown", resetIdle);
      window.clearInterval(timer);
    };
  }, [client, idleTimeoutMin]);

  const navigateTo = useCallback((route: NavRoutePath) => {
    const search = window.location.search;
    window.history.pushState(null, "", `${route}${search}`);
    setActiveRoute(route);
  }, []);

  const handleSelectPersona = (next: AdminBearerTokenPayload) => {
    const fresh: AdminBearerTokenPayload = { ...next, last_active_epoch_ms: Date.now() };
    client.setActivePersona(fresh);
    setCurrentPersona(fresh);
    setRemainingIdleSec(idleTimeoutMin * 60);
    if (!canAccessRoute(next.roles, activeRoute)) {
      const firstValid = getVisibleRoutePaths(next.roles)[0] ?? "/governance/approvals";
      navigateTo(firstValid);
    }
    setRefreshToken((n) => n + 1);
    setLastRefreshText(formatCurrentClock());
    void syncSession();
  };

  const handleManualRefresh = useCallback(() => {
    setRefreshToken((n) => n + 1);
    setLastRefreshText(formatCurrentClock());
    void syncSession();
  }, [syncSession]);

  const handleToggleTheme = useCallback(() => {
    setThemeMode(toggleColorScheme());
  }, []);

  const handleReauthenticate = useCallback(() => {
    client.touchActivity();
    setRemainingIdleSec(idleTimeoutMin * 60);
    setRefreshToken((n) => n + 1);
  }, [client, idleTimeoutMin]);

  if (currentPersona.bound_region !== instanceRegion) {
    return (
      <CrossRegionMismatchFullScreen
        instanceRegion={instanceRegion}
        tokenRegion={currentPersona.bound_region}
        onResetToValidPersona={() => handleSelectPersona(defaultPersona)}
      />
    );
  }

  const authorized = canAccessRoute(currentPersona.roles, activeRoute);
  const fallbackRoute = getVisibleRoutePaths(currentPersona.roles)[0] ?? "/governance/approvals";
  const ActiveViewComponent = authorized
    ? ROUTE_COMPONENTS[activeRoute as NavRoutePath]
    : undefined;

  return (
    <SidebarProvider>
      <a href="#main-workspace" className="skip-to-main">
        跳至主内容区
      </a>
      <ComplianceRegionBanner regionCode={instanceRegion} />
      <GlobalStatusTopbar
        activeRoute={activeRoute}
        idleTimeoutMin={idleTimeoutMin}
        remainingIdleSec={remainingIdleSec}
        lastRefreshTimeText={lastRefreshText}
        connectionMode={connMode}
        themeMode={themeMode}
        currentPersona={currentPersona}
        personas={personas}
        onSelectPersona={handleSelectPersona}
        onToggleTheme={handleToggleTheme}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onManualRefresh={handleManualRefresh}
      />

      <div className="console-body-frame">
        <RbacSidebar
          currentPersona={currentPersona}
          activeRoute={activeRoute}
          onNavigate={navigateTo}
        />
        <main id="main-workspace" tabIndex={-1} className="console-main-inset">
          <div className="workspace-container">
            {sessionError ? (
              <AlertBanner
                tone="p0"
                title="区域治理后端连接失败"
                description={`${sessionError}。已禁用本地虚假兜底数据，请检查 admin-server (8791) 运行状态。`}
              />
            ) : null}
            {ActiveViewComponent ? (
              <ActiveViewComponent
                key={`${activeRoute}-${currentPersona.admin_id}-${refreshToken}`}
                client={client}
                regionCode={instanceRegion}
                roles={currentPersona.roles}
                adminId={currentPersona.admin_id}
                onNavigate={navigateTo}
              />
            ) : (
              <ForbiddenRouteGuardView
                currentPath={activeRoute}
                fallbackRoute={fallbackRoute}
                onGoAuthorized={navigateTo}
              />
            )}
          </div>
        </main>
      </div>

      <QuickCommandPalette
        open={cmdOpen}
        currentPersona={currentPersona}
        onClose={() => setCmdOpen(false)}
        onNavigate={navigateTo}
        onToggleTheme={handleToggleTheme}
        onManualRefresh={handleManualRefresh}
      />

      <IdleExpiredModal
        open={remainingIdleSec === 0}
        regionCode={instanceRegion}
        idleTimeoutMin={idleTimeoutMin}
        onReauthenticate={handleReauthenticate}
      />
    </SidebarProvider>
  );
}
