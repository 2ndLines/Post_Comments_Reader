import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DetailDrawer,
  EVIDENCE_MODE_LABELS,
  GATE_FULL_NAMES,
  REGION_LABELS,
  ResourceTable,
  SUITE_LABELS,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import {
  formatDurationZh,
  formatEpochMsZh,
  formatUsdZh,
  mapOpsErrorToZh,
} from "@/components/ops/ops-formatters.ts";
import { SUITES_ZH_CN } from "@/i18n/zh-CN/suites.ts";
import {
  cancelSuiteRun,
  getSuiteDetail,
  launchSuiteRun,
  listSuites,
  type OpsTableColumns,
  type SuiteDetailResponse,
  type TestbenchGateResultRecord,
  type TestbenchSuiteName,
  type TestbenchSuiteRunRecord,
} from "@/lib/api/ops.ts";
import { buildHashHref } from "@/lib/router.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";

const ALL_SUITES: readonly TestbenchSuiteName[] = ["smoke", "pr", "release", "nightly"];

function getSuiteStatusMeta(
  status: TestbenchSuiteRunRecord["status"],
  t: (key: keyof typeof SUITES_ZH_CN) => string,
): { readonly label: string; readonly variant: "ok" | "destructive" | "warn" | "secondary" } {
  if (status === "completed") {
    return { label: t("status.completed"), variant: "ok" };
  }
  if (status === "failed") {
    return { label: t("status.failed"), variant: "destructive" };
  }
  if (status === "running" || status === "queued") {
    return { label: t(`status.${status}`), variant: "warn" };
  }
  return { label: t(`status.${status}`), variant: "secondary" };
}

function isAbortableStatus(status: TestbenchSuiteRunRecord["status"]): boolean {
  return status === "running" || status === "queued";
}

function isIncompleteSuiteStatus(status: TestbenchSuiteRunRecord["status"]): boolean {
  return status === "aborted" || status === "incomplete" || status === "budget_exceeded";
}

