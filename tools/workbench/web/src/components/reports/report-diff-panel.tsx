import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { RUN_KIND_LABELS, VERDICT_LABELS } from "@/lib/report-recorder";
import type { TestRunRecord } from "@/types/workbench";
import { useEffect, useState } from "react";

function formatSignedDelta(delta: number, digits: number, suffix = ""): string {
  const prefix = delta > 0 ? "+" : "";
  return `${prefix}${delta.toFixed(digits)}${suffix}`;
}

function deltaToneClass(delta: number, lowerIsBetter: boolean): string {
  if (Math.abs(delta) < 1e-6) {
    return "text-ink-muted";
  }
  const improved = lowerIsBetter ? delta < 0 : delta > 0;
  return improved ? "text-ok" : "text-warn";
}

function formatRunSelectOption(run: TestRunRecord): string {
  const timeText = new Date(run.created_at_ms).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return `${RUN_KIND_LABELS[run.run_kind]} · ${run.title}（${timeText}）`;
}

function buildDiffMetricRows(baseRun: TestRunRecord, compareRun: TestRunRecord) {
  const deltaP95Ms = compareRun.metrics.p95_latency_ms - baseRun.metrics.p95_latency_ms;
  const deltaCachePct = compareRun.metrics.cache_hit_rate_pct - baseRun.metrics.cache_hit_rate_pct;
  const deltaQuality = compareRun.metrics.quality_score - baseRun.metrics.quality_score;
  const deltaPostCostCny =
    compareRun.metrics.estimated_single_post_cost_cny -
    baseRun.metrics.estimated_single_post_cost_cny;

  return [
    {
      label: "验收结论",
      valA: VERDICT_LABELS[baseRun.gate_status],
      valB: VERDICT_LABELS[compareRun.gate_status],
      deltaText:
        baseRun.gate_status === compareRun.gate_status
          ? "一致"
          : `${VERDICT_LABELS[baseRun.gate_status]} 变为 ${VERDICT_LABELS[compareRun.gate_status]}`,
      toneClass: compareRun.gate_status === "PASS" ? "text-ok" : "text-warn",
    },
    {
      label: "请求成功率",
      valA: `${baseRun.metrics.success_rate_pct.toFixed(1)}%`,
      valB: `${compareRun.metrics.success_rate_pct.toFixed(1)}%`,
      deltaText: formatSignedDelta(
        compareRun.metrics.success_rate_pct - baseRun.metrics.success_rate_pct,
        1,
        "%",
      ),
      toneClass: deltaToneClass(
        compareRun.metrics.success_rate_pct - baseRun.metrics.success_rate_pct,
        false,
      ),
    },
    {
      label: "P50 响应延迟",
      valA: `${baseRun.metrics.p50_latency_ms} ms`,
      valB: `${compareRun.metrics.p50_latency_ms} ms`,
      deltaText: formatSignedDelta(
        compareRun.metrics.p50_latency_ms - baseRun.metrics.p50_latency_ms,
        0,
        " ms",
      ),
      toneClass: deltaToneClass(
        compareRun.metrics.p50_latency_ms - baseRun.metrics.p50_latency_ms,
        true,
      ),
    },
    {
      label: "P95 响应延迟",
      valA: `${baseRun.metrics.p95_latency_ms} ms`,
      valB: `${compareRun.metrics.p95_latency_ms} ms`,
      deltaText: formatSignedDelta(deltaP95Ms, 0, " ms"),
      toneClass: deltaToneClass(deltaP95Ms, true),
    },
    {
      label: "P99 响应延迟",
      valA: `${baseRun.metrics.p99_latency_ms} ms`,
      valB: `${compareRun.metrics.p99_latency_ms} ms`,
      deltaText: formatSignedDelta(
        compareRun.metrics.p99_latency_ms - baseRun.metrics.p99_latency_ms,
        0,
        " ms",
      ),
      toneClass: deltaToneClass(
        compareRun.metrics.p99_latency_ms - baseRun.metrics.p99_latency_ms,
        true,
      ),
    },
    {
      label: "公开共享缓存命中率",
      valA: `${baseRun.metrics.cache_hit_rate_pct.toFixed(1)}%`,
      valB: `${compareRun.metrics.cache_hit_rate_pct.toFixed(1)}%`,
      deltaText: formatSignedDelta(deltaCachePct, 1, "%"),
      toneClass: deltaToneClass(deltaCachePct, false),
    },
    {
      label: "并发合并省流次数",
      valA: `${baseRun.metrics.singleflight_saved_requests}`,
      valB: `${compareRun.metrics.singleflight_saved_requests}`,
      deltaText: formatSignedDelta(
        compareRun.metrics.singleflight_saved_requests -
          baseRun.metrics.singleflight_saved_requests,
        0,
      ),
      toneClass: deltaToneClass(
        compareRun.metrics.singleflight_saved_requests -
          baseRun.metrics.singleflight_saved_requests,
        false,
      ),
    },
    {
      label: "编导质量评分（满分 5 分）",
      valA: baseRun.metrics.quality_score.toFixed(2),
      valB: compareRun.metrics.quality_score.toFixed(2),
      deltaText: formatSignedDelta(deltaQuality, 2),
      toneClass: deltaToneClass(deltaQuality, false),
    },
    {
      label: "声学听感评分（满分 5 分）",
      valA: baseRun.metrics.acoustic_score.toFixed(2),
      valB: compareRun.metrics.acoustic_score.toFixed(2),
      deltaText: formatSignedDelta(
        compareRun.metrics.acoustic_score - baseRun.metrics.acoustic_score,
        2,
      ),
      toneClass: deltaToneClass(
        compareRun.metrics.acoustic_score - baseRun.metrics.acoustic_score,
        false,
      ),
    },
    {
      label: "单帖净成本（元）",
      valA: `¥${baseRun.metrics.estimated_single_post_cost_cny.toFixed(4)}`,
      valB: `¥${compareRun.metrics.estimated_single_post_cost_cny.toFixed(4)}`,
      deltaText: formatSignedDelta(deltaPostCostCny, 4, " 元"),
      toneClass: deltaToneClass(deltaPostCostCny, true),
    },
  ];
}

