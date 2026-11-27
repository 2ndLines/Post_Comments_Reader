import { type AdminTranslator, getAdminRoleLabel, getAuditActionLabel } from "@/i18n/labels.ts";
import { AUDIT_ZH_CN } from "@/i18n/zh-CN/audit.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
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
  useT,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

export interface AuditLogsViewProps {
  readonly logs: readonly AdminAuditRecordView[];
}

const AUDIT_DICT = { ...ADMIN_COMMON_ZH_CN, ...AUDIT_ZH_CN } as const;

function buildAuditColumns(
  t: AdminTranslator,
): readonly ColumnDef<AdminAuditRecordView, unknown>[] {
  return [
    {
      accessorKey: "audit_id",
      header: t("audit.col_id"),
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink">{row.original.audit_id}</span>
      ),
    },
    {
      accessorKey: "active_role",
      header: t("audit.col_role"),
      cell: ({ row }) => (
        <Badge variant="outline">{getAdminRoleLabel(row.original.active_role)}</Badge>
      ),
    },
    {
      accessorKey: "action",
      header: t("audit.col_action"),
      cell: ({ row }) => (
        <span className="text-xs text-ink">{getAuditActionLabel(t, row.original.action)}</span>
      ),
    },
    {
      accessorKey: "subject_ref",
      header: t("audit.col_subject"),
      cell: ({ row }) => (
        <span className="font-mono text-[11px] text-ink-2">
          {row.original.subject_ref ?? t("common.system")}
        </span>
      ),
    },
    {
      accessorKey: "reason",
      header: t("audit.col_reason"),
      cell: ({ row }) => <span className="text-xs text-ink-2">{row.original.reason}</span>,
    },
    {
      accessorKey: "trace_id",
      header: t("audit.col_trace"),
      cell: ({ row }) => (
        <span className="font-mono text-[11px] text-ink-muted">{row.original.trace_id}</span>
      ),
    },
  ];
}

export function AuditLogsView({ logs }: AuditLogsViewProps) {
  const t = useT(AUDIT_DICT) as AdminTranslator;
  const [selectedId, setSelectedId] = useState<string | null>(logs[0]?.audit_id ?? null);
  const columns = useMemo(() => buildAuditColumns(t), [t]);
  const activeLog = useMemo(
    () => logs.find((item) => item.audit_id === selectedId) ?? logs[0] ?? null,
    [logs, selectedId],
  );
  const activeIdLabel = activeLog?.audit_id ?? t("common.none");

  return (
    <div data-view="audit" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("audit.title")}</CardTitle>
            <CardDescription>{t("audit.description")}</CardDescription>
          </div>
          <Badge variant="ok">{t("audit.badge_readonly")}</Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <ResourceTable
            data={logs}
            columns={columns}
            searchPlaceholder={t("audit.search_placeholder")}
            emptyMessage={t("audit.empty")}
            onRowClick={(row) => setSelectedId(row.audit_id)}
          />

          <div className="space-y-3">
            <div className="text-xs font-medium text-ink">{t("audit.snapshot_heading")}</div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <JsonViewer
                title={t("audit.before_title", { 编号: activeIdLabel })}
                data={activeLog?.before_summary ?? null}
              />
              <JsonViewer
                title={t("audit.after_title", { 编号: activeIdLabel })}
                data={activeLog?.after_summary ?? null}
              />
            </div>

            {logs.length > 1 ? (
              <JsonViewer
                title={t("audit.stream_title")}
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
