import { type AdminTranslator, getChannelStatusLabel, getSeverityLabel } from "@/i18n/labels.ts";
import { ALERTS_ZH_CN } from "@/i18n/zh-CN/alerts.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import type { AdminAlertRecord } from "@/lib/sample-admin-state.ts";
import type { RegionCode } from "@pcr/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ResourceTable,
  useT,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";

export interface AlertsViewProps {
  readonly regionCode: RegionCode;
  readonly alerts: readonly AdminAlertRecord[];
}

const ALERTS_DICT = { ...ADMIN_COMMON_ZH_CN, ...ALERTS_ZH_CN } as const;

function buildAlertColumns(t: AdminTranslator): readonly ColumnDef<AdminAlertRecord, unknown>[] {
  return [
    {
      accessorKey: "alert_id",
      header: t("alerts.col_id"),
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink">{row.original.alert_id}</span>
      ),
    },
    {
      accessorKey: "severity",
      header: t("alerts.col_severity"),
      cell: ({ row }) => (
        <Badge
          variant={
            row.original.severity === "P0"
              ? "destructive"
              : row.original.severity === "P1"
                ? "warn"
                : "cool"
          }
        >
          {getSeverityLabel(t, row.original.severity)}
        </Badge>
      ),
    },
    {
      accessorKey: "title",
      header: t("alerts.col_title"),
      cell: ({ row }) => <span className="text-xs text-ink">{row.original.title}</span>,
    },
    {
      accessorKey: "channel_status",
      header: t("alerts.col_channel"),
      cell: ({ row }) => (
        <Badge variant={row.original.channel_status === "ACKED" ? "ok" : "warn"}>
          {getChannelStatusLabel(t, row.original.channel_status)}
        </Badge>
      ),
    },
    {
      accessorKey: "ack_sla_sec",
      header: t("alerts.col_sla"),
      cell: ({ row }) => (
        <span className="font-mono tabular-nums text-xs text-ink-2">
          {t("alerts.sla_value", {
            已耗时: row.original.elapsed_sec,
            时限: row.original.ack_sla_sec,
          })}
        </span>
      ),
    },
    {
      accessorKey: "escalation_target",
      header: t("alerts.col_target"),
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink-2">{row.original.escalation_target}</span>
      ),
    },
  ];
}

export function AlertsView({ regionCode, alerts }: AlertsViewProps) {
  const t = useT(ALERTS_DICT) as AdminTranslator;
  const columns = useMemo(() => buildAlertColumns(t), [t]);
  const regionalAlerts = useMemo(
    () => alerts.filter((item) => item.region_code === regionCode),
    [alerts, regionCode],
  );

  return (
    <div data-view="alerts" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("alerts.title")}</CardTitle>
            <CardDescription>{t("alerts.description")}</CardDescription>
          </div>
          <Badge variant="ok">{t("alerts.badge_healthy")}</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalAlerts}
            columns={columns}
            searchPlaceholder={t("alerts.search_placeholder")}
            emptyMessage={t("alerts.empty")}
          />
        </CardContent>
      </Card>
    </div>
  );
}
