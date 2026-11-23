import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDualCurrencyFromCny } from "@/lib/formatters";
import { DIMENSION_LABELS, RUN_KIND_LABELS } from "@/lib/report-recorder";
import { formatVendorHumanName } from "@/lib/ui-labels";
import type {
  DashboardCostPoint,
  DashboardDimensionHealth,
  DashboardLatencyPoint,
  DashboardVendorRow,
} from "@/types/workbench";
import { useState } from "react";

const CHART_WIDTH = 720;
const CHART_HEIGHT = 240;
const PAD_LEFT = 56;
const PAD_RIGHT = 20;
const PAD_TOP = 18;
const PAD_BOTTOM = 34;

function mapIndexToX(idx: number, total: number, plotWidth: number): number {
  if (total <= 1) {
    return PAD_LEFT + plotWidth / 2;
  }
  return PAD_LEFT + (idx / (total - 1)) * plotWidth;
}

function mapValueToY(val: number, maxVal: number, plotHeight: number): number {
  const safeMax = maxVal > 0 ? maxVal : 1;
  const ratio = Math.min(1, Math.max(0, val / safeMax));
  return PAD_TOP + plotHeight - ratio * plotHeight;
}

function buildPolylinePoints(
  values: readonly number[],
  maxVal: number,
  plotWidth: number,
  plotHeight: number,
): string {
  return values
    .map((v, i) => {
      const x = mapIndexToX(i, values.length, plotWidth).toFixed(1);
      const y = mapValueToY(v, maxVal, plotHeight).toFixed(1);
      return `${x},${y}`;
    })
    .join(" ");
}

function buildAreaPolygonPoints(
  values: readonly number[],
  maxVal: number,
  plotWidth: number,
  plotHeight: number,
): string {
  if (values.length === 0) {
    return "";
  }
  const baseLineY = (PAD_TOP + plotHeight).toFixed(1);
  if (values.length === 1) {
    const cx = mapIndexToX(0, 1, plotWidth);
    const cy = mapValueToY(values[0] ?? 0, maxVal, plotHeight).toFixed(1);
    return `${(cx - 24).toFixed(1)},${baseLineY} ${(cx - 24).toFixed(1)},${cy} ${(cx + 24).toFixed(1)},${cy} ${(cx + 24).toFixed(1)},${baseLineY}`;
  }
  const firstX = mapIndexToX(0, values.length, plotWidth).toFixed(1);
  const lastX = mapIndexToX(values.length - 1, values.length, plotWidth).toFixed(1);
  const topLine = buildPolylinePoints(values, maxVal, plotWidth, plotHeight);
  return `${firstX},${baseLineY} ${topLine} ${lastX},${baseLineY}`;
}

function shortAxisLabel(label: string, idx: number): string {
  const clean = label.trim();
  if (!clean) {
    return `#${idx + 1}`;
  }
  return clean.length > 10 ? `${clean.slice(0, 9)}…` : clean;
}

function resolveLineXLabelAnchor(idx: number, total: number): "start" | "middle" | "end" {
  if (total > 1 && idx === 0) {
    return "start";
  }
  if (total > 1 && idx === total - 1) {
    return "end";
  }
  return "middle";
}

function resolveBarXLabelPos(
  idx: number,
  total: number,
  centerX: number,
  rightEdgeX: number,
): { x: number; anchor: "middle" | "end" } {
  if (total > 5 && idx === total - 1) {
    return { x: rightEdgeX, anchor: "end" };
  }
  return { x: centerX, anchor: "middle" };
}

