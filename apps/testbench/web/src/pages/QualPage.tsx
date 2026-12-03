import { Badge, Card, CardContent, ResourceTable, useT } from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import { mapOpsErrorToZh } from "@/components/ops/ops-formatters.ts";
import { QUAL_ZH_CN } from "@/i18n/zh-CN/qual.ts";
import {
  listQualEfficiency,
  type OpsTableColumns,
  type QualEfficiencyRecord,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";

const REFERENCE_GAIN_RATIO = 2.5;

export function QualPage() {
  const t = useT(QUAL_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly QualEfficiencyRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      setItems(await listQualEfficiency(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const summary = useMemo(() => {
    if (items.length === 0) {
      return { avgGain: 0, avgCoverageRate: 0 };
    }
    let gainSum = 0;
    let coveredSum = 0;
    let totalSum = 0;
    for (const item of items) {
      gainSum += item.info_gain_ratio;
      coveredSum += item.key_points_covered;
      totalSum += item.key_points_total;
    }
    return {
      avgGain: gainSum / items.length,
      avgCoverageRate: totalSum > 0 ? coveredSum / totalSum : 0,
    };
  }, [items]);

  const columns = useMemo<OpsTableColumns<QualEfficiencyRecord>>(
    () => [
      {
        accessorKey: "eval_id",
        header: t("col.eval_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.eval_id}</span>,
      },
      {
        accessorKey: "fixture_id",
        header: t("col.fixture"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.fixture_id}</span>,
      },
      {
        id: "key_points",
        header: t("col.key_points"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {row.original.key_points_covered} / {row.original.key_points_total}
          </span>
        ),
      },
      {
        accessorKey: "program_duration_sec",
        header: t("col.program_dur"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{row.original.program_duration_sec} 秒</span>
        ),
      },
      {
        accessorKey: "baseline_linear_duration_sec",
        header: t("col.linear_dur"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {row.original.baseline_linear_duration_sec} 秒
          </span>
        ),
      },
      {
        accessorKey: "info_gain_ratio",
        header: t("col.gain"),
        cell: ({ row }) => (
          <span className="font-mono font-semibold tabular-nums">
            {row.original.info_gain_ratio.toFixed(2)} 倍
          </span>
        ),
      },
      {
        id: "benchmark",
        header: t("col.benchmark"),
        cell: ({ row }) => {
          const above = row.original.info_gain_ratio >= REFERENCE_GAIN_RATIO;
          return (
            <Badge variant={above ? "ok" : "secondary"}>
              {above ? t("badge.above") : t("badge.below")}
            </Badge>
          );
        },
      },
    ],
    [t],
  );

  return (
    <section data-stub-page="qual" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.non_gating_badge"), variant: "cool" }}
        refreshing={loading}
        onRefresh={() => void loadList()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="warn" message={t("kpi.notice")} />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Card className="min-w-0">
          <CardContent className="pt-4 text-xs">
            <div className="text-ink-muted">{t("kpi.avg_gain")}</div>
            <div className="mt-1 flex items-center justify-between">
              <span className="font-mono text-xl font-semibold tabular-nums">
                {summary.avgGain.toFixed(2)} 倍
              </span>
              <Badge variant="cool">{t("kpi.ref_line")}</Badge>
            </div>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardContent className="pt-4 text-xs">
            <div className="text-ink-muted">{t("kpi.coverage")}</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
              {(summary.avgCoverageRate * 100).toFixed(1)}%
            </div>
          </CardContent>
        </Card>
      </div>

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
