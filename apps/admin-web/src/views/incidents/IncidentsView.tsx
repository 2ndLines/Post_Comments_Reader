import type { AdminIncident, RegionCode } from "@pcr/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DetailDrawer,
  ResourceTable,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

export interface IncidentsViewProps {
  readonly regionCode: RegionCode;
  readonly incidents: readonly AdminIncident[];
}

function buildIncidentColumns(): readonly ColumnDef<AdminIncident, unknown>[] {
  return [
    {
      accessorKey: "incident_id",
      header: "事件单 ID",
      cell: ({ row }) => (
        <span className="font-mono text-xs font-medium text-ink">{row.original.incident_id}</span>
      ),
    },
    {
      accessorKey: "severity",
      header: "级别",
      cell: ({ row }) => (
        <Badge variant={row.original.severity === "P0" ? "destructive" : "warn"}>
          {row.original.severity}
        </Badge>
      ),
    },
    {
      accessorKey: "status",
      header: "处置状态",
      cell: ({ row }) => (
        <Badge
          variant={
            row.original.status === "RESOLVED"
              ? "ok"
              : row.original.status === "MITIGATED"
                ? "cool"
                : "destructive"
          }
        >
          {row.original.status}
        </Badge>
      ),
    },
    {
      accessorKey: "summary",
      header: "事件摘要",
      cell: ({ row }) => <span className="text-xs text-ink">{row.original.summary}</span>,
    },
    {
      accessorKey: "linked_release_id",
      header: "关联发布 / 开关",
      cell: ({ row }) => (
        <span className="font-mono text-[11px] text-ink-2">
          {row.original.linked_release_id ?? "无"} · 开关 {row.original.linked_flag_keys.length} 项
        </span>
      ),
    },
  ];
}

export function IncidentsView({ regionCode, incidents }: IncidentsViewProps) {
  const [selectedIncident, setSelectedIncident] = useState<AdminIncident | null>(null);
  const columns = useMemo(() => buildIncidentColumns(), []);
  const regionalIncidents = useMemo(
    () => incidents.filter((item) => item.region_code === regionCode),
    [incidents, regionCode],
  );

  return (
    <div data-view="incidents" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>故障事件单与闭环追踪</CardTitle>
            <CardDescription>
              串联应急开关隔离、签名配置回滚与事件关联批量补偿工单，点击任意行查看闭环明细。
            </CardDescription>
          </div>
          <Badge variant="outline">区域 {regionCode}</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalIncidents}
            columns={columns}
            searchPlaceholder="按事件单 ID 或摘要筛选..."
            emptyMessage="当前区域暂无故障事件单。"
            onRowClick={setSelectedIncident}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedIncident !== null}
        title={selectedIncident ? `事件单 ${selectedIncident.incident_id}` : ""}
        subtitle="应急开关、配置回滚与批量补偿关联视图"
        onClose={() => setSelectedIncident(null)}
      >
        {selectedIncident ? (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">事件摘要</div>
              <div className="mt-1 text-ink">{selectedIncident.summary}</div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">关联限时应急开关</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {selectedIncident.linked_flag_keys.length > 0 ? (
                  selectedIncident.linked_flag_keys.map((flag) => (
                    <Badge key={flag} variant="warn">
                      {flag}
                    </Badge>
                  ))
                ) : (
                  <span className="text-ink-muted">无关联开关</span>
                )}
              </div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">关联配置发布包</div>
              <div className="mt-1 font-mono text-ink">
                {selectedIncident.linked_release_id ?? "无关联配置发布"}
              </div>
            </div>
          </div>
        ) : null}
      </DetailDrawer>
    </div>
  );
}
