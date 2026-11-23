import {
  CostVsSavingsBarChart,
  DimensionGateHealthChart,
  LatencyPercentileTrendChart,
  VendorPerformanceComparisonTable,
} from "@/components/dashboard/dashboard-charts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useWorkbench } from "@/context/workbench-context";
import {
  apiFetchDashboardAnalytics,
  apiRunBaselineSuite,
  apiRunSecurityRedlinesSuite,
} from "@/lib/api-client";
import { formatBytes, formatClientError, formatDualCurrencyFromCny } from "@/lib/formatters";
import { VERDICT_LABELS } from "@/lib/report-recorder";
import type { DashboardAnalyticsResponse, DashboardKpis, GateVerdict } from "@/types/workbench";
import { ArrowRight, Play, RefreshCw, ShieldCheck } from "lucide-react";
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

function p95SloCaption(hasRuns: boolean, latencyMs: number): string {
  if (!hasRuns) {
    return "达标线：热缓存 300 ms 内，冷启动 1500 ms 内";
  }
  if (latencyMs <= 300) {
    return "优于 300 ms 热缓存达标线";
  }
  if (latencyMs <= 1500) {
    return "满足 1500 ms 冷启动达标线";
  }
  return "超出 1500 ms 冷启动达标线";
}

function DashboardKpiGrid({
  hasRealRuns,
  kpis,
}: {
  hasRealRuns: boolean;
  kpis: DashboardKpis;
}) {
  const rate = kpis.usd_to_cny_rate > 0 ? kpis.usd_to_cny_rate : 7.2;

  return (
    <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-5">
      <div className="apple-card-surface flex flex-col justify-between p-4">
        <div className="text-xs text-ink-muted">累计测试场次与通过率</div>
        <div className="measured mt-2 text-2xl font-semibold tracking-tight text-ink">
          {hasRealRuns ? `${kpis.gate_pass_rate_pct.toFixed(1)}%` : "未测"}
        </div>
        <div className="measured mt-2 text-[11px] text-ink-muted">
          共 {kpis.total_runs} 场 · 通过 {kpis.pass_runs} / 预警 {kpis.warn_runs} / 阻断{" "}
          {kpis.fail_runs}
        </div>
      </div>

      <div className="apple-card-surface flex flex-col justify-between p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-muted">安全与合规红线状态</span>
          <Badge variant={REDLINE_BADGE_VARIANT[kpis.latest_redline_status]}>
            {kpis.latest_redline_status === "UNVERIFIED"
              ? "待核验"
              : VERDICT_LABELS[kpis.latest_redline_status]}
          </Badge>
        </div>
        <div className="mt-2 text-xl font-semibold tracking-tight text-ink">
          {redlineDisplayText(kpis.latest_redline_status)}
        </div>
        <div className="mt-2 text-[11px] text-ink-muted">
          核验跨账号隔离、跨区凭证、原文保护与注销清理
        </div>
      </div>

      <div className="apple-card-surface flex flex-col justify-between p-4">
        <div className="text-xs text-ink-muted">最新 P95 响应延迟</div>
        <div className="measured mt-2 text-2xl font-semibold tracking-tight text-ink">
          {hasRealRuns ? `${Math.round(kpis.latest_p95_latency_ms)} ms` : "未测"}
        </div>
        <div className="measured mt-2 text-[11px] text-ink-muted">
          {p95SloCaption(hasRealRuns, kpis.latest_p95_latency_ms)}
        </div>
      </div>

      <div className="apple-card-surface flex flex-col justify-between p-4">
        <div className="text-xs text-ink-muted">公开共享缓存命中率与体积</div>
        <div className="measured mt-2 text-2xl font-semibold tracking-tight text-ink">
          {hasRealRuns ? `${kpis.avg_cache_hit_rate_pct.toFixed(1)}%` : "0.0%"}
        </div>
        <div className="measured mt-2 text-[11px] text-ink-muted">
          {kpis.public_cache_entries} 条音频（{formatBytes(kpis.public_cache_bytes)}） · 账号{" "}
          {kpis.registered_users_count} 个
        </div>
      </div>

      <div className="apple-card-surface flex flex-col justify-between p-4">
        <div className="text-xs text-ink-muted">累计净成本与缓存节省</div>
        <div className="measured mt-2 text-lg font-semibold tracking-tight text-ink">
          {formatDualCurrencyFromCny(kpis.cumulative_net_cost_cny, rate)}
        </div>
        <div className="measured mt-2 text-[11px] text-ok">
          缓存节省 {formatDualCurrencyFromCny(kpis.cumulative_saved_cost_cny, rate)}
        </div>
      </div>
    </div>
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
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium tracking-tight text-ink">运行总览</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            查看历次测试的验收通过率、安全红线结果、响应延迟趋势与公开共享缓存节省金额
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
            variant="outline"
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

      <DashboardKpiGrid hasRealRuns={analytics.has_real_runs} kpis={analytics.kpis} />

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
        <div className="space-y-5">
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
    </div>
  );
}