export function ReportDiffPanel({
  runs,
  primaryRun,
}: {
  runs: readonly TestRunRecord[];
  primaryRun: TestRunRecord;
}) {
  const defaultBaseId =
    runs.find((r) => r.run_id !== primaryRun.run_id)?.run_id ?? primaryRun.run_id;
  const [baseRunId, setBaseRunId] = useState<string>(defaultBaseId);
  const [compareRunId, setCompareRunId] = useState<string>(primaryRun.run_id);

  useEffect(() => {
    setCompareRunId(primaryRun.run_id);
    const alt = runs.find((r) => r.run_id !== primaryRun.run_id);
    if (alt) {
      setBaseRunId(alt.run_id);
    }
  }, [primaryRun.run_id, runs]);

  const baseRun = runs.find((r) => r.run_id === baseRunId) ?? primaryRun;
  const compareRun = runs.find((r) => r.run_id === compareRunId) ?? primaryRun;

  const deltaP95Ms = compareRun.metrics.p95_latency_ms - baseRun.metrics.p95_latency_ms;
  const deltaCachePct = compareRun.metrics.cache_hit_rate_pct - baseRun.metrics.cache_hit_rate_pct;
  const deltaQuality = compareRun.metrics.quality_score - baseRun.metrics.quality_score;
  const deltaPostCostCny =
    compareRun.metrics.estimated_single_post_cost_cny -
    baseRun.metrics.estimated_single_post_cost_cny;
  const metricRows = buildDiffMetricRows(baseRun, compareRun);

  return (
    <div className="min-w-0 space-y-5">
      {runs.length < 2 && (
        <div className="rounded-[8px] bg-paper-2 px-4 py-3 text-xs text-ink-2">
          当前历史记录仅 1 条，再次运行测试后即可选择不同批次进行指标对比。
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="text-xs">基准批次</Label>
          <Select value={baseRun.run_id} onValueChange={setBaseRunId}>
            <SelectTrigger className="w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {runs.map((r) => (
                <SelectItem key={r.run_id} value={r.run_id}>
                  {formatRunSelectOption(r)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs">对比批次</Label>
          <Select value={compareRun.run_id} onValueChange={setCompareRunId}>
            <SelectTrigger className="w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {runs.map((r) => (
                <SelectItem key={r.run_id} value={r.run_id}>
                  {formatRunSelectOption(r)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="console-seams grid-cols-2 sm:grid-cols-4">
        <div className="p-3.5">
          <div className="text-[11px] text-ink-muted">Δ P95 延迟</div>
          <div
            className={`measured mt-1 text-base font-semibold ${deltaToneClass(deltaP95Ms, true)}`}
          >
            {formatSignedDelta(deltaP95Ms, 0, " ms")}
          </div>
          <div className="measured mt-0.5 text-[11px] text-ink-muted">
            {baseRun.metrics.p95_latency_ms} 至 {compareRun.metrics.p95_latency_ms} ms
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-ink-muted">Δ 缓存命中率</div>
          <div
            className={`measured mt-1 text-base font-semibold ${deltaToneClass(deltaCachePct, false)}`}
          >
            {formatSignedDelta(deltaCachePct, 1, "%")}
          </div>
          <div className="measured mt-0.5 text-[11px] text-ink-muted">
            {baseRun.metrics.cache_hit_rate_pct.toFixed(1)}% 至{" "}
            {compareRun.metrics.cache_hit_rate_pct.toFixed(1)}%
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-ink-muted">Δ 质量分</div>
          <div
            className={`measured mt-1 text-base font-semibold ${deltaToneClass(deltaQuality, false)}`}
          >
            {formatSignedDelta(deltaQuality, 2)}
          </div>
          <div className="measured mt-0.5 text-[11px] text-ink-muted">
            {baseRun.metrics.quality_score.toFixed(2)} 至{" "}
            {compareRun.metrics.quality_score.toFixed(2)}
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] text-ink-muted">Δ 单帖净成本</div>
          <div
            className={`measured mt-1 text-base font-semibold ${deltaToneClass(deltaPostCostCny, true)}`}
          >
            {formatSignedDelta(deltaPostCostCny, 4, " 元")}
          </div>
          <div className="measured mt-0.5 text-[11px] text-ink-muted">
            ¥{baseRun.metrics.estimated_single_post_cost_cny.toFixed(4)} 至 ¥
            {compareRun.metrics.estimated_single_post_cost_cny.toFixed(4)}
          </div>
        </div>
      </div>

      <Table className="w-full text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className="px-2">对比指标</TableHead>
            <TableHead className="px-2 text-right">基准批次</TableHead>
            <TableHead className="px-2 text-right">对比批次</TableHead>
            <TableHead className="px-2 text-right">对比变化</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {metricRows.map((row) => (
            <TableRow key={row.label}>
              <TableCell className="px-2 py-2 font-medium whitespace-normal text-ink">
                {row.label}
              </TableCell>
              <TableCell className="measured px-2 py-2 text-right whitespace-normal text-ink-2">
                {row.valA}
              </TableCell>
              <TableCell className="measured px-2 py-2 text-right whitespace-normal text-ink">
                {row.valB}
              </TableCell>
              <TableCell
                className={`measured px-2 py-2 text-right font-semibold whitespace-normal ${row.toneClass}`}
              >
                {row.deltaText}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
