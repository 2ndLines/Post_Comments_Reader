import type { AdminAuditRecordView } from "@/lib/sample-admin-state.ts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  JsonViewer,
  ResourceTable,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

export interface AuditLogsViewProps {
  readonly logs: readonly AdminAuditRecordView[];
}

function buildAuditColumns(): readonly ColumnDef<AdminAuditRecordView, unknown>[] {
  return [
    {
      accessorKey: "audit_id",
      header: "审计 ID",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink">{row.original.audit_id}</span>
      ),
    },
    {
      accessorKey: "active_role",
      header: "操作角色",
      cell: ({ row }) => <Badge variant="outline">{row.original.active_role}</Badge>,
    },
    {
      accessorKey: "action",
      header: "动作",
      cell: ({ row }) => <span className="font-mono text-xs text-ink">{row.original.action}</span>,
    },
    {
      accessorKey: "subject_ref",
      header: "HMAC 伪名主体（subject_ref）",
      cell: ({ row }) => (
        <span className="font-mono text-[11px] text-ink-2">
          {row.original.subject_ref ?? "SYSTEM"}
        </span>
      ),
    },
    {
      accessorKey: "reason",
      header: "必填操作原因",
      cell: ({ row }) => <span className="text-xs text-ink-2">{row.original.reason}</span>,
    },
    {
      accessorKey: "trace_id",
      header: "Trace ID",
      cell: ({ row }) => (
        <span className="font-mono text-[11px] text-ink-muted">{row.original.trace_id}</span>
      ),
    },
  ];
}

export function AuditLogsView({ logs }: AuditLogsViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(logs[0]?.audit_id ?? null);
  const columns = useMemo(() => buildAuditColumns(), []);
  const activeLog = useMemo(
    () => logs.find((item) => item.audit_id === selectedId) ?? logs[0] ?? null,
    [logs, selectedId],
  );

  return (
    <div data-view="audit" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>只追加不可变审计日志（Append-Only）</CardTitle>
            <CardDescription>
              用户主体统一采用服务端 HMAC-SHA256 伪名（sub_*）；本视图 strictly
              只读，禁止任何修改或删除入口。
            </CardDescription>
          </div>
          <Badge variant="ok">APPEND-ONLY · 只读防篡改</Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <ResourceTable
            data={logs}
            columns={columns}
            searchPlaceholder="按动作、subject_ref 或 Trace ID 筛选..."
            emptyMessage="当前暂无审计日志记录。"
            onRowClick={(row) => setSelectedId(row.audit_id)}
          />

          <div className="space-y-3">
            <div className="text-xs font-medium text-ink">
              脱敏载荷快照检视（自动遮蔽 secret / token / cookie / *_enc / dek 等敏感键）
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <JsonViewer
                title={`Before Summary · ${activeLog?.audit_id ?? "NONE"}`}
                data={activeLog?.before_summary ?? null}
              />
              <JsonViewer
                title={`After Summary · ${activeLog?.audit_id ?? "NONE"}`}
                data={activeLog?.after_summary ?? null}
              />
            </div>

            {logs.length > 1 ? (
              <JsonViewer
                title="完整脱敏审计流快照"
                data={logs.map((entry) => ({
                  audit_id: entry.audit_id,
                  subject_ref: entry.subject_ref,
                  before_summary: entry.before_summary,
                  after_summary: entry.after_summary,
                }))}
                maxHeightClass="max-h-56"
              />
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
