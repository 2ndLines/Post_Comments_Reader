import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkbench } from "@/context/workbench-context";
import {
  WorkbenchApiError,
  apiBatchSeedAccounts,
  apiDeleteUser,
  apiLoginAccount,
  apiRegisterAccount,
} from "@/lib/api-client";
import { REGION_LABELS, TIER_LABELS } from "@/lib/ui-labels";
import {
  REGION_CODES,
  type RegionCode,
  SUBSCRIPTION_TIERS,
  type SubscriptionTier,
  type WorkbenchUserAccount,
} from "@/types/workbench";
import { KeyRound, Trash2, Users } from "lucide-react";
import { useState } from "react";

type AccountDialogKind = "register" | "batch" | "login" | null;
type AccountFilterKey = "all" | "CN-Region" | "Global-Region" | "logged_in";

const ACCOUNT_FILTERS: ReadonlyArray<{ key: AccountFilterKey; label: string }> = [
  { key: "all", label: "全部" },
  { key: "CN-Region", label: "中国内地" },
  { key: "Global-Region", label: "海外通用" },
  { key: "logged_in", label: "已登录" },
];

function formatAuthError(err: unknown): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : "请求执行失败";
}

function formatCompactQuota(quotaMs: number): string {
  if (quotaMs <= 0) {
    return "0 秒（已耗尽）";
  }
  if (quotaMs >= 3_600_000) {
    return `${(quotaMs / 3_600_000).toFixed(1)} 小时`;
  }
  if (quotaMs >= 60_000) {
    return `${(quotaMs / 60_000).toFixed(1)} 分钟`;
  }
  return `${(quotaMs / 1000).toFixed(1)} 秒`;
}

function matchesAccountFilter(
  user: WorkbenchUserAccount,
  filterKey: AccountFilterKey,
  keyword: string,
): boolean {
  if (filterKey === "logged_in" && !user.session) {
    return false;
  }
  if (
    (filterKey === "CN-Region" || filterKey === "Global-Region") &&
    user.homeRegion !== filterKey
  ) {
    return false;
  }
  if (!keyword) {
    return true;
  }
  return (
    user.email.toLowerCase().includes(keyword) ||
    user.username.toLowerCase().includes(keyword) ||
    REGION_LABELS[user.homeRegion].includes(keyword) ||
    TIER_LABELS[user.subscriptionTier].includes(keyword)
  );
}

