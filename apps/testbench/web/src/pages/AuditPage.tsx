import {
  Badge,
  Card,
  CardContent,
  DetailDrawer,
  JsonViewer,
  ResourceTable,
  TESTBENCH_ROLE_LABELS,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import { formatEpochMsZh, mapOpsErrorToZh } from "@/components/ops/ops-formatters.ts";
import { AUDIT_ZH_CN } from "@/i18n/zh-CN/audit.ts";
import {
  listAuditEntries,
  type OpsTableColumns,
  type TestbenchAuditAction,
  type TestbenchAuditEntry,
  type TestbenchRole,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";

const ALL_ACTIONS: readonly TestbenchAuditAction[] = [
  "live_vendor_run",
  "waiver_request",
  "waiver_decision",
  "budget_override",
  "review_task_create",
  "review_score_submit",
  "failure_claim",
  "failure_triage",
  "failure_close",
  "threshold_approve",
  "sample_pack_sign",
  "client_results_import",
  "reconciliation_import",
];

const ALL_ROLES: readonly TestbenchRole[] = ["tb-viewer", "tb-dev", "tb-reviewer", "tb-approver"];

export function AuditPage() {
  const t = useT(AUDIT_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly TestbenchAuditEntry[]>([]);
  const [actionFilter, setActionFilter] = useState<string>("all");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [selected, setSelected] = useState<TestbenchAuditEntry | null>(null);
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
      setItems(await listAuditEntries(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const filteredItems = useMemo(
    () =>
      items.filter((entry) => {
        if (actionFilter !== "all" && entry.action !== actionFilter) {
          return false;
        }
        if (roleFilter !== "all" && entry.actor_role !== roleFilter) {
          return false;
        }
        return true;
      }),
    [actionFilter, items, roleFilter],
  );

  const columns = useMemo<OpsTableColumns<TestbenchAuditEntry>>(
    () => [
      {
        accessorKey: "audit_id",
        header: t("col.audit_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.audit_id}</span>,
      },
      {
        accessorKey: "created_at_epoch_ms",
        header: t("col.created_at"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.created_at_epoch_ms)}
          </span>
        ),
      },
      {
        id: "actor",
        header: t("col.actor"),
        cell: ({ row }) => (
          <span>
            <span className="font-mono text-xs">{row.original.actor_id}</span> ·{" "}
            <Badge variant="secondary">{TESTBENCH_ROLE_LABELS[row.original.actor_role]}</Badge>
          </span>
        ),
      },
      {
        accessorKey: "action",
        header: t("col.action"),
        cell: ({ row }) => <span>{t(`action.${row.original.action}`)}</span>,
      },
      {
        accessorKey: "target_id",
        header: t("col.target"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.target_id}</span>,
      },
      {
        accessorKey: "reason",
        header: t("col.reason"),
        cell: ({ row }) => <span className="max-w-xs truncate text-xs">{row.original.reason}</span>,
      },
      {
        id: "retention",
        header: t("col.retention"),
        cell: () => <Badge variant="secondary">{t("retention.days")}</Badge>,
      },
    ],
    [t],
  );

  return (
    <section data-stub-page="audit" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.retention_badge"), variant: "cool" }}
        refreshing={loading}
        onRefresh={() => void loadList()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />

      <Card className="min-w-0">
        <CardContent className="space-y-4 pt-5">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-2">
              <span className="text-ink-2">{t("filter.action")}</span>
              <select
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
              >
                <option value="all">{t("filter.all_actions")}</option>
                {ALL_ACTIONS.map((action) => (
                  <option key={action} value={action}>
                    {t(`action.${action}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <span className="text-ink-2">{t("filter.role")}</span>
              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
              >
                <option value="all">{t("filter.all_roles")}</option>
                {ALL_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {TESTBENCH_ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <ResourceTable
            data={filteredItems}
            columns={columns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("empty.text")}
            onRowClick={(row) => setSelected(row)}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selected !== null}
        title={t("drawer.title")}
        {...(selected ? { subtitle: selected.audit_id } : {})}
        onClose={() => setSelected(null)}
      >
        {selected ? <JsonViewer data={selected} /> : null}
      </DetailDrawer>
    </section>
  );
}
