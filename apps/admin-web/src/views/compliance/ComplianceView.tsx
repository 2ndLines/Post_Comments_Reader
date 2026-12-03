import type { AdminRole, RegionCode } from "@pcr/contracts";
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
import { ShieldAlert } from "lucide-react";
import { useMemo, useState } from "react";
import {
  type AdminTranslator,
  getAdminRoleLabel,
  getComplianceCategoryLabel,
  getComplianceDecisionLabel,
  getRegionLabel,
} from "@/i18n/labels.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { COMPLIANCE_ZH_CN } from "@/i18n/zh-CN/compliance.ts";
import type { ComplianceModerationRecord } from "@/lib/sample-admin-state.ts";

export interface ComplianceViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly interceptions: readonly ComplianceModerationRecord[];
  readonly complaints: readonly ComplianceModerationRecord[];
}

const COMPLIANCE_DICT = { ...ADMIN_COMMON_ZH_CN, ...COMPLIANCE_ZH_CN } as const;

function buildComplianceColumns(
  t: AdminTranslator,
): readonly ColumnDef<ComplianceModerationRecord, unknown>[] {
  return [
    {
      accessorKey: "record_id",
      header: t("compliance.col_id"),
      cell: ({ row }) => (
        <span className="font-mono text-xs font-medium text-ink">{row.original.record_id}</span>
      ),
    },
    {
      accessorKey: "category",
      header: t("compliance.col_category"),
      cell: ({ row }) => (
        <Badge variant="warn">{getComplianceCategoryLabel(t, row.original.category)}</Badge>
      ),
    },
    {
      accessorKey: "content_sha256",
      header: t("compliance.col_hash"),
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink-2">
          {row.original.content_sha256.slice(0, 20)}...
        </span>
      ),
    },
    {
      accessorKey: "decision",
      header: t("compliance.col_decision"),
      cell: ({ row }) => (
        <Badge variant="outline">{getComplianceDecisionLabel(t, row.original.decision)}</Badge>
      ),
    },
  ];
}

export function ComplianceView({
  activeRole,
  regionCode,
  interceptions,
  complaints,
}: ComplianceViewProps) {
  const t = useT(COMPLIANCE_DICT) as AdminTranslator;
  const [selectedRecord, setSelectedRecord] = useState<ComplianceModerationRecord | null>(null);
  const columns = useMemo(() => buildComplianceColumns(t), [t]);

  if (regionCode !== "CN-Region") {
    return (
      <Card data-view="compliance" data-compliance-lock="ADMIN_REGION_MISMATCH">
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 text-warn" aria-hidden="true" />
            <CardTitle>{t("compliance.region_lock_title")}</CardTitle>
          </div>
          <Badge variant="warn">{t("compliance.region_lock_badge")}</Badge>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-ink-2">
            {t("compliance.region_lock_body", { 区域: getRegionLabel(regionCode) })}
          </p>
        </CardContent>
      </Card>
    );
  }

  if (activeRole !== "compliance") {
    return (
      <Card data-view="compliance" data-compliance-lock="ROLE_SEPARATION_VIOLATION">
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 text-bad" aria-hidden="true" />
            <CardTitle>{t("compliance.role_lock_title")}</CardTitle>
          </div>
          <Badge variant="destructive">{t("compliance.role_lock_badge")}</Badge>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-ink-2">
            {t("compliance.role_lock_body", { 当前角色: getAdminRoleLabel(activeRole) })}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div data-view="compliance" data-compliance-unlocked="true" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("compliance.interceptions_title")}</CardTitle>
            <CardDescription>{t("compliance.interceptions_description")}</CardDescription>
          </div>
          <Badge variant="ok">{t("compliance.unlocked_badge")}</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={interceptions}
            columns={columns}
            searchPlaceholder={t("compliance.interceptions_search")}
            emptyMessage={t("compliance.interceptions_empty")}
            onRowClick={setSelectedRecord}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("compliance.complaints_title")}</CardTitle>
            <CardDescription>{t("compliance.complaints_description")}</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={complaints}
            columns={columns}
            searchPlaceholder={t("compliance.complaints_search")}
            emptyMessage={t("compliance.complaints_empty")}
            onRowClick={setSelectedRecord}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedRecord !== null}
        title={
          selectedRecord ? t("compliance.drawer_title", { 编号: selectedRecord.record_id }) : ""
        }
        subtitle={t("compliance.drawer_subtitle")}
        onClose={() => setSelectedRecord(null)}
      >
        {selectedRecord ? (
          <dl className="space-y-3 text-xs">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">{t("compliance.drawer_decision")}</dt>
              <dd className="mt-1 text-ink">
                {getComplianceCategoryLabel(t, selectedRecord.category)} ·{" "}
                {getComplianceDecisionLabel(t, selectedRecord.decision)}
              </dd>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">{t("compliance.drawer_hash")}</dt>
              <dd className="mt-1 font-mono break-all text-ink">{selectedRecord.content_sha256}</dd>
            </div>
          </dl>
        ) : null}
      </DetailDrawer>
    </div>
  );
}