export function SuitesPage() {
  const t = useT(SUITES_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly TestbenchSuiteRunRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [launching, setLaunching] = useState<TestbenchSuiteName | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<SuiteDetailResponse | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadSuites = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      setItems(await listSuites(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadSuites();
  }, [loadSuites]);

  async function handleLaunch(suiteName: TestbenchSuiteName) {
    setLaunching(suiteName);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const created = await launchSuiteRun(
        suiteName,
        {
          region_code: session.regionCode,
          env_mode: session.appEnv,
          evidence_mode: session.evidenceMode,
          git_sha: "0000000",
          config_version: "cfg-current",
        },
        ctx,
      );
      setNoticeMsg(`${t("msg.launched")}${created.suite_run_id}`);
      await loadSuites();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLaunching(null);
    }
  }

  const handleAbort = useCallback(
    async (runId: string) => {
      setErrorMsg(null);
      setNoticeMsg(null);
      try {
        const updated = await cancelSuiteRun(runId, ctx);
        setNoticeMsg(`${t("msg.aborted")}${updated.suite_run_id}`);
        await loadSuites();
        setSelectedDetail((prev) =>
          prev?.suite_run.suite_run_id === runId ? { ...prev, suite_run: updated } : prev,
        );
      } catch (err) {
        setErrorMsg(mapOpsErrorToZh(err));
      }
    },
    [ctx, loadSuites, t],
  );

  const handleOpenDetail = useCallback(
    async (record: TestbenchSuiteRunRecord) => {
      setErrorMsg(null);
      try {
        setSelectedDetail(await getSuiteDetail(record.suite_run_id, ctx));
      } catch {
        setSelectedDetail({ suite_run: record, gates: [] });
      }
    },
    [ctx],
  );

  const columns = useMemo<OpsTableColumns<TestbenchSuiteRunRecord>>(
    () => [
      {
        accessorKey: "suite_run_id",
        header: t("col.suite_run_id"),
        cell: ({ row }) => (
          <span className="font-mono text-xs text-ink">{row.original.suite_run_id}</span>
        ),
      },
      {
        accessorKey: "suite_name",
        header: t("col.suite_name"),
        cell: ({ row }) => <span>{SUITE_LABELS[row.original.suite_name]}</span>,
      },
      {
        accessorKey: "region_code",
        header: t("col.region"),
        cell: ({ row }) => <span>{REGION_LABELS[row.original.region_code]}</span>,
      },
      {
        accessorKey: "evidence_mode",
        header: t("col.evidence"),
        cell: ({ row }) => (
          <Badge variant="secondary">{EVIDENCE_MODE_LABELS[row.original.evidence_mode]}</Badge>
        ),
      },
      {
        accessorKey: "status",
        header: t("col.status"),
        cell: ({ row }) => {
          const meta = getSuiteStatusMeta(row.original.status, t);
          return <Badge variant={meta.variant}>{meta.label}</Badge>;
        },
      },
      {
        id: "counts",
        header: t("col.counts"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            <span className="text-ok">{row.original.passed_count}</span> /{" "}
            <span className="text-bad">{row.original.failed_count}</span> /{" "}
            <span className="text-ink-muted">{row.original.incomplete_count}</span>
          </span>
        ),
      },
      {
        accessorKey: "cost_micros",
        header: t("col.cost"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{formatUsdZh(row.original.cost_micros)}</span>
        ),
      },
      {
        accessorKey: "duration_ms",
        header: t("col.duration"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatDurationZh(row.original.duration_ms)}
          </span>
        ),
      },
      {
        accessorKey: "started_at_epoch_ms",
        header: t("col.started_at"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.started_at_epoch_ms)}
          </span>
        ),
      },
      {
        id: "actions",
        header: t("col.actions"),
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={(e) => {
                e.stopPropagation();
                void handleOpenDetail(row.original);
              }}
            >
              {t("btn.view_detail")}
            </Button>
            {isAbortableStatus(row.original.status) ? (
              <Button
                size="sm"
                variant="destructive"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleAbort(row.original.suite_run_id);
                }}
              >
                {t("btn.abort")}
              </Button>
            ) : null}
          </div>
        ),
      },
    ],
    [handleAbort, handleOpenDetail, t],
  );

  const failedFixtureIds = useMemo(() => {
    if (!selectedDetail) {
      return [];
    }
    const collected = new Set<string>();
    for (const gate of selectedDetail.gates) {
      for (const fid of gate.failed_fixture_ids) {
        collected.add(fid);
      }
    }
    return [...collected];
  }, [selectedDetail]);

  const canMutate = session.activeRole !== "tb-viewer" && session.activeRole !== "tb-reviewer";

  return (
    <section data-stub-page="suites" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        refreshing={loading}
        onRefresh={() => void loadSuites()}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {ALL_SUITES.map((suiteName) => (
              <Button
                key={suiteName}
                size="sm"
                variant={suiteName === "release" ? "default" : "outline"}
                disabled={!canMutate || launching !== null}
                onClick={() => void handleLaunch(suiteName)}
              >
                {t(`btn.launch_${suiteName}`)}
              </Button>
            ))}
          </div>
        }
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("page.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={items}
            columns={columns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("empty.text")}
            onRowClick={(row) => void handleOpenDetail(row)}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedDetail !== null}
        title={t("drawer.title")}
        {...(selectedDetail ? { subtitle: selectedDetail.suite_run.suite_run_id } : {})}
        onClose={() => setSelectedDetail(null)}
        footer={
          selectedDetail && isAbortableStatus(selectedDetail.suite_run.status) ? (
            <Button
              size="sm"
              variant="destructive"
              onClick={() => void handleAbort(selectedDetail.suite_run.suite_run_id)}
            >
              {t("btn.abort")}
            </Button>
          ) : null
        }
      >
        {selectedDetail ? (
          <div className="space-y-4 text-xs">
            {isIncompleteSuiteStatus(selectedDetail.suite_run.status) ? (
              <OpsNoticeBanner kind="warn" message={t("drawer.incomplete_notice")} />
            ) : null}

            <div className="space-y-2">
              <div className="font-semibold text-ink">{t("drawer.failed_fixtures")}</div>
              {failedFixtureIds.length === 0 ? (
                <div className="text-ink-muted">{t("drawer.no_failed_fixtures")}</div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {failedFixtureIds.map((fid) => (
                    <a
                      key={fid}
                      href={buildHashHref("run-detail", fid)}
                      className="rounded-md border border-bad/30 bg-bad-soft px-2.5 py-1 font-mono text-xs text-bad underline"
                    >
                      {fid}
                    </a>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-ink">{t("drawer.gate_metrics")}</div>
              <div className="space-y-1.5">
                {selectedDetail.gates.map((gate: TestbenchGateResultRecord) => (
                  <div
                    key={gate.gate_result_id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-rule bg-paper px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-ink">{GATE_FULL_NAMES[gate.gate_id]}</div>
                      <div className="text-[11px] text-ink-muted">{gate.detail}</div>
                    </div>
                    <div className="shrink-0 text-right font-mono tabular-nums">
                      <div>
                        {gate.metric_value} / {gate.threshold_value}
                      </div>
                      <Badge variant={gate.passed ? "ok" : "destructive"}>
                        {gate.passed ? t("status.completed") : t("status.failed")}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </DetailDrawer>
    </section>
  );
}
