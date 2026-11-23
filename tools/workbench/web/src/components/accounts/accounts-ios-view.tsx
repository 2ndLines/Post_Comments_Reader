import { AccountRegisterPanel } from "@/components/accounts/account-register-panel";
import { UserDataWorkspacePanel } from "@/components/accounts/user-data-workspace-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useWorkbench } from "@/context/workbench-context";

export function AccountsIosView() {
  const { authError, bootstrappingAuth } = useWorkbench();

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-medium tracking-tight text-ink">用户注册管理</h2>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          左侧管理测试账号、新建注册与密码登录核验，右侧预览并管理选中账号的 iOS
          端设置信息、贴文列表、朗读脚本与合成语音。
        </p>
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
