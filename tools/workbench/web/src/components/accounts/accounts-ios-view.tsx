import { AccountRegisterPanel } from "@/components/accounts/account-register-panel";
import { UserDataWorkspacePanel } from "@/components/accounts/user-data-workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { useWorkbench } from "@/context/workbench-context";
import { REGION_LABELS, TIER_LABELS } from "@/lib/ui-labels";

export function AccountsIosView() {
  const { users, activeAccount, authError, bootstrappingAuth } = useWorkbench();
  const loggedInCount = users.filter((u) => Boolean(u.session)).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-ink">用户注册管理</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            左侧切换或注册测试身份，右侧管理当前账号的真实贴文、高频导播/配额设置及已持久化的脚本与语音资产。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="outline" className="measured">
            已注册 {users.length} 个 · 已登录 {loggedInCount} 个
          </Badge>
          <Badge variant="cool">
            当前身份：{activeAccount.username}（{REGION_LABELS[activeAccount.homeRegion]} ·{" "}
            {TIER_LABELS[activeAccount.subscriptionTier]}）
          </Badge>
        </div>
      </div>

      {bootstrappingAuth && (
        <Alert>
          <AlertTitle>正在初始化默认测试账号</AlertTitle>
          <AlertDescription>正在核验默认测试账号登录状态…</AlertDescription>
        </Alert>
      )}

      {authError && (
        <Alert variant="destructive">
          <AlertTitle>默认测试账号登录提示</AlertTitle>
          <AlertDescription>{authError}</AlertDescription>
        </Alert>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[380px_minmax(0,1fr)]">
        <AccountRegisterPanel />
        <UserDataWorkspacePanel />
      </div>
    </div>
  );
}
