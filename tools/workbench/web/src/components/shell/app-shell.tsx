import { CommandPaletteDialog } from "@/components/shell/command-palette";
import { useTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkbench } from "@/context/workbench-context";
import { REGION_LABELS, TIER_LABELS } from "@/lib/ui-labels";
import type { WorkbenchNavKey, WorkbenchUserAccount } from "@/types/workbench";
import {
  AudioLines,
  ChevronRight,
  Cpu,
  FileCheck2,
  LayoutDashboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  Users,
} from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useState } from "react";

interface NavItemSpec {
  key: WorkbenchNavKey;
  title: string;
  subtitle: string;
  icon: typeof Users;
}

interface NavSectionSpec {
  sectionTitle: string;
  items: readonly NavItemSpec[];
}

const NAV_SECTIONS: readonly NavSectionSpec[] = [
  {
    sectionTitle: "概览与决策",
    items: [
      {
        key: "dashboard",
        title: "运行总览",
        subtitle: "通过率、延迟与成本趋势",
        icon: LayoutDashboard,
      },
      {
        key: "reports",
        title: "测试报告中心",
        subtitle: "验收结论与月度预算测算",
        icon: FileCheck2,
      },
    ],
  },
  {
    sectionTitle: "核心测试执行",
    items: [
      {
        key: "quality",
        title: "播客质量与声学调优",
        subtitle: "样本译制与语音试听评分",
        icon: AudioLines,
      },
      {
        key: "concurrency",
        title: "并发压测与红线验证",
        subtitle: "多用户压测与安全红线",
        icon: ShieldCheck,
      },
    ],
  },
  {
    sectionTitle: "测试资源管理",
    items: [
      {
        key: "accounts",
        title: "用户注册管理",
        subtitle: "测试账号与听书业务偏好",
        icon: Users,
      },
      {
        key: "infra",
        title: "基础设施管理",
        subtitle: "模型语音服务与音频缓存",
        icon: Cpu,
      },
    ],
  },
];

const FLAT_NAV_ITEMS: readonly NavItemSpec[] = NAV_SECTIONS.flatMap((s) => s.items);
const SIDEBAR_COLLAPSE_STORAGE_KEY = "workbench_sidebar_collapsed";

function findNavBreadcrumb(navKey: WorkbenchNavKey): { section: string; title: string } {
  for (const section of NAV_SECTIONS) {
    const matched = section.items.find((item) => item.key === navKey);
    if (matched) {
      return { section: section.sectionTitle, title: matched.title };
    }
  }
  return { section: "概览与决策", title: "运行总览" };
}

function formatToolbarQuotaMs(quotaMs: number): string {
  if (quotaMs <= 0) {
    return "0 分钟";
  }
  if (quotaMs >= 3_600_000) {
    return `${(quotaMs / 3_600_000).toFixed(1)} 小时`;
  }
  if (quotaMs >= 60_000) {
    return `${(quotaMs / 60_000).toFixed(1)} 分钟`;
  }
  return `${(quotaMs / 1000).toFixed(1)} 秒`;
}

function resolveServiceHealthStatus(
  bffOk: boolean,
  orchestratorOk: boolean,
): {
  dotClass: string;
  label: string;
  toneClass: string;
} {
  if (bffOk && orchestratorOk) {
    return { dotClass: "bg-ok", label: "双服务在线", toneClass: "text-ink-2" };
  }
  if (bffOk || orchestratorOk) {
    return { dotClass: "bg-warn", label: "部分离线", toneClass: "text-warn" };
  }
  return { dotClass: "bg-bad", label: "服务离线", toneClass: "text-bad" };
}

