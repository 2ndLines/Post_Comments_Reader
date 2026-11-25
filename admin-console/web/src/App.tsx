import { ShieldX } from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AdminLoginScreen,
  ComplianceRegionBanner,
  CrossRegionMismatchFullScreen,
  GlobalStatusTopbar,
  IdleExpiredModal,
  QuickCommandPalette,
  RbacSidebar,
  SidebarProvider,
} from "./components/app-shell";
import { AlertBanner, EmptyStateBox } from "./components/ui-primitives";
import { AdminApiClient, AdminApiError, type ClientConnectionMode } from "./protocols/api-client";
import {
  type ResolvedColorScheme,
  subscribeColorSchemeChanges,
  syncColorSchemeFromStorage,
  toggleColorScheme,
} from "./protocols/color-scheme";
import { ADMIN_ERROR_CODE_LABELS } from "./protocols/copy-dict";
import { DEFAULT_GOVERNANCE_THRESHOLDS } from "./protocols/invariants";
import { canAccessRoute, getVisibleRoutePaths } from "./protocols/rbac-nav";
import type {
  AdminBearerTokenPayload,
  AdminLoginRequest,
  AdminSessionProfile,
  NavRoutePath,
  RegionCode,
} from "./protocols/types";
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

const SESSION_STORAGE_KEY = "pcr_admin_signed_session_v1";

interface StoredSignedSession {
  readonly accessToken: string;
  readonly csrfToken: string;
  readonly profile: AdminSessionProfile;
}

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
  const metaEnv = (import.meta as { readonly env?: Record<string, string | undefined> }).env;
  return metaEnv?.VITE_ADMIN_REGION === "CN-Region" ? "CN-Region" : "Global-Region";
}

function readStoredSession(expectedRegion: RegionCode): StoredSignedSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSignedSession>;
    if (
      typeof parsed.accessToken === "string" &&
      typeof parsed.csrfToken === "string" &&
      parsed.profile &&
      parsed.profile.bound_region === expectedRegion &&
      Array.isArray(parsed.profile.roles) &&
      parsed.profile.roles.length > 0
    ) {
      return parsed as StoredSignedSession;
    }
    return null;
  } catch {
    return null;
  }
}

function persistSignedSession(session: StoredSignedSession | null): void {
  try {
    if (session === null) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // Ignore storage unavailability
  }
}

