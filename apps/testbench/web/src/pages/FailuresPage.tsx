import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import { formatCountdownZh, mapOpsErrorToZh } from "@/components/ops/ops-formatters.ts";
import { FAILURES_ZH_CN } from "@/i18n/zh-CN/failures.ts";
import {
  type FailureCategory,
  type FailureRecord,
  type OpsTableColumns,
  claimFailure,
  closeFailure,
  listFailures,
  triageFailure,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  DetailDrawer,
  GATE_FULL_NAMES,
  ResourceTable,
  SUITE_LABELS,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

const FAILURE_CATEGORIES: readonly FailureCategory[] = [
  "product_defect",
  "fixture_issue",
  "vendor_outage",
  "gate_invalid",
];

function needsApproverClose(category: FailureCategory | null): boolean {
  return category === "fixture_issue" || category === "gate_invalid";
}

function getFailureStatusVariant(
  status: FailureRecord["status"],
): "ok" | "destructive" | "warn" | "secondary" {
  if (status === "closed") {
    return "ok";
  }
  if (status === "open") {
    return "destructive";
  }
  if (status === "claimed") {
    return "warn";
  }
  return "secondary";
}

export function FailuresPage() {
  const t = useT(FAILURES_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly FailureRecord[]>([]);
  const [selected, setSelected] = useState<FailureRecord | null>(null);
  const [category, setCategory] = useState<FailureCategory>("product_defect");
  const [triageNote, setTriageNote] = useState("");
  const [fixCommitSha, setFixCommitSha] = useState("");
  const [retestRunId, setRetestRunId] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      setItems(await listFailures(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const nowMs = Date.now();
  const overdueItems = useMemo(
    () =>
      items.filter(
        (item) =>
          item.status !== "closed" &&
          item.triaged_at_epoch_ms === null &&
          item.triage_due_epoch_ms < nowMs,
      ),
    [items, nowMs],
  );
  const vendorHintTriggered = useMemo(
    () =>
      items.some(
        (item) => item.suggest_runtime_flag_check || item.consecutive_vendor_failures >= 3,
      ),
    [items],
  );

  async function handleClaim(failureId: string) {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const updated = await claimFailure(failureId, session.activeRole, ctx);
      setSelected(updated);
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTriage(failureId: string) {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const updated = await triageFailure(
        failureId,
        { actor_id: session.activeRole, category, note: triageNote.trim() },
        ctx,
      );
      setSelected(updated);
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleClose(failure: FailureRecord) {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const updated = await closeFailure(
        failure.failure_id,
        {
          actor_id: session.activeRole,
          fix_commit_sha: fixCommitSha.trim(),
          retest_run_id: retestRunId.trim(),
          ...(needsApproverClose(failure.category) ? { approver_id: session.activeRole } : {}),
        },
        ctx,
      );
      setSelected(updated);
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  const columns = useMemo<OpsTableColumns<FailureRecord>>(
    () => [
      {
        accessorKey: "failure_id",
        header: t("col.failure_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.failure_id}</span>,
      },
      {
        accessorKey: "gate_id",
        header: t("col.gate"),
        cell: ({ row }) => <span>{GATE_FULL_NAMES[row.original.gate_id]}</span>,
      },
      {
        accessorKey: "suite_name",
        header: t("col.suite"),
        cell: ({ row }) => <span>{SUITE_LABELS[row.original.suite_name]}</span>,
      },
      {
        accessorKey: "status",
        header: t("col.status"),
        cell: ({ row }) => (
          <Badge variant={getFailureStatusVariant(row.original.status)}>
            {t(`status.${row.original.status}`)}
          </Badge>
        ),
      },
      {
        accessorKey: "assignee_actor_id",
        header: t("col.assignee"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.assignee_actor_id ?? "--"}</span>
        ),
      },
      {
        accessorKey: "category",
        header: t("col.category"),
        cell: ({ row }) => (
          <span>{row.original.category ? t(`cat.${row.original.category}`) : "--"}</span>
        ),
      },
      {
        id: "due",
        header: t("col.due"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {row.original.triaged_at_epoch_ms !== null
              ? t("status.triaged")
              : formatCountdownZh(row.original.triage_due_epoch_ms, Date.now())}
          </span>
        ),
      },
    ],
    [t],
  );

  const canDevAct = session.activeRole === "tb-dev" || session.activeRole === "tb-approver";

  return (
    <section data-stub-page="failures" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.triage_sla"), variant: "warn" }}
        refreshing={loading}
        onRefresh={() => void loadList()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      {overdueItems.length > 0 ? (
        <OpsNoticeBanner
          kind="warn"
          message={`${t("alert.overdue")}${overdueItems.map((i) => i.failure_id).join("、")}`}
        />
      ) : null}
      {vendorHintTriggered ? (
        <OpsNoticeBanner kind="warn" message={t("alert.vendor_flag")} />
      ) : null}

      <Card className="min-w-0">
        <CardContent className="pt-5">
          <ResourceTable
            data={items}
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
        {...(selected ? { subtitle: selected.failure_id } : {})}
        onClose={() => setSelected(null)}
      >
        {selected ? (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rule bg-paper p-3">
              <span>{GATE_FULL_NAMES[selected.gate_id]}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={!canDevAct || submitting || selected.status === "closed"}
                onClick={() => void handleClaim(selected.failure_id)}
              >
                {t("action.claim")}
              </Button>
            </div>

            <div className="space-y-2 rounded-lg border border-rule bg-paper p-3">
              <label className="flex flex-col gap-1">
                <span className="font-medium text-ink-2">{t("col.category")}</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as FailureCategory)}
                  className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                >
                  {FAILURE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {t(`cat.${cat}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-ink-2">{t("field.note")}</span>
                <input
                  type="text"
                  value={triageNote}
                  onChange={(e) => setTriageNote(e.target.value)}
                  placeholder={t("field.note_placeholder")}
                  className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                />
              </label>
              <Button
                size="sm"
                disabled={!canDevAct || submitting || triageNote.trim().length < 2}
                onClick={() => void handleTriage(selected.failure_id)}
              >
                {t("action.triage")}
              </Button>
            </div>

            <div className="space-y-2 rounded-lg border border-rule bg-paper p-3">
              {needsApproverClose(selected.category) ? (
                <OpsNoticeBanner kind="warn" message={t("field.approver_note")} />
              ) : null}
              <label className="flex flex-col gap-1">
                <span className="font-medium text-ink-2">{t("field.fix_commit")}</span>
                <input
                  type="text"
                  value={fixCommitSha}
                  onChange={(e) => setFixCommitSha(e.target.value)}
                  className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-ink-2">{t("field.retest_run")}</span>
                <input
                  type="text"
                  value={retestRunId}
                  onChange={(e) => setRetestRunId(e.target.value)}
                  className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs"
                />
              </label>
              <Button
                size="sm"
                variant="default"
                disabled={
                  !canDevAct ||
                  submitting ||
                  fixCommitSha.trim().length < 7 ||
                  retestRunId.trim().length === 0 ||
                  (needsApproverClose(selected.category) && session.activeRole !== "tb-approver")
                }
                onClick={() => void handleClose(selected)}
              >
                {t("action.close")}
              </Button>
            </div>
          </div>
        ) : null}
      </DetailDrawer>
    </section>
  );
}