function TopUtilityToolbar(props: {
  breadcrumb: { section: string; title: string };
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onOpenCommandPalette: () => void;
  users: readonly WorkbenchUserAccount[];
  activeAccount: WorkbenchUserAccount;
  onSelectAccount: (accountId: string) => void;
  syncingLedger: boolean;
  onSyncLedger: () => void;
  bffOk: boolean;
  orchestratorOk: boolean;
  checkingHealth: boolean;
  onRefreshHealth: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}) {
  const { activeAccount } = props;
  const isLoggedIn = Boolean(activeAccount.session);
  const isQuotaExhausted = activeAccount.remainingQuotaMs <= 0;
  const healthMeta = resolveServiceHealthStatus(props.bffOk, props.orchestratorOk);
  const fullAccountTooltip = `${activeAccount.username}（${activeAccount.email}）· ${REGION_LABELS[activeAccount.homeRegion]} · ${TIER_LABELS[activeAccount.subscriptionTier]} · 剩余 ${formatToolbarQuotaMs(activeAccount.remainingQuotaMs)} · 今日调用 ${activeAccount.dailyCallsUsed}/${activeAccount.dailyLimit}`;
  const healthTooltip = `网关服务：${props.bffOk ? "在线" : "离线"} · 智能编排服务：${props.orchestratorOk ? "在线" : "待连接"}（点击重新检测）`;

  return (
    <div className="mx-auto flex h-12 max-w-[1600px] items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        {props.sidebarCollapsed && (
          <button
            type="button"
            onClick={props.onExpandSidebar}
            aria-label="展开左侧导航栏"
            title="展开左侧导航栏（⌘\\）"
            className="relative hidden h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-rule bg-surface px-2.5 text-xs font-medium text-ink-2 transition-colors after:absolute after:-inset-1.5 hover:bg-paper-2 hover:text-ink md:inline-flex"
          >
            <PanelLeftOpen aria-hidden="true" strokeWidth={1.6} className="size-3.5" />
            <span className="hidden sm:inline">导航</span>
          </button>
        )}

        <div className="hidden min-w-0 items-center gap-1 text-xs xl:flex">
          <span className="truncate text-ink-muted">{props.breadcrumb.section}</span>
          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-rule-2" />
          <span className="truncate font-medium text-ink">{props.breadcrumb.title}</span>
        </div>

        <span aria-hidden="true" className="hidden h-4 w-px shrink-0 bg-rule xl:block" />

        <div
          className="flex min-w-0 items-center rounded-[8px] border border-rule bg-surface/90 p-0.5 shadow-[0_1px_2px_oklch(0.23_0.012_255/0.04)]"
          title={fullAccountTooltip}
        >
          <div className="flex min-w-0 items-center pl-2">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${isLoggedIn ? "bg-ok" : "bg-rule-2"}`}
            />
            <Select value={activeAccount.accountId} onValueChange={props.onSelectAccount}>
              <SelectTrigger
                size="sm"
                className="h-7 w-[140px] border-0 bg-transparent px-2 text-xs font-medium shadow-none focus-visible:ring-0 sm:w-[164px]"
                aria-label="顶栏全局执行账号切换器"
              >
                <SelectValue placeholder="选择执行账号">{activeAccount.username}</SelectValue>
              </SelectTrigger>
              <SelectContent position="popper">
                {props.users.map((u) => (
                  <SelectItem key={u.accountId} value={u.accountId}>
                    {u.username} · {u.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-rule" />

          <button
            type="button"
            disabled={props.syncingLedger}
            onClick={props.onSyncLedger}
            aria-label="同步账号配额账本"
            title="刷新全部测试账号的剩余时长与今日调用次数"
            className="relative inline-flex h-7 shrink-0 items-center gap-1 rounded-[6px] px-2 text-xs font-medium text-ink-2 transition-colors after:absolute after:-inset-x-1 after:-inset-y-2 hover:bg-paper-2 hover:text-ink disabled:opacity-50"
          >
            <RefreshCw
              aria-hidden="true"
              strokeWidth={1.6}
              className={`size-3 text-ink-muted ${
                props.syncingLedger ? "motion-safe:animate-spin" : ""
              }`}
            />
            <span className="hidden sm:inline">同步账本</span>
          </button>
        </div>

        <div className="hidden min-w-0 items-center gap-2 text-xs text-ink-muted lg:flex">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-paper-2 px-2.5 py-0.5 text-[11px] font-medium text-ink-2">
            <span>{REGION_LABELS[activeAccount.homeRegion]}</span>
            <span aria-hidden="true" className="text-rule-2">
              ·
            </span>
            <span className="text-ink">{TIER_LABELS[activeAccount.subscriptionTier]}</span>
          </span>

          <span
            className={`measured shrink-0 text-[11px] ${
              isQuotaExhausted ? "font-semibold text-bad" : "text-ink-2"
            }`}
          >
            剩余 {formatToolbarQuotaMs(activeAccount.remainingQuotaMs)}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={props.onOpenCommandPalette}
          aria-label="打开全局命令面板"
          title="全局搜索与快捷跳转（⌘K / Ctrl+K）"
          className="relative inline-flex h-8 shrink-0 items-center gap-2 rounded-[8px] border border-rule bg-surface/80 px-2.5 text-xs text-ink-muted transition-colors after:absolute after:-inset-1.5 hover:border-rule-2 hover:bg-surface hover:text-ink"
        >
          <Search aria-hidden="true" strokeWidth={1.6} className="size-3.5" />
          <span className="hidden whitespace-nowrap sm:inline">搜索 / 跳转</span>
          <kbd className="unslop-kbd hidden md:inline-flex">⌘K</kbd>
        </button>

        <button
          type="button"
          disabled={props.checkingHealth}
          onClick={props.onRefreshHealth}
          aria-label="重新检测双服务连接状态"
          title={healthTooltip}
          className={`relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-transparent px-2.5 text-xs font-medium transition-colors after:absolute after:-inset-1.5 hover:border-rule hover:bg-surface/80 disabled:opacity-60 ${healthMeta.toneClass}`}
        >
          <span
            aria-hidden="true"
            className={`size-2 shrink-0 rounded-full ${healthMeta.dotClass}`}
          />
          <span className="hidden whitespace-nowrap sm:inline">
            {props.checkingHealth ? "检测中…" : healthMeta.label}
          </span>
        </button>

        <span aria-hidden="true" className="h-4 w-px shrink-0 bg-rule" />

        <button
          type="button"
          onClick={props.onToggleTheme}
          aria-label="切换深浅色主题"
          title="切换深浅色主题（快捷键 D）"
          className="relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-transparent px-2.5 text-xs font-medium text-ink-2 transition-colors after:absolute after:-inset-1.5 hover:border-rule hover:bg-surface/80 hover:text-ink"
        >
          {props.theme === "dark" ? (
            <Sun aria-hidden="true" strokeWidth={1.6} className="size-3.5 text-ink-muted" />
          ) : (
            <Moon aria-hidden="true" strokeWidth={1.6} className="size-3.5 text-ink-muted" />
          )}
          <span className="hidden whitespace-nowrap md:inline">
            {props.theme === "dark" ? "浅色" : "深色"}
          </span>
          <kbd className="unslop-kbd hidden lg:inline-flex">D</kbd>
        </button>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const {
    activeNav,
    setActiveNav,
    users,
    activeAccount,
    setActiveAccountId,
    refreshUsers,
    health,
    refreshHealth,
  } = useWorkbench();
  const { theme, setTheme } = useTheme();
  const [syncingLedger, setSyncingLedger] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSE_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  const updateSidebarCollapsed = (next: boolean) => {
    setSidebarCollapsed(next);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSE_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // ignore storage failure
    }
  };

  useEffect(() => {
    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (key === "\\") {
        e.preventDefault();
        setSidebarCollapsed((prev) => {
          const next = !prev;
          try {
            localStorage.setItem(SIDEBAR_COLLAPSE_STORAGE_KEY, next ? "1" : "0");
          } catch {
            // ignore
          }
          return next;
        });
      }
    };
    window.addEventListener("keydown", handleGlobalShortcuts);
    return () => window.removeEventListener("keydown", handleGlobalShortcuts);
  }, []);

  const toggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  const handleSyncLedger = async () => {
    setSyncingLedger(true);
    try {
      await refreshUsers();
    } catch {
      // ignore offline sync error
    } finally {
      setSyncingLedger(false);
    }
  };

  const handleRefreshHealth = async () => {
    setCheckingHealth(true);
    try {
      await refreshHealth();
    } finally {
      setCheckingHealth(false);
    }
  };

  const breadcrumb = findNavBreadcrumb(activeNav);

  return (
    <div className="flex min-h-svh bg-paper text-ink">
      {!sidebarCollapsed && (
        <aside className="apple-sidebar-material sticky top-0 hidden h-svh w-16 shrink-0 flex-col overflow-y-auto text-ink transition-[width] duration-200 md:flex xl:w-60">
          <div className="flex items-center justify-center gap-2 px-2 pt-4 pb-3 xl:justify-between xl:px-4">
            <div className="flex min-w-0 items-center gap-3">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-primary text-xs font-semibold text-primary-foreground">
                PC
              </span>
              <div className="sr-only min-w-0 xl:not-sr-only">
                <div className="truncate text-sm font-medium text-ink">研发测试管理平台</div>
                <p className="truncate text-xs text-ink-muted">Post&amp;Comments Reader</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => updateSidebarCollapsed(true)}
              aria-label="收起侧栏进入专注模式"
              title="收起左侧导航栏（⌘\\）"
              className="relative hidden size-7 shrink-0 items-center justify-center rounded-[6px] text-ink-muted transition-colors after:absolute after:-inset-2 hover:bg-paper-3/60 hover:text-ink xl:inline-flex"
            >
              <PanelLeftClose aria-hidden="true" strokeWidth={1.6} className="size-4" />
            </button>
          </div>

          <nav className="flex flex-1 flex-col px-2 pb-2 xl:px-3" aria-label="主模块导航">
            {NAV_SECTIONS.map((section, sectionIdx) => (
              <div
                key={section.sectionTitle}
                className={sectionIdx === 0 ? "mt-1" : "mt-4 xl:mt-5"}
              >
                <div className="sr-only mb-1.5 px-3 text-[11px] font-medium text-ink-muted xl:not-sr-only">
                  {section.sectionTitle}
                </div>
                <div className="flex flex-col gap-1 xl:gap-0.5">
                  {section.items.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeNav === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        title={`${item.title} — ${item.subtitle}`}
                        aria-label={item.title}
                        onClick={() => {
                          setActiveNav(item.key);
                        }}
                        className={`relative flex items-center justify-center gap-2.5 rounded-[8px] px-2 py-2.5 text-left transition-[transform,color] duration-[90ms] ease-[var(--ease-press)] active:scale-[0.98] xl:items-start xl:justify-start xl:px-3 xl:py-2 ${
                          isActive ? "text-ink" : "text-ink-2 hover:bg-paper-3/60 hover:text-ink"
                        }`}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="apple-sidebar-active-pill"
                            transition={{ type: "spring", bounce: 0, duration: 0.32 }}
                            className="pointer-events-none absolute inset-0 rounded-[8px] bg-signal-soft"
                          />
                        )}
                        <Icon
                          aria-hidden="true"
                          strokeWidth={1.5}
                          className={`relative z-10 size-4 shrink-0 xl:mt-0.5 ${
                            isActive ? "text-signal" : "text-ink-muted"
                          }`}
                        />
                        <div className="sr-only relative z-10 min-w-0 xl:not-sr-only">
                          <div
                            className={`truncate text-xs ${
                              isActive ? "font-semibold" : "font-medium"
                            }`}
                          >
                            {item.title}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-ink-muted">
                            {item.subtitle}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          <div className="p-2 xl:p-3">
            <div
              className="flex flex-col items-center gap-2 rounded-[10px] border border-rule bg-surface/80 p-2 text-xs text-ink-muted xl:items-stretch xl:px-3 xl:py-2.5"
              title={`网关服务：${health.bffOk ? "在线" : "离线"} · 智能编排服务：${health.orchestratorOk ? "在线" : "待连接"}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="sr-only text-ink-2 xl:not-sr-only">网关服务</span>
                <span
                  aria-hidden="true"
                  className={`size-2 rounded-full xl:hidden ${health.bffOk ? "bg-ok" : "bg-bad"}`}
                />
                <Badge
                  variant={health.bffOk ? "ok" : "destructive"}
                  className="hidden h-5 px-2 text-[11px] xl:inline-flex"
                >
                  {health.bffOk ? "在线" : "离线"}
                </Badge>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="sr-only text-ink-2 xl:not-sr-only">智能编排服务</span>
                <span
                  aria-hidden="true"
                  className={`size-2 rounded-full xl:hidden ${health.orchestratorOk ? "bg-ok" : "bg-warn"}`}
                />
                <Badge
                  variant={health.orchestratorOk ? "ok" : "secondary"}
                  className="hidden h-5 px-2 text-[11px] xl:inline-flex"
                >
                  {health.orchestratorOk ? "在线" : "待连接"}
                </Badge>
              </div>
            </div>
          </div>
        </aside>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="apple-toolbar-material sticky top-0 z-30 px-4 md:px-8">
          <TopUtilityToolbar
            breadcrumb={breadcrumb}
            sidebarCollapsed={sidebarCollapsed}
            onExpandSidebar={() => updateSidebarCollapsed(false)}
            onOpenCommandPalette={() => setPaletteOpen(true)}
            users={users}
            activeAccount={activeAccount}
            onSelectAccount={setActiveAccountId}
            syncingLedger={syncingLedger}
            onSyncLedger={() => {
              void handleSyncLedger();
            }}
            bffOk={health.bffOk}
            orchestratorOk={health.orchestratorOk}
            checkingHealth={checkingHealth}
            onRefreshHealth={() => {
              void handleRefreshHealth();
            }}
            theme={theme === "dark" ? "dark" : "light"}
            onToggleTheme={toggleTheme}
          />

          <nav
            aria-label="移动端模块导航"
            className="flex gap-2 overflow-x-auto border-t border-rule py-2 md:hidden"
          >
            {FLAT_NAV_ITEMS.map((item) => {
              const isActive = activeNav === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setActiveNav(item.key);
                  }}
                  className={`relative shrink-0 rounded-[8px] px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-[transform,background-color,color] duration-[90ms] after:absolute after:inset-x-0 after:-inset-y-1.5 active:scale-[0.97] ${
                    isActive
                      ? "bg-primary text-primary-foreground"
                      : "bg-paper-2 text-ink-2 hover:bg-paper-3"
                  }`}
                >
                  {item.title}
                </button>
              );
            })}
          </nav>
        </header>

        <main className="flex-1">
          <div className="mx-auto w-full max-w-[1600px] px-4 py-6 md:px-8">{children}</div>
        </main>
      </div>

      <CommandPaletteDialog
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        activeNav={activeNav}
        navItems={FLAT_NAV_ITEMS}
        users={users}
        activeAccountId={activeAccount.accountId}
        theme={theme === "dark" ? "dark" : "light"}
        sidebarCollapsed={sidebarCollapsed}
        onSelectNav={setActiveNav}
        onSelectAccount={setActiveAccountId}
        onSyncLedger={() => {
          void handleSyncLedger();
        }}
        onRefreshHealth={() => {
          void handleRefreshHealth();
        }}
        onToggleTheme={toggleTheme}
        onToggleSidebar={() => updateSidebarCollapsed(!sidebarCollapsed)}
      />
    </div>
  );
}
