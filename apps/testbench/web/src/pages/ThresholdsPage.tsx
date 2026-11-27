import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import {
  formatEpochMsZh,
  formatMetricNameZh,
  formatUnitLabelZh,
  mapOpsErrorToZh,
} from "@/components/ops/ops-formatters.ts";
import { THRESHOLDS_ZH_CN } from "@/i18n/zh-CN/thresholds.ts";
import {
  type OpsTableColumns,
  type ThresholdDashboardItem,
  approveThreshold,
  listThresholds,
  runThresholdCalibration,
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
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

function getThresholdStatusVariant(
  status: ThresholdDashboardItem["status"],
): "ok" | "warn" | "secondary" {
  if (status === "active") {
    return "ok";
  }
  if (status === "proposed" || status === "pending_calibration") {
    return "warn";
  }
  return "secondary";
}

interface ThresholdDetailDrawerProps {
  readonly selected: ThresholdDashboardItem | null;
  readonly proposedValue: number;
  readonly reportRef: string;
  readonly canCalibrate: boolean;
  readonly isApprover: boolean;
  readonly submitting: boolean;
  readonly onClose: () => void;
  readonly onProposedValueChange: (val: number) => void;
  readonly onReportRefChange: (val: string) => void;
  readonly onCalibrate: (thresholdId: string) => void;
  readonly onApprove: (event: React.FormEvent<HTMLFormElement>) => void;
  readonly t: (k: keyof typeof THRESHOLDS_ZH_CN) => string;
}

function ThresholdDetailDrawer({
  selected,
  proposedValue,
  reportRef,
  canCalibrate,
  isApprover,
  submitting,
  onClose,
  onProposedValueChange,
  onReportRefChange,
  onCalibrate,
  onApprove,
  t,
}: ThresholdDetailDrawerProps) {
  const dist = selected?.distribution ?? [];
  const maxBucketCount = Math.max(1, ...dist.map((b) => b.count));

  return (
    <DetailDrawer
      open={selected !== null}
      title={t("dist.title")}
      subtitle={selected?.threshold_id}
      onClose={onClose}
    >
      {selected ? (
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-ink">{GATE_FULL_NAMES[selected.gate_id]}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!canCalibrate || submitting}
              onClick={() => onCalibrate(selected.threshold_id)}
            >
              {t("btn.calibrate")}
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-lg border border-rule bg-paper p-3 tabular-nums sm:grid-cols-4">
            <div>
              <div className="text-[11px] text-ink-muted">{t("dist.p50")}</div>
              <div className="font-mono font-semibold">{selected.p50_value ?? "--"}</div>
            </div>
            <div>
              <div className="text-[11px] text-ink-muted">{t("dist.p90")}</div>
              <div className="font-mono font-semibold">{selected.p90_value ?? "--"}</div>
            </div>
            <div>
              <div className="text-[11px] text-ink-muted">{t("dist.p95")}</div>
              <div className="font-mono font-semibold">{selected.p95_value ?? "--"}</div>
            </div>
            <div>
              <div className="text-[11px] text-ink-muted">{t("dist.p99")}</div>
              <div className="font-mono font-semibold">{selected.p99_value ?? "--"}</div>
            </div>
          </div>

          {dist.length > 0 ? (
            <div className="space-y-1.5 rounded-lg border border-rule bg-paper p-3">
              {dist.map((bucket) => (
                <div key={bucket.bucket_label} className="space-y-1">
                  <div className="flex justify-between font-mono text-[11px] tabular-nums">
                    <span>{bucket.bucket_label}</span>
                    <span>{bucket.count}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-paper-2">
                    <div
                      className="h-full rounded-full bg-signal"
                      style={{
                        width: `${Math.round((bucket.count / maxBucketCount) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="rounded-lg border border-rule bg-paper p-3">
            <div className="text-ink-muted">{t("dist.report_ref")}</div>
            <div className="mt-1 font-mono text-ink">{selected.calibration_report_ref ?? "--"}</div>
          </div>

          {!isApprover ? (
            <OpsNoticeBanner kind="warn" message={t("approve.approver_only")} />
          ) : (
            <form
              onSubmit={onApprove}
              className="space-y-3 rounded-lg border border-rule bg-paper p-3"
            >
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("approve.value_label")}</span>
                <input
                  type="number"
                  step="0.001"
                  required
                  value={proposedValue}
                  onChange={(e) => onProposedValueChange(Number(e.target.value))}
                  className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("approve.report_label")}</span>
                <input
                  type="text"
                  required
                  value={reportRef}
                  onChange={(e) => onReportRefChange(e.target.value)}
                  className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs"
                />
              </label>
              <Button type="submit" size="sm" disabled={submitting}>
                {t("btn.approve")}
              </Button>
            </form>
          )}
        </div>
      ) : null}
    </DetailDrawer>
  );
}

export function ThresholdsPage() {
  const t = useT(THRESHOLDS_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly ThresholdDashboardItem[]>([]);
  const [selected, setSelected] = useState<ThresholdDashboardItem | null>(null);
  const [proposedValue, setProposedValue] = useState<number>(0.05);
  const [reportRef, setReportRef] = useState<string>("cal-report-2026-11");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      setItems(await listThresholds(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  function openThreshold(row: ThresholdDashboardItem) {
    setSelected(row);
    setProposedValue(row.suggested_value ?? row.value);
    setReportRef(row.calibration_report_ref ?? `cal-${row.threshold_id}`);
  }

  async function handleCalibrate(thresholdId: string) {
    setSubmitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const updated = await runThresholdCalibration(thresholdId, ctx);
      setSelected(updated);
      setProposedValue(updated.suggested_value ?? updated.value);
      setNoticeMsg(`${t("msg.calibrated")}${updated.threshold_id}`);
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleApprove(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !Number.isFinite(proposedValue)) {
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const updated = await approveThreshold(
        selected.threshold_id,
        {
          proposed_value: proposedValue,
          calibration_report_ref: reportRef.trim(),
          approver_id: session.activeRole,
        },
        ctx,
      );
      setSelected(updated);
      setNoticeMsg(`${t("msg.approved")}${updated.threshold_id}`);
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  const columns = useMemo<OpsTableColumns<ThresholdDashboardItem>>(
    () => [
      {
        accessorKey: "threshold_id",
        header: t("col.threshold_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.threshold_id}</span>,
      },
      {
        accessorKey: "gate_id",
        header: t("col.gate"),
        cell: ({ row }) => <span>{GATE_FULL_NAMES[row.original.gate_id]}</span>,
      },
      {
        accessorKey: "metric_name",
        header: t("col.metric"),
        cell: ({ row }) => <span>{formatMetricNameZh(row.original.metric_name)}</span>,
      },
      {
        accessorKey: "value",
        header: t("col.current_val"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {row.original.value}（{formatUnitLabelZh(row.original.unit_label)}）
          </span>
        ),
      },
      {
        id: "suggested",
        header: t("col.suggested_val"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-signal">
            {row.original.suggested_value ?? "--"}
          </span>
        ),
      },
      {
        accessorKey: "status",
        header: t("col.status"),
        cell: ({ row }) => (
          <Badge variant={getThresholdStatusVariant(row.original.status)}>
            {t(`status.${row.original.status}`)}
          </Badge>
        ),
      },
      {
        accessorKey: "effective_at_epoch_ms",
        header: t("col.effective_at"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.effective_at_epoch_ms)}
          </span>
        ),
      },
    ],
    [t],
  );

  const isApprover = session.activeRole === "tb-approver";
  const canCalibrate = session.activeRole === "tb-dev" || isApprover;

  return (
    <section data-stub-page="thresholds" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        refreshing={loading}
        onRefresh={() => void loadList()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />

      <Card className="min-w-0">
        <CardContent className="pt-5">
          <ResourceTable
            data={items}
            columns={columns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("empty.text")}
            onRowClick={openThreshold}
          />
        </CardContent>
      </Card>

      <ThresholdDetailDrawer
        selected={selected}
        proposedValue={proposedValue}
        reportRef={reportRef}
        canCalibrate={canCalibrate}
        isApprover={isApprover}
        submitting={submitting}
        onClose={() => setSelected(null)}
        onProposedValueChange={setProposedValue}
        onReportRefChange={setReportRef}
        onCalibrate={(id) => void handleCalibrate(id)}
        onApprove={(e) => void handleApprove(e)}
        t={t}
      />
    </section>
  );
}
