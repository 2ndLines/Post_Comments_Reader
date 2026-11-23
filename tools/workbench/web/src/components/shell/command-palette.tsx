import { useTheme } from "@/components/theme-provider";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWorkbench } from "@/context/workbench-context";
import { REGION_LABELS, TIER_LABELS } from "@/lib/ui-labels";
import type { WorkbenchNavKey, WorkbenchUserAccount } from "@/types/workbench";
import {
  Activity,
  AudioLines,
  Cpu,
  FileCheck2,
  LayoutDashboard,
  Moon,
  PanelLeft,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  UserCheck,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

interface PaletteItem {
  readonly id: string;
  readonly group: "页面导航" | "切换执行账号" | "快捷操作";
  readonly title: string;
  readonly subtitle: string;
  readonly shortcut?: string;
  readonly activeTag?: string;
  readonly icon: typeof Search;
  readonly keywords: string;
  readonly onSelect: () => void;
}

const NAV_ICON_MAP: Readonly<Record<WorkbenchNavKey, typeof Search>> = {
  dashboard: LayoutDashboard,
  reports: FileCheck2,
  quality: AudioLines,
  concurrency: ShieldCheck,
  accounts: Users,
  infra: Cpu,
};

export interface CommandPaletteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  navItems: ReadonlyArray<{ key: WorkbenchNavKey; title: string; subtitle: string }>;
  sidebarCollapsed: boolean;
  onSyncLedger: () => void;
  onRefreshHealth: () => void;
  onToggleSidebar: () => void;
}

function buildPaletteItems(params: {
  navItems: CommandPaletteDialogProps["navItems"];
  activeNav: WorkbenchNavKey;
  users: readonly WorkbenchUserAccount[];
  activeAccountId: string;
  theme: "light" | "dark";
  sidebarCollapsed: boolean;
  onSelectNav: (nav: WorkbenchNavKey) => void;
  onSelectAccount: (accountId: string) => void;
  onSyncLedger: () => void;
  onRefreshHealth: () => void;
  onToggleTheme: () => void;
  onToggleSidebar: () => void;
}): PaletteItem[] {
  const navEntries: PaletteItem[] = params.navItems.map((item) => ({
    id: `nav:${item.key}`,
    group: "页面导航",
    title: item.title,
    subtitle: item.subtitle,
    activeTag: params.activeNav === item.key ? "当前所在" : undefined,
    icon: NAV_ICON_MAP[item.key],
    keywords: `${item.title} ${item.subtitle} ${item.key}`,
    onSelect: () => params.onSelectNav(item.key),
  }));

  const accountEntries: PaletteItem[] = params.users.map((user) => ({
    id: `user:${user.accountId}`,
    group: "切换执行账号",
    title: user.username,
    subtitle: `${user.email} · ${REGION_LABELS[user.homeRegion]} · ${TIER_LABELS[user.subscriptionTier]}`,
    activeTag: params.activeAccountId === user.accountId ? "当前账号" : undefined,
    icon: UserCheck,
    keywords: `${user.username} ${user.email} ${REGION_LABELS[user.homeRegion]} ${TIER_LABELS[user.subscriptionTier]}`,
    onSelect: () => params.onSelectAccount(user.accountId),
  }));

  const actionEntries: PaletteItem[] = [
    {
      id: "act:sync",
      group: "快捷操作",
      title: "同步全部账号配额账本",
      subtitle: "刷新测试账号列表、剩余时长与今日调用上限",
      icon: RefreshCw,
      keywords: "同步账本 刷新账号 配额",
      onSelect: params.onSyncLedger,
    },
    {
      id: "act:health",
      group: "快捷操作",
      title: "重新检测双服务连通状态",
      subtitle: "检查网关服务与智能编排服务在线状态",
      icon: Activity,
      keywords: "健康检查 双服务 在线 状态",
      onSelect: params.onRefreshHealth,
    },
    {
      id: "act:sidebar",
      group: "快捷操作",
      title: params.sidebarCollapsed ? "展开左侧导航栏" : "收起侧栏进入专注模式",
      subtitle: "切换导航栏显示，释放更多工作画布",
      shortcut: "⌘\\",
      icon: PanelLeft,
      keywords: "侧栏 折叠 专注模式 导航",
      onSelect: params.onToggleSidebar,
    },
    {
      id: "act:theme",
      group: "快捷操作",
      title: params.theme === "dark" ? "切换至浅色暖石膏主题" : "切换至深色主题",
      subtitle: "切换研发测试管理平台界面明暗外观",
      shortcut: "D",
      icon: params.theme === "dark" ? Sun : Moon,
      keywords: "主题 深色 浅色 暗黑",
      onSelect: params.onToggleTheme,
    },
  ];

  return [...navEntries, ...actionEntries, ...accountEntries];
}

