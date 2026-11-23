import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableNumCell,
  TableNumHead,
  TableRow,
} from "@/components/ui/table";
import { computePercentileMs, formatDualCurrencyFromCny } from "@/lib/formatters";
import { REGION_LABELS, TIER_LABELS, WORKFLOW_HUMAN_LABELS } from "@/lib/ui-labels";
import type { ConcurrencyRunUserOutcome } from "@/types/workbench";
import { Layers, Shuffle } from "lucide-react";
import { useState } from "react";

export type LoadPresetKey = "smoke" | "standard" | "sustained";

export function formatReadableDurationMs(quotaMs: number): string {
  if (quotaMs <= 0) {
    return "0 秒（已用完）";
  }
  if (quotaMs >= 3_600_000) {
    return `${(quotaMs / 3_600_000).toFixed(1)} 小时`;
  }
  if (quotaMs >= 60_000) {
    return `${(quotaMs / 60_000).toFixed(1)} 分钟`;
  }
  return `${(quotaMs / 1000).toFixed(1)} 秒`;
}

function resolveLatencySloBadge(p95Ms: number): {
  label: string;
  variant: "ok" | "warn" | "destructive";
} {
  if (p95Ms <= 300) {
    return { label: "热缓存达标 ≤300 ms", variant: "ok" };
  }
  if (p95Ms <= 1500) {
    return { label: "冷启动达标 ≤1500 ms", variant: "ok" };
  }
  return { label: "超出冷启动红线 >1500 ms", variant: "destructive" };
}

interface AggregatedConcurrencyStats {
  total: number;
  okCount: number;
  errCount: number;
  successRatePct: string;
  rps: string;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  totalCacheHits: number;
  totalSlices: number;
  hitRatePct: string;
  totalCostCny: number;
  totalSavedCny: number;
}

function aggregateOutcomes(
  outcomes: readonly ConcurrencyRunUserOutcome[],
  elapsedMs: number,
): AggregatedConcurrencyStats {
  const sortedLatenciesMs = outcomes.map((o) => o.latencyMs).sort((a, b) => a - b);
  let okCount = 0;
  let totalCacheHits = 0;
  let totalSlices = 0;
  let totalCostCny = 0;
  let totalSavedCny = 0;

  for (const o of outcomes) {
    if (o.httpStatus === 200) {
      okCount += 1;
    }
    totalCacheHits += o.cacheHits;
    totalSlices += o.totalSlices;
    totalCostCny += o.costCny;
    totalSavedCny += o.savedCostCny;
  }

  const total = outcomes.length;
  const errCount = total - okCount;
  const successRatePct = total > 0 ? ((okCount / total) * 100).toFixed(1) : "0.0";
  const rps = elapsedMs > 0 ? (total / (elapsedMs / 1000)).toFixed(2) : "0.00";
  const hitRatePct = totalSlices > 0 ? ((totalCacheHits / totalSlices) * 100).toFixed(1) : "0.0";

  return {
    total,
    okCount,
    errCount,
    successRatePct,
    rps,
    p50Ms: computePercentileMs(sortedLatenciesMs, 50),
    p95Ms: computePercentileMs(sortedLatenciesMs, 95),
    p99Ms: computePercentileMs(sortedLatenciesMs, 99),
    totalCacheHits,
    totalSlices,
    hitRatePct,
    totalCostCny,
    totalSavedCny,
  };
}

export function ConcurrencyPresetToolbar(props: {
  running: boolean;
  hasUsers: boolean;
  onApplyPreset: (preset: LoadPresetKey) => void;
  onApplyCoalescing: () => void;
  onRandomAssign: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-rule bg-paper-2/50 px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-ink-muted">强度预设</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={() => props.onApplyPreset("smoke")}
        >
          轻载冒烟（2人×1轮）
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={() => props.onApplyPreset("standard")}
        >
          标准并发（全员×1轮）
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={() => props.onApplyPreset("sustained")}
        >
          持续压测（全员×3轮）
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-ink-muted">场景编排</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={props.onApplyCoalescing}
        >
          <Layers aria-hidden="true" className="mr-1 size-3" />
          同帖公开缓存合流
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={props.onRandomAssign}
        >
          <Shuffle aria-hidden="true" className="mr-1 size-3" />
          随机混合真实场景
        </Button>
      </div>
    </div>
  );
}

