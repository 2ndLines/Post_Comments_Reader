import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import {
  formatDurationZh,
  formatRatioPercentZh,
  formatUsdZh,
  mapOpsErrorToZh,
} from "@/components/ops/ops-formatters.ts";
import { RECONCILIATION_ZH_CN } from "@/i18n/zh-CN/reconciliation.ts";
import {
  type OpsTableColumns,
  type ReconciliationReport,
  listReconciliations,
  submitReconciliation,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ResourceTable,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

const DRIFT_THRESHOLD_RATIO = 0.2;

function hasOverDrift(report: ReconciliationReport): boolean {
  return (
    report.drift_alert_triggered ||
    Math.abs(report.cost_delta_ratio) > DRIFT_THRESHOLD_RATIO ||
    Math.abs(report.latency_delta_ratio) > DRIFT_THRESHOLD_RATIO
  );
}

export function ReconciliationPage() {
  const t = useT(RECONCILIATION_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly ReconciliationReport[]>([]);
  const [periodMonth, setPeriodMonth] = useState("2026-11");
  const [billDollars, setBillDollars] = useState(125.5);
  const [prodTtfaMs, setProdTtfaMs] = useState(1420);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      setItems(await listReconciliations(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!Number.isFinite(billDollars) || billDollars < 0 || !Number.isFinite(prodTtfaMs)) {
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const created = await submitReconciliation(
        {
          region_code: session.regionCode,
          period_month: periodMonth.trim(),
          actual_vendor_bill_micros: Math.round(billDollars * 1_000_000),
          prod_ttfa_p95_ms: Math.max(0, Math.round(prodTtfaMs)),
          actor_id: session.activeRole,
        },
        ctx,
      );
      setNoticeMsg(`${t("msg.submitted")}${created.recon_id}`);
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  const columns = useMemo<OpsTableColumns<ReconciliationReport>>(
    () => [
      {
        accessorKey: "recon_id",
        header: t("col.recon_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.recon_id}</span>,
      },
      {
        accessorKey: "period_month",
        header: t("col.month"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{row.original.period_month}</span>
        ),
      },
      {
        id: "cost_compare",
        header: t("col.cost_compare"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatUsdZh(row.original.modeled_cost_micros)} /{" "}
            {formatUsdZh(row.original.actual_vendor_bill_micros)}
          </span>
        ),
      },
      {
        accessorKey: "cost_delta_ratio",
        header: t("col.cost_delta"),
        cell: ({ row }) => (
          <Badge
            variant={
              Math.abs(row.original.cost_delta_ratio) > DRIFT_THRESHOLD_RATIO
                ? "destructive"
                : "secondary"
            }
          >
            {formatRatioPercentZh(row.original.cost_delta_ratio)}
          </Badge>
        ),
      },
      {
        id: "latency_compare",
        header: t("col.latency_compare"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatDurationZh(row.original.testbench_ttfa_p95_ms)} /{" "}
            {formatDurationZh(row.original.prod_ttfa_p95_ms)}
          </span>
        ),
      },
      {
        accessorKey: "latency_delta_ratio",
        header: t("col.latency_delta"),
        cell: ({ row }) => (
          <Badge
            variant={
              Math.abs(row.original.latency_delta_ratio) > DRIFT_THRESHOLD_RATIO
                ? "destructive"
                : "secondary"
            }
          >
            {formatRatioPercentZh(row.original.latency_delta_ratio)}
          </Badge>
        ),
      },
      {
        id: "verdict",
        header: t("col.verdict"),
        cell: ({ row }) => {
          const drift = hasOverDrift(row.original);
          return (
            <Badge variant={drift ? "destructive" : "ok"}>
              {drift ? t("verdict.drift") : t("verdict.aligned")}
            </Badge>
          );
        },
      },
    ],
    [t],
  );

  const canSubmit = session.activeRole === "tb-dev" || session.activeRole === "tb-approver";

  return (
    <section data-stub-page="reconciliation" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.drift_limit"), variant: "warn" }}
        refreshing={loading}
        onRefresh={() => void loadList()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("form.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="grid grid-cols-1 gap-3 text-xs md:grid-cols-4"
          >
            <label className="flex flex-col gap-1">
              <span className="text-ink-2">{t("form.month")}</span>
              <input
                type="text"
                required
                pattern="\d{4}-\d{2}"
                value={periodMonth}
                onChange={(e) => setPeriodMonth(e.target.value)}
                className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-ink-2">{t("form.bill_dollars")}</span>
              <input
                type="number"
                step="0.01"
                min={0}
                required
                value={billDollars}
                onChange={(e) => setBillDollars(Number(e.target.value))}
                className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs tabular-nums"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-ink-2">{t("form.prod_ttfa_ms")}</span>
              <input
                type="number"
                min={0}
                required
                value={prodTtfaMs}
                onChange={(e) => setProdTtfaMs(Number(e.target.value))}
                className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs tabular-nums"
              />
            </label>
            <div className="flex items-end justify-end">
              <Button type="submit" size="sm" disabled={!canSubmit || submitting}>
                {t("form.btn_submit")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardContent className="pt-5">
          <ResourceTable
            data={items}
            columns={columns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("empty.text")}
          />
        </CardContent>
      </Card>
    </section>
  );
}
