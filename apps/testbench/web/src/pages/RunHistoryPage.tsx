import { REGION_LABELS, ResourceTable, type ResourceTableProps, useT } from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EvidenceBadge } from "@/components/EvidenceBadge.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { RUN_HISTORY_ZH_CN } from "@/i18n/zh-CN/run-history.ts";
import { listRuns, type TestbenchRunRecord } from "@/lib/api/run.ts";
import { SAMPLE_RUN_HISTORY } from "@/lib/sample-data.ts";
import { formatMicrosAsUsdZh } from "@/lib/testbench-helpers.ts";
import type { RegionCode } from "@/lib/testbench-types.ts";

export interface RunHistoryPageProps {
  readonly regionCode?: RegionCode;
  readonly onOpenRun?: (runId: string) => void;
}

interface RunFilterState {
  readonly mode: string;
  readonly region: string;
  readonly status: string;
  readonly gitSha: string;
  readonly configVersion: string;
}

const MODE_KEY_MAP: Readonly<Record<string, keyof typeof RUN_HISTORY_ZH_CN>> = {
  inspect: "mode.inspect",
  e2e: "mode.e2e",
  account_scenario: "mode.account_scenario",
  deletion: "mode.deletion",
};

const STATUS_KEY_MAP: Readonly<Record<string, keyof typeof COMMON_ZH_CN>> = {
  completed: "status.completed",
  stopped_at_step: "status.stopped_at_step",
  blocked: "status.blocked",
  failed: "status.failed",
  queued: "status.queued",
  running: "status.running",
  aborted: "status.aborted",
  budget_exceeded: "status.budget_exceeded",
};

function matchesRunFilters(run: TestbenchRunRecord, f: RunFilterState): boolean {
  const modeOk = f.mode === "all" || run.run_kind === f.mode;
  const regionOk = f.region === "all" || run.region_code === f.region;
  const statusOk = f.status === "all" || run.status === f.status;
  const shaTerm = f.gitSha.trim();
  const cfgTerm = f.configVersion.trim();
  const shaOk = shaTerm.length === 0 || run.git_sha.includes(shaTerm);
  const cfgOk = cfgTerm.length === 0 || run.config_version.includes(cfgTerm);
  return modeOk && regionOk && statusOk && shaOk && cfgOk;
}