function toPersonaFromProfile(profile: AdminSessionProfile): AdminBearerTokenPayload {
  return {
    admin_id: profile.admin_id,
    display_name: profile.display_name,
    bound_region: profile.bound_region,
    roles: [...profile.roles],
    mfa_verified: profile.mfa_verified,
    last_active_epoch_ms: Date.now(),
  };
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
  const [authSession, setAuthSession] = useState<StoredSignedSession | null>(() =>
    readStoredSession(instanceRegion),
  );
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const client = useMemo(() => {
    const instance = new AdminApiClient({
      deploymentRegion: instanceRegion,
      disableLocalFallback: true,
    });
    const initial = readStoredSession(instanceRegion);
    if (initial) {
      instance.setSignedSession(initial.accessToken, initial.csrfToken, initial.profile);
    }
    return instance;
  }, [instanceRegion]);

  const [activeRoute, setActiveRoute] = useState<string>(() => {
    const initialRoles = authSession?.profile.roles ?? ["OPERATIONS"];
    return resolveInitialRoute(getVisibleRoutePaths(initialRoles)[0] ?? "/governance/approvals");
  });
  const [themeMode, setThemeMode] = useState<ResolvedColorScheme>(syncColorSchemeFromStorage);
  const [refreshToken, setRefreshToken] = useState(1);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [lastRefreshText, setLastRefreshText] = useState(formatCurrentClock);
  const [connMode, setConnMode] = useState<ClientConnectionMode>("LIVE_BACKEND");
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [idleTimeoutMin, setIdleTimeoutMin] = useState(
    authSession?.profile.idle_timeout_min ?? DEFAULT_GOVERNANCE_THRESHOLDS.t_admin_idle_min,
  );
  const [remainingIdleSec, setRemainingIdleSec] = useState(
    (authSession?.profile.idle_timeout_min ?? DEFAULT_GOVERNANCE_THRESHOLDS.t_admin_idle_min) * 60,
  );
  const lastActivityMsRef = useRef<number>(Date.now());
  const lastKeepaliveMsRef = useRef<number>(Date.now());

  useEffect(() => subscribeColorSchemeChanges(setThemeMode), []);

  const clearAuthAndReturnToLogin = useCallback(
    (reasonMessage?: string) => {
      client.clearSignedSession();
      persistSignedSession(null);
      setAuthSession(null);
      setSessionError(null);
      setCmdOpen(false);
      if (reasonMessage) {
        setLoginError(reasonMessage);
      }
    },
    [client],
  );

  const navigateTo = useCallback((route: NavRoutePath) => {
    window.history.pushState(null, "", route);
    setActiveRoute(route);
  }, []);

  const syncSession = useCallback(async () => {
    if (!authSession) {
      return;
    }
    try {
      const me = await client.getSessionMe();
      setIdleTimeoutMin(me.idle_timeout_min);
      setConnMode(client.getConnectionMode());
      setSessionError(null);
    } catch (err: unknown) {
      setConnMode(client.getConnectionMode());
      if (err instanceof AdminApiError && err.statusCode === 401) {
        clearAuthAndReturnToLogin("当前登录凭证已失效或过期，请重新完成 MFA 身份认证。");
        return;
      }
      setSessionError(err instanceof Error ? err.message : "区域治理后端服务暂时不可达");
    }
  }, [authSession, client, clearAuthAndReturnToLogin]);

  useEffect(() => {
    if (authSession) {
      client.setSignedSession(authSession.accessToken, authSession.csrfToken, authSession.profile);
      void syncSession();
    }
  }, [authSession, client, syncSession]);

  useEffect(() => {
    if (!authSession) return;
    const onShortcut = (ev: globalThis.KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [authSession]);

  useEffect(() => {
    const onPop = () => setActiveRoute(window.location.pathname || "/governance/approvals");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!authSession) {
      client.setSessionLifecycleHandlers({});
      return;
    }
    const nowMs = Date.now();
    lastActivityMsRef.current = nowMs;
    lastKeepaliveMsRef.current = nowMs;
    setRemainingIdleSec(idleTimeoutMin * 60);

    client.setSessionLifecycleHandlers({
      onServerActivity: () => {
        const activeMs = Date.now();
        lastActivityMsRef.current = activeMs;
        lastKeepaliveMsRef.current = activeMs;
        setRemainingIdleSec(idleTimeoutMin * 60);
      },
      onUnauthorized: (err) => {
        const msg =
          err.errorCode === "ADMIN_SESSION_IDLE_EXPIRED"
            ? `会话因无操作超过 ${idleTimeoutMin} 分钟已过期，请重新完成 MFA 身份认证。`
            : "当前登录凭证已失效或过期，请重新完成 MFA 身份认证。";
        clearAuthAndReturnToLogin(msg);
      },
    });

    const resetIdleOnUserInput = () => {
      const activeMs = Date.now();
      lastActivityMsRef.current = activeMs;
      setRemainingIdleSec(idleTimeoutMin * 60);
      if (activeMs - lastKeepaliveMsRef.current >= 60_000) {
        lastKeepaliveMsRef.current = activeMs;
        void client.getSessionMe().catch(() => {
          // 401 is handled by onUnauthorized; ignore transient errors
        });
      }
    };

    const activityEvents: readonly (keyof WindowEventMap)[] = [
      "keydown",
      "pointerdown",
      "wheel",
      "input",
      "change",
      "focus",
    ];
    for (const evName of activityEvents) {
      window.addEventListener(evName, resetIdleOnUserInput, { passive: true });
    }
    const timer = window.setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - lastActivityMsRef.current) / 1000);
      setRemainingIdleSec(Math.max(0, idleTimeoutMin * 60 - elapsedSec));
    }, 1000);
    return () => {
      client.setSessionLifecycleHandlers({});
      for (const evName of activityEvents) {
        window.removeEventListener(evName, resetIdleOnUserInput);
      }
      window.clearInterval(timer);
    };
  }, [authSession, client, clearAuthAndReturnToLogin, idleTimeoutMin]);

  const handleSubmitLogin = useCallback(
    async (payload: AdminLoginRequest) => {
      setLoginBusy(true);
      setLoginError(null);
      try {
        const res = await client.loginWithCredentials(payload);
        const nextSession: StoredSignedSession = {
          accessToken: res.access_token,
          csrfToken: res.csrf_token,
          profile: res.profile,
        };
        persistSignedSession(nextSession);
        setAuthSession(nextSession);
        setIdleTimeoutMin(res.profile.idle_timeout_min);
        setRemainingIdleSec(res.profile.idle_timeout_min * 60);
        setConnMode("LIVE_BACKEND");
        setLastRefreshText(formatCurrentClock());
        if (!canAccessRoute(res.profile.roles, activeRoute)) {
          const firstAuthorized =
            getVisibleRoutePaths(res.profile.roles)[0] ?? "/governance/approvals";
          navigateTo(firstAuthorized);
        }
        setRefreshToken((n) => n + 1);
      } catch (err: unknown) {
        setLoginError(
          err instanceof Error
            ? err.message
            : "身份验证失败，请核对管理员账号、口令及 6 位 MFA 验证码。",
        );
      } finally {
        setLoginBusy(false);
      }
    },
    [activeRoute, client, navigateTo],
  );

  const handleLogout = useCallback(() => {
    void (async () => {
      try {
        await client.logoutSession();
      } catch {
        // Always clear local session even if server already revoked token
      }
      clearAuthAndReturnToLogin();
    })();
  }, [client, clearAuthAndReturnToLogin]);

  const handleManualRefresh = useCallback(() => {
    setRefreshToken((n) => n + 1);
    setLastRefreshText(formatCurrentClock());
    void syncSession();
  }, [syncSession]);

  const handleToggleTheme = useCallback(() => {
    setThemeMode(toggleColorScheme());
  }, []);

  if (!authSession) {
    return (
      <AdminLoginScreen
        regionCode={instanceRegion}
        busy={loginBusy}
        errorMessage={loginError}
        onSubmitLogin={handleSubmitLogin}
      />
    );
  }

  const currentPersona = toPersonaFromProfile(authSession.profile);

  if (currentPersona.bound_region !== instanceRegion) {
    return (
      <CrossRegionMismatchFullScreen
        instanceRegion={instanceRegion}
        tokenRegion={currentPersona.bound_region}
        onReturnToLogin={() => clearAuthAndReturnToLogin("检测到跨区域凭证，已注销当前会话。")}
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
        onLogout={handleLogout}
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
        onReauthenticate={handleLogout}
      />
    </SidebarProvider>
  );
}
