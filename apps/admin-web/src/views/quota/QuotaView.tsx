import {
  type AdminTranslator,
  getAdminRoleLabel,
  getCallerSourceLabel,
  getQuotaStageLabel,
} from "@/i18n/labels.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { QUOTA_ZH_CN } from "@/i18n/zh-CN/quota.ts";
import { validateQuotaCompensationInput } from "@/lib/admin-validators.ts";
import { isFinancialVisible } from "@/lib/sample-admin-state.ts";
import type { AdminRole, CurrencyCode, QuotaLedgerEntry, RegionCode } from "@pcr/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmAction,
  CreditText,
  ResourceTable,
  useT,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

export { validateQuotaCompensationInput };

const QUOTA_DICT = { ...ADMIN_COMMON_ZH_CN, ...QUOTA_ZH_CN } as const;

export interface QuotaCompensationSubmitPayload {
  readonly incidentId: string;
  readonly perAccountMc: number;
  readonly targetAccountCount: number;
  readonly reason: string;
}

export interface QuotaViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly entries: readonly QuotaLedgerEntry[];
  readonly compMaxMc: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onSubmitCompensation: (payload: QuotaCompensationSubmitPayload) => void;
}

function currencyForRegion(regionCode: RegionCode): CurrencyCode {
  return regionCode === "CN-Region" ? "CNY" : "USD";
}

function buildLedgerColumns(
  t: AdminTranslator,
  currency: CurrencyCode,
  financialVisible: boolean,
): readonly ColumnDef<QuotaLedgerEntry, unknown>[] {
  return [
    { accessorKey: "ledger_id", header: t("quota.col_ledger_id") },
    {
      accessorKey: "stage",
      header: t("quota.col_stage"),
      cell: ({ row }) => (
        <Badge variant="outline">{getQuotaStageLabel(t, row.original.stage)}</Badge>
      ),
    },
    {
      accessorKey: "delta_mc",
      header: t("quota.col_delta"),
      cell: ({ row }) => (
        <CreditText kind="mc" amountMc={row.original.delta_mc} signed localizedOnly />
      ),
    },
    {
      accessorKey: "balance_after_mc",
      header: t("quota.col_balance"),
      cell: ({ row }) => (
        <CreditText kind="mc" amountMc={row.original.balance_after_mc} localizedOnly />
      ),
    },
    {
      accessorKey: "vendor_cost_micros",
      header: t("quota.col_vendor_cost"),
      cell: ({ row }) => (
        <CreditText
          kind="currency"
          amountMicros={row.original.vendor_cost_micros}
          currency={currency}
          financialVisible={financialVisible}
          localizedOnly
        />
      ),
    },
    {
      accessorKey: "caller_source",
      header: t("quota.col_caller_source"),
      cell: ({ row }) => <span>{getCallerSourceLabel(t, row.original.caller_source)}</span>,
    },
  ];
}

interface OwnerCompensationFormProps {
  readonly t: AdminTranslator;
  readonly compMaxMc: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onSubmitCompensation: (payload: QuotaCompensationSubmitPayload) => void;
}

function OwnerCompensationForm({
  t,
  compMaxMc,
  reauthValidUntilEpochMs,
  nowMs,
  onRequestReauth,
  onSubmitCompensation,
}: OwnerCompensationFormProps) {
  const [incidentId, setIncidentId] = useState("INC-2026-0412");
  const [perAccountMc, setPerAccountMc] = useState(10_000);
  const [targetAccountCount, setTargetAccountCount] = useState(1);

  const validation = validateQuotaCompensationInput({
    incidentId,
    perAccountMc,
    targetAccountCount,
    compMaxMc,
  });

  function handleConfirm({ reason }: { readonly reason: string }) {
    const recheck = validateQuotaCompensationInput({
      incidentId,
      perAccountMc,
      targetAccountCount,
      compMaxMc,
    });
    if (recheck.valid) {
      onSubmitCompensation({
        incidentId: incidentId.trim(),
        perAccountMc,
        targetAccountCount,
        reason,
      });
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
          {t("quota.field_incident_id")}
          <input
            type="text"
            value={incidentId}
            onChange={(e) => setIncidentId(e.target.value)}
            className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
          {t("quota.field_per_account", { 上限: compMaxMc })}
          <input
            type="number"
            min={1}
            max={compMaxMc}
            value={Number.isFinite(perAccountMc) ? perAccountMc : ""}
            onChange={(e) => setPerAccountMc(Number(e.target.value))}
            className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
          {t("quota.field_account_count")}
          <input
            type="number"
            min={1}
            max={1000}
            value={Number.isFinite(targetAccountCount) ? targetAccountCount : ""}
            onChange={(e) => setTargetAccountCount(Number(e.target.value))}
            className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
          />
        </label>
      </div>

      {!validation.valid ? (
        <div className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-xs text-bad">
          {validation.message}
        </div>
      ) : (
        <ConfirmAction
          title={t("quota.confirm_title")}
          description={t("quota.confirm_description", {
            事件单: incidentId,
            数量: targetAccountCount,
            毫点: perAccountMc,
          })}
          confirmLabel={t("quota.confirm_label")}
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          {...(nowMs !== undefined ? { nowMs } : {})}
          requireMakerChecker={true}
          makerCheckerNotice={t("common.maker_checker_notice")}
          localizedOnly
          {...(onRequestReauth ? { onRequestReauth } : {})}
          onConfirm={handleConfirm}
        />
      )}
    </div>
  );
}

export function QuotaView({
  activeRole,
  regionCode,
  entries,
  compMaxMc,
  reauthValidUntilEpochMs,
  nowMs,
  onRequestReauth,
  onSubmitCompensation,
}: QuotaViewProps) {
  const t = useT(QUOTA_DICT) as AdminTranslator;
  const financialVisible = isFinancialVisible(activeRole);
  const currency = currencyForRegion(regionCode);
  const regionalEntries = useMemo(
    () => entries.filter((item) => item.region_code === regionCode),
    [entries, regionCode],
  );
  const columns = useMemo(
    () => buildLedgerColumns(t, currency, financialVisible),
    [t, currency, financialVisible],
  );

  return (
    <div data-view="quota" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("quota.title")}</CardTitle>
            <CardDescription>
              {t("quota.description", { 上限: `${compMaxMc.toLocaleString("en-US")} 毫点` })}
            </CardDescription>
          </div>
          <Badge variant={financialVisible ? "ok" : "secondary"}>
            {financialVisible ? t("quota.badge_owner") : t("quota.badge_masked")}
          </Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalEntries}
            columns={columns}
            searchPlaceholder={t("quota.search_placeholder")}
            emptyMessage={t("quota.empty")}
          />
        </CardContent>
      </Card>

      <Card data-owner-comp-locked={financialVisible ? "false" : "true"}>
        <CardHeader>
          <CardTitle>{t("quota.comp_title")}</CardTitle>
          <CardDescription>{t("quota.comp_description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!financialVisible ? (
            <div className="rounded-lg border border-warn/30 bg-warn-soft px-3.5 py-3 text-xs text-warn">
              {t("quota.comp_locked", { 角色: getAdminRoleLabel(activeRole) })}
            </div>
          ) : (
            <OwnerCompensationForm
              t={t}
              compMaxMc={compMaxMc}
              reauthValidUntilEpochMs={reauthValidUntilEpochMs}
              {...(nowMs !== undefined ? { nowMs } : {})}
              {...(onRequestReauth ? { onRequestReauth } : {})}
              onSubmitCompensation={onSubmitCompensation}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