function CommandPaletteResultRow(props: {
  item: PaletteItem;
  highlighted: boolean;
  onHover: () => void;
  onExecute: () => void;
}) {
  const Icon = props.item.icon;
  return (
    <button
      type="button"
      onMouseEnter={props.onHover}
      onClick={props.onExecute}
      className={`flex w-full items-center justify-between gap-3 rounded-[8px] px-3 py-2 text-left transition-colors ${
        props.highlighted ? "bg-signal-soft/85 text-ink" : "text-ink-2 hover:bg-paper-2/70"
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Icon
          aria-hidden="true"
          strokeWidth={1.6}
          className={`size-4 shrink-0 ${props.highlighted ? "text-signal" : "text-ink-muted"}`}
        />
        <div className="min-w-0">
          <div className="truncate text-xs font-medium text-ink">{props.item.title}</div>
          <div className="truncate text-[11px] text-ink-muted">{props.item.subtitle}</div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {props.item.activeTag && (
          <Badge variant="outline" className="text-[10px]">
            {props.item.activeTag}
          </Badge>
        )}
        {props.item.shortcut && <kbd className="unslop-kbd">{props.item.shortcut}</kbd>}
      </div>
    </button>
  );
}

export function CommandPaletteDialog(props: CommandPaletteDialogProps) {
  const { activeNav, setActiveNav, users, activeAccount, setActiveAccountId } = useWorkbench();
  const { theme, setTheme } = useTheme();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const resolvedTheme = theme === "dark" ? "dark" : "light";
  const activeAccountId = activeAccount.accountId;

  const allItems = useMemo(
    () =>
      buildPaletteItems({
        navItems: props.navItems,
        activeNav,
        users,
        activeAccountId,
        theme: resolvedTheme,
        sidebarCollapsed: props.sidebarCollapsed,
        onSelectNav: setActiveNav,
        onSelectAccount: setActiveAccountId,
        onSyncLedger: props.onSyncLedger,
        onRefreshHealth: props.onRefreshHealth,
        onToggleTheme: () => setTheme(resolvedTheme === "dark" ? "light" : "dark"),
        onToggleSidebar: props.onToggleSidebar,
      }),
    [
      props.navItems,
      props.sidebarCollapsed,
      props.onSyncLedger,
      props.onRefreshHealth,
      props.onToggleSidebar,
      activeNav,
      users,
      activeAccountId,
      resolvedTheme,
      setActiveNav,
      setActiveAccountId,
      setTheme,
    ],
  );
  const normalized = query.trim().toLowerCase();
  const filteredItems = useMemo(() => {
    if (!normalized) {
      return allItems;
    }
    return allItems.filter((item) => item.keywords.toLowerCase().includes(normalized));
  }, [allItems, normalized]);

  useEffect(() => {
    if (props.open) {
      setQuery("");
      setSelectedIndex(0);
    }
  }, [props.open]);

  const executeItem = (item: PaletteItem | undefined) => {
    if (!item) {
      return;
    }
    props.onOpenChange(false);
    item.onSelect();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filteredItems.length > 0 ? (prev + 1) % filteredItems.length : 0,
      );
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) =>
        filteredItems.length > 0 ? (prev - 1 + filteredItems.length) % filteredItems.length : 0,
      );
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      executeItem(filteredItems[selectedIndex]);
    }
  };

  const groups: Array<PaletteItem["group"]> = ["页面导航", "快捷操作", "切换执行账号"];
  let flatIdxCounter = 0;

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogTitle className="sr-only">全局命令面板</DialogTitle>
        <DialogDescription className="sr-only">
          搜索页面模块、切换测试账号或执行平台快捷操作
        </DialogDescription>

        <div className="flex items-center gap-2.5 border-b border-rule px-4 py-3">
          <Search aria-hidden="true" strokeWidth={1.6} className="size-4 shrink-0 text-ink-muted" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="跳转模块、切换测试账号或执行操作…"
            aria-label="搜索平台功能与测试账号"
            className="h-7 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:outline-none"
          />
          <kbd className="unslop-kbd shrink-0">ESC</kbd>
        </div>

        <div className="max-h-[380px] space-y-3 overflow-y-auto p-2.5">
          {filteredItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-ink-muted">
              没有找到与「{query}」匹配的模块或测试账号
            </div>
          ) : (
            groups.map((groupName) => {
              const itemsInGroup = filteredItems.filter((i) => i.group === groupName);
              if (itemsInGroup.length === 0) {
                return null;
              }
              return (
                <div key={groupName} className="space-y-1">
                  <div className="px-3 py-1 text-[11px] font-semibold text-ink-muted">
                    {groupName}
                  </div>
                  {itemsInGroup.map((item) => {
                    const rowIdx = flatIdxCounter;
                    flatIdxCounter += 1;
                    return (
                      <CommandPaletteResultRow
                        key={item.id}
                        item={item}
                        highlighted={selectedIndex === rowIdx}
                        onHover={() => setSelectedIndex(rowIdx)}
                        onExecute={() => executeItem(item)}
                      />
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
