import { Button } from "@/components/ui/button";
import { useWorkbench } from "@/context/workbench-context";
import { RefreshCw, Settings2, ShieldCheck } from "lucide-react";
import { useState } from "react";

export interface ExecutionAccountBarProps {
  moduleLabel: string;
  showSettingsShortcut?: boolean;
}

export function ExecutionAccountBar({
  moduleLabel,
  showSettingsShortcut = true,
}: ExecutionAccountBarProps) {
  const { activeAccount, refreshUsers, setActiveNav } = useWorkbench();
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshUsers();
    } catch {
      // ignore offline error
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-rule bg-surface/70 px-4 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ink-2">
        <span>
          当前模块：<strong className="font-medium text-ink">{moduleLabel}</strong>
        </span>
        <span>
          签名身份：<strong className="font-medium text-ink">{activeAccount.username}</strong>{" "}
          <span className="measured text-ink-muted">({activeAccount.email})</span>
        </span>
        <span className="inline-flex items-center gap-1 text-ink-muted">
          <ShieldCheck aria-hidden="true" strokeWidth={1.5} className="size-3.5 text-ink-muted" />
          {activeAccount.session ? "已签发设备会话密钥" : "本地测试签名兜底"}
        </span>
      </div>

      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={refreshing}
          onClick={() => {
            void handleRefresh();
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={`size-3 ${refreshing ? "motion-safe:animate-spin" : ""}`}
          />
          同步账本
        </Button>
        {showSettingsShortcut && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              setActiveNav("accounts");
            }}
          >
            <Settings2 aria-hidden="true" className="size-3" />
            iOS 偏好设置
          </Button>
        )}
      </div>
    </div>
  );
}
