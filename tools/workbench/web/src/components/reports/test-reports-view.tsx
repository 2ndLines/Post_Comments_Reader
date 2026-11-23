import { FinopsBudgetPanel } from "@/components/reports/finops-budget-panel";
import { ReportDiffPanel } from "@/components/reports/report-diff-panel";
import { AppleSegmented } from "@/components/shared/apple-segmented";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { SidebarListSkeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useWorkbench } from "@/context/workbench-context";
import {
  apiClearReportRuns,
  apiDeleteReportRun,
  apiListReportRuns,
  apiRunBaselineSuite,
} from "@/lib/api-client";
import { formatClientError, formatDualCurrencyFromCny } from "@/lib/formatters";
import { DIMENSION_LABELS, RUN_KIND_LABELS, VERDICT_LABELS } from "@/lib/report-recorder";
import {
  REGION_LABELS,
  TIER_LABELS,
  formatActorHumanName,
  formatCheckHumanLabel,
  formatPostHumanTitle,
  formatVendorHumanName,
} from "@/lib/ui-labels";
import { readOptionalUrlParam, useUrlQueryParam, writeUrlQueryParam } from "@/lib/url-state";
import type {
  GateVerdict,
  TestRunKind,
  TestRunRecord,
  WorkbenchUserAccount,
} from "@/types/workbench";
import {
  CheckCircle2,
  Code2,
  Database,
  Download,
  FileJson,
  Gauge,
  Play,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type FilterKind = "ALL" | TestRunKind;
type InspectorTab = "rd" | "finops" | "diff";

const FILTER_OPTIONS: ReadonlyArray<{ key: FilterKind; label: string }> = [
  { key: "ALL", label: "全部" },
  { key: "BASELINE_SUITE", label: "基线套件" },
  { key: "QUALITY_PIPELINE", label: "播客质量" },
  { key: "CONCURRENCY_LOAD", label: "并发压测" },
  { key: "SECURITY_REDLINES", label: "安全红线" },
  { key: "COST_SIMULATION", label: "成本仿真" },
];

const INSPECTOR_TABS: ReadonlyArray<{ value: InspectorTab; label: string }> = [
  { value: "rd", label: "研发验收报告" },
  { value: "finops", label: "经营预算报告" },
  { value: "diff", label: "跨次对比" },
];

const VERDICT_BADGE_VARIANT: Readonly<Record<GateVerdict, "ok" | "warn" | "destructive">> = {
  PASS: "ok",
  WARN: "warn",
  FAIL: "destructive",
};

const VERDICT_ACCENT_CLASS: Readonly<Record<GateVerdict, string>> = {
  PASS: "bg-ok",
  WARN: "bg-warn",
  FAIL: "bg-bad",
};

const VERDICT_SORT_WEIGHT: Readonly<Record<GateVerdict, number>> = {
  FAIL: 0,
  WARN: 1,
  PASS: 2,
};

function formatTimestampMs(tsMs: number): string {
  return new Date(tsMs).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function triggerTextBlobDownload(filename: string, mimeType: string, content: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}

function buildMarkdownReport(run: TestRunRecord, users: readonly WorkbenchUserAccount[]): string {
  const m = run.metrics;
  const actorLabel = formatActorHumanName(run.actor_account_id, users);
  const postTitle = formatPostHumanTitle(run.post_id);
  const llmName = formatVendorHumanName(run.vendor_summary.llm_vendor_id);
  const ttsName = formatVendorHumanName(run.vendor_summary.tts_vendor_id);
  const checkLines = run.gate_checks.map(
    (c) =>
      `| ${DIMENSION_LABELS[c.dimension]} | ${formatCheckHumanLabel(c.check_id, c.label)} | \`${c.observed}\` | \`${c.threshold}\` | ${VERDICT_LABELS[c.status]} |`,
  );

  return [
    `# Post&Comments Reader 测试报告 · ${run.title}`,
    "",
    `- 生成时间: ${new Date(run.created_at_ms).toISOString()}`,
    `- 测试类型: ${RUN_KIND_LABELS[run.run_kind]}`,
    `- 执行账号: ${actorLabel}（${REGION_LABELS[run.region_code]} · ${TIER_LABELS[run.subscription_tier]}）`,
    `- 测试样本: ${postTitle}`,
    `- 使用服务: 大模型 ${llmName}，语音合成 ${ttsName}`,
    `- 验收结论: ${VERDICT_LABELS[run.gate_status]}`,
    `- 执行摘要: ${run.summary_note}`,
    "",
    "## 核心指标",
    "",
    `- 请求数与成功率: ${m.total_requests} 次, ${m.success_rate_pct.toFixed(1)}%`,
    `- 延迟分位: P50=${m.p50_latency_ms} ms, P95=${m.p95_latency_ms} ms, P99=${m.p99_latency_ms} ms, 每秒请求 ${m.rps} 次/秒`,
    `- 缓存与合并: 命中率 ${m.cache_hit_rate_pct.toFixed(1)}%, 并发合并省流 ${m.singleflight_saved_requests} 次`,
    `- 编导与声学分: 编导 ${m.quality_score.toFixed(2)}/5, 声学 ${m.acoustic_score.toFixed(2)}/5, 内容合规率 ${m.sanity_pass_rate_pct.toFixed(1)}%`,
    `- 成本统计: 大模型 ¥${m.llm_cost_cny.toFixed(4)}, 语音合成 ¥${m.tts_cost_cny.toFixed(4)}, 净成本 ¥${m.total_net_cost_cny.toFixed(4)}, 缓存节省 ¥${m.cache_saved_cost_cny.toFixed(4)}, 单帖预估 ¥${m.estimated_single_post_cost_cny.toFixed(4)}`,
    "",
    "## 验收检查明细",
    "",
    "| 测试维度 | 检查项 | 实测结果 | 通过标准 | 裁决 |",
    "| :--- | :--- | :--- | :--- | :---: |",
    ...checkLines,
    "",
  ].join("\n");
}

function resolveLatencyBadge(p95Ms: number): {
  label: string;
  variant: "ok" | "secondary" | "destructive";
  valueClass: string;
} {
  if (p95Ms <= 300) {
    return { label: "热缓存达标", variant: "ok", valueClass: "text-ok" };
  }
  if (p95Ms <= 1500) {
    return { label: "冷启动达标", variant: "secondary", valueClass: "text-ink" };
  }
  return { label: "超出达标线", variant: "destructive", valueClass: "text-bad" };
}

function RdAcceptanceInspector({
  run,
  users,
}: {
  run: TestRunRecord;
  users: readonly WorkbenchUserAccount[];
}) {
  const m = run.metrics;
  const rate = m.usd_to_cny_rate > 0 ? m.usd_to_cny_rate : 7.2;
  const latencyMeta = resolveLatencyBadge(m.p95_latency_ms);
  const sortedChecks = [...run.gate_checks].sort(
    (a, b) => VERDICT_SORT_WEIGHT[a.status] - VERDICT_SORT_WEIGHT[b.status],
  );
  const passChecks = run.gate_checks.filter((c) => c.status === "PASS").length;
  const failChecks = run.gate_checks.filter((c) => c.status === "FAIL").length;
  const warnChecks = run.gate_checks.filter((c) => c.status === "WARN").length;

  return (
    <div className="min-w-0 space-y-5">
      <div className="relative overflow-hidden rounded-[12px] border border-rule bg-paper-2/60 p-4">
        <div
          className={`absolute inset-x-0 top-0 h-1 ${VERDICT_ACCENT_CLASS[run.gate_status]}`}
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-2 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={VERDICT_BADGE_VARIANT[run.gate_status]}>
                {VERDICT_LABELS[run.gate_status]}
              </Badge>
              <Badge variant="outline">{RUN_KIND_LABELS[run.run_kind]}</Badge>
            </div>
            <span className="measured text-[11px] text-ink-muted">
              {formatTimestampMs(run.created_at_ms)}
            </span>
          </div>

          <h3 className="text-base font-semibold tracking-tight text-ink break-words">
            {run.title}
          </h3>
          <p className="text-xs leading-relaxed text-ink-2 break-words">
            {run.summary_note || "已完成测试指标记录与验收检查"}
          </p>

          <div className="grid gap-x-4 gap-y-1 border-t border-rule pt-2.5 text-[11px] text-ink-muted sm:grid-cols-3">
            <div className="truncate">
              账号：
              <span className="text-ink-2">
                {formatActorHumanName(run.actor_account_id, users)}
              </span>
              （{REGION_LABELS[run.region_code]} · {TIER_LABELS[run.subscription_tier]}）
            </div>
            <div className="truncate">
              贴文：<span className="text-ink-2">{formatPostHumanTitle(run.post_id)}</span>
            </div>
            <div className="truncate">
              服务：
              <span className="text-ink-2">
                {formatVendorHumanName(run.vendor_summary.llm_vendor_id)} /{" "}
                {formatVendorHumanName(run.vendor_summary.tts_vendor_id)}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-[10px] border border-rule bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2">
              <Gauge aria-hidden="true" className="size-3.5 text-signal" />
              P95 响应延迟
            </span>
            <Badge variant={latencyMeta.variant}>{latencyMeta.label}</Badge>
          </div>
          <div
            className={`measured mt-2 text-2xl font-semibold tracking-tight ${latencyMeta.valueClass}`}
          >
            {m.p95_latency_ms} ms
          </div>
          <div className="measured mt-1.5 text-[11px] text-ink-muted">
            P50 {m.p50_latency_ms} ms · P99 {m.p99_latency_ms} ms
          </div>
        </div>

        <div className="rounded-[10px] border border-rule bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2">
              <CheckCircle2 aria-hidden="true" className="size-3.5 text-ok" />
              请求成功率
            </span>
            <span className="measured text-[11px] text-ink-muted">{m.rps.toFixed(1)} 次/秒</span>
          </div>
          <div className="measured mt-2 text-2xl font-semibold tracking-tight text-ink">
            {m.success_rate_pct.toFixed(1)}%
          </div>
          <div className="measured mt-1.5 text-[11px] text-ink-muted">
            总请求 {m.total_requests} 次 · 合规率 {m.sanity_pass_rate_pct.toFixed(0)}%
          </div>
        </div>

        <div className="rounded-[10px] border border-rule bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2">
              <Database aria-hidden="true" className="size-3.5 text-ok" />
              缓存命中与单帖净成本
            </span>
            <span className="measured text-[11px] font-medium text-ok">
              省 ¥{m.cache_saved_cost_cny.toFixed(4)}
            </span>
          </div>
          <div className="measured mt-2 text-2xl font-semibold tracking-tight text-cool">
            {m.cache_hit_rate_pct.toFixed(1)}%
          </div>
          <div className="measured mt-1.5 text-[11px] text-ink-muted">
            单帖 {formatDualCurrencyFromCny(m.estimated_single_post_cost_cny, rate)}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] bg-paper-2/60 px-3.5 py-2 text-xs text-ink-2">
        <span className="measured">
          并发合并省流 <strong className="text-ink">{m.singleflight_saved_requests}</strong> 次
        </span>
        <span className="measured">
          编导 / 声学评分：
          <strong className="text-ink">
            {m.quality_score > 0
              ? `${m.quality_score.toFixed(1)} / ${m.acoustic_score.toFixed(1)}`
              : "未评分"}
          </strong>
        </span>
        <span className="measured">
          本轮净支出 <strong className="text-ink">¥{m.total_net_cost_cny.toFixed(4)}</strong>
        </span>
      </div>

      <div className="min-w-0 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-ink">
            验收检查明细（共 {run.gate_checks.length} 项，异常项优先置顶）
          </div>
          {run.gate_checks.length > 0 && (
            <div className="measured flex items-center gap-2 text-[11px] text-ink-muted">
              <span className="text-ok">通过 {passChecks}</span>
              {warnChecks > 0 && <span className="text-warn">预警 {warnChecks}</span>}
              {failChecks > 0 && <span className="font-semibold text-bad">阻断 {failChecks}</span>}
            </div>
          )}
        </div>
        {sortedChecks.length === 0 ? (
          <div className="rounded-[8px] bg-paper-2 py-6 text-center text-xs text-ink-muted">
            本条记录未附带分项检查条目
          </div>
        ) : (
          <Table className="w-full text-xs">
            <TableHeader>
              <TableRow>
                <TableHead className="px-2">测试维度</TableHead>
                <TableHead className="px-2">检查项</TableHead>
                <TableHead className="px-2">实测结果</TableHead>
                <TableHead className="px-2">通过标准</TableHead>
                <TableHead className="px-2 text-right">裁决</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedChecks.map((chk) => (
                <TableRow
                  key={`${chk.dimension}-${chk.check_id}`}
                  className={
                    chk.status === "FAIL"
                      ? "bg-bad-soft/45"
                      : chk.status === "WARN"
                        ? "bg-warn-soft/35"
                        : undefined
                  }
                >
                  <TableCell className="px-2 py-2 align-top">
                    <Badge variant="outline">{DIMENSION_LABELS[chk.dimension]}</Badge>
                  </TableCell>
                  <TableCell className="max-w-[230px] px-2 py-2 align-top whitespace-normal break-words">
                    <div className="font-medium text-ink">
                      {formatCheckHumanLabel(chk.check_id, chk.label)}
                    </div>
                  </TableCell>
                  <TableCell className="measured max-w-[200px] px-2 py-2 align-top whitespace-normal break-words text-ink">
                    {chk.observed}
                  </TableCell>
                  <TableCell className="measured max-w-[130px] px-2 py-2 align-top whitespace-normal break-words text-ink-muted">
                    {chk.threshold}
                  </TableCell>
                  <TableCell className="px-2 py-2 align-top text-right">
                    <Badge variant={VERDICT_BADGE_VARIANT[chk.status]}>
                      {VERDICT_LABELS[chk.status]}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}

function RunListSidebarItem({
  item,
  selected,
  onSelect,
  onDelete,
}: {
  item: TestRunRecord;
  selected: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={`group relative flex items-start justify-between gap-2 overflow-hidden rounded-[9px] border py-2.5 pr-2 pl-3.5 transition-colors ${
        selected
          ? "border-signal/40 bg-signal-soft/75"
          : "border-rule bg-surface hover:bg-paper-2/70"
      }`}
    >
      <span
        aria-hidden="true"
        className={`absolute inset-y-0 left-0 w-1 ${VERDICT_ACCENT_CLASS[item.gate_status]}`}
      />
      <button type="button" onClick={onSelect} className="min-w-0 flex-1 text-left">
        <div className="flex items-center gap-1.5">
          <Badge variant={VERDICT_BADGE_VARIANT[item.gate_status]}>
            {VERDICT_LABELS[item.gate_status]}
          </Badge>
          <span className="truncate text-[11px] text-ink-muted">
            {RUN_KIND_LABELS[item.run_kind]}
          </span>
        </div>
        <div className="mt-1 truncate text-xs font-medium text-ink">{item.title}</div>
        <div className="measured mt-1 flex flex-wrap gap-x-2.5 text-[11px] text-ink-muted">
          <span>{formatTimestampMs(item.created_at_ms)}</span>
          <span className={item.metrics.p95_latency_ms <= 300 ? "text-ok" : undefined}>
            P95 {item.metrics.p95_latency_ms} ms
          </span>
          <span>¥{item.metrics.estimated_single_post_cost_cny.toFixed(4)}</span>
        </div>
      </button>

      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={`删除报告 ${item.title}`}
        onClick={onDelete}
      >
        <Trash2 className="size-3 text-ink-muted hover:text-bad" />
      </Button>
    </div>
  );
}

const VALID_FILTER_KINDS: readonly FilterKind[] = [
  "ALL",
  "BASELINE_SUITE",
  "QUALITY_PIPELINE",
  "CONCURRENCY_LOAD",
  "SECURITY_REDLINES",
  "COST_SIMULATION",
];

const VALID_INSPECTOR_TABS: readonly InspectorTab[] = ["rd", "finops", "diff"];

function filterReportRuns(
  runs: readonly TestRunRecord[],
  filterKind: FilterKind,
  searchText: string,
): TestRunRecord[] {
  const byKind = filterKind === "ALL" ? runs : runs.filter((r) => r.run_kind === filterKind);
  const needle = searchText.trim().toLowerCase();
  if (!needle) {
    return [...byKind];
  }
  return byKind.filter(
    (r) =>
      r.title.toLowerCase().includes(needle) ||
      r.summary_note.toLowerCase().includes(needle) ||
      r.run_id.toLowerCase().includes(needle) ||
      r.post_id.toLowerCase().includes(needle),
  );
}

function RunPayloadInspectorSheet({ run }: { run: TestRunRecord }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Code2 aria-hidden="true" className="size-3.5" />
          检查明细 JSON
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>测试运行原始明细</SheetTitle>
          <SheetDescription>
            {run.title} · {formatTimestampMs(run.created_at_ms)}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto p-4">
          <pre className="measured overflow-x-auto rounded-lg border border-rule bg-paper-2/70 p-3 text-[11px] leading-relaxed text-ink">
            {JSON.stringify(run, null, 2)}
          </pre>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function TestReportsView() {
  const { activeAccount, focusedReportRunId, users } = useWorkbench();
  const activeAccountId = activeAccount.accountId;
  const activeAccountLabel = formatActorHumanName(activeAccountId, users);
  const [runs, setRuns] = useState<TestRunRecord[]>([]);
  const [filterKind, setFilterKind] = useUrlQueryParam("report_kind", VALID_FILTER_KINDS, "ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedRunId, setSelectedRunId] = useState<string>(
    () => readOptionalUrlParam("run") ?? "",
  );
  const [inspectorTab, setInspectorTab] = useUrlQueryParam(
    "report_tab",
    VALID_INSPECTOR_TABS,
    "rd",
  );
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectRun = useCallback((runId: string) => {
    setSelectedRunId(runId);
    writeUrlQueryParam("run", runId || null);
  }, []);

  const loadRuns = useCallback(async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const list = await apiListReportRuns({ actorAccountId: activeAccountId, limit: 200 });
      setRuns(list);
      setSelectedRunId((prev) => {
        if (focusedReportRunId && list.some((r) => r.run_id === focusedReportRunId)) {
          return focusedReportRunId;
        }
        if (prev && list.some((r) => r.run_id === prev)) {
          return prev;
        }
        return list[0]?.run_id ?? "";
      });
    } catch (err) {
      setErrorMsg(formatClientError(err, "加载测试报告列表失败"));
    } finally {
      setBusy(false);
    }
  }, [activeAccountId, focusedReportRunId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    if (focusedReportRunId && runs.some((r) => r.run_id === focusedReportRunId)) {
      setSelectedRunId(focusedReportRunId);
    }
  }, [focusedReportRunId, runs]);

  const filteredRuns = filterReportRuns(runs, filterKind, searchQuery);
  const activeRun = filteredRuns.find((r) => r.run_id === selectedRunId) ?? filteredRuns[0] ?? null;
  const passCount = runs.filter((r) => r.gate_status === "PASS").length;
  const warnCount = runs.filter((r) => r.gate_status === "WARN").length;
  const failCount = runs.filter((r) => r.gate_status === "FAIL").length;

  const handleDeleteOne = async (runId: string) => {
    try {
      await apiDeleteReportRun(runId);
      await loadRuns();
    } catch (err) {
      setErrorMsg(formatClientError(err, "删除报告记录失败"));
    }
  };

  const handleConfirmClearAll = async () => {
    setBusy(true);
    try {
      await apiClearReportRuns({ actorAccountId: activeAccountId });
      setClearDialogOpen(false);
      setRuns([]);
      selectRun("");
    } catch (err) {
      setErrorMsg(formatClientError(err, "清空测试报告失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleRunBaselineQuick = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiRunBaselineSuite({ actorAccountId: activeAccountId });
      await loadRuns();
      selectRun(res.primary_run.run_id);
    } catch (err) {
      setErrorMsg(formatClientError(err, "执行基线套件失败"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-ink">测试报告中心</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            按账号审阅技术验收明细、25% 毛利经营测算与跨批次指标变化，支持一键导出报告
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void loadRuns();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={`size-3.5 ${busy ? "motion-safe:animate-spin" : ""}`}
            />
            刷新列表
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || runs.length === 0}
            onClick={() => setClearDialogOpen(true)}
          >
            <Trash2 aria-hidden="true" className="size-3.5 text-bad" />
            清空记录
          </Button>
        </div>
      </div>

      {errorMsg && (
        <Alert variant="destructive">
          <AlertTitle>报告中心操作提示</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
        <aside className="apple-card-surface min-w-0 space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="text-xs font-semibold text-ink">历史运行记录</span>
              <span className="ml-2 truncate text-[11px] text-ink-muted">{activeAccountLabel}</span>
            </div>
            <span className="measured shrink-0 text-[11px] text-ink-muted">
              {filteredRuns.length}/{runs.length}
            </span>
          </div>

          {runs.length > 0 && (
            <div className="measured flex items-center justify-between rounded-[8px] bg-paper-2/70 px-2.5 py-1.5 text-[11px]">
              <span className="text-ok">通过 {passCount}</span>
              <span className={warnCount > 0 ? "text-warn" : "text-ink-muted"}>
                预警 {warnCount}
              </span>
              <span className={failCount > 0 ? "font-semibold text-bad" : "text-ink-muted"}>
                阻断 {failCount}
              </span>
            </div>
          )}

          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted"
            />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选标题、摘要或贴文 ID…"
              aria-label="筛选测试运行记录"
              className="h-8 pl-8 text-xs"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {FILTER_OPTIONS.map((opt) => {
              const active = filterKind === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setFilterKind(opt.key)}
                  className={`rounded-[6px] px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-paper-2 text-ink-2 hover:bg-paper-3"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {busy && runs.length === 0 ? (
            <SidebarListSkeleton rows={5} />
          ) : filteredRuns.length === 0 ? (
            <div className="space-y-3 rounded-[8px] bg-paper-2 px-3 py-8 text-center text-xs text-ink-muted">
              <p>当前筛选条件下暂无测试运行记录</p>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => {
                  void handleRunBaselineQuick();
                }}
              >
                <Play aria-hidden="true" className="size-3.5" />
                运行基线回归套件
              </Button>
            </div>
          ) : (
            <div className="max-h-[620px] space-y-1.5 overflow-y-auto pr-0.5">
              {filteredRuns.map((item) => (
                <RunListSidebarItem
                  key={item.run_id}
                  item={item}
                  selected={activeRun?.run_id === item.run_id}
                  onSelect={() => selectRun(item.run_id)}
                  onDelete={() => {
                    void handleDeleteOne(item.run_id);
                  }}
                />
              ))}
            </div>
          )}
        </aside>

        <section className="apple-card-surface min-w-0 space-y-5 p-5">
          {!activeRun ? (
            <div className="py-16 text-center text-xs text-ink-muted">
              从左侧选择一条运行记录，或运行全栈基线套件后在此审阅研发验收与经营预算报告。
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-4">
                <AppleSegmented
                  layoutId="reports-inspector-tab"
                  ariaLabel="报告详情视角切换"
                  value={inspectorTab}
                  options={INSPECTOR_TABS}
                  onValueChange={setInspectorTab}
                />

                <div className="flex flex-wrap items-center gap-2">
                  <RunPayloadInspectorSheet run={activeRun} />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      triggerTextBlobDownload(
                        `pcr-report-${activeRun.run_id}.md`,
                        "text/markdown;charset=utf-8",
                        buildMarkdownReport(activeRun, users),
                      );
                    }}
                  >
                    <Download aria-hidden="true" className="size-3.5" />
                    导出 Markdown
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      triggerTextBlobDownload(
                        `pcr-report-${activeRun.run_id}.json`,
                        "application/json;charset=utf-8",
                        JSON.stringify(activeRun, null, 2),
                      );
                    }}
                  >
                    <FileJson aria-hidden="true" className="size-3.5" />
                    导出 JSON
                  </Button>
                </div>
              </div>

              {inspectorTab === "rd" && <RdAcceptanceInspector run={activeRun} users={users} />}
              {inspectorTab === "finops" && (
                <FinopsBudgetPanel key={activeRun.run_id} run={activeRun} />
              )}
              {inspectorTab === "diff" && <ReportDiffPanel runs={runs} primaryRun={activeRun} />}
            </>
          )}
        </section>
      </div>

      <Dialog open={clearDialogOpen} onOpenChange={setClearDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认清空当前账号的测试报告记录</DialogTitle>
            <DialogDescription>
              将清空「{activeAccountLabel}
              」名下的全部历史测试报告记录，其他账号的记录不受影响。此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setClearDialogOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => {
                void handleConfirmClearAll();
              }}
            >
              确认清空
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
