import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import {
  formatDurationZh,
  formatEpochMsZh,
  formatMetricNameZh,
  formatRatioPercentZh,
  formatUsdZh,
  mapOpsErrorToZh,
} from "@/components/ops/ops-formatters.ts";
import { BASELINES_ZH_CN } from "@/i18n/zh-CN/baselines.ts";
import {
  type BaselineRecord,
  type OpsTableColumns,
  type RegressionAlert,
  listBaselines,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  REGION_LABELS,
  ResourceTable,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

export function BaselinesPage() {
  const t = useT(BASELINES_ZH_CN);
  const session = useOpsSession();
  const [baselines, setBaselines] = useState<readonly BaselineRecord[]>([]);
  const [alerts, setAlerts] = useState<readonly RegressionAlert[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await listBaselines(ctx);
      setBaselines(res.items);
      setAlerts(res.alerts ?? []);
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeByRegion = useMemo(() => {
    return (["CN-Region", "Global-Region"] as const).map((region) => ({
      region,
      baseline: baselines.find((b) => b.region_code === region && b.active) ?? null,
    }));
  }, [baselines]);

  const baselineColumns = useMemo<OpsTableColumns<BaselineRecord>>(
    () => [
      {
        accessorKey: "baseline_id",
        header: t("col.baseline_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.baseline_id}</span>,
      },
      {
        accessorKey: "region_code",
        header: t("col.region"),
        cell: ({ row }) => <span>{REGION_LABELS[row.original.region_code]}</span>,
      },
      {
        accessorKey: "git_sha",
        header: t("card.git_sha"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.git_sha}</span>,
      },
      {
        accessorKey: "config_version",
        header: t("card.config_version"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.config_version}</span>,
      },
      {
        accessorKey: "ttfa_p95_ms",
        header: t("card.ttfa_p95"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatDurationZh(row.original.ttfa_p95_ms)}
          </span>
        ),
      },
      {
        accessorKey: "cost_per_min_micros",
        header: t("card.cost_per_min"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatUsdZh(row.original.cost_per_min_micros)}
          </span>
        ),
      },
      {
        accessorKey: "activated_at_epoch_ms",
        header: t("card.switched_at"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.activated_at_epoch_ms)}
          </span>
        ),
      },
      {
        accessorKey: "active",
        header: t("col.active"),
        cell: ({ row }) => (
          <Badge variant={row.original.active ? "ok" : "secondary"}>
            {row.original.active ? t("state.active") : t("state.archived")}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const alertColumns = useMemo<OpsTableColumns<RegressionAlert>>(
    () => [
      {
        accessorKey: "alert_id",
        header: t("col.alert_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.alert_id}</span>,
      },
      {
        accessorKey: "metric_name",
        header: t("col.metric"),
        cell: ({ row }) => <span>{formatMetricNameZh(row.original.metric_name)}</span>,
      },
      {
        accessorKey: "baseline_value",
        header: t("col.baseline_val"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{row.original.baseline_value}</span>
        ),
      },
      {
        accessorKey: "current_value",
        header: t("col.current_val"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{row.original.current_value}</span>
        ),
      },
      {
        accessorKey: "delta_ratio",
        header: t("col.delta"),
        cell: ({ row }) => (
          <Badge variant="destructive">{formatRatioPercentZh(row.original.delta_ratio)}</Badge>
        ),
      },
      {
        accessorKey: "threshold_ratio",
        header: t("col.threshold"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatRatioPercentZh(row.original.threshold_ratio)}
          </span>
        ),
      },
      {
        accessorKey: "triggered_at_epoch_ms",
        header: t("col.triggered_at"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.triggered_at_epoch_ms)}
          </span>
        ),
      },
    ],
    [t],
  );

  return (
    <section data-stub-page="baselines" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.regress_threshold"), variant: "warn" }}
        refreshing={loading}
        onRefresh={() => void loadData()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {activeByRegion.map(({ region, baseline }) => (
          <Card key={region} className="min-w-0">
            <CardHeader>
              <CardTitle className="text-sm">
                {REGION_LABELS[region]} · {t("card.active_title")}
              </CardTitle>
              <Badge variant={baseline ? "ok" : "secondary"}>
                {baseline ? t("state.active") : t("card.no_active")}
              </Badge>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 text-xs tabular-nums">
              <div>
                <div className="text-ink-muted">{t("card.git_sha")}</div>
                <div className="font-mono font-medium">{baseline?.git_sha ?? "--"}</div>
              </div>
              <div>
                <div className="text-ink-muted">{t("card.config_version")}</div>
                <div className="font-mono font-medium">{baseline?.config_version ?? "--"}</div>
              </div>
              <div>
                <div className="text-ink-muted">{t("card.ttfa_p95")}</div>
                <div className="font-mono font-medium">
                  {baseline ? formatDurationZh(baseline.ttfa_p95_ms) : "--"}
                </div>
              </div>
              <div>
                <div className="text-ink-muted">{t("card.cost_per_min")}</div>
                <div className="font-mono font-medium">
                  {baseline ? formatUsdZh(baseline.cost_per_min_micros) : "--"}
                </div>
              </div>
              <div className="col-span-2">
                <div className="text-ink-muted">{t("card.switched_at")}</div>
                <div className="font-mono text-ink-2">
                  {formatEpochMsZh(baseline?.activated_at_epoch_ms)}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("alerts.title")}</CardTitle>
          <CardDescription>{t("page.regress_threshold")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={alerts}
            columns={alertColumns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("alerts.empty")}
          />
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("history.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={baselines}
            columns={baselineColumns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("card.no_active")}
          />
        </CardContent>
      </Card>
    </section>
  );
}