export function LatencyPercentileTrendChart({
  series,
}: {
  series: readonly DashboardLatencyPoint[];
}) {
  const visible = series.slice(-14);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const plotWidth = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

  const observedPeakMs = visible.reduce(
    (acc, pt) => Math.max(acc, pt.p99_latency_ms, pt.p95_latency_ms, pt.p50_latency_ms),
    0,
  );
  const maxAxisMs = Math.ceil(Math.max(1650, observedPeakMs * 1.15) / 300) * 300;
  const yTicksMs = [0, Math.round(maxAxisMs * 0.33), Math.round(maxAxisMs * 0.66), maxAxisMs];

  const p50ValuesMs = visible.map((d) => d.p50_latency_ms);
  const p95ValuesMs = visible.map((d) => d.p95_latency_ms);
  const p99ValuesMs = visible.map((d) => d.p99_latency_ms);

  const warmSloY = mapValueToY(300, maxAxisMs, plotHeight);
  const coldSloY = mapValueToY(1500, maxAxisMs, plotHeight);
  const resolvedIdx =
    activeIndex !== null && visible[activeIndex] ? activeIndex : visible.length - 1;
  const focusedPoint = visible[resolvedIdx];

  return (
    <section className="apple-card-surface min-w-0 space-y-3 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">响应延迟分位趋势（P50 / P95 / P99）</h3>
          <p className="mt-0.5 text-xs text-ink-muted">
            对比历次测试响应耗时与热缓存 300 ms、冷启动首句 1500 ms 达标线
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 bg-signal" />
            P95 关键线
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 bg-ink-2" />
            P50 中位线
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 border-t border-dashed border-ink-muted" />
            P99 峰值线
          </span>
        </div>
      </div>

      {focusedPoint && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-paper-2 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{focusedPoint.label}</span>
            <Badge variant="secondary">{RUN_KIND_LABELS[focusedPoint.run_kind]}</Badge>
          </div>
          <div className="measured flex flex-wrap items-center gap-4 text-ink-2">
            <span>
              P50 <strong className="text-ink">{focusedPoint.p50_latency_ms} ms</strong>
            </span>
            <span>
              P95 <strong className="text-signal">{focusedPoint.p95_latency_ms} ms</strong>
            </span>
            <span>
              P99 <strong className="text-ink">{focusedPoint.p99_latency_ms} ms</strong>
            </span>
          </div>
        </div>
      )}

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          className="h-auto min-w-[540px] w-full select-none"
          role="img"
          aria-label="P50、P95、P99 响应延迟趋势与 300 ms、1500 ms 达标参考线折线图"
        >
          {yTicksMs.map((tickMs) => {
            const y = mapValueToY(tickMs, maxAxisMs, plotHeight);
            return (
              <g key={tickMs}>
                <line
                  x1={PAD_LEFT}
                  y1={y}
                  x2={CHART_WIDTH - PAD_RIGHT}
                  y2={y}
                  stroke="var(--color-rule)"
                  strokeWidth="1"
                />
                <text
                  x={PAD_LEFT - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="var(--color-muted)"
                  fontSize="10"
                  fontFamily="var(--font-outlier)"
                >
                  {tickMs} ms
                </text>
              </g>
            );
          })}

          <line
            x1={PAD_LEFT}
            y1={warmSloY}
            x2={CHART_WIDTH - PAD_RIGHT}
            y2={warmSloY}
            stroke="var(--color-ok)"
            strokeWidth="1.15"
            strokeDasharray="4 4"
          />
          <text
            x={PAD_LEFT + 6}
            y={warmSloY - 4}
            textAnchor="start"
            fill="var(--color-ok)"
            stroke="var(--color-surface-elevated)"
            strokeWidth="3.5"
            strokeLinejoin="round"
            paintOrder="stroke"
            fontSize="10"
            fontFamily="var(--font-outlier)"
          >
            300 ms 热缓存达标线
          </text>

          <line
            x1={PAD_LEFT}
            y1={coldSloY}
            x2={CHART_WIDTH - PAD_RIGHT}
            y2={coldSloY}
            stroke="var(--color-warn)"
            strokeWidth="1.15"
            strokeDasharray="5 4"
          />
          <text
            x={CHART_WIDTH - PAD_RIGHT - 4}
            y={coldSloY - 4}
            textAnchor="end"
            fill="var(--color-warn)"
            stroke="var(--color-surface-elevated)"
            strokeWidth="3.5"
            strokeLinejoin="round"
            paintOrder="stroke"
            fontSize="10"
            fontFamily="var(--font-outlier)"
          >
            1500 ms 冷启动达标线
          </text>

          <polygon
            points={buildAreaPolygonPoints(p95ValuesMs, maxAxisMs, plotWidth, plotHeight)}
            fill="var(--color-signal)"
            fillOpacity="0.08"
          />

          {visible.length > 1 && (
            <>
              <polyline
                fill="none"
                stroke="var(--color-muted)"
                strokeWidth="1.25"
                strokeDasharray="3 3"
                points={buildPolylinePoints(p99ValuesMs, maxAxisMs, plotWidth, plotHeight)}
              />
              <polyline
                fill="none"
                stroke="var(--color-ink-2)"
                strokeWidth="1.5"
                points={buildPolylinePoints(p50ValuesMs, maxAxisMs, plotWidth, plotHeight)}
              />
              <polyline
                fill="none"
                stroke="var(--color-signal)"
                strokeWidth="2.25"
                points={buildPolylinePoints(p95ValuesMs, maxAxisMs, plotWidth, plotHeight)}
              />
            </>
          )}

          {visible.map((pt, idx) => {
            const x = mapIndexToX(idx, visible.length, plotWidth);
            const yP95 = mapValueToY(pt.p95_latency_ms, maxAxisMs, plotHeight);
            const yP50 = mapValueToY(pt.p50_latency_ms, maxAxisMs, plotHeight);
            const isSelected = idx === resolvedIdx;
            const showXLabel =
              visible.length <= 7 || idx === 0 || idx === visible.length - 1 || idx % 2 === 0;
            return (
              <g
                key={`${pt.run_id}-${idx}`}
                onMouseEnter={() => setActiveIndex(idx)}
                className="cursor-pointer"
              >
                {isSelected && (
                  <line
                    x1={x}
                    y1={PAD_TOP}
                    x2={x}
                    y2={PAD_TOP + plotHeight}
                    stroke="var(--color-rule-2)"
                    strokeWidth="1"
                  />
                )}
                <circle cx={x} cy={yP50} r={2.5} fill="var(--color-ink-2)" />
                <circle
                  cx={x}
                  cy={yP95}
                  r={isSelected ? 4.5 : 3.2}
                  fill="var(--color-signal)"
                  stroke="var(--color-surface-elevated)"
                  strokeWidth="1.5"
                />
                <rect x={x - 16} y={PAD_TOP} width={32} height={plotHeight} fill="transparent" />
                {showXLabel && (
                  <text
                    x={x}
                    y={CHART_HEIGHT - 10}
                    textAnchor={resolveLineXLabelAnchor(idx, visible.length)}
                    fill={isSelected ? "var(--color-ink)" : "var(--color-muted)"}
                    fontSize="10"
                    fontFamily="var(--font-outlier)"
                  >
                    {shortAxisLabel(pt.label, idx)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}

const COST_SVG_WIDTH = 560;
const COST_SVG_HEIGHT = 230;

export function CostVsSavingsBarChart({
  series,
}: {
  series: readonly DashboardCostPoint[];
}) {
  const visible = series.slice(-10);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const plotLeft = 58;
  const plotRight = 16;
  const plotTop = 16;
  const plotBottom = 34;
  const plotWidth = COST_SVG_WIDTH - plotLeft - plotRight;
  const plotHeight = COST_SVG_HEIGHT - plotTop - plotBottom;

  const peakCostCny = visible.reduce((acc, pt) => {
    const netSum = pt.llm_cost_cny + pt.tts_cost_cny;
    return Math.max(acc, netSum, pt.cache_saved_cost_cny);
  }, 0);
  const maxCostCny = peakCostCny > 0 ? peakCostCny * 1.2 : 0.05;
  const yTicksCny = [0, maxCostCny * 0.5, maxCostCny];

  const resolvedIdx = hoveredIdx !== null && visible[hoveredIdx] ? hoveredIdx : visible.length - 1;
  const focused = visible[resolvedIdx];
  const slotWidth = visible.length > 0 ? plotWidth / visible.length : plotWidth;
  const barWidth = Math.min(18, Math.max(8, slotWidth * 0.28));

  return (
    <section className="apple-card-surface min-w-0 space-y-3 p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink">单轮净支出与公开共享缓存节省对比（元）</h3>
          <p className="mt-0.5 text-xs text-ink-muted">
            左柱为大模型与语音合成实际支出，右柱为公开共享缓存节省金额
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[2px] bg-ink-2" />
            大模型
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[2px] bg-signal" />
            语音合成
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[2px] bg-ok" />
            缓存节省
          </span>
        </div>
      </div>

      {focused && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-paper-2 px-3 py-2 text-xs">
          <span className="font-medium text-ink">{focused.label}</span>
          <div className="measured flex flex-wrap items-center gap-3 text-ink-2">
            <span>大模型 ¥{focused.llm_cost_cny.toFixed(4)}</span>
            <span>语音合成 ¥{focused.tts_cost_cny.toFixed(4)}</span>
            <span className="text-ok">节省 ¥{focused.cache_saved_cost_cny.toFixed(4)}</span>
          </div>
        </div>
      )}

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${COST_SVG_WIDTH} ${COST_SVG_HEIGHT}`}
          className="h-auto min-w-[420px] w-full select-none"
          role="img"
          aria-label="大模型与语音合成净支出对比公开共享缓存节省金额分组柱状图"
        >
          {yTicksCny.map((tickVal) => {
            const ratio = Math.min(1, tickVal / maxCostCny);
            const y = plotTop + plotHeight - ratio * plotHeight;
            return (
              <g key={tickVal.toFixed(6)}>
                <line
                  x1={plotLeft}
                  y1={y}
                  x2={COST_SVG_WIDTH - plotRight}
                  y2={y}
                  stroke="var(--color-rule)"
                  strokeWidth="1"
                />
                <text
                  x={plotLeft - 6}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="var(--color-muted)"
                  fontSize="10"
                  fontFamily="var(--font-outlier)"
                >
                  ¥{tickVal.toFixed(3)}
                </text>
              </g>
            );
          })}

          {visible.map((pt, idx) => {
            const centerX = plotLeft + slotWidth * idx + slotWidth / 2;
            const labelLayout = resolveBarXLabelPos(
              idx,
              visible.length,
              centerX,
              COST_SVG_WIDTH - plotRight,
            );
            const baseY = plotTop + plotHeight;
            const llmHeight = Math.max(0, (pt.llm_cost_cny / maxCostCny) * plotHeight);
            const ttsHeight = Math.max(0, (pt.tts_cost_cny / maxCostCny) * plotHeight);
            const savedHeight = Math.max(0, (pt.cache_saved_cost_cny / maxCostCny) * plotHeight);
            const netTotalHeight = Math.max(
              pt.llm_cost_cny + pt.tts_cost_cny > 0 ? 2 : 0,
              llmHeight + ttsHeight,
            );
            const adjSavedHeight = pt.cache_saved_cost_cny > 0 ? Math.max(2, savedHeight) : 0;

            return (
              <g
                key={`${pt.run_id}-${idx}`}
                onMouseEnter={() => setHoveredIdx(idx)}
                className="cursor-pointer"
              >
                <rect
                  x={centerX - barWidth - 1.5}
                  y={baseY - llmHeight}
                  width={barWidth}
                  height={llmHeight}
                  rx={2}
                  fill="var(--color-ink-2)"
                />
                <rect
                  x={centerX - barWidth - 1.5}
                  y={baseY - netTotalHeight}
                  width={barWidth}
                  height={Math.max(0, netTotalHeight - llmHeight)}
                  rx={2}
                  fill="var(--color-signal)"
                />
                <rect
                  x={centerX + 1.5}
                  y={baseY - adjSavedHeight}
                  width={barWidth}
                  height={adjSavedHeight}
                  rx={2}
                  fill="var(--color-ok)"
                />
                <text
                  x={labelLayout.x}
                  y={COST_SVG_HEIGHT - 10}
                  textAnchor={labelLayout.anchor}
                  fill={idx === resolvedIdx ? "var(--color-ink)" : "var(--color-muted)"}
                  fontSize="10"
                  fontFamily="var(--font-outlier)"
                >
                  {shortAxisLabel(pt.label, idx)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}

export function DimensionGateHealthChart({
  series,
}: {
  series: readonly DashboardDimensionHealth[];
}) {
  return (
    <section className="apple-card-surface space-y-3.5 p-5">
      <div>
        <h3 className="text-sm font-semibold text-ink">各测试维度验收通过率</h3>
        <p className="mt-0.5 text-xs text-ink-muted">
          统计历史测试报告中各维度的通过、预警与阻断次数
        </p>
      </div>

      <div className="space-y-3 pt-1">
        {series.map((dim) => {
          const total = dim.pass_count + dim.warn_count + dim.fail_count;
          const passPct = total > 0 ? (dim.pass_count / total) * 100 : 0;
          const warnPct = total > 0 ? (dim.warn_count / total) * 100 : 0;
          const failPct = total > 0 ? (dim.fail_count / total) * 100 : 0;
          const displayLabel = dim.label || DIMENSION_LABELS[dim.dimension];

          return (
            <div key={dim.dimension} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-ink">{displayLabel}</span>
                <div className="measured flex items-center gap-3 text-[11px] text-ink-muted">
                  <span>
                    通过 {dim.pass_count} / 预警 {dim.warn_count} / 阻断 {dim.fail_count}
                  </span>
                  <span className="w-12 text-right font-semibold text-ink">
                    {total > 0 ? `${dim.pass_rate_pct.toFixed(0)}%` : "未测"}
                  </span>
                </div>
              </div>

              <svg
                viewBox="0 0 400 8"
                preserveAspectRatio="none"
                className="h-2 w-full overflow-hidden rounded-[4px] bg-paper-3"
                role="img"
                aria-label={`${displayLabel} 通过率 ${dim.pass_rate_pct.toFixed(0)}%`}
              >
                {passPct > 0 && (
                  <rect x={0} y={0} width={passPct * 4} height={8} fill="var(--color-ok)" />
                )}
                {warnPct > 0 && (
                  <rect
                    x={passPct * 4}
                    y={0}
                    width={warnPct * 4}
                    height={8}
                    fill="var(--color-warn)"
                  />
                )}
                {failPct > 0 && (
                  <rect
                    x={(passPct + warnPct) * 4}
                    y={0}
                    width={failPct * 4}
                    height={8}
                    fill="var(--color-bad)"
                  />
                )}
              </svg>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function formatVendorTypeLabel(vendorType: string): string {
  if (vendorType === "LLM") {
    return "大模型";
  }
  if (vendorType === "TTS") {
    return "语音合成";
  }
  return vendorType;
}

export function VendorPerformanceComparisonTable({
  rows,
  usdToCnyRate,
}: {
  rows: readonly DashboardVendorRow[];
  usdToCnyRate: number;
}) {
  return (
    <section className="apple-card-surface min-w-0 space-y-3 p-5">
      <div>
        <h3 className="text-sm font-semibold text-ink">各供应商响应速度与单帖成本对比</h3>
        <p className="mt-0.5 text-xs text-ink-muted">
          按参与测试的模型与语音服务汇总平均延迟、成功率与单帖净成本
        </p>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-[8px] bg-paper-2 py-6 text-center text-xs text-ink-muted">
          暂无供应商实测对比数据
        </div>
      ) : (
        <Table className="text-xs">
          <TableHeader>
            <TableRow>
              <TableHead>供应商名称</TableHead>
              <TableHead>服务类型</TableHead>
              <TableHead className="text-right">测试场次</TableHead>
              <TableHead className="text-right">平均 P95 延迟</TableHead>
              <TableHead className="text-right">平均成功率</TableHead>
              <TableHead className="text-right">单帖平均净成本</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={`${row.vendor_type}-${row.vendor_key}`}>
                <TableCell className="font-medium text-ink">
                  {formatVendorHumanName(row.vendor_key)}
                </TableCell>
                <TableCell>
                  <Badge variant="outline">{formatVendorTypeLabel(row.vendor_type)}</Badge>
                </TableCell>
                <TableCell className="measured text-right">{row.sample_runs}</TableCell>
                <TableCell className="measured text-right">
                  <span
                    className={
                      row.avg_p95_latency_ms <= 300
                        ? "text-ok"
                        : row.avg_p95_latency_ms <= 1500
                          ? "text-ink"
                          : "text-warn"
                    }
                  >
                    {Math.round(row.avg_p95_latency_ms)} ms
                  </span>
                </TableCell>
                <TableCell className="measured text-right">
                  {row.avg_success_rate_pct.toFixed(1)}%
                </TableCell>
                <TableCell className="measured text-right">
                  {formatDualCurrencyFromCny(row.avg_single_post_cost_cny, usdToCnyRate)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
