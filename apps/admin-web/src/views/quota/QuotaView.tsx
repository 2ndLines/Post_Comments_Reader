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
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

export { validateQuotaCompensationInput };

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
  currency: CurrencyCode,
  financialVisible: boolean,
): readonly ColumnDef<QuotaLedgerEntry, unknown>[] {
  return [
    { accessorKey: "ledger_id", header: "账本 ID" },
    {
      accessorKey: "stage",
      header: "阶段",
      cell: ({ row }) => <Badge variant="outline">{row.original.stage}</Badge>,
    },
    {
      accessorKey: "delta_mc",
      header: "变动量（mc）",
      cell: ({ row }) => <CreditText kind="mc" amountMc={row.original.delta_mc} signed />,
    },
    {
      accessorKey: "balance_after_mc",
      header: "变动后余额（mc）",
      cell: ({ row }) => <CreditText kind="mc" amountMc={row.original.balance_after_mc} />,
    },
    {
      accessorKey: "vendor_cost_micros",
      header: "供应商成本",
      cell: ({ row }) => (
        <CreditText
          kind="currency"
          amountMicros={row.original.vendor_cost_micros}
          currency={currency}
          financialVisible={financialVisible}
        />
      ),
    },
    { accessorKey: "caller_source", header: "调用来源" },
  ];
}

interface OwnerCompensationFormProps {
  readonly compMaxMc: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onSubmitCompensation: (payload: QuotaCompensationSubmitPayload) => void;
}

function OwnerCompensationForm({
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
          关联事件单 ID
          <input
            type="text"
            value={incidentId}
            onChange={(e) => setIncidentId(e.target.value)}
            className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
          单账号补偿额（mc，上限 {compMaxMc} mc）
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
          受影响账号数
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
          title="提交事件关联批量补偿工单"
          description={`事件 ${incidentId} · 共 ${targetAccountCount} 个账号，每账号补偿 ${perAccountMc} mc。`}
          confirmLabel="提交批量补偿"
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          {...(nowMs !== undefined ? { nowMs } : {})}
          requireMakerChecker={true}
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
  const financialVisible = isFinancialVisible(activeRole);
  const currency = currencyForRegion(regionCode);
  const regionalEntries = useMemo(
    () => entries.filter((item) => item.region_code === regionCode),
    [entries, regionCode],
  );
  const columns = useMemo(
    () => buildLedgerColumns(currency, financialVisible),
    [currency, financialVisible],
  );

  return (
    <div data-view="quota" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>配额账本与事件关联批量补偿</CardTitle>
            <CardDescription>
              单用户单次补偿上限 <CreditText kind="mc" amountMc={compMaxMc} /> · 金额列仅{" "}
              <span className="font-mono">owner</span> 可见
            </CardDescription>
          </div>
          <Badge variant={financialVisible ? "ok" : "secondary"}>
            {financialVisible ? "owner 财务权限已激活" : "金额列已脱敏"}
          </Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalEntries}
            columns={columns}
            searchPlaceholder="按账本 ID 或调用来源筛选..."
            emptyMessage="当前区域暂无配额账本记录。"
          />
        </CardContent>
      </Card>

      <Card data-owner-comp-locked={financialVisible ? "false" : "true"}>
        <CardHeader>
          <CardTitle>事件关联批量补偿（仅 owner）</CardTitle>
          <CardDescription>
            须关联有效故障事件单、满足幂等键约束并通过 Passkey 重验与 Maker-Checker 复核。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!financialVisible ? (
            <div className="rounded-lg border border-warn/30 bg-warn-soft px-3.5 py-3 text-xs text-warn">
              当前角色 <span className="font-mono font-semibold">{activeRole}</span>{" "}
              无权执行批量补偿；请先切换至 <span className="font-mono font-semibold">owner</span>{" "}
              角色并完成 Passkey 重验。
            </div>
          ) : (
            <OwnerCompensationForm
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