export function RunHistoryPage({ regionCode, onOpenRun }: RunHistoryPageProps) {
  const t = useT(RUN_HISTORY_ZH_CN);
  const tCommon = useT(COMMON_ZH_CN);

  const [runs, setRuns] = useState<readonly TestbenchRunRecord[]>(SAMPLE_RUN_HISTORY);
  const [modeFilter, setModeFilter] = useState<string>("all");
  const [regionFilter, setRegionFilter] = useState<string>(regionCode ?? "all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [gitShaFilter, setGitShaFilter] = useState<string>("");
  const [configFilter, setConfigFilter] = useState<string>("");
  const [loading, setLoading] = useState(false);

  const refreshRuns = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listRuns();
      if (items.length > 0) {
        setRuns(items);
      }
    } catch {
      // keep existing list
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshRuns();
  }, [refreshRuns]);

  const filteredRuns = useMemo(
    () =>
      runs.filter((run) =>
        matchesRunFilters(run, {
          mode: modeFilter,
          region: regionFilter,
          status: statusFilter,
          gitSha: gitShaFilter,
          configVersion: configFilter,
        }),
      ),
    [runs, modeFilter, regionFilter, statusFilter, gitShaFilter, configFilter],
  );

  const columns = useMemo<ResourceTableProps<TestbenchRunRecord>["columns"]>(
    () => [
      {
        accessorKey: "run_id",
        header: t("page.col_run_id"),
        cell: (ctx) => (
          <span className="font-mono text-xs font-medium">{ctx.row.original.run_id}</span>
        ),
      },
      {
        accessorKey: "run_kind",
        header: t("page.col_mode"),
        cell: (ctx) => (
          <div className="flex items-center gap-1.5">
            <span className="text-xs">
              {t(MODE_KEY_MAP[ctx.row.original.run_kind] ?? "mode.inspect")}
            </span>
            <EvidenceBadge level={ctx.row.original.evidence_mode} />
          </div>
        ),
      },
      {
        accessorKey: "region_code",
        header: t("page.col_region"),
        cell: (ctx) => REGION_LABELS[ctx.row.original.region_code],
      },
      {
        accessorKey: "status",
        header: t("page.col_status"),
        cell: (ctx) => (
          <Badge variant={ctx.row.original.status === "completed" ? "ok" : "warn"}>
            {tCommon(STATUS_KEY_MAP[ctx.row.original.status] ?? "status.completed")}
          </Badge>
        ),
      },
      {
        accessorKey: "git_sha",
        header: t("page.col_code"),
        cell: (ctx) => <span className="font-mono text-xs">{ctx.row.original.git_sha}</span>,
      },
      {
        accessorKey: "config_version",
        header: t("page.col_config"),
        cell: (ctx) => <span className="font-mono text-xs">{ctx.row.original.config_version}</span>,
      },
      {
        accessorKey: "duration_ms",
        header: t("page.col_duration"),
        cell: (ctx) => (
          <span className="measured">
            {ctx.row.original.duration_ms} {tCommon("term.ms")}
          </span>
        ),
      },
      {
        accessorKey: "cost_micros",
        header: t("page.col_cost"),
        cell: (ctx) => (
          <span className="measured">{formatMicrosAsUsdZh(ctx.row.original.cost_micros)}</span>
        ),
      },
    ],
    [t, tCommon],
  );

  return (
    <section data-stub-page="run-history" className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("page.title")}</CardTitle>
            <CardDescription>{t("page.subtitle")}</CardDescription>
          </div>
          <Button size="sm" variant="outline" disabled={loading} onClick={() => void refreshRuns()}>
            {t("page.btn_refresh")}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              {t("page.filter_mode")}
              <select
                aria-label={t("page.filter_mode")}
                value={modeFilter}
                onChange={(e) => setModeFilter(e.target.value)}
                className="h-8 rounded-lg border border-rule-2 bg-paper px-2 text-xs text-ink"
              >
                <option value="all">{t("page.filter_all")}</option>
                <option value="inspect">{t("mode.inspect")}</option>
                <option value="e2e">{t("mode.e2e")}</option>
                <option value="account_scenario">{t("mode.account_scenario")}</option>
                <option value="deletion">{t("mode.deletion")}</option>
              </select>
            </label>

            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              {t("page.filter_region")}
              <select
                aria-label={t("page.filter_region")}
                value={regionFilter}
                onChange={(e) => setRegionFilter(e.target.value)}
                className="h-8 rounded-lg border border-rule-2 bg-paper px-2 text-xs text-ink"
              >
                <option value="all">{t("page.filter_all")}</option>
                <option value="CN-Region">{tCommon("region.CN-Region")}</option>
                <option value="Global-Region">{tCommon("region.Global-Region")}</option>
              </select>
            </label>

            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              {t("page.filter_status")}
              <select
                aria-label={t("page.filter_status")}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-8 rounded-lg border border-rule-2 bg-paper px-2 text-xs text-ink"
              >
                <option value="all">{t("page.filter_all")}</option>
                <option value="completed">{tCommon("status.completed")}</option>
                <option value="stopped_at_step">{tCommon("status.stopped_at_step")}</option>
                <option value="blocked">{tCommon("status.blocked")}</option>
                <option value="failed">{tCommon("status.failed")}</option>
              </select>
            </label>

            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              {t("page.filter_git_sha")}
              <input
                type="text"
                aria-label={t("page.filter_git_sha")}
                value={gitShaFilter}
                onChange={(e) => setGitShaFilter(e.target.value)}
                className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
              />
            </label>

            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
              {t("page.filter_config")}
              <input
                type="text"
                aria-label={t("page.filter_config")}
                value={configFilter}
                onChange={(e) => setConfigFilter(e.target.value)}
                className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
              />
            </label>
          </div>

          <ResourceTable
            data={filteredRuns}
            columns={columns}
            searchPlaceholder={t("page.search_placeholder")}
            emptyMessage={t("page.empty")}
            {...(onOpenRun
              ? { onRowClick: (row: TestbenchRunRecord) => onOpenRun(row.run_id) }
              : {})}
          />
        </CardContent>
      </Card>
    </section>
  );
}
