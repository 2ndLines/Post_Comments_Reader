import { validateSupportLookupInput } from "@/lib/admin-validators.ts";
import type {
  AdminRole,
  RegionCode,
  SupportAccountSummary,
  SupportCodeLookupRequest,
} from "@pcr/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CreditText,
  DetailDrawer,
  ResourceTable,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

export { validateSupportLookupInput };

export interface AccountsViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly accounts: readonly SupportAccountSummary[];
  readonly onLookup: (request: SupportCodeLookupRequest) => void;
}

function buildAccountColumns(): readonly ColumnDef<SupportAccountSummary, unknown>[] {
  return [
    { accessorKey: "masked_account_id", header: "脱敏账号 ID" },
    { accessorKey: "support_code", header: "支持码" },
    {
      accessorKey: "tier_code",
      header: "档位",
      cell: ({ row }) => <Badge variant="outline">{row.original.tier_code}</Badge>,
    },
    {
      accessorKey: "remaining_mc",
      header: "剩余配额（mc）",
      cell: ({ row }) => <CreditText kind="mc" amountMc={row.original.remaining_mc} />,
    },
    { accessorKey: "daily_calls_used", header: "当日调用次数" },
    {
      accessorKey: "last_error_code",
      header: "最近错误码",
      cell: ({ row }) =>
        row.original.last_error_code ? (
          <Badge variant="warn">{row.original.last_error_code}</Badge>
        ) : (
          <Badge variant="ok">NONE</Badge>
        ),
    },
  ];
}

export function AccountsView({ activeRole, regionCode, accounts, onLookup }: AccountsViewProps) {
  const [ticketRefId, setTicketRefId] = useState("TKT-2026-8801");
  const [supportCode, setSupportCode] = useState("");
  const [maskedAccountId, setMaskedAccountId] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [selectedAccount, setSelectedAccount] = useState<SupportAccountSummary | null>(null);

  const canLookup = activeRole === "ops" || activeRole === "owner";
  const columns = useMemo(() => buildAccountColumns(), []);
  const regionalAccounts = useMemo(
    () => accounts.filter((item) => item.home_region === regionCode),
    [accounts, regionCode],
  );

  function handleLookupSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canLookup) {
      return;
    }
    const result = validateSupportLookupInput({
      canLookup,
      regionCode,
      ticketRefId,
      supportCode,
      maskedAccountId,
    });
    if (!result.valid) {
      setValidationError(result.message);
      return;
    }
    setValidationError(null);
    onLookup(result.request);
  }

  return (
    <div data-view="accounts" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>支持码精确查账（受限列视图）</CardTitle>
            <CardDescription>
              仅查询脱敏账号摘要列，服务端数据库角色物理屏蔽所有加密密文字段；必须携带工单号与精确凭证。
            </CardDescription>
          </div>
          <Badge variant={canLookup ? "ok" : "secondary"}>
            {canLookup ? `${activeRole} 可查账` : `${activeRole} 只读受限`}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            onSubmit={handleLookupSubmit}
            className="grid grid-cols-1 gap-3 rounded-lg border border-rule bg-paper p-3.5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end"
          >
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              工单号（ticket_ref_id）
              <input
                type="text"
                value={ticketRefId}
                onChange={(e) => setTicketRefId(e.target.value)}
                className="h-8 rounded-[8px] border border-rule-2 bg-surface px-2.5 text-xs text-ink"
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              精确支持码（support_code）
              <input
                type="text"
                value={supportCode}
                onChange={(e) => setSupportCode(e.target.value)}
                placeholder="例如 SUP-CN-904218"
                className="h-8 rounded-[8px] border border-rule-2 bg-surface px-2.5 text-xs text-ink"
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              脱敏账号 ID（exact_masked_account_id）
              <input
                type="text"
                value={maskedAccountId}
                onChange={(e) => setMaskedAccountId(e.target.value)}
                placeholder="例如 acct_cn_8f2a9c"
                className="h-8 rounded-[8px] border border-rule-2 bg-surface px-2.5 text-xs text-ink"
              />
            </label>
            <Button type="submit" size="sm" disabled={!canLookup}>
              精确检索
            </Button>
          </form>

          {validationError ? (
            <div className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-xs text-bad">
              {validationError}
            </div>
          ) : null}

          <ResourceTable
            data={regionalAccounts}
            columns={columns}
            searchPlaceholder="按支持码或脱敏账号筛选..."
            emptyMessage="当前区域暂无已检索的账号摘要。"
            onRowClick={setSelectedAccount}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedAccount !== null}
        title={selectedAccount ? `账号摘要 · ${selectedAccount.masked_account_id}` : ""}
        subtitle="受限列只读抽屉（零密文字段）"
        onClose={() => setSelectedAccount(null)}
      >
        {selectedAccount ? (
          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">支持码</dt>
              <dd className="mt-1 font-mono font-medium text-ink">
                {selectedAccount.support_code}
              </dd>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">归属区域 / 档位</dt>
              <dd className="mt-1 font-mono font-medium text-ink">
                {selectedAccount.home_region} · {selectedAccount.tier_code}
              </dd>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">剩余配额</dt>
              <dd className="mt-1">
                <CreditText kind="mc" amountMc={selectedAccount.remaining_mc} />
              </dd>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">注销擦除状态</dt>
              <dd className="mt-1 font-mono text-ink">
                {selectedAccount.erased ? "ERASED" : "ACTIVE"}
              </dd>
            </div>
          </dl>
        ) : null}
      </DetailDrawer>
    </div>
  );
}
