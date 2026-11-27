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
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";

export interface AlertsViewProps {
  readonly regionCode: RegionCode;
  readonly alerts: readonly AdminAlertRecord[];
}

function buildAlertColumns(): readonly ColumnDef<AdminAlertRecord, unknown>[] {
  return [
    {
      accessorKey: "alert_id",
      header: "告警 ID",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink">{row.original.alert_id}</span>
      ),
    },
    {
      accessorKey: "severity",
      header: "级别",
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
          {row.original.severity}
        </Badge>
      ),
    },
    {
      accessorKey: "title",
      header: "告警摘要",
      cell: ({ row }) => <span className="text-xs text-ink">{row.original.title}</span>,
    },
    {
      accessorKey: "channel_status",
      header: "通道状态",
      cell: ({ row }) => (
        <Badge variant={row.original.channel_status === "ACKED" ? "ok" : "warn"}>
          {row.original.channel_status}
        </Badge>
      ),
    },
    {
      accessorKey: "ack_sla_sec",
      header: "响应时限 / 已耗时（sec）",
      cell: ({ row }) => (
        <span className="font-mono tabular-nums text-xs text-ink-2">
          {row.original.elapsed_sec} sec / {row.original.ack_sla_sec} sec
        </span>
      ),
    },
    {
      accessorKey: "escalation_target",
      header: "升级接收组",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink-2">{row.original.escalation_target}</span>
      ),
    },
  ];
}

export function AlertsView({ regionCode, alerts }: AlertsViewProps) {
  const columns = useMemo(() => buildAlertColumns(), []);
  const regionalAlerts = useMemo(
    () => alerts.filter((item) => item.region_code === regionCode),
    [alerts, regionCode],
  );

  return (
    <div data-view="alerts" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>告警升级与通知通道状态</CardTitle>
            <CardDescription>
              按区域隔离展示活跃告警、响应 SLA（sec）与超时升级链路健康度。
            </CardDescription>
          </div>
          <Badge variant="ok">通知通道健康</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalAlerts}
            columns={columns}
            searchPlaceholder="按告警标题或升级组筛选..."
            emptyMessage="当前区域暂无活跃告警。"
          />
        </CardContent>
      </Card>
    </div>
  );
}
