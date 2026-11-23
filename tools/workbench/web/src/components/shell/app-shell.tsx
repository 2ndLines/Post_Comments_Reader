import { useTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkbench } from "@/context/workbench-context";
import { CACHE_DOMAIN_LABELS, REGION_LABELS, TIER_LABELS } from "@/lib/ui-labels";
import type { WorkbenchNavKey } from "@/types/workbench";
import {
  Activity,
  AudioLines,
  Cpu,
  FileCheck2,
  LayoutDashboard,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  UserCheck,
  Users,
} from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useState } from "react";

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

  return (
    <div className="flex min-h-svh bg-paper text-ink">
      <aside className="apple-sidebar-material sticky top-0 hidden h-svh w-64 shrink-0 flex-col overflow-y-auto text-ink md:flex">
        <div className="px-4 pt-4 pb-3">
          <div className="flex items-center gap-3">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-primary text-xs font-semibold text-primary-foreground">
              PC
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-ink">研发测试管理平台</div>
              <p className="truncate text-xs text-ink-muted">Post&amp;Comments Reader</p>
            </div>
          </div>
        </div>

        <nav className="flex flex-1 flex-col px-3 pb-2" aria-label="主模块导航">
          {NAV_SECTIONS.map((section, sectionIdx) => (
            <div key={section.sectionTitle} className={sectionIdx === 0 ? "mt-1" : "mt-5"}>
              <div className="mb-1.5 px-3 text-[11px] font-medium text-ink-muted">
                {section.sectionTitle}
              </div>
              <div className="flex flex-col gap-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeNav === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        setActiveNav(item.key);
                      }}
                      className={`relative flex items-start gap-2.5 rounded-[8px] px-3 py-2 text-left transition-[transform,color] duration-[90ms] ease-[var(--ease-press)] active:scale-[0.98] ${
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
                        className={`relative z-10 mt-0.5 size-4 shrink-0 ${
                          isActive ? "text-signal" : "text-ink-muted"
                        }`}
                      />
                      <div className="relative z-10 min-w-0">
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

        <div className="p-3">
          <div className="space-y-2 rounded-[8px] border border-rule bg-surface/75 px-3 py-2.5 text-xs text-ink-muted">
            <div className="flex items-center justify-between">
              <span className="text-ink-2">网关服务</span>
              <Badge variant={health.bffOk ? "ok" : "destructive"} className="h-5 px-2 text-[11px]">
                {health.bffOk ? "在线" : "离线"}
              </Badge>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-ink-2">智能编排服务</span>
              <Badge
                variant={health.orchestratorOk ? "ok" : "secondary"}
                className="h-5 px-2 text-[11px]"
              >
                {health.orchestratorOk ? "在线" : "待连接"}
              </Badge>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="apple-toolbar-material sticky top-0 z-30 px-4 py-2.5 md:px-8">
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-2">
                <UserCheck
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="size-3.5 text-ink-muted"
                />
                执行账号
              </span>
              <Select value={activeAccount.accountId} onValueChange={setActiveAccountId}>
                <SelectTrigger
                  size="sm"
                  className="w-[216px] font-medium"
                  aria-label="顶栏全局执行账号切换器"
                >
                  <SelectValue placeholder="选择全局执行账号" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {users.map((u) => (
                    <SelectItem key={u.accountId} value={u.accountId}>
                      {u.username} · {u.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={syncingLedger}
                onClick={() => {
                  void handleSyncLedger();
                }}
                title="刷新全部测试账号的剩余时长与今日调用次数"
              >
                <RefreshCw
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className={`size-3.5 text-ink-muted ${
                    syncingLedger ? "motion-safe:animate-spin" : ""
                  }`}
                />
                同步账本
              </Button>

              <div
                className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-ink-muted"
                title={`当前剩余可用时长：${formatToolbarQuotaMs(activeAccount.remainingQuotaMs)}`}
              >
                <span className="text-ink-2">{REGION_LABELS[activeAccount.homeRegion]}</span>
                <span aria-hidden="true" className="text-rule-2">
                  /
                </span>
                <span className="font-medium text-ink">
                  {TIER_LABELS[activeAccount.subscriptionTier]}
                </span>
                <span aria-hidden="true" className="text-rule-2">
                  /
                </span>
                <span
                  className={
                    activeAccount.remainingQuotaMs <= 0 ? "font-medium text-bad" : "text-ink-muted"
                  }
                >
                  剩余{" "}
                  <span className="measured text-ink">
                    {formatToolbarQuotaMs(activeAccount.remainingQuotaMs)}
                  </span>
                </span>
                <span aria-hidden="true" className="text-rule-2">
                  /
                </span>
                <span>
                  今日调用{" "}
                  <span className="measured text-ink">
                    {activeAccount.dailyCallsUsed}/{activeAccount.dailyLimit}
                  </span>
                </span>
                <span aria-hidden="true" className="text-rule-2">
                  /
                </span>
                <span className="text-ink-2">
                  {CACHE_DOMAIN_LABELS[activeAccount.iosPrefs.default_cache_domain]}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void refreshHealth();
                }}
                title="重新检查网关服务与智能编排服务连接状态"
              >
                <Activity
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="size-3.5 text-ink-muted"
                />
                {health.bffOk && health.orchestratorOk ? "双服务已连通" : "重测服务"}
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={toggleTheme}
                aria-label="切换深浅色主题"
              >
                {theme === "dark" ? (
                  <Sun aria-hidden="true" strokeWidth={1.5} className="size-3.5 text-ink-muted" />
                ) : (
                  <Moon aria-hidden="true" strokeWidth={1.5} className="size-3.5 text-ink-muted" />
                )}
                <span>{theme === "dark" ? "浅色" : "深色"}</span>
                <kbd className="unslop-kbd">D</kbd>
              </Button>
            </div>
          </div>

          <nav
            aria-label="移动端模块导航"
            className="mt-3 flex gap-2 overflow-x-auto border-t border-rule pt-2 md:hidden"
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
                  className={`shrink-0 rounded-[6px] px-3 py-1 text-xs font-medium whitespace-nowrap transition-[transform,background-color,color] duration-[90ms] active:scale-[0.97] ${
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
          <div className="mx-auto w-full max-w-[1400px] px-4 py-6 md:px-8">{children}</div>
        </main>
      </div>
    </div>
  );
}