export function ConcurrencyProgressBanner(props: {
  completed: number;
  planned: number;
  okCount: number;
  errCount: number;
  elapsedMs: number;
}) {
  const pct =
    props.planned > 0 ? Math.min(100, Math.round((props.completed / props.planned) * 100)) : 0;

  return (
    <div className="space-y-2 rounded-[8px] border border-cool/30 bg-cool-soft/40 px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-ink">
          并发压测进行中：
          <span className="measured">
            {props.completed} / {props.planned}
          </span>{" "}
          个请求（<span className="measured">{pct}%</span>）
        </span>
        <div className="measured flex items-center gap-3 text-[11px] text-ink-2">
          <span className="text-ok">成功 {props.okCount}</span>
          {props.errCount > 0 && <span className="text-bad">异常 {props.errCount}</span>}
          <span>已耗时 {props.elapsedMs} ms</span>
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-3">
        <div
          className="h-full rounded-full bg-cool transition-[width] duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function ConcurrencyKpiSummary(props: {
  stats: AggregatedConcurrencyStats;
  elapsedMs: number;
  circuitTripped: boolean;
}) {
  const { stats, elapsedMs, circuitTripped } = props;
  const sloBadge = resolveLatencySloBadge(stats.p95Ms);
  const allOk = stats.errCount === 0;

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>请求成功率与吞吐</span>
          <Badge variant={allOk ? "ok" : "destructive"} className="text-[10px]">
            {allOk ? "全部通过" : `异常 ${stats.errCount} 次`}
          </Badge>
        </div>
        <div className={`measured mt-1.5 text-lg font-semibold ${allOk ? "text-ok" : "text-bad"}`}>
          {stats.successRatePct}%
        </div>
        <div className="measured mt-0.5 text-[11px] text-ink-muted">
          {stats.okCount}/{stats.total} 成功 · {stats.rps} 次/秒（{elapsedMs} ms）
        </div>
      </div>

      <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>P95 响应延迟</span>
          <Badge variant={sloBadge.variant} className="text-[10px]">
            {sloBadge.label}
          </Badge>
        </div>
        <div className="measured mt-1.5 text-lg font-semibold text-ink">{stats.p95Ms} ms</div>
        <div className="measured mt-0.5 text-[11px] text-ink-muted">
          P50 {stats.p50Ms} ms · P99 {stats.p99Ms} ms
        </div>
      </div>

      <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
        <div className="text-[11px] text-ink-muted">缓存命中与并发省流</div>
        <div className="measured mt-1.5 text-lg font-semibold text-cool">{stats.hitRatePct}%</div>
        <div className="measured mt-0.5 text-[11px] text-ok">
          命中 {stats.totalCacheHits}/{stats.totalSlices} · 省{" "}
          {formatDualCurrencyFromCny(stats.totalSavedCny)}
        </div>
      </div>

      <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>本轮实际计费支出</span>
          {circuitTripped && (
            <Badge variant="destructive" className="text-[10px]">
              触发熔断
            </Badge>
          )}
        </div>
        <div className="measured mt-1.5 text-sm font-semibold text-ink">
          {formatDualCurrencyFromCny(stats.totalCostCny)}
        </div>
        <div className="mt-0.5 text-[11px] text-ink-muted">仅统计实际扣费请求</div>
      </div>
    </div>
  );
}

