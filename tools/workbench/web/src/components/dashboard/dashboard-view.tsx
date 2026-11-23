import {
  CostVsSavingsBarChart,
  DimensionGateHealthChart,
  LatencyPercentileTrendChart,
  VendorPerformanceComparisonTable,
} from "@/components/dashboard/dashboard-charts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DashboardOverviewSkeleton } from "@/components/ui/skeleton";
import { useWorkbench } from "@/context/workbench-context";
import {
  apiFetchDashboardAnalytics,
  apiRunBaselineSuite,
  apiRunSecurityRedlinesSuite,
} from "@/lib/api-client";
import { formatBytes, formatClientError, formatDualCurrencyFromCny } from "@/lib/formatters";
import { VERDICT_LABELS } from "@/lib/report-recorder";
import type {
  DashboardAnalyticsResponse,
  DashboardKpis,
  DashboardLatencyPoint,
  GateVerdict,
} from "@/types/workbench";
import {
  ArrowRight,
  Database,
  Gauge,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

const EMPTY_ANALYTICS: DashboardAnalyticsResponse = {
  has_real_runs: false,
  kpis: {
    total_runs: 0,
    pass_runs: 0,
    warn_runs: 0,
    fail_runs: 0,
    gate_pass_rate_pct: 0,
    latest_redline_status: "UNVERIFIED",
    latest_p95_latency_ms: 0,
    avg_cache_hit_rate_pct: 0,
    cumulative_net_cost_cny: 0,
    cumulative_saved_cost_cny: 0,
    usd_to_cny_rate: 7.2,
    registered_users_count: 1,
    public_cache_entries: 0,
    public_cache_bytes: 0,
  },
  latency_trend_series: [],
  cost_breakdown_series: [],
  dimension_health_series: [],
  vendor_comparison_rows: [],
};

const REDLINE_BADGE_VARIANT: Readonly<
  Record<GateVerdict | "UNVERIFIED", "ok" | "warn" | "destructive" | "secondary">
> = {
  PASS: "ok",
  WARN: "warn",
  FAIL: "destructive",
  UNVERIFIED: "secondary",
};

function redlineDisplayText(status: GateVerdict | "UNVERIFIED"): string {
  if (status === "UNVERIFIED") {
    return "尚未执行";
  }
  return VERDICT_LABELS[status];
}

function resolveOverallHealth(
  hasRealRuns: boolean,
  kpis: DashboardKpis,
): {
  label: string;
  badgeVariant: "ok" | "warn" | "destructive" | "secondary";
  accentBarClass: string;
  headlineColorClass: string;
} {
  if (!hasRealRuns) {
    return {
      label: "待首测",
      badgeVariant: "secondary",
      accentBarClass: "bg-rule-2",
      headlineColorClass: "text-ink",
    };
  }
  if (kpis.latest_redline_status === "FAIL" || kpis.fail_runs > 0) {
    return {
      label: "存在阻断项",
      badgeVariant: "destructive",
      accentBarClass: "bg-bad",
      headlineColorClass: "text-bad",
    };
  }
  if (kpis.latest_redline_status === "WARN" || kpis.warn_runs > 0) {
    return {
      label: "存在预警项",
      badgeVariant: "warn",
      accentBarClass: "bg-warn",
      headlineColorClass: "text-warn",
    };
  }
  return {
    label: "全项通过 · 可放行",
    badgeVariant: "ok",
    accentBarClass: "bg-ok",
    headlineColorClass: "text-ok",
  };
}

function resolveLatencySignal(
  hasRealRuns: boolean,
  latencyMs: number,
): {
  caption: string;
  badgeLabel: string;
  badgeVariant: "ok" | "warn" | "destructive" | "secondary";
  barFillClass: string;
  fillPct: number;
} {
  if (!hasRealRuns) {
    return {
      caption: "达标线：热缓存 300 ms 内，冷启动 1500 ms 内",
      badgeLabel: "待采集",
      badgeVariant: "secondary",
      barFillClass: "bg-rule-2",
      fillPct: 0,
    };
  }
  const fillPct = Math.min(100, Math.max(4, Math.round((latencyMs / 1800) * 100)));
  if (latencyMs <= 300) {
    return {
      caption: "优于 300 ms 热缓存达标线",
      badgeLabel: "热缓存优",
      badgeVariant: "ok",
      barFillClass: "bg-ok",
      fillPct,
    };
  }
  if (latencyMs <= 1500) {
    return {
      caption: "满足 1500 ms 冷启动达标线",
      badgeLabel: "冷启动达标",
      badgeVariant: "secondary",
      barFillClass: "bg-signal",
      fillPct,
    };
  }
  return {
    caption: "超出 1500 ms 冷启动达标线",
    badgeLabel: "延迟超标",
    badgeVariant: "destructive",
    barFillClass: "bg-bad",
    fillPct,
  };
}

function VerdictHeroCard({
  hasRealRuns,
  kpis,
  onOpenReports,
}: {
  hasRealRuns: boolean;
  kpis: DashboardKpis;
  onOpenReports: () => void;
}) {
  const health = resolveOverallHealth(hasRealRuns, kpis);
  const total = Math.max(1, kpis.total_runs);
  const passWidthPct = hasRealRuns ? (kpis.pass_runs / total) * 100 : 0;
  const warnWidthPct = hasRealRuns ? (kpis.warn_runs / total) * 100 : 0;
  const failWidthPct = hasRealRuns ? (kpis.fail_runs / total) * 100 : 0;
  const RedlineIcon = kpis.latest_redline_status === "FAIL" ? ShieldAlert : ShieldCheck;

  return (
    <div className="apple-card-surface relative flex flex-col justify-between overflow-hidden p-5 lg:col-span-5">
      <div className={`absolute inset-x-0 top-0 h-1 ${health.accentBarClass}`} aria-hidden="true" />

      <div className="space-y-4 pt-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-2">综合验收状态与通过率</span>
          <Badge variant={health.badgeVariant}>{health.label}</Badge>
        </div>

        <div className="flex items-baseline justify-between gap-3">
          <div
            className={`measured text-4xl font-semibold tracking-tight ${health.headlineColorClass}`}
          >
            {hasRealRuns ? `${kpis.gate_pass_rate_pct.toFixed(1)}%` : "未测"}
          </div>
          <div className="measured text-right text-xs text-ink-muted">
            累计 <strong className="text-ink">{kpis.total_runs}</strong> 场测试
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-paper-3">
            {passWidthPct > 0 && (
              <div className="h-full bg-ok transition-all" style={{ width: `${passWidthPct}%` }} />
            )}
            {warnWidthPct > 0 && (
              <div
                className="h-full bg-warn transition-all"
                style={{ width: `${warnWidthPct}%` }}
              />
            )}
            {failWidthPct > 0 && (
              <div className="h-full bg-bad transition-all" style={{ width: `${failWidthPct}%` }} />
            )}
          </div>

          <div className="measured flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-ok" />
              通过 <strong className="text-ink">{kpis.pass_runs}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-warn" />
              预警 <strong className="text-ink">{kpis.warn_runs}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-bad" />
              阻断 <strong className="text-ink">{kpis.fail_runs}</strong>
            </span>
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-3.5">
        <div className="flex items-center gap-2 text-xs">
          <RedlineIcon
            aria-hidden="true"
            className={`size-4 ${
              kpis.latest_redline_status === "PASS"
                ? "text-ok"
                : kpis.latest_redline_status === "FAIL"
                  ? "text-bad"
                  : "text-ink-muted"
            }`}
          />
          <span className="text-ink-2">安全合规红线</span>
          <Badge variant={REDLINE_BADGE_VARIANT[kpis.latest_redline_status]}>
            {redlineDisplayText(kpis.latest_redline_status)}
          </Badge>
        </div>

        {hasRealRuns && (
          <Button type="button" variant="ghost" size="xs" onClick={onOpenReports}>
            测试报告中心
            <ArrowRight aria-hidden="true" className="size-3" />
          </Button>
        )}
      </div>
    </div>
  );
}

function computeLatencyTrendPill(series: readonly DashboardLatencyPoint[]): {
  label: string;
  variant: "ok" | "warn";
} | null {
  if (series.length < 2) {
    return null;
  }
  const prev = series.at(-2)?.p95_latency_ms ?? 0;
  const curr = series.at(-1)?.p95_latency_ms ?? 0;
  if (prev <= 0 || curr === prev) {
    return null;
  }
  const deltaPct = Math.round(((curr - prev) / prev) * 100);
  if (deltaPct === 0) {
    return null;
  }
  return deltaPct < 0
    ? { label: `↓ ${Math.abs(deltaPct)}%`, variant: "ok" }
    : { label: `↑ ${deltaPct}%`, variant: "warn" };
}

function DashboardSignalGrid({
  hasRealRuns,
  kpis,
  latencyTrendSeries,
}: {
  hasRealRuns: boolean;
  kpis: DashboardKpis;
  latencyTrendSeries: readonly DashboardLatencyPoint[];
}) {
  const rate = kpis.usd_to_cny_rate > 0 ? kpis.usd_to_cny_rate : 7.2;
  const latencySig = resolveLatencySignal(hasRealRuns, kpis.latest_p95_latency_ms);
  const latencyDeltaPill = hasRealRuns ? computeLatencyTrendPill(latencyTrendSeries) : null;
  const grossCostCny = kpis.cumulative_net_cost_cny + kpis.cumulative_saved_cost_cny;
  const savingsRatioPct =
    grossCostCny > 0 ? (kpis.cumulative_saved_cost_cny / grossCostCny) * 100 : 0;
  const hitRatePct = hasRealRuns ? Math.min(100, Math.max(0, kpis.avg_cache_hit_rate_pct)) : 0;

  return (
    <div className="grid gap-3.5 sm:grid-cols-2 lg:col-span-7">
      <div className="apple-card-surface flex flex-col justify-between p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2">
            <Gauge aria-hidden="true" className="size-3.5 text-signal" />
            最新 P95 响应延迟
          </span>
          <div className="flex items-center gap-1.5">
            {latencyDeltaPill && (
              <Badge variant={latencyDeltaPill.variant} className="measured">
                {latencyDeltaPill.label}
              </Badge>
            )}
            <Badge variant={latencySig.badgeVariant}>{latencySig.badgeLabel}</Badge>
          </div>
        </div>

        <div className="measured mt-2 text-3xl font-semibold tracking-tight text-ink">
          {hasRealRuns ? `${Math.round(kpis.latest_p95_latency_ms)} ms` : "未测"}
        </div>

        <div className="mt-3 space-y-1.5">
          <div className="relative h-2 w-full overflow-hidden rounded-full bg-paper-3">
            <div
              className={`h-full rounded-full transition-all ${latencySig.barFillClass}`}
              style={{ width: `${latencySig.fillPct}%` }}
            />
            <span
              className="absolute inset-y-0 w-0.5 bg-ok/80"
              style={{ left: "16.7%" }}
              title="300 ms 热缓存线"
            />
            <span
              className="absolute inset-y-0 w-0.5 bg-warn/80"
              style={{ left: "83.3%" }}
              title="1500 ms 冷启动线"
            />
          </div>
          <div className="measured text-[11px] text-ink-muted">{latencySig.caption}</div>
        </div>
      </div>

      <div className="apple-card-surface flex flex-col justify-between p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2">
            <Database aria-hidden="true" className="size-3.5 text-ok" />
            公开共享缓存命中率
          </span>
          <span className="measured text-[11px] text-ink-muted">
            {kpis.public_cache_entries} 条音频
          </span>
        </div>

        <div className="measured mt-2 text-3xl font-semibold tracking-tight text-ink">
          {hasRealRuns ? `${kpis.avg_cache_hit_rate_pct.toFixed(1)}%` : "0.0%"}
        </div>

        <div className="mt-3 space-y-1.5">
          <div className="h-2 w-full overflow-hidden rounded-full bg-paper-3">
            <div
              className="h-full rounded-full bg-ok transition-all"
              style={{ width: `${hitRatePct}%` }}
            />
          </div>
          <div className="measured flex items-center justify-between text-[11px] text-ink-muted">
            <span>缓存体积 {formatBytes(kpis.public_cache_bytes)}</span>
            <span className="text-ok">已复用降本</span>
          </div>
        </div>
      </div>

      <div className="apple-card-surface flex flex-col justify-between p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2">
            <TrendingDown aria-hidden="true" className="size-3.5 text-ok" />
            累计净支出与缓存节省
          </span>
          {savingsRatioPct > 0 && (
            <Badge variant="ok" className="measured">
              降本 {savingsRatioPct.toFixed(0)}%
            </Badge>
          )}
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-3 border-t border-rule pt-2.5">
          <div>
            <div className="text-[11px] text-ink-muted">累计实际支出</div>
            <div className="measured mt-0.5 text-sm font-semibold text-ink">
              {formatDualCurrencyFromCny(kpis.cumulative_net_cost_cny, rate)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-ink-muted">缓存累计节省</div>
            <div className="measured mt-0.5 text-sm font-semibold text-ok">
              {formatDualCurrencyFromCny(kpis.cumulative_saved_cost_cny, rate)}
            </div>
          </div>
        </div>
      </div>

      <div className="apple-card-surface flex flex-col justify-between bg-paper-2/50 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2">
            <Users aria-hidden="true" className="size-3.5 text-ink-muted" />
            测试资源规模
          </span>
          <span className="text-[11px] text-ink-muted">当前环境</span>
        </div>

        <div className="mt-2.5 grid grid-cols-2 gap-3 border-t border-rule pt-2.5">
          <div>
            <div className="text-[11px] text-ink-muted">已注册测试账号</div>
            <div className="measured mt-0.5 text-xl font-semibold text-ink">
              {kpis.registered_users_count} <span className="text-xs font-normal">个</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-ink-muted">共享缓存音频</div>
            <div className="measured mt-0.5 text-xl font-semibold text-ink">
              {kpis.public_cache_entries} <span className="text-xs font-normal">条</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function DashboardKpiOverview({
  hasRealRuns,
  kpis,
  latencyTrendSeries,
  onOpenReports,
}: {
  hasRealRuns: boolean;
  kpis: DashboardKpis;
  latencyTrendSeries: readonly DashboardLatencyPoint[];
  onOpenReports: () => void;
}) {
  return (
    <section aria-label="核心验收与性能指标" className="grid gap-4 lg:grid-cols-12">
      <VerdictHeroCard hasRealRuns={hasRealRuns} kpis={kpis} onOpenReports={onOpenReports} />
      <DashboardSignalGrid
        hasRealRuns={hasRealRuns}
        kpis={kpis}
        latencyTrendSeries={latencyTrendSeries}
      />
    </section>
  );
}

function DashboardHonestEmptyState({
  busyAction,
  onRunBaseline,
  onRunRedlines,
}: {
  busyAction: "baseline" | "redlines" | "refresh" | null;
  onRunBaseline: () => void;
  onRunRedlines: () => void;
}) {
  return (
    <section className="apple-card-surface px-6 py-10 md:px-10">
      <div className="max-w-2xl space-y-4">
        <Badge variant="secondary">暂无历史报告</Badge>
        <h3 className="text-lg font-semibold tracking-tight text-ink">尚未生成测试验收报告</h3>
        <p className="text-xs leading-relaxed text-ink-2">
          当前暂无测试运行记录，图表不展示虚拟占位数据。点击下方按钮运行全栈基线回归套件，自动完成首次语音合成、公开共享缓存复用、并发重复请求合并、安全红线检查与路由成本测算。
        </p>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <Button type="button" disabled={busyAction !== null} onClick={onRunBaseline}>
            <Play aria-hidden="true" className="size-3.5" />
            {busyAction === "baseline" ? "正在执行全栈基线回归套件…" : "立即运行全栈基线回归套件"}
          </Button>

          <Button
            type="button"
            variant="outline"
            disabled={busyAction !== null}
            onClick={onRunRedlines}
          >
            <ShieldCheck aria-hidden="true" className="size-3.5" />
            {busyAction === "redlines" ? "正在检查安全红线…" : "仅执行安全红线套件"}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function DashboardView() {
  const { activeAccount, openReportCenter, refreshUsers } = useWorkbench();
  const [analytics, setAnalytics] = useState<DashboardAnalyticsResponse>(EMPTY_ANALYTICS);
  const [initialLoading, setInitialLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<"baseline" | "redlines" | "refresh" | null>(null);
  const [banner, setBanner] = useState<{
    kind: "ok" | "err";
    text: string;
    runId?: string;
  } | null>(null);

  const loadAnalytics = useCallback(async (showSpinner = false) => {
    if (showSpinner) {
      setBusyAction("refresh");
    }
    try {
      const res = await apiFetchDashboardAnalytics();
      setAnalytics(res);
    } catch (err) {
      if (showSpinner) {
        setBanner({ kind: "err", text: formatClientError(err, "拉取总览统计失败") });
      }
    } finally {
      setInitialLoading(false);
      if (showSpinner) {
        setBusyAction(null);
      }
    }
  }, []);

  useEffect(() => {
    void loadAnalytics(false);
  }, [loadAnalytics]);

  const handleRunBaseline = async () => {
    setBusyAction("baseline");
    setBanner(null);
    try {
      const res = await apiRunBaselineSuite({ actorAccountId: activeAccount.accountId });
      await Promise.allSettled([loadAnalytics(false), refreshUsers()]);
      setBanner({
        kind: "ok",
        text: `全栈基线回归套件已完成，共生成 ${res.suite_runs.length} 份报告，主报告结果：${VERDICT_LABELS[res.primary_run.gate_status]}，P95 延迟 ${res.primary_run.metrics.p95_latency_ms} ms。`,
        runId: res.primary_run.run_id,
      });
    } catch (err) {
      setBanner({ kind: "err", text: formatClientError(err, "全栈基线回归套件执行失败") });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunRedlines = async () => {
    setBusyAction("redlines");
    setBanner(null);
    try {
      const run = await apiRunSecurityRedlinesSuite({ actorAccountId: activeAccount.accountId });
      await Promise.allSettled([loadAnalytics(false), refreshUsers()]);
      setBanner({
        kind: run.gate_status === "FAIL" ? "err" : "ok",
        text: `安全红线套件已完成，验收结果：${VERDICT_LABELS[run.gate_status]}，共完成 ${run.gate_checks.length} 项安全与合规检查。`,
        runId: run.run_id,
      });
    } catch (err) {
      setBanner({ kind: "err", text: formatClientError(err, "安全红线套件执行失败") });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-ink">运行总览</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            聚焦验收放行结论、P95 响应延迟达标状态、缓存降本效率与供应商性能对比
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => {
              void handleRunBaseline();
            }}
          >
            <Play aria-hidden="true" className="size-3.5" />
            {busyAction === "baseline" ? "正在执行基线套件…" : "运行全栈基线回归套件"}
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => {
              void handleRunRedlines();
            }}
          >
            <ShieldCheck aria-hidden="true" className="size-3.5" />
            {busyAction === "redlines" ? "红线核验中…" : "执行安全红线套件"}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => {
              void loadAnalytics(true);
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={`size-3.5 ${busyAction === "refresh" ? "motion-safe:animate-spin" : ""}`}
            />
            刷新统计
          </Button>
        </div>
      </div>

      {banner && (
        <Alert variant={banner.kind === "err" ? "destructive" : "default"}>
          <AlertTitle>{banner.kind === "err" ? "执行提示或门禁阻断" : "套件执行回执"}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{banner.text}</span>
            {banner.runId && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => openReportCenter(banner.runId)}
              >
                查看测试报告详情
                <ArrowRight aria-hidden="true" className="size-3" />
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {initialLoading ? (
        <DashboardOverviewSkeleton />
      ) : (
        <>
          <DashboardKpiOverview
            hasRealRuns={analytics.has_real_runs}
            kpis={analytics.kpis}
            latencyTrendSeries={analytics.latency_trend_series}
            onOpenReports={() => openReportCenter()}
          />

          {!analytics.has_real_runs ? (
            <DashboardHonestEmptyState
              busyAction={busyAction}
              onRunBaseline={() => {
                void handleRunBaseline();
              }}
              onRunRedlines={() => {
                void handleRunRedlines();
              }}
            />
          ) : (
            <div className="space-y-6">
              <LatencyPercentileTrendChart series={analytics.latency_trend_series} />

              <div className="grid gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
                <CostVsSavingsBarChart series={analytics.cost_breakdown_series} />
                <DimensionGateHealthChart series={analytics.dimension_health_series} />
              </div>

              <VendorPerformanceComparisonTable
                rows={analytics.vendor_comparison_rows}
                usdToCnyRate={analytics.kpis.usd_to_cny_rate}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
