import {
  Activity,
  BarChart3,
  Calculator,
  CheckCheck,
  ChevronRight,
  Clock,
  FileAudio,
  FileSearch,
  FlaskConical,
  GlobeLock,
  Headphones,
  KeyRound,
  Lock,
  LogOut,
  Moon,
  Network,
  OctagonAlert,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  ScrollText,
  Search,
  SearchCheck,
  ShieldAlert,
  SlidersHorizontal,
  Sun,
  Trash2,
  UserCheck,
  Users,
} from "lucide-react";
import { type ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";
import type { ClientConnectionMode } from "../protocols/api-client";
import {
  ADMIN_ROLE_LABELS,
  GATE_AND_SECURITY_COPY,
  SHELL_COPY,
  interpolateCopy,
} from "../protocols/copy-dict";
import { filterNavGroupsForRoles, findNavContextByPath } from "../protocols/rbac-nav";
import type {
  AdminBearerTokenPayload,
  AdminLoginRequest,
  NavIconName,
  NavRoutePath,
  RegionCode,
} from "../protocols/types";
import { useTopLayerDialog } from "./top-layer-dialog";
import { AlertBanner, ModalDialog, RegionLockBadge } from "./ui-primitives";

const TABLET_RAIL_MEDIA = "(min-width: 768px) and (max-width: 1279px)";
const MOBILE_DRAWER_MEDIA = "(max-width: 767px)";

interface SidebarContextValue {
  readonly collapsed: boolean;
  readonly mobileOpen: boolean;
  readonly toggleCollapsed: () => void;
  readonly closeMobile: () => void;
}

const SidebarContext = createContext<SidebarContextValue>({
  collapsed: false,
  mobileOpen: false,
  toggleCollapsed: () => undefined,
  closeMobile: () => undefined,
});

function matchesMedia(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(query).matches;
}

export function resolveShortcutHint(keyChar: string): string {
  if (typeof navigator === "undefined") {
    return `⌘${keyChar}`;
  }
  const isApple = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  return isApple ? `⌘${keyChar}` : `Ctrl+${keyChar}`;
}

export function SidebarProvider(props: { readonly children: ReactNode }): ReactNode {
  const [collapsed, setCollapsed] = useState(() => matchesMedia(TABLET_RAIL_MEDIA));
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia(TABLET_RAIL_MEDIA);
    const onChange = (ev: MediaQueryListEvent) => {
      setCollapsed(ev.matches);
      if (!matchesMedia(MOBILE_DRAWER_MEDIA)) {
        setMobileOpen(false);
      }
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const toggleCollapsed = () => {
    if (matchesMedia(MOBILE_DRAWER_MEDIA)) {
      setMobileOpen((prev) => !prev);
      return;
    }
    setCollapsed((prev) => !prev);
  };

  return (
    <SidebarContext.Provider
      value={{
        collapsed,
        mobileOpen,
        toggleCollapsed,
        closeMobile: () => setMobileOpen(false),
      }}
    >
      {props.children}
    </SidebarContext.Provider>
  );
}

const ICON_COMPONENTS: Record<NavIconName, typeof Activity> = {
  Activity,
  ShieldAlert,
  Network,
  GlobeLock,
  FileSearch,
  Users,
  Calculator,
  BarChart3,
  FileAudio,
  Headphones,
  SlidersHorizontal,
  FlaskConical,
  SearchCheck,
  Trash2,
  CheckCheck,
  ScrollText,
};

export function NavMenuIcon(props: { readonly iconName: NavIconName }): ReactNode {
  const IconComp = ICON_COMPONENTS[props.iconName];
  return <IconComp size={16} strokeWidth={1.75} aria-hidden="true" />;
}

export function ComplianceRegionBanner(props: { readonly regionCode: RegionCode }): ReactNode {
  const isCn = props.regionCode === "CN-Region";
  const bannerText = isCn ? SHELL_COPY.bannerCnRegion : SHELL_COPY.bannerGlobalRegion;
  return (
    <header
      className={`region-isolation-banner ${isCn ? "region-isolation-banner--cn" : "region-isolation-banner--global"}`}
      aria-label="合规区域物理强隔离横幅"
    >
      <span>{bannerText}</span>
      <RegionLockBadge regionCode={props.regionCode} />
    </header>
  );
}

function formatCountdownSec(remainingSec: number): string {
  const clamped = Math.max(0, Math.floor(remainingSec));
  const mm = String(Math.floor(clamped / 60)).padStart(2, "0");
  const ss = String(clamped % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function GlobalStatusTopbar(props: {
  readonly activeRoute: string;
  readonly idleTimeoutMin: number;
  readonly remainingIdleSec: number;
  readonly lastRefreshTimeText: string;
  readonly connectionMode: ClientConnectionMode;
  readonly themeMode: "light" | "dark";
  readonly currentPersona: AdminBearerTokenPayload;
  readonly onLogout: () => void;
  readonly onToggleTheme: () => void;
  readonly onManualRefresh: () => void;
  readonly onOpenCommandPalette: () => void;
}): ReactNode {
  const { collapsed, toggleCollapsed } = useContext(SidebarContext);
  const navCtx = findNavContextByPath(props.activeRoute);
  const isLive = props.connectionMode === "LIVE_BACKEND";
  const primaryRole = props.currentPersona.roles[0] ?? "DEVOPS";

  return (
    <div className="global-status-topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn"
          aria-label={collapsed ? "展开侧边导航栏" : "折叠侧边导航栏"}
          onClick={toggleCollapsed}
        >
          {collapsed ? (
            <PanelLeftOpen size={16} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
        <nav aria-label="当前模块面包屑" className="breadcrumb-trail">
          <span>{navCtx?.group.label ?? "安全门禁"}</span>
          <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="breadcrumb-current">{navCtx?.item.label ?? "权限拦截视图"}</span>
        </nav>
      </div>

      <div className="topbar-right">
        <button
          type="button"
          className="cmd-trigger-btn"
          aria-label="打开授权模块快速跳转面板"
          onClick={props.onOpenCommandPalette}
        >
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>快速跳转</span>
          <kbd className="kbd-chip">{resolveShortcutHint("K")}</kbd>
        </button>

        <span className="topbar-divider" aria-hidden="true" />

        <span
          className="status-badge"
          title={isLive ? "已连接区域实时管理接口" : "当前处于本地演练态"}
        >
          <span
            className={isLive ? "live-dot" : "live-dot live-dot--fallback"}
            aria-hidden="true"
          />
          <span>{isLive ? "实时 API" : "本地演练"}</span>
        </span>

        <button
          type="button"
          className="btn tabular-nums"
          onClick={props.onManualRefresh}
          aria-label="刷新当前视图指标数据"
        >
          <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{props.lastRefreshTimeText}</span>
        </button>

        <span
          className="status-badge tabular-nums"
          title={interpolateCopy(SHELL_COPY.idleCountdownHint, {
            t_admin_idle_min: props.idleTimeoutMin,
          })}
        >
          <Clock size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>{formatCountdownSec(props.remainingIdleSec)}</span>
        </span>

        <span className="topbar-divider" aria-hidden="true" />

        <span
          className="status-badge"
          title={`已认证操作员 ${props.currentPersona.admin_id}（最小权限单角色会话）`}
        >
          <UserCheck size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{props.currentPersona.display_name}</span>
          <span className="mono-code">{ADMIN_ROLE_LABELS[primaryRole]}</span>
        </span>

        <button
          type="button"
          className="btn"
          aria-label="退出当前管理员登录会话"
          onClick={props.onLogout}
        >
          <LogOut size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>退出登录</span>
        </button>

        <button
          type="button"
          className="icon-btn"
          aria-label={props.themeMode === "light" ? "切换至暗色模式" : "切换至亮色模式"}
          onClick={props.onToggleTheme}
        >
          {props.themeMode === "light" ? (
            <Moon size={16} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Sun size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

const LEAST_PRIVILEGE_OPERATOR_DIRECTORY_HINT: readonly {
  readonly adminId: string;
  readonly label: string;
}[] = [
  { adminId: "adm_devops_lin", label: "系统运维工程师 (DEVOPS)" },
  { adminId: "adm_pm_zhou", label: "产品策略经理 (PM)" },
  { adminId: "adm_ops_chen", label: "运营与财务专员 (OPERATIONS)" },
  { adminId: "adm_sup_wang", label: "客服支持专员 (SUPPORT)" },
  { adminId: "adm_sec_zhao", label: "安全治理审批官 (APPROVER)" },
  { adminId: "adm_sec_sun", label: "独立治理审批官 (APPROVER)" },
];

const LOCAL_DEV_DEFAULT_PASSWORD =
  (import.meta as { readonly env?: Record<string, string | boolean | undefined> }).env
    ?.VITE_ADMIN_DEV_PASSWORD ?? "PcrAdmin!2026";
const LOCAL_DEV_DEFAULT_MFA_CODE = "123456";
const IS_LOCAL_DEV_MODE = Boolean(
  (import.meta as { readonly env?: Record<string, string | boolean | undefined> }).env?.DEV,
);

export function AdminLoginScreen(props: {
  readonly regionCode: RegionCode;
  readonly busy: boolean;
  readonly errorMessage: string | null;
  readonly onSubmitLogin: (payload: AdminLoginRequest) => Promise<void>;
}): ReactNode {
  const [adminId, setAdminId] = useState("adm_ops_chen");
  const [password, setPassword] = useState("");
  const [mfaCode, setMfaCode] = useState("");

  const handleSelectOperatorRole = (selectedAdminId: string) => {
    setAdminId(selectedAdminId);
    if (IS_LOCAL_DEV_MODE) {
      setPassword(String(LOCAL_DEV_DEFAULT_PASSWORD));
      setMfaCode(LOCAL_DEV_DEFAULT_MFA_CODE);
    }
  };

  const canSubmit =
    !props.busy &&
    adminId.trim().length >= 3 &&
    password.length >= 6 &&
    /^\d{6}$/.test(mfaCode.trim());

  const handleSubmit = (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (!canSubmit) return;
    void props.onSubmitLogin({
      admin_id: adminId.trim(),
      password,
      mfa_code: mfaCode.trim(),
    });
  };

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <ComplianceRegionBanner regionCode={props.regionCode} />
      <main className="admin-login-shell" id="main-workspace">
        <section className="surface-card admin-login-card" aria-label="区域管理后台零信任登录">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <KeyRound size={20} strokeWidth={1.75} aria-hidden="true" />
              <h1 className="page-title">区域管理后台身份认证</h1>
            </div>
            <RegionLockBadge regionCode={props.regionCode} />
          </div>

          <p className="page-subtitle">
            全环境已禁用默认全权限账号与前端身份切换器。请使用所属最小权限角色账号与 6 位动态 MFA
            验证码登录，服务端将签发 HS256 JWT 并写入不可篡改审计日志。
          </p>

          {props.errorMessage ? (
            <AlertBanner tone="p0" title="认证未通过" description={props.errorMessage} />
          ) : null}

          <form
            onSubmit={handleSubmit}
            style={{ display: "flex", flexDirection: "column", gap: "14px" }}
          >
            <div className="form-field">
              <label htmlFor="admin-login-id" className="form-label">
                <span>管理员账号 ID</span>
                <span className="mono-code">admin_id</span>
              </label>
              <input
                id="admin-login-id"
                name="admin_id"
                autoComplete="username"
                className="input-control mono-code"
                value={adminId}
                onChange={(ev) => setAdminId(ev.target.value)}
                required
              />
            </div>

            <div className="form-field">
              <label htmlFor="admin-login-password" className="form-label">
                <span>登录口令</span>
                <span className="mono-code">password</span>
              </label>
              <input
                id="admin-login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                className="input-control"
                value={password}
                onChange={(ev) => setPassword(ev.target.value)}
                placeholder="请输入区域管理员登录口令"
                required
              />
            </div>

            <div className="form-field">
              <label htmlFor="admin-login-mfa" className="form-label">
                <span>多因素认证动态码（6 位数字）</span>
                <span className="mono-code">mfa_code</span>
              </label>
              <input
                id="admin-login-mfa"
                name="mfa_code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                className="input-control mono-code"
                value={mfaCode}
                onChange={(ev) => setMfaCode(ev.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="例如 123456"
                required
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{props.busy ? "正在校验凭证..." : "验证身份并登录"}</span>
            </button>
          </form>

          <div className="admin-login-roles-box">
            <div className="metric-card-sub" style={{ fontWeight: 600 }}>
              {IS_LOCAL_DEV_MODE
                ? "本合规区域最小权限角色目录（本地开发态：点击角色自动填入账号、口令与 MFA 码）"
                : "本合规区域最小权限角色目录（点击可填入账号 ID）"}
            </div>
            <div className="admin-login-roles-grid">
              {LEAST_PRIVILEGE_OPERATOR_DIRECTORY_HINT.map((entry) => (
                <button
                  key={entry.adminId}
                  type="button"
                  className="btn"
                  style={{ justifyContent: "space-between", fontSize: "12px" }}
                  onClick={() => handleSelectOperatorRole(entry.adminId)}
                >
                  <span className="mono-code">{entry.adminId}</span>
                  <span style={{ color: "var(--text-secondary)", fontWeight: 500 }}>
                    {entry.label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

interface CommandEntry {
  readonly id: string;
  readonly groupLabel: string;
  readonly label: string;
  readonly searchKey: string;
  readonly badgeText: string;
  readonly iconName: NavIconName;
  readonly run: () => void;
}

function buildCommandEntries(options: {
  readonly currentPersona: AdminBearerTokenPayload;
  readonly onNavigate: (route: NavRoutePath) => void;
  readonly onToggleTheme?: () => void;
  readonly onManualRefresh?: () => void;
  readonly onToggleSidebar: () => void;
}): readonly CommandEntry[] {
  const navEntries: CommandEntry[] = filterNavGroupsForRoles(options.currentPersona.roles).flatMap(
    (group) =>
      group.items.map((item) => ({
        id: item.routePath,
        groupLabel: group.label,
        label: item.label,
        searchKey: `${item.label} ${group.label} ${item.routePath}`.toLowerCase(),
        badgeText: group.label,
        iconName: item.iconName,
        run: () => options.onNavigate(item.routePath),
      })),
  );

  const quickActions: CommandEntry[] = [
    ...(options.onManualRefresh
      ? [
          {
            id: "action.refresh",
            groupLabel: "快捷操作",
            label: "立即刷新当前视图监控数据",
            searchKey: "刷新 refresh reload 监控指标 快捷操作",
            badgeText: "动作",
            iconName: "Activity" as const,
            run: options.onManualRefresh,
          },
        ]
      : []),
    ...(options.onToggleTheme
      ? [
          {
            id: "action.theme",
            groupLabel: "快捷操作",
            label: "切换浅色 / 暗色界面主题",
            searchKey: "暗色 亮色 主题 theme dark light color scheme 快捷操作",
            badgeText: "外观",
            iconName: "SlidersHorizontal" as const,
            run: options.onToggleTheme,
          },
        ]
      : []),
    {
      id: "action.sidebar",
      groupLabel: "快捷操作",
      label: "折叠或展开侧边模块导航栏",
      searchKey: "侧边栏 折叠 展开 sidebar rail 快捷操作",
      badgeText: "布局",
      iconName: "Network",
      run: options.onToggleSidebar,
    },
  ];

  return [...navEntries, ...quickActions];
}

export function QuickCommandPalette(props: {
  readonly open: boolean;
  readonly currentPersona: AdminBearerTokenPayload;
  readonly onClose: () => void;
  readonly onNavigate: (route: NavRoutePath) => void;
  readonly onToggleTheme?: () => void;
  readonly onManualRefresh?: () => void;
}): ReactNode {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { toggleCollapsed } = useContext(SidebarContext);

  useTopLayerDialog({
    dialogRef,
    open: props.open,
    onClose: props.onClose,
    allowLightDismiss: true,
  });

  const allEntries = buildCommandEntries({
    currentPersona: props.currentPersona,
    onNavigate: props.onNavigate,
    ...(props.onToggleTheme ? { onToggleTheme: props.onToggleTheme } : {}),
    ...(props.onManualRefresh ? { onManualRefresh: props.onManualRefresh } : {}),
    onToggleSidebar: toggleCollapsed,
  });
  const trimmed = query.trim().toLowerCase();
  const filtered = trimmed ? allEntries.filter((it) => it.searchKey.includes(trimmed)) : allEntries;

  useEffect(() => {
    if (props.open) {
      inputRef.current?.focus();
    } else {
      setQuery("");
      setSelectedIdx(0);
    }
  }, [props.open]);

  const clampedIdx = Math.min(selectedIdx, Math.max(0, filtered.length - 1));

  const executeEntry = (entry: CommandEntry) => {
    entry.run();
    window.requestAnimationFrame(() => {
      props.onClose();
      document.getElementById("main-workspace")?.focus();
    });
  };

  return (
    <dialog ref={dialogRef} className="cmd-palette-dialog" aria-label="授权模块与快捷操作面板">
      <div className="cmd-palette-input-row">
        <Search size={16} strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          className="cmd-palette-input"
          placeholder="输入模块名称、路由或快捷操作，仅列出当前角色已授权页面"
          value={query}
          onChange={(ev) => {
            setQuery(ev.target.value);
            setSelectedIdx(0);
          }}
          onKeyDown={(ev) => {
            if (ev.key === "ArrowDown") {
              ev.preventDefault();
              setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
            }
            if (ev.key === "ArrowUp") {
              ev.preventDefault();
              setSelectedIdx((i) => Math.max(0, i - 1));
            }
            if (ev.key === "Enter" && filtered[clampedIdx]) {
              ev.preventDefault();
              ev.stopPropagation();
              executeEntry(filtered[clampedIdx]);
            }
          }}
        />
        <kbd className="kbd-chip">ESC</kbd>
      </div>
      <div className="cmd-palette-list">
        {filtered.length === 0 ? (
          <div style={{ padding: "20px 12px", fontSize: "13px", color: "var(--text-muted)" }}>
            未匹配到当前角色有权访问的模块或操作。
          </div>
        ) : (
          filtered.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className={
                idx === clampedIdx
                  ? "cmd-palette-item cmd-palette-item--selected"
                  : "cmd-palette-item"
              }
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={() => executeEntry(item)}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "10px" }}>
                <NavMenuIcon iconName={item.iconName} />
                <span>{item.label}</span>
              </span>
              <span className="mono-code" style={{ color: "var(--text-muted)" }}>
                {item.badgeText}
              </span>
            </button>
          ))
        )}
      </div>
      <div className="cmd-palette-footer">
        <span>上下方向键选择，回车执行</span>
        <span className="mono-code">{`共 ${allEntries.length} 项可用入口`}</span>
      </div>
    </dialog>
  );
}

export function RbacSidebar(props: {
  readonly currentPersona: AdminBearerTokenPayload;
  readonly activeRoute: string;
  readonly onNavigate: (route: NavRoutePath) => void;
}): ReactNode {
  const { collapsed, mobileOpen, closeMobile } = useContext(SidebarContext);
  const visibleGroups = filterNavGroupsForRoles(props.currentPersona.roles);
  const sidebarClass = [
    "console-sidebar",
    collapsed ? "console-sidebar--collapsed" : "",
    mobileOpen ? "console-sidebar--mobile-open" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <aside className={sidebarClass} aria-label="基于角色的侧边模块导航栏">
      {visibleGroups.map((group) => (
        <div key={group.groupKey} className="sidebar-group">
          {collapsed ? null : <div className="sidebar-group-title">{group.label}</div>}
          {group.items.map((item) => {
            const isActive = props.activeRoute === item.routePath;
            return (
              <button
                key={item.itemKey}
                type="button"
                aria-current={isActive ? "page" : undefined}
                aria-label={collapsed ? `${group.label} ${item.label}` : undefined}
                title={collapsed ? item.label : undefined}
                className={isActive ? "sidebar-nav-btn sidebar-nav-btn--active" : "sidebar-nav-btn"}
                onClick={() => {
                  props.onNavigate(item.routePath);
                  closeMobile();
                }}
              >
                <NavMenuIcon iconName={item.iconName} />
                {collapsed ? null : <span>{item.label}</span>}
              </button>
            );
          })}
        </div>
      ))}
      {collapsed ? null : (
        <div className="sidebar-footer-note">
          <Lock
            size={14}
            strokeWidth={1.75}
            aria-hidden="true"
            style={{ flexShrink: 0, marginTop: "2px" }}
          />
          <span>独立加密合规审计库与本后台隔离，常规角色无访问权限。</span>
        </div>
      )}
    </aside>
  );
}

export function CrossRegionMismatchFullScreen(props: {
  readonly instanceRegion: RegionCode;
  readonly tokenRegion: RegionCode;
  readonly onReturnToLogin: () => void;
}): ReactNode {
  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <ComplianceRegionBanner regionCode={props.instanceRegion} />
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
        }}
      >
        <div className="surface-card surface-card--p0" style={{ maxWidth: "620px" }} role="alert">
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <OctagonAlert size={22} strokeWidth={1.75} aria-hidden="true" />
            <h1 className="page-title">403 ADMIN_REGION_MISMATCH</h1>
          </div>
          <p className="alert-desc">
            {interpolateCopy(GATE_AND_SECURITY_COPY.crossRegionTokenBlocked, {
              token_region: props.tokenRegion,
              region_code: props.instanceRegion,
            })}
          </p>
          <div>
            <button type="button" className="btn btn-primary" onClick={props.onReturnToLogin}>
              返回登录页重新认证
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function IdleExpiredModal(props: {
  readonly open: boolean;
  readonly regionCode: RegionCode;
  readonly idleTimeoutMin: number;
  readonly onReauthenticate: () => void;
}): ReactNode {
  return (
    <ModalDialog
      open={props.open}
      title="会话超时锁定 (ADMIN_SESSION_IDLE_EXPIRED)"
      regionCode={props.regionCode}
      allowLightDismiss={false}
      onClose={props.onReauthenticate}
      footer={
        <button type="button" className="btn btn-primary" onClick={props.onReauthenticate}>
          完成 MFA 多因素重认证并恢复会话
        </button>
      }
    >
      <p className="alert-desc">
        {interpolateCopy(SHELL_COPY.idleExpiredReauthPrompt, {
          t_admin_idle_min: props.idleTimeoutMin,
        })}
      </p>
    </ModalDialog>
  );
}