export function ConcurrencyMetricsAndOutcomes(props: {
  outcomes: readonly ConcurrencyRunUserOutcome[];
  elapsedMs: number;
  circuitTripped: boolean;
}) {
  const { outcomes, elapsedMs, circuitTripped } = props;
  const [onlyErrors, setOnlyErrors] = useState(false);
  const stats = aggregateOutcomes(outcomes, elapsedMs);
  const visibleOutcomes = onlyErrors ? outcomes.filter((o) => o.httpStatus !== 200) : outcomes;

  return (
    <div className="space-y-4 border-t border-rule pt-4">
      <ConcurrencyKpiSummary stats={stats} elapsedMs={elapsedMs} circuitTripped={circuitTripped} />

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-ink">
            单次请求明细（共 <span className="measured">{outcomes.length}</span> 条）
          </span>
          {stats.errCount > 0 && (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant={onlyErrors ? "outline" : "secondary"}
                size="xs"
                onClick={() => setOnlyErrors(false)}
              >
                全部结果（{outcomes.length}）
              </Button>
              <Button
                type="button"
                variant={onlyErrors ? "destructive" : "outline"}
                size="xs"
                onClick={() => setOnlyErrors(true)}
              >
                仅看异常（{stats.errCount}）
              </Button>
            </div>
          )}
        </div>

        <div className="max-h-[360px] overflow-y-auto rounded-[8px] border border-rule">
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableNumHead className="w-12 px-2">序号</TableNumHead>
                <TableHead className="px-1.5">测试账号与区域档位</TableHead>
                <TableHead className="px-1.5">测试场景</TableHead>
                <TableHead className="px-1.5">请求结果与错误码</TableHead>
                <TableNumHead className="px-1.5">耗时</TableNumHead>
                <TableNumHead className="px-1.5">缓存命中</TableNumHead>
                <TableNumHead className="px-1.5">扣减时长与剩余额度</TableNumHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleOutcomes.map((o) => {
                const isFailed = o.httpStatus !== 200;
                return (
                  <TableRow key={o.runSeq} className={isFailed ? "bg-bad-soft/35" : ""}>
                    <TableNumCell className="px-2 py-1.5 text-[11px]">{o.runSeq}</TableNumCell>
                    <TableCell className="max-w-[200px] px-1.5 py-1.5 text-xs whitespace-normal">
                      <div className="font-medium text-ink break-all">{o.email}</div>
                      <div className="text-[11px] text-ink-muted">
                        {REGION_LABELS[o.regionCode]} · {TIER_LABELS[o.subscriptionTier]}
                      </div>
                    </TableCell>
                    <TableCell className="px-1.5 py-1.5 text-xs text-ink">
                      {WORKFLOW_HUMAN_LABELS[o.workflowKind]}
                    </TableCell>
                    <TableCell className="px-1.5 py-1.5 whitespace-normal">
                      <Badge variant={isFailed ? "destructive" : "ok"} className="text-[11px]">
                        <span className="measured">
                          {isFailed ? `异常 ${o.httpStatus}` : "成功"}
                        </span>
                      </Badge>
                      {o.errorCode && (
                        <div className="mt-1 font-mono text-[10px] text-bad break-all">
                          {o.errorCode}
                        </div>
                      )}
                    </TableCell>
                    <TableNumCell className="px-1.5 py-1.5 text-[11px]">
                      {o.latencyMs} ms
                    </TableNumCell>
                    <TableNumCell className="px-1.5 py-1.5 text-[11px]">
                      {o.cacheHits}/{o.totalSlices}
                    </TableNumCell>
                    <TableNumCell className="px-1.5 py-1.5 text-[11px] whitespace-normal">
                      <div>扣减 {(o.billedDurationMs / 1000).toFixed(1)} 秒</div>
                      <div className="text-ink-muted">
                        {o.remainingQuotaMsAfter !== null
                          ? `剩余 ${formatReadableDurationMs(o.remainingQuotaMsAfter)}`
                          : "未扣减"}
                      </div>
                    </TableNumCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