function RegisterAccountDialog({
  open,
  onOpenChange,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: (summaryText: string) => void;
}) {
  const { registerSessionForUser, refreshUsers } = useWorkbench();
  const [regEmail, setRegEmail] = useState("alice_reader@example.com");
  const [regUsername, setRegUsername] = useState("Alice Reader");
  const [regPassword, setRegPassword] = useState("test123456");
  const [regRegion, setRegRegion] = useState<RegionCode>("Global-Region");
  const [regTier, setRegTier] = useState<SubscriptionTier>("PRO");
  const [submitting, setSubmitting] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleRegister = async () => {
    setSubmitting(true);
    setErrMsg(null);
    try {
      const created = await apiRegisterAccount({
        email: regEmail.trim(),
        username: regUsername.trim() || "Test User",
        password: regPassword,
        home_region: regRegion,
        subscription_tier: regTier,
      });
      registerSessionForUser(created);
      await refreshUsers();
      onOpenChange(false);
      onSuccess(`已创建并切换至账号 ${created.username}（${created.email}）。`);
    } catch (err) {
      setErrMsg(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>注册新测试账号</DialogTitle>
          <DialogDescription>
            创建新的测试账号并设为当前执行身份，初始密码默认为 test123456。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {errMsg && (
            <Alert variant="destructive">
              <AlertTitle>注册失败</AlertTitle>
              <AlertDescription>{errMsg}</AlertDescription>
            </Alert>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="reg-email">邮箱地址</Label>
              <Input
                id="reg-email"
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
                placeholder="user@example.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reg-username">显示昵称</Label>
              <Input
                id="reg-username"
                value={regUsername}
                onChange={(e) => setRegUsername(e.target.value)}
                placeholder="输入昵称"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="reg-password">初始登录密码（默认 test123456）</Label>
            <Input
              id="reg-password"
              value={regPassword}
              onChange={(e) => setRegPassword(e.target.value)}
              className="measured"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>所属区域</Label>
              <Select value={regRegion} onValueChange={(v) => setRegRegion(v as RegionCode)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {REGION_CODES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {REGION_LABELS[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>会员档位</Label>
              <Select value={regTier} onValueChange={(v) => setRegTier(v as SubscriptionTier)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {SUBSCRIPTION_TIERS.map((t) => (
                    <SelectItem key={t} value={t}>
                      {TIER_LABELS[t]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={submitting || !regEmail.trim()}
            onClick={() => {
              void handleRegister();
            }}
          >
            {submitting ? "正在注册…" : "立即注册并切换账号"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BatchSeedAccountsDialog({
  open,
  onOpenChange,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: (summaryText: string) => void;
}) {
  const { refreshUsers } = useWorkbench();
  const [submitting, setSubmitting] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleBatchSeed = async () => {
    setSubmitting(true);
    setErrMsg(null);
    const suffix = String(Date.now()).slice(-4);
    try {
      const seeded = await apiBatchSeedAccounts([
        {
          email: `cn_free_${suffix}@pcr.test`,
          username: `CN Free ${suffix}`,
          home_region: "CN-Region",
          subscription_tier: "FREE",
        },
        {
          email: `cn_pro_${suffix}@pcr.test`,
          username: `CN Pro ${suffix}`,
          home_region: "CN-Region",
          subscription_tier: "PRO",
        },
        {
          email: `global_plus_${suffix}@pcr.test`,
          username: `Global Plus ${suffix}`,
          home_region: "Global-Region",
          subscription_tier: "PLUS",
        },
        {
          email: `global_pro_${suffix}@pcr.test`,
          username: `Global Pro ${suffix}`,
          home_region: "Global-Region",
          subscription_tier: "PRO",
        },
      ]);
      await refreshUsers();
      onOpenChange(false);
      onSuccess(`已批量创建 ${seeded.length} 个跨区域测试账号，初始密码统一为 test123456。`);
    } catch (err) {
      setErrMsg(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>批量创建跨区域测试账号</DialogTitle>
          <DialogDescription>
            一次生成覆盖中国内地与海外通用各档位的测试账号，初始密码统一为 test123456。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2.5 text-xs">
          {errMsg && (
            <Alert variant="destructive">
              <AlertTitle>批量造号失败</AlertTitle>
              <AlertDescription>{errMsg}</AlertDescription>
            </Alert>
          )}

          <div className="space-y-1.5 rounded-[8px] bg-paper-2 p-3 text-ink-2">
            <div>1. 中国内地 · 免费版测试账号</div>
            <div>2. 中国内地 · 专业版测试账号</div>
            <div>3. 海外通用 · 进阶版测试账号</div>
            <div>4. 海外通用 · 专业版测试账号</div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={submitting}
            onClick={() => {
              void handleBatchSeed();
            }}
          >
            {submitting ? "正在批量创建…" : "确认批量创建"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LoginVerifyDialog({
  open,
  onOpenChange,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: (summaryText: string) => void;
}) {
  const { registerSessionForUser } = useWorkbench();
  const [loginEmail, setLoginEmail] = useState("test_bench@gmail.com");
  const [loginPassword, setLoginPassword] = useState("test123456");
  const [submitting, setSubmitting] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleLogin = async () => {
    setSubmitting(true);
    setErrMsg(null);
    try {
      const logged = await apiLoginAccount(loginEmail.trim(), loginPassword);
      registerSessionForUser(logged);
      onOpenChange(false);
      onSuccess(`登录核验通过，已切换至账号 ${logged.username}（${logged.email}）。`);
    } catch (err) {
      setErrMsg(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>账号密码登录核验</DialogTitle>
          <DialogDescription>
            验证测试账号密码是否正常登录，也可输入错误密码测试拦截提示。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {errMsg && (
            <Alert variant="destructive">
              <AlertTitle>登录未通过</AlertTitle>
              <AlertDescription>{errMsg}</AlertDescription>
            </Alert>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="login-email">登录邮箱</Label>
            <Input
              id="login-email"
              value={loginEmail}
              onChange={(e) => setLoginEmail(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="login-password">登录密码</Label>
            <Input
              id="login-password"
              type="password"
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
            />
          </div>

          <div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setLoginEmail("test_bench@gmail.com");
                setLoginPassword("test123456");
                setErrMsg(null);
              }}
            >
              填入默认测试账号
            </Button>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            type="button"
            disabled={submitting || !loginEmail.trim()}
            onClick={() => {
              void handleLogin();
            }}
          >
            {submitting ? "核验中…" : "执行密码登录"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteAccountConfirmDialog({
  targetUser,
  onClose,
  onSuccess,
}: {
  targetUser: WorkbenchUserAccount | null;
  onClose: () => void;
  onSuccess: (summaryText: string) => void;
}) {
  const { removeUserFromState } = useWorkbench();
  const [submitting, setSubmitting] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleConfirmDelete = async () => {
    if (!targetUser) {
      return;
    }
    setSubmitting(true);
    setErrMsg(null);
    try {
      await apiDeleteUser(targetUser.accountId);
      removeUserFromState(targetUser.accountId);
      onClose();
      onSuccess(`已永久删除测试账号 ${targetUser.username}（${targetUser.email}）。`);
    } catch (err) {
      setErrMsg(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={targetUser !== null}
      onOpenChange={(open) => {
        if (!open) {
          setErrMsg(null);
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>确认删除测试账号</DialogTitle>
          <DialogDescription>
            删除后将永久移除账号 {targetUser?.username}（{targetUser?.email}
            ）及其配额记录与私有隔离数据，且无法恢复。
          </DialogDescription>
        </DialogHeader>

        {errMsg && (
          <Alert variant="destructive">
            <AlertTitle>删除账号失败</AlertTitle>
            <AlertDescription>{errMsg}</AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={submitting || !targetUser}
            onClick={() => {
              void handleConfirmDelete();
            }}
          >
            {submitting ? "正在删除…" : "确认永久删除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AccountListItem(props: {
  user: WorkbenchUserAccount;
  isSelected: boolean;
  onSelect: () => void;
  onRequestDelete: () => void;
}) {
  const { user, isSelected } = props;
  const isLoggedIn = Boolean(user.session);
  const isDefaultBench = user.accountId === "usr_test_bench";
  const isQuotaEmpty = user.remainingQuotaMs <= 0;

  return (
    <div
      className={`flex items-start gap-1.5 rounded-[8px] border p-2.5 transition-colors ${
        isSelected
          ? "border-signal/40 bg-signal-soft/75"
          : "border-rule bg-surface hover:bg-paper-2/75"
      }`}
    >
      <button type="button" onClick={props.onSelect} className="min-w-0 flex-1 space-y-1 text-left">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden="true"
              title={isLoggedIn ? "已登录" : "未登录"}
              className={`size-2 shrink-0 rounded-full ${isLoggedIn ? "bg-ok" : "bg-rule-2"}`}
            />
            <span className="truncate text-xs font-semibold text-ink">{user.username}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {isSelected && (
              <Badge variant="default" className="text-[10px]">
                当前
              </Badge>
            )}
            {user.erased && (
              <Badge variant="destructive" className="text-[10px]">
                已注销
              </Badge>
            )}
          </div>
        </div>

        <div className="measured truncate text-[11px] text-ink-2">{user.email}</div>

        <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
          <span className="truncate">
            {REGION_LABELS[user.homeRegion]} · {TIER_LABELS[user.subscriptionTier]}
          </span>
          <span
            className={`measured shrink-0 ${isQuotaEmpty ? "font-medium text-bad" : "text-ink-2"}`}
          >
            {formatCompactQuota(user.remainingQuotaMs)}
          </span>
        </div>
      </button>

      {!isDefaultBench && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`删除账号 ${user.username}`}
          title="删除该测试账号"
          className="shrink-0 text-ink-muted hover:text-destructive"
          onClick={props.onRequestDelete}
        >
          <Trash2 className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

export function AccountRegisterPanel() {
  const { users, activeAccount, setActiveAccountId } = useWorkbench();
  const [dialogKind, setDialogKind] = useState<AccountDialogKind>(null);
  const [pendingDeleteUser, setPendingDeleteUser] = useState<WorkbenchUserAccount | null>(null);
  const [searchText, setSearchText] = useState("");
  const [filterKey, setFilterKey] = useState<AccountFilterKey>("all");
  const [feedbackText, setFeedbackText] = useState<string | null>(null);

  const keyword = searchText.trim().toLowerCase();
  const visibleUsers = users.filter((u) => matchesAccountFilter(u, filterKey, keyword));

  return (
    <aside className="apple-card-surface min-w-0 space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink">
            测试账号列表（<span className="measured">{users.length}</span>）
          </h3>
          <p className="text-[11px] text-ink-muted">点击切换当前全局执行身份</p>
        </div>

        <Button
          type="button"
          size="xs"
          onClick={() => {
            setFeedbackText(null);
            setDialogKind("register");
          }}
        >
          + 注册新账号
        </Button>
      </div>

      {feedbackText && (
        <div className="rounded-[8px] border border-ok/25 bg-ok-soft px-3 py-2 text-xs text-ink">
          {feedbackText}
        </div>
      )}

      <div className="space-y-2">
        <Input
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="搜索邮箱、昵称或档位…"
          className="h-8 text-xs"
          aria-label="筛选已注册账号"
        />

        <div className="flex flex-wrap items-center gap-1.5">
          {ACCOUNT_FILTERS.map((item) => (
            <Button
              key={item.key}
              type="button"
              variant={filterKey === item.key ? "secondary" : "ghost"}
              size="xs"
              className="px-2.5 text-[11px]"
              onClick={() => setFilterKey(item.key)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="max-h-[520px] space-y-1.5 overflow-y-auto pr-0.5">
        {visibleUsers.length === 0 ? (
          <div className="rounded-[8px] bg-paper-2 py-6 text-center text-xs text-ink-muted">
            没有符合筛选条件的测试账号。
          </div>
        ) : (
          visibleUsers.map((u) => (
            <AccountListItem
              key={u.accountId}
              user={u}
              isSelected={u.accountId === activeAccount.accountId}
              onSelect={() => setActiveAccountId(u.accountId)}
              onRequestDelete={() => {
                setFeedbackText(null);
                setPendingDeleteUser(u);
              }}
            />
          ))
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-rule pt-2.5">
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="flex-1 text-ink-2"
          onClick={() => {
            setFeedbackText(null);
            setDialogKind("batch");
          }}
        >
          <Users aria-hidden="true" className="size-3" />
          批量造号
        </Button>

        <Button
          type="button"
          variant="outline"
          size="xs"
          className="flex-1 text-ink-2"
          onClick={() => {
            setFeedbackText(null);
            setDialogKind("login");
          }}
        >
          <KeyRound aria-hidden="true" className="size-3" />
          登录核验
        </Button>
      </div>

      <DeleteAccountConfirmDialog
        targetUser={pendingDeleteUser}
        onClose={() => setPendingDeleteUser(null)}
        onSuccess={setFeedbackText}
      />

      <RegisterAccountDialog
        open={dialogKind === "register"}
        onOpenChange={(open) => setDialogKind(open ? "register" : null)}
        onSuccess={setFeedbackText}
      />

      <BatchSeedAccountsDialog
        open={dialogKind === "batch"}
        onOpenChange={(open) => setDialogKind(open ? "batch" : null)}
        onSuccess={setFeedbackText}
      />

      <LoginVerifyDialog
        open={dialogKind === "login"}
        onOpenChange={(open) => setDialogKind(open ? "login" : null)}
        onSuccess={setFeedbackText}
      />
    </aside>
  );
}
