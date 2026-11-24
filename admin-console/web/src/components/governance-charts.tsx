import { BarChart2, Columns2, Rows3, Table2 } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import type { GenericPayloadDiffItem, ParamFieldDiff } from "../protocols/invariants";
import { ScrollableTableWrap } from "./ui-primitives";

export interface QuantilePoint {
  readonly label: string;
  readonly p50: number;
  readonly p95: number;
  readonly p99?: number;
}

function buildPolylinePoints(
  values: readonly number[],
  maxVal: number,
  width: number,
  height: number,
  padX: number,
  padY: number,
): string {
  const usableW = width - padX * 2;
  const usableH = height - padY * 2;
  const stepX = values.length > 1 ? usableW / (values.length - 1) : 0;
  return values
    .map((val, idx) => {
      const x = padX + idx * stepX;
      const ratio = maxVal > 0 ? Math.min(1, Math.max(0, val / maxVal)) : 0;
      const y = padY + usableH - ratio * usableH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function QuantileScrubberReadout(props: {
  readonly point: QuantilePoint | undefined;
  readonly unit: string;
  readonly thresholdValue: number;
}): ReactNode {
  if (!props.point) return null;
  const headroom = Number((props.thresholdValue - props.point.p95).toFixed(3));
  const headroomColor =
    headroom < props.thresholdValue * 0.15
      ? "var(--status-warning-text)"
      : "var(--status-healthy-text)";
  return (
    <div className="chart-scrubber-readout">
      <span className="mono-code" style={{ color: "var(--text-primary)", fontWeight: 700 }}>
        {props.point.label}
      </span>
      <span className="mono-code">
        P95 <strong>{`${props.point.p95} ${props.unit}`}</strong>
      </span>
      <span className="mono-code">{`P50 ${props.point.p50}`}</span>
      {props.point.p99 !== undefined ? (
        <span className="mono-code">{`P99 ${props.point.p99}`}</span>
      ) : null}
      <span className="mono-code" style={{ color: headroomColor }}>
        {`余量 ${headroom >= 0 ? "+" : ""}${headroom} ${props.unit}`}
      </span>
    </div>
  );
}

function QuantileDataTable(props: {
  readonly points: readonly QuantilePoint[];
  readonly unit: string;
  readonly thresholdValue: number;
  readonly hasP99: boolean;
}): ReactNode {
  return (
    <ScrollableTableWrap>
      <table className="data-table">
        <thead>
          <tr>
            <th>时间切片</th>
            <th className="col-num">P50 ({props.unit})</th>
            <th className="col-num">P95 ({props.unit})</th>
            {props.hasP99 ? <th className="col-num">P99 ({props.unit})</th> : null}
            <th className="col-num">门禁上限 ({props.unit})</th>
          </tr>
        </thead>
        <tbody>
          {props.points.map((pt) => (
            <tr key={pt.label}>
              <td className="mono-code">{pt.label}</td>
              <td className="col-num">{pt.p50}</td>
              <td className="col-num">{pt.p95}</td>
              {props.hasP99 ? <td className="col-num">{pt.p99 ?? 0}</td> : null}
              <td className="col-num">{props.thresholdValue}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollableTableWrap>
  );
}

function QuantileSvgCanvas(props: {
  readonly title: string;
  readonly unit: string;
  readonly thresholdValue: number;
  readonly points: readonly QuantilePoint[];
  readonly hasP99: boolean;
  readonly hoverIndex: number | null;
  readonly onHoverIndexChange: (idx: number | null) => void;
}): ReactNode {
  const gradientId = useId();
  const svgW = 520;
  const svgH = 180;
  const padX = 36;
  const padY = 20;
  const usableW = svgW - padX * 2;
  const usableH = svgH - padY * 2;
  const rawMax = Math.max(
    props.thresholdValue * 1.15,
    ...props.points.map((pt) => Math.max(pt.p50, pt.p95, pt.p99 ?? 0)),
    1,
  );
  const thresholdY = padY + usableH * (1 - Math.min(1, props.thresholdValue / rawMax));
  const p50Points = buildPolylinePoints(
    props.points.map((p) => p.p50),
    rawMax,
    svgW,
    svgH,
    padX,
    padY,
  );
  const p95Points = buildPolylinePoints(
    props.points.map((p) => p.p95),
    rawMax,
    svgW,
    svgH,
    padX,
    padY,
  );
  const p99Points = props.hasP99
    ? buildPolylinePoints(
        props.points.map((p) => p.p99 ?? p.p95),
        rawMax,
        svgW,
        svgH,
        padX,
        padY,
      )
    : "";
  const stepX = props.points.length > 1 ? usableW / (props.points.length - 1) : 0;
  const areaPoints =
    props.points.length > 0
      ? `${padX.toFixed(1)},${(svgH - padY).toFixed(1)} ${p95Points} ${(padX + (props.points.length - 1) * stepX).toFixed(1)},${(svgH - padY).toFixed(1)}`
      : "";
  const hoveredPt = props.hoverIndex !== null ? props.points[props.hoverIndex] : undefined;
  const hoverX = props.hoverIndex !== null ? padX + props.hoverIndex * stepX : 0;
  const hoverY =
    padY + usableH - Math.min(1, Math.max(0, (hoveredPt?.p95 ?? 0) / rawMax)) * usableH;

  return (
    <>
      <svg
        className="chart-svg-interactive"
        viewBox={`0 0 ${svgW} ${svgH}`}
        width="100%"
        height="180"
        role="img"
        aria-label={`${props.title} 线性分位数趋势图`}
        onPointerMove={(ev) => {
          if (props.points.length <= 1) return;
          const rect = ev.currentTarget.getBoundingClientRect();
          const relX = ((ev.clientX - rect.left) / rect.width) * svgW;
          const ratio = Math.min(1, Math.max(0, (relX - padX) / usableW));
          props.onHoverIndexChange(Math.round(ratio * (props.points.length - 1)));
        }}
        onPointerLeave={() => props.onHoverIndexChange(null)}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-primary-border)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--color-primary-border)" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <line
          x1={padX}
          y1={svgH - padY}
          x2={svgW - padX}
          y2={svgH - padY}
          stroke="var(--border-default)"
          strokeWidth="1"
        />
        <line
          x1={padX}
          y1={thresholdY}
          x2={svgW - padX}
          y2={thresholdY}
          stroke="var(--status-p0-critical-border)"
          strokeWidth="1.5"
          strokeDasharray="5 4"
        />
        <text
          x={svgW - padX - 4}
          y={Math.max(12, thresholdY - 5)}
          textAnchor="end"
          fill="var(--status-p0-critical-text)"
          fontSize="11"
          fontFamily="var(--font-mono)"
        >
          {`${props.thresholdValue} ${props.unit}`}
        </text>
        {areaPoints ? <polygon points={areaPoints} fill={`url(#${gradientId})`} /> : null}
        <polyline
          fill="none"
          stroke="var(--text-muted)"
          strokeWidth="1.5"
          strokeDasharray="2 3"
          points={p50Points}
        />
        <polyline
          fill="none"
          stroke="var(--color-primary-border)"
          strokeWidth="2.2"
          points={p95Points}
        />
        {props.hasP99 ? (
          <polyline
            fill="none"
            stroke="var(--status-warning-border)"
            strokeWidth="1.6"
            strokeDasharray="6 4"
            points={p99Points}
          />
        ) : null}
        {hoveredPt ? (
          <>
            <line
              x1={hoverX}
              y1={padY}
              x2={hoverX}
              y2={svgH - padY}
              stroke="var(--color-primary-border)"
              strokeWidth="1"
              strokeDasharray="2 2"
              opacity="0.75"
            />
            <circle
              cx={hoverX}
              cy={hoverY}
              r="4.5"
              fill="var(--color-primary-border)"
              stroke="var(--bg-surface)"
              strokeWidth="2"
            />
          </>
        ) : null}
      </svg>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap",
          fontSize: "12px",
          color: "var(--text-muted)",
        }}
      >
        <span>实线为 P95，虚线为 P99，点线为 P50。移动指针至曲线可查看切片数值。</span>
        <span className="mono-code">
          {`${props.points[0]?.label ?? ""} 至 ${props.points[props.points.length - 1]?.label ?? ""}`}
        </span>
      </div>
    </>
  );
}

export function LinearQuantileChart(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly unit: string;
  readonly thresholdValue: number;
  readonly points: readonly QuantilePoint[];
  readonly highlightWarning?: boolean;
  readonly extraAction?: ReactNode;
}): ReactNode {
  const [tableMode, setTableMode] = useState(false);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const hasP99 = props.points.some((pt) => pt.p99 !== undefined);
  const activeIdx =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < props.points.length
      ? hoverIndex
      : Math.max(0, props.points.length - 1);
  const cardClass = props.highlightWarning ? "surface-card surface-card--warning" : "surface-card";

  return (
    <div className={cardClass}>
      <div className="metric-card-header">
        <div>
          <div className="metric-card-title">{props.title}</div>
          <div className="metric-card-sub">{props.subtitle}</div>
          <QuantileScrubberReadout
            point={props.points[activeIdx]}
            unit={props.unit}
            thresholdValue={props.thresholdValue}
          />
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
          {props.extraAction}
          <button type="button" className="btn" onClick={() => setTableMode((prev) => !prev)}>
            {tableMode ? (
              <>
                <BarChart2 size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>切换折线图视图</span>
              </>
            ) : (
              <>
                <Table2 size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>切换无障碍数据表</span>
              </>
            )}
          </button>
        </div>
      </div>

      {tableMode ? (
        <QuantileDataTable
          points={props.points}
          unit={props.unit}
          thresholdValue={props.thresholdValue}
          hasP99={hasP99}
        />
      ) : (
        <QuantileSvgCanvas
          title={props.title}
          unit={props.unit}
          thresholdValue={props.thresholdValue}
          points={props.points}
          hasP99={hasP99}
          hoverIndex={hoverIndex}
          onHoverIndexChange={setHoverIndex}
        />
      )}
    </div>
  );
}

export interface HedgedBarDatum {
  readonly periodLabel: string;
  readonly adoptedValue: number;
  readonly hedgedRedundantValue: number;
}

function HedgedBarReadout(props: {
  readonly item: HedgedBarDatum | undefined;
  readonly unit: string;
}): ReactNode {
  if (!props.item) return null;
  const total = props.item.adoptedValue + props.item.hedgedRedundantValue;
  const pct = total > 0 ? ((props.item.hedgedRedundantValue / total) * 100).toFixed(1) : "0.0";
  return (
    <div className="chart-scrubber-readout">
      <span className="mono-code" style={{ color: "var(--text-primary)", fontWeight: 700 }}>
        {props.item.periodLabel}
      </span>
      <span className="mono-code">
        实际采纳{" "}
        <strong>{`${props.item.adoptedValue.toLocaleString("en-US")} ${props.unit}`}</strong>
      </span>
      <span className="mono-code" style={{ color: "var(--status-warning-text)" }}>
        对冲冗余{" "}
        {`${props.item.hedgedRedundantValue.toLocaleString("en-US")} ${props.unit} (${pct}%)`}
      </span>
    </div>
  );
}

export function HedgedCostStackedChart(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly unit: string;
  readonly items: readonly HedgedBarDatum[];
}): ReactNode {
  const [showTable, setShowTable] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const patternId = useId();
  const maxSum = Math.max(...props.items.map((d) => d.adoptedValue + d.hedgedRedundantValue), 1);
  const svgW = 540;
  const svgH = 190;
  const padX = 36;
  const padY = 22;
  const chartH = svgH - padY * 2;
  const slotW = (svgW - padX * 2) / Math.max(1, props.items.length);
  const activeItem =
    hoverIdx !== null ? props.items[hoverIdx] : props.items[Math.max(0, props.items.length - 1)];

  return (
    <div className="surface-card">
      <div className="metric-card-header">
        <div>
          <div className="metric-card-title">{props.title}</div>
          <div className="metric-card-sub">{props.subtitle}</div>
          <HedgedBarReadout item={activeItem} unit={props.unit} />
        </div>
        <button type="button" className="btn" onClick={() => setShowTable((v) => !v)}>
          <Table2 size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{showTable ? "返回堆叠柱状图" : "查看分层数值表"}</span>
        </button>
      </div>

      {showTable ? (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>统计维度</th>
                <th className="col-num">实际采纳量 ({props.unit})</th>
                <th className="col-num">并发对冲冗余量 ({props.unit})</th>
                <th className="col-num">冗余占比 (%)</th>
              </tr>
            </thead>
            <tbody>
              {props.items.map((row) => {
                const sum = row.adoptedValue + row.hedgedRedundantValue;
                const pct = sum > 0 ? ((row.hedgedRedundantValue / sum) * 100).toFixed(1) : "0.0";
                return (
                  <tr key={row.periodLabel}>
                    <td className="mono-code">{row.periodLabel}</td>
                    <td className="col-num">{row.adoptedValue.toLocaleString("en-US")}</td>
                    <td className="col-num">{row.hedgedRedundantValue.toLocaleString("en-US")}</td>
                    <td className="col-num">{pct}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTableWrap>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${svgW} ${svgH}`}
            width="100%"
            height="190"
            role="img"
            aria-label={`${props.title} 并发对冲冗余堆叠柱状图`}
            onPointerLeave={() => setHoverIdx(null)}
          >
            <defs>
              <pattern
                id={patternId}
                width="8"
                height="8"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <rect width="8" height="8" fill="var(--status-warning-bg)" />
                <line
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="8"
                  stroke="var(--status-warning-border)"
                  strokeWidth="4"
                />
              </pattern>
            </defs>
            <line
              x1={padX}
              y1={svgH - padY}
              x2={svgW - padX}
              y2={svgH - padY}
              stroke="var(--border-default)"
              strokeWidth="1"
            />
            {props.items.map((item, idx) => {
              const barW = Math.min(44, slotW * 0.56);
              const x = padX + idx * slotW + (slotW - barW) / 2;
              const adoptedH = (item.adoptedValue / maxSum) * chartH;
              const hedgedH = (item.hedgedRedundantValue / maxSum) * chartH;
              const adoptedY = svgH - padY - adoptedH;
              const hedgedY = adoptedY - hedgedH;
              const dimmed = hoverIdx !== null && hoverIdx !== idx;
              return (
                <g
                  key={item.periodLabel}
                  style={{
                    opacity: dimmed ? 0.45 : 1,
                    cursor: "pointer",
                    transition: "opacity 140ms ease",
                  }}
                  onPointerEnter={() => setHoverIdx(idx)}
                >
                  <rect
                    x={padX + idx * slotW}
                    y={padY}
                    width={slotW}
                    height={chartH}
                    fill="transparent"
                  />
                  <rect
                    x={x}
                    y={adoptedY}
                    width={barW}
                    height={Math.max(2, adoptedH)}
                    rx="2"
                    fill="var(--color-primary-solid)"
                  />
                  <rect
                    x={x}
                    y={hedgedY}
                    width={barW}
                    height={Math.max(2, hedgedH)}
                    rx="2"
                    fill={`url(#${patternId})`}
                    stroke="var(--status-warning-border)"
                    strokeWidth="1"
                  />
                  <text
                    x={x + barW / 2}
                    y={svgH - 5}
                    textAnchor="middle"
                    fontSize="11"
                    fill="var(--text-secondary)"
                    fontFamily="var(--font-mono)"
                  >
                    {item.periodLabel}
                  </text>
                </g>
              );
            })}
          </svg>
          <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
            蓝色实心层为实际采纳主备合成量 ({props.unit})，琥珀色斜纹层为超出 T_hedge
            的冗余字符量。移动指针至柱体查看明细。
          </div>
        </>
      )}
    </div>
  );
}

export interface DistributionBarItem {
  readonly code: string;
  readonly label: string;
  readonly sharePct: number;
  readonly secondaryText?: string;
}

export function HorizontalDistributionCard(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly items: readonly DistributionBarItem[];
}): ReactNode {
  return (
    <div className="surface-card">
      <div>
        <div className="metric-card-title">{props.title}</div>
        {props.subtitle ? <div className="metric-card-sub">{props.subtitle}</div> : null}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        {props.items.map((item) => (
          <div key={item.code} style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                fontSize: "13px",
              }}
            >
              <span>
                <span className="mono-code" style={{ marginRight: "6px" }}>
                  {item.code}
                </span>
                <span>{item.label}</span>
              </span>
              <span className="mono-code tabular-nums">
                {item.sharePct.toFixed(1)}%{item.secondaryText ? ` | ${item.secondaryText}` : ""}
              </span>
            </div>
            <div
              style={{
                height: "8px",
                borderRadius: "4px",
                backgroundColor: "var(--bg-muted)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${Math.min(100, Math.max(1, item.sharePct))}%`,
                  height: "100%",
                  backgroundColor: "var(--color-primary-solid)",
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ParamDiffTable(props: {
  readonly activeVersionSeq: number;
  readonly diffs: readonly ParamFieldDiff[];
}): ReactNode {
  const [inlineMode, setInlineMode] = useState(false);

  if (props.diffs.length === 0) {
    return (
      <div className="metric-card-sub">
        当前表单数值与线上生效版本 v{props.activeVersionSeq} 完全一致，暂无字段变更。
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span className="metric-card-title">
          共 {props.diffs.length} 个契约字段发生变更 (对比线上版本 v{props.activeVersionSeq})
        </span>
        <button type="button" className="btn" onClick={() => setInlineMode((m) => !m)}>
          {inlineMode ? (
            <>
              <Columns2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>切换左右双栏对比</span>
            </>
          ) : (
            <>
              <Rows3 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>切换行内单栏对比</span>
            </>
          )}
        </button>
      </div>

      {inlineMode ? (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>参数路径与说明</th>
                <th>变更前后单栏对比 (含物理量纲)</th>
                <th>契约数学约束</th>
              </tr>
            </thead>
            <tbody>
              {props.diffs.map((d) => (
                <tr key={d.path}>
                  <td>
                    <div className="mono-code">{d.path}</div>
                    <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                      {d.label}
                    </div>
                  </td>
                  <td className="mono-code">
                    <span style={{ color: "var(--text-muted)" }}>
                      {d.beforeValue} {d.unit}
                    </span>
                    {" -> "}
                    <span style={{ color: "var(--color-primary-text)", fontWeight: 700 }}>
                      {d.afterValue} {d.unit}
                    </span>{" "}
                    ({d.deltaValue > 0 ? `+${d.deltaValue}` : d.deltaValue} {d.unit})
                  </td>
                  <td style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                    {d.constraintHint}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTableWrap>
      ) : (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>字段路径</th>
                <th>中文参数名称</th>
                <th className="col-num">当前线上值 (v{props.activeVersionSeq})</th>
                <th className="col-num">本次目标值</th>
                <th className="col-num">变化差值</th>
                <th>契约约束</th>
              </tr>
            </thead>
            <tbody>
              {props.diffs.map((d) => (
                <tr key={d.path}>
                  <td className="mono-code">{d.path}</td>
                  <td>{d.label}</td>
                  <td className="col-num">
                    {d.beforeValue} {d.unit}
                  </td>
                  <td
                    className="col-num"
                    style={{
                      backgroundColor: "var(--color-primary-bg)",
                      color: "var(--color-primary-text)",
                      fontWeight: 700,
                    }}
                  >
                    {d.afterValue} {d.unit}
                  </td>
                  <td className="col-num">
                    {d.deltaValue > 0 ? `+${d.deltaValue}` : d.deltaValue} {d.unit}
                  </td>
                  <td style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                    {d.constraintHint}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTableWrap>
      )}
    </div>
  );
}

export function GenericPayloadDiffTable(props: {
  readonly items: readonly GenericPayloadDiffItem[];
}): ReactNode {
  const changedOnly = props.items.filter((i) => i.changed);
  const rows = changedOnly.length > 0 ? changedOnly : props.items;
  return (
    <ScrollableTableWrap>
      <table className="data-table">
        <thead>
          <tr>
            <th>结构化字段路径</th>
            <th className="col-num">变更前快照值</th>
            <th className="col-num">申请目标值</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((item) => (
            <tr key={item.path}>
              <td className="mono-code">{item.path}</td>
              <td className="col-num">{item.beforeDisplay}</td>
              <td
                className="col-num"
                style={{
                  backgroundColor: item.changed ? "var(--color-primary-bg)" : "transparent",
                  fontWeight: item.changed ? 700 : 400,
                }}
              >
                {item.afterDisplay}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollableTableWrap>
  );
}

export function ConfidenceIntervalBar(props: {
  readonly ciLowPct: number;
  readonly ciHighPct: number;
  readonly pointPct: number;
  readonly degraded?: boolean;
}): ReactNode {
  const clamp = (val: number) => Math.max(-20, Math.min(20, val));
  const mapX = (val: number) => ((clamp(val) + 20) / 40) * 120;
  const zeroX = mapX(0);
  const x1 = mapX(props.ciLowPct);
  const x2 = mapX(props.ciHighPct);
  const cx = mapX(props.pointPct);
  const strokeColor = props.degraded
    ? "var(--status-p0-critical-border)"
    : "var(--status-healthy-border)";

  return (
    <svg
      width="124"
      height="22"
      viewBox="0 0 124 22"
      role="img"
      aria-label={`95% 置信区间 ${props.ciLowPct}% 至 ${props.ciHighPct}%`}
    >
      <line x1="2" y1="11" x2="122" y2="11" stroke="var(--border-default)" strokeWidth="1" />
      <line x1={zeroX} y1="4" x2={zeroX} y2="18" stroke="var(--border-strong)" strokeWidth="1.5" />
      <line x1={x1} y1="11" x2={x2} y2="11" stroke={strokeColor} strokeWidth="2.5" />
      <circle cx={cx} cy="11" r="3.5" fill={strokeColor} />
    </svg>
  );
}
