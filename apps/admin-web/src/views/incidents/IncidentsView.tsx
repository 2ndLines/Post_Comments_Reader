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
  useT,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import {
  type AdminTranslator,
  getIncidentStatusLabel,
  getRegionLabel,
  getRuntimeFlagLabel,
  getSeverityLabel,
} from "@/i18n/labels.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { INCIDENTS_ZH_CN } from "@/i18n/zh-CN/incidents.ts";

export interface IncidentsViewProps {
  readonly regionCode: RegionCode;
  readonly incidents: readonly AdminIncident[];
}

const INCIDENTS_DICT = { ...ADMIN_COMMON_ZH_CN, ...INCIDENTS_ZH_CN } as const;

function buildIncidentColumns(t: AdminTranslator): readonly ColumnDef<AdminIncident, unknown>[] {
  return [
    {
      accessorKey: "incident_id",
      header: t("incidents.col_id"),
      cell: ({ row }) => (
        <span className="font-mono text-xs font-medium text-ink">{row.original.incident_id}</span>
      ),
    },
    {
      accessorKey: "severity",
      header: t("incidents.col_severity"),
      cell: ({ row }) => (
        <Badge variant={row.original.severity === "P0" ? "destructive" : "warn"}>
          {getSeverityLabel(t, row.original.severity)}
        </Badge>
      ),
    },
    {
      accessorKey: "status",
      header: t("incidents.col_status"),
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
          {getIncidentStatusLabel(t, row.original.status)}
        </Badge>
      ),
    },
    {
      accessorKey: "summary",
      header: t("incidents.col_summary"),
      cell: ({ row }) => <span className="text-xs text-ink">{row.original.summary}</span>,
    },
    {
      accessorKey: "linked_release_id",
      header: t("incidents.col_links"),
      cell: ({ row }) => (
        <span className="font-mono text-[11px] text-ink-2">
          {t("incidents.links_summary", {
            发布: row.original.linked_release_id ?? t("common.none"),
            数量: row.original.linked_flag_keys.length,
          })}
        </span>
      ),
    },
  ];
}

export function IncidentsView({ regionCode, incidents }: IncidentsViewProps) {
  const t = useT(INCIDENTS_DICT) as AdminTranslator;
  const [selectedIncident, setSelectedIncident] = useState<AdminIncident | null>(null);
  const columns = useMemo(() => buildIncidentColumns(t), [t]);
  const regionalIncidents = useMemo(
    () => incidents.filter((item) => item.region_code === regionCode),
    [incidents, regionCode],
  );

  return (
    <div data-view="incidents" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("incidents.title")}</CardTitle>
            <CardDescription>{t("incidents.description")}</CardDescription>
          </div>
          <Badge variant="outline">
            {t("incidents.badge_region", { 区域: getRegionLabel(regionCode) })}
          </Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalIncidents}
            columns={columns}
            searchPlaceholder={t("incidents.search_placeholder")}
            emptyMessage={t("incidents.empty")}
            onRowClick={setSelectedIncident}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedIncident !== null}
        title={
          selectedIncident
            ? t("incidents.drawer_title", { 编号: selectedIncident.incident_id })
            : ""
        }
        subtitle={t("incidents.drawer_subtitle")}
        onClose={() => setSelectedIncident(null)}
      >
        {selectedIncident ? (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">{t("incidents.drawer_summary")}</div>
              <div className="mt-1 text-ink">{selectedIncident.summary}</div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">{t("incidents.drawer_flags")}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {selectedIncident.linked_flag_keys.length > 0 ? (
                  selectedIncident.linked_flag_keys.map((flag) => (
                    <Badge key={flag} variant="warn">
                      {getRuntimeFlagLabel(t, flag)}
                    </Badge>
                  ))
                ) : (
                  <span className="text-ink-muted">{t("incidents.drawer_no_flags")}</span>
                )}
              </div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">{t("incidents.drawer_release")}</div>
              <div className="mt-1 font-mono text-ink">
                {selectedIncident.linked_release_id ?? t("incidents.drawer_no_release")}
              </div>
            </div>
          </div>
        ) : null}
      </DetailDrawer>
    </div>
  );
}
