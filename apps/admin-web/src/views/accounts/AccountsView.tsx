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
  useT,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import {
  type AdminTranslator,
  getAccountErrorLabel,
  getAdminRoleLabel,
  getRegionLabel,
  getTierLabel,
} from "@/i18n/labels.ts";
import { ACCOUNTS_ZH_CN } from "@/i18n/zh-CN/accounts.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { validateSupportLookupInput } from "@/lib/admin-validators.ts";

export { validateSupportLookupInput };

export interface AccountsViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly accounts: readonly SupportAccountSummary[];
  readonly onLookup: (request: SupportCodeLookupRequest) => void;
}

const ACCOUNTS_DICT = { ...ADMIN_COMMON_ZH_CN, ...ACCOUNTS_ZH_CN } as const;

function buildAccountColumns(
  t: AdminTranslator,
): readonly ColumnDef<SupportAccountSummary, unknown>[] {
  return [
    { accessorKey: "masked_account_id", header: t("accounts.col_masked_id") },
    { accessorKey: "support_code", header: t("accounts.col_support_code") },
    {
      accessorKey: "tier_code",
      header: t("accounts.col_tier"),
      cell: ({ row }) => <Badge variant="outline">{getTierLabel(t, row.original.tier_code)}</Badge>,
    },
    {
      accessorKey: "remaining_mc",
      header: t("accounts.col_remaining"),
      cell: ({ row }) => (
        <CreditText kind="mc" amountMc={row.original.remaining_mc} localizedOnly />
      ),
    },
    { accessorKey: "daily_calls_used", header: t("accounts.col_daily_calls") },
    {
      accessorKey: "last_error_code",
      header: t("accounts.col_last_error"),
      cell: ({ row }) =>
        row.original.last_error_code ? (
          <Badge variant="warn">{getAccountErrorLabel(t, row.original.last_error_code)}</Badge>
        ) : (
          <Badge variant="ok">{getAccountErrorLabel(t, null)}</Badge>
        ),
    },
  ];
}

export function AccountsView({ activeRole, regionCode, accounts, onLookup }: AccountsViewProps) {
  const t = useT(ACCOUNTS_DICT) as AdminTranslator;
  const [ticketRefId, setTicketRefId] = useState("TKT-2026-8801");
  const [supportCode, setSupportCode] = useState("");
  const [maskedAccountId, setMaskedAccountId] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [selectedAccount, setSelectedAccount] = useState<SupportAccountSummary | null>(null);

  const canLookup = activeRole === "ops" || activeRole === "owner";
  const columns = useMemo(() => buildAccountColumns(t), [t]);
  const regionalAccounts = useMemo(
    () => accounts.filter((item) => item.home_region === regionCode),
    [accounts, regionCode],
  );
  const roleLabel = getAdminRoleLabel(activeRole);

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
            <CardTitle>{t("accounts.title")}</CardTitle>
            <CardDescription>{t("accounts.description")}</CardDescription>
          </div>
          <Badge variant={canLookup ? "ok" : "secondary"}>
            {canLookup
              ? t("accounts.badge_allowed", { 角色: roleLabel })
              : t("accounts.badge_readonly", { 角色: roleLabel })}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            onSubmit={handleLookupSubmit}
            className="grid grid-cols-1 gap-3 rounded-lg border border-rule bg-paper p-3.5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end"
          >
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              {t("accounts.field_ticket_ref")}
              <input
                type="text"
                value={ticketRefId}
                onChange={(e) => setTicketRefId(e.target.value)}
                className="h-8 rounded-[8px] border border-rule-2 bg-surface px-2.5 text-xs text-ink"
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              {t("accounts.field_support_code")}
              <input
                type="text"
                value={supportCode}
                onChange={(e) => setSupportCode(e.target.value)}
                placeholder={t("accounts.placeholder_support_code")}
                className="h-8 rounded-[8px] border border-rule-2 bg-surface px-2.5 text-xs text-ink"
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              {t("accounts.field_masked_account")}
              <input
                type="text"
                value={maskedAccountId}
                onChange={(e) => setMaskedAccountId(e.target.value)}
                placeholder={t("accounts.placeholder_masked_account")}
                className="h-8 rounded-[8px] border border-rule-2 bg-surface px-2.5 text-xs text-ink"
              />
            </label>
            <Button type="submit" size="sm" disabled={!canLookup}>
              {t("accounts.submit")}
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
            searchPlaceholder={t("accounts.search_placeholder")}
            emptyMessage={t("accounts.empty")}
            onRowClick={setSelectedAccount}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedAccount !== null}
        title={
          selectedAccount
            ? t("accounts.drawer_title", { 编号: selectedAccount.masked_account_id })
            : ""
        }
        subtitle={t("accounts.drawer_subtitle")}
        onClose={() => setSelectedAccount(null)}
      >
        {selectedAccount ? (
          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">{t("accounts.drawer_support_code")}</dt>
              <dd className="mt-1 font-mono font-medium text-ink">
                {selectedAccount.support_code}
              </dd>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">{t("accounts.drawer_region_tier")}</dt>
              <dd className="mt-1 font-medium text-ink">
                {getRegionLabel(selectedAccount.home_region)} ·{" "}
                {getTierLabel(t, selectedAccount.tier_code)}
              </dd>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">{t("accounts.drawer_remaining")}</dt>
              <dd className="mt-1">
                <CreditText kind="mc" amountMc={selectedAccount.remaining_mc} localizedOnly />
              </dd>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">{t("accounts.drawer_erased")}</dt>
              <dd className="mt-1 text-ink">
                {selectedAccount.erased ? t("accounts.erased_yes") : t("accounts.erased_no")}
              </dd>
            </div>
          </dl>
        ) : null}
      </DetailDrawer>
    </div>
  );
}
