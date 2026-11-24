import {
  BellRing,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSearch,
  Lock,
  OctagonAlert,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  ZapOff,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { resolveShortcutHint } from "../components/app-shell";
import {
  HorizontalDistributionCard,
  LinearQuantileChart,
  type QuantilePoint,
} from "../components/governance-charts";
import {
  AlertBanner,
  CopyableHash,
  EmptyStateBox,
  InspectorDrawer,
  MetricCard,
  ModalDialog,
  ReadOnlyRoleBadge,
  ScrollableTableWrap,
  SideSheet,
  StatusBadge,
  UnitNumberInput,
} from "../components/ui-primitives";
import type { AdminApiClient } from "../protocols/api-client";
import {
  ACTION_BUTTON_COPY,
  CACHE_DOMAIN_LABELS,
  EMPTY_STATE_COPY,
  GATE_AND_SECURITY_COPY,
  LANGUAGE_TIER_LABELS,
  METRIC_TITLES,
  NAV_ITEM_LABELS,
  P0_COUNTER_META,
  PURGE_REASON_LABELS,
  TTS_ROUTE_ROLE_LABELS,
  UTTERANCE_KIND_LABELS,
  formatBytes,
  formatEpochTimestamp,
  formatMs,
  formatPct,
  interpolateCopy,
} from "../protocols/copy-dict";
import {
  DEFAULT_GOVERNANCE_THRESHOLDS,
  isValidSha256Hex,
  validateDomainNameSanitized,
} from "../protocols/invariants";
import type {
  AdminRole,
  AiGuardMetricsResponse,
  DomainHealthItem,
  NavRoutePath,
  P0CounterKey,
  ProviderAndCacheStatusResponse,
  PublicCachePurgeReason,
  RegionCode,
  SanitizedExceptionRecord,
  ServiceComponentName,
  SloSummaryResponse,
} from "../protocols/types";

export interface ViewCommonProps {
  readonly client: AdminApiClient;
  readonly regionCode: RegionCode;
  readonly roles: readonly AdminRole[];
  readonly adminId: string;
  readonly onNavigate: (route: NavRoutePath) => void;
}

const WINDOW_OPTIONS = [
  { label: "15 min", minutes: 15 },
  { label: "1 hour", minutes: 60 },
  { label: "6 hours", minutes: 360 },
  { label: "24 hours", minutes: 1440 },
  { label: "7 days", minutes: 10080 },
] as const;

const P0_KEYS: readonly P0CounterKey[] = [
  "client_sha256_verify_fail_total",
  "private_cache_cross_access_total",
  "third_party_cookie_egress_total",
  "zdr_real_uid_leak_total",
  "adjacent_speaker_voice_collision_total",
];

interface SloMetricSpec {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly category: string;
  readonly unit: string;
  readonly thresholdValue: number;
  readonly currentP95: number;
  readonly currentP50: number;
  readonly currentP99?: number;
  readonly usagePct: number;
  readonly headroomText: string;
  readonly points: readonly QuantilePoint[];
}

interface P0GateRowItem {
  readonly key: P0CounterKey;
  readonly title: string;
  readonly gateHint: string;
  readonly value: number;
}

function formatHeadroomLabel(currentP95: number, thresholdValue: number, unit: string): string {
  const diff = thresholdValue - currentP95;
  const formatted = Number.isInteger(diff) ? String(diff) : diff.toFixed(2);
  return diff >= 0 ? `余量 +${formatted} ${unit}` : `超限 ${Math.abs(diff)} ${unit}`;
}

function createMetricSpec(raw: {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly category: string;
  readonly unit: string;
  readonly thresholdValue: number;
  readonly currentP95: number;
  readonly currentP50: number;
  readonly currentP99?: number;
  readonly points: readonly QuantilePoint[];
}): SloMetricSpec {
  const usagePct = Math.round((raw.currentP95 / Math.max(raw.thresholdValue, 0.0001)) * 100);
  return {
    ...raw,
    usagePct,
    headroomText: formatHeadroomLabel(raw.currentP95, raw.thresholdValue, raw.unit),
  };
}

function P0EmergencyBanner(props: {
  readonly tripped: readonly P0GateRowItem[];
  readonly regionCode: RegionCode;
  readonly isDevops: boolean;
  readonly acknowledged: boolean;
  readonly onToggleAck: () => void;
  readonly onJumpLogs: () => void;
  readonly onJumpProviders: () => void;
}): ReactNode {
  const firstTripped = props.tripped[0];
  if (!firstTripped) {
    return null;
  }

  return (
    <div
      className="triage-summary-bar triage-summary-bar--p0 triage-enter"
      role="alert"
      aria-live="assertive"
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: "10px", flex: 1 }}>
        <OctagonAlert
          size={20}
          strokeWidth={1.75}
          aria-hidden="true"
          style={{ marginTop: "2px", flexShrink: 0 }}
        />
        <div>
          <strong style={{ fontSize: "14px" }}>
            {props.tripped.length} 项 P0 零容忍门禁计数大于 0，已触发强制置顶告警。
          </strong>
          <div style={{ fontSize: "12.5px", marginTop: "2px" }}>
            {interpolateCopy(GATE_AND_SECURITY_COPY.p0AlertBanner, {
              region_code: props.regionCode,
              counter_name: firstTripped.title,
              delta_count: firstTripped.value,
              window_start: "15:25 UTC",
              window_end: "15:40 UTC",
              service_version: "2.6.1",
            })}
          </div>
        </div>
      </div>

      <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <button type="button" className="btn btn-pill btn-danger" onClick={props.onToggleAck}>
          <span>{props.acknowledged ? "已标记值班跟进中" : "确认接手处置"}</span>
        </button>
        <button type="button" className="btn btn-pill" onClick={props.onJumpLogs}>
          <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>核查脱敏异常日志</span>
        </button>
        {props.isDevops ? (
          <button type="button" className="btn btn-pill" onClick={props.onJumpProviders}>
            <ZapOff size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>打开熔断控制</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

function buildSloMetricsList(summary: SloSummaryResponse | null): readonly SloMetricSpec[] {
  const sameLangP95 = summary?.ttfa_same_lang_cold_p95_ms ?? 1185;
  const crossLangP95 = summary?.ttfa_cross_lang_cold_p95_ms ?? 2340;
  const cacheHitP95 = summary?.ttfa_cache_hit_p95_ms ?? 192;
  const hedgeSwitchP95 = summary?.hedged_failover_switch_p95_ms ?? 34;
  const stallPct = Number(((summary?.audio_playback_stall_ratio ?? 0.0004) * 100).toFixed(3));
  const qps = summary?.current_qps ?? 84.6;

  return [
    createMetricSpec({
      id: "ttfa_same_lang_cold_p95_ms",
      title: METRIC_TITLES.ttfa_same_lang_cold_p95_ms.title,
      subtitle: METRIC_TITLES.ttfa_same_lang_cold_p95_ms.subtitle,
      category: "同语种冷启动",
      unit: "ms",
      thresholdValue: 1500,
      currentP50: 775,
      currentP95: sameLangP95,
      currentP99: 1390,
      points: [
        { label: "T-40m", p50: 760, p95: 1140, p99: 1360 },
        { label: "T-30m", p50: 790, p95: 1210, p99: 1420 },
        { label: "T-20m", p50: 750, p95: 1160, p99: 1350 },
        { label: "T-10m", p50: 775, p95: sameLangP95, p99: 1390 },
      ],
    }),
    createMetricSpec({
      id: "ttfa_cross_lang_cold_p95_ms",
      title: METRIC_TITLES.ttfa_cross_lang_cold_p95_ms.title,
      subtitle: METRIC_TITLES.ttfa_cross_lang_cold_p95_ms.subtitle,
      category: "跨语种冷启动",
      unit: "ms",
      thresholdValue: 2800,
      currentP50: 1605,
      currentP95: crossLangP95,
      currentP99: 2630,
      points: [
        { label: "T-40m", p50: 1580, p95: 2290, p99: 2610 },
        { label: "T-30m", p50: 1620, p95: 2380, p99: 2680 },
        { label: "T-20m", p50: 1590, p95: 2310, p99: 2590 },
        { label: "T-10m", p50: 1605, p95: crossLangP95, p99: 2630 },
      ],
    }),
    createMetricSpec({
      id: "ttfa_cache_hit_p95_ms",
      title: METRIC_TITLES.ttfa_cache_hit_p95_ms.title,
      subtitle: METRIC_TITLES.ttfa_cache_hit_p95_ms.subtitle,
      category: "缓存命中",
      unit: "ms",
      thresholdValue: 300,
      currentP50: 115,
      currentP95: cacheHitP95,
      currentP99: 242,
      points: [
        { label: "T-40m", p50: 110, p95: 185, p99: 240 },
        { label: "T-30m", p50: 118, p95: 196, p99: 248 },
        { label: "T-20m", p50: 114, p95: 188, p99: 235 },
        { label: "T-10m", p50: 115, p95: cacheHitP95, p99: 242 },
      ],
    }),
    createMetricSpec({
      id: "ttfa_tuning_earcon_max_ms",
      title: METRIC_TITLES.ttfa_tuning_earcon_max_ms.title,
      subtitle: METRIC_TITLES.ttfa_tuning_earcon_max_ms.subtitle,
      category: "端侧音频",
      unit: "ms",
      thresholdValue: 500,
      currentP50: 96,
      currentP95: 218,
      currentP99: 330,
      points: [
        { label: "T-40m", p50: 95, p95: 210, p99: 320 },
        { label: "T-30m", p50: 98, p95: 224, p99: 345 },
        { label: "T-20m", p50: 92, p95: 205, p99: 315 },
        { label: "T-10m", p50: 96, p95: 218, p99: 330 },
      ],
    }),
    createMetricSpec({
      id: "client_dom_clean_p95_ms",
      title: METRIC_TITLES.client_dom_clean_p95_ms.title,
      subtitle: METRIC_TITLES.client_dom_clean_p95_ms.subtitle,
      category: "端侧清洗",
      unit: "ms",
      thresholdValue: 120,
      currentP50: 44,
      currentP95: 82,
      currentP99: 102,
      points: [
        { label: "T-40m", p50: 42, p95: 78, p99: 98 },
        { label: "T-30m", p50: 45, p95: 84, p99: 104 },
        { label: "T-20m", p50: 43, p95: 80, p99: 99 },
        { label: "T-10m", p50: 44, p95: 82, p99: 102 },
      ],
    }),
    createMetricSpec({
      id: "hedged_failover_switch_max_ms",
      title: METRIC_TITLES.hedged_failover_switch_max_ms.title,
      subtitle: METRIC_TITLES.hedged_failover_switch_max_ms.subtitle,
      category: "容灾切流",
      unit: "ms",
      thresholdValue: 50,
      currentP50: 18,
      currentP95: hedgeSwitchP95,
      currentP99: 44,
      points: [
        { label: "T-40m", p50: 18, p95: 32, p99: 43 },
        { label: "T-30m", p50: 19, p95: 36, p99: 46 },
        { label: "T-20m", p50: 17, p95: 33, p99: 42 },
        { label: "T-10m", p50: 18, p95: hedgeSwitchP95, p99: 44 },
      ],
    }),
    createMetricSpec({
      id: "audio_playback_stall_max_ratio",
      title: METRIC_TITLES.audio_playback_stall_max_ratio.title,
      subtitle: METRIC_TITLES.audio_playback_stall_max_ratio.subtitle,
      category: "播放稳定性",
      unit: "%",
      thresholdValue: 0.1,
      currentP50: 0.02,
      currentP95: stallPct,
      points: [
        { label: "T-40m", p50: 0.02, p95: 0.04 },
        { label: "T-30m", p50: 0.02, p95: 0.05 },
        { label: "T-20m", p50: 0.02, p95: 0.04 },
        { label: "T-10m", p50: 0.02, p95: stallPct },
      ],
    }),
    createMetricSpec({
      id: "capacity_baseline_qps",
      title: METRIC_TITLES.capacity_baseline_qps.title,
      subtitle: METRIC_TITLES.capacity_baseline_qps.subtitle,
      category: "吞吐基线",
      unit: "QPS",
      thresholdValue: 100,
      currentP50: 74,
      currentP95: qps,
      points: [
        { label: "T-40m", p50: 68, p95: 81 },
        { label: "T-30m", p50: 72, p95: 86 },
        { label: "T-20m", p50: 70, p95: 83 },
        { label: "T-10m", p50: 74, p95: qps },
      ],
    }),
  ];
}

function SloUnifiedTable(props: {
  readonly p0Rows: readonly P0GateRowItem[];
  readonly metrics: readonly SloMetricSpec[];
  readonly selectedMetricId: string | null;
  readonly inspectorMetricOpen: boolean;
  readonly onInspectMetric: (id: string) => void;
  readonly onJumpLogs: () => void;
}): ReactNode {
  const hasAnyRows = props.p0Rows.length > 0 || props.metrics.length > 0;
  return (
    <ScrollableTableWrap label="P0 与延迟 SLO 统一监测表">
      <table className="data-table">
        <thead>
          <tr>
            <th>门禁分组与指标名称</th>
            <th className="col-num">实时 P50</th>
            <th className="col-num">实时 P95 / 计数</th>
            <th className="col-num">门禁上限</th>
            <th>阈值占用与余量</th>
            <th className="col-num">操作</th>
          </tr>
        </thead>
        <tbody>
          {props.p0Rows.length > 0 ? (
            <tr className="table-group-header">
              <td colSpan={6}>P0 零容忍安全门禁（任一计数大于 0 即触发置顶告警）</td>
            </tr>
          ) : null}
          {props.p0Rows.map((p0) => {
            const tripped = p0.value > 0;
            return (
              <tr key={p0.key}>
                <td>
                  <div style={{ fontWeight: 600 }}>{p0.title}</div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>{p0.gateHint}</div>
                </td>
                <td className="col-num">—</td>
                <td className="col-num">{`${p0.value} 次`}</td>
                <td className="col-num">0 次</td>
                <td>
                  <StatusBadge
                    tone={tripped ? "p0" : "healthy"}
                    label={tripped ? "已触发阻断条件" : "正常 0 次"}
                  />
                </td>
                <td className="col-num">
                  <button
                    type="button"
                    className={tripped ? "btn btn-pill btn-danger" : "btn btn-pill"}
                    onClick={props.onJumpLogs}
                  >
                    <span>查日志</span>
                  </button>
                </td>
              </tr>
            );
          })}

          {props.metrics.length > 0 ? (
            <tr className="table-group-header">
              <td colSpan={6}>延迟与容量门禁（点击任意行在右侧滑出分位数检查器）</td>
            </tr>
          ) : null}
          {props.metrics.map((m) => {
            const isSelected = props.inspectorMetricOpen && props.selectedMetricId === m.id;
            const isWarn = m.usagePct >= 75;
            return (
              <tr
                key={m.id}
                className={isSelected ? "clickable-row is-selected" : "clickable-row"}
                onClick={() => props.onInspectMetric(m.id)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    props.onInspectMetric(m.id);
                  }
                }}
              >
                <td>
                  <div style={{ fontWeight: 600 }}>{m.title}</div>
                  <div className="mono-code" style={{ color: "var(--text-muted)" }}>
                    {`${m.category} · ${m.id}`}
                  </div>
                </td>
                <td className="col-num">{`${m.currentP50} ${m.unit}`}</td>
                <td className="col-num">{`${m.currentP95} ${m.unit}`}</td>
                <td className="col-num">{`${m.thresholdValue} ${m.unit}`}</td>
                <td>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                    <span className="usage-meter-track" aria-hidden="true">
                      <span
                        className={
                          isWarn ? "usage-meter-fill usage-meter-fill--warn" : "usage-meter-fill"
                        }
                        style={{ width: `${Math.min(100, m.usagePct)}%` }}
                      />
                    </span>
                    <StatusBadge tone={isWarn ? "warning" : "healthy"} label={m.headroomText} />
                  </div>
                </td>
                <td className="col-num">
                  <button
                    type="button"
                    className="btn btn-pill"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      props.onInspectMetric(m.id);
                    }}
                  >
                    <span>检视</span>
                  </button>
                </td>
              </tr>
            );
          })}

          {hasAnyRows ? null : (
            <tr>
              <td colSpan={6} style={{ textAlign: "center", padding: "28px 16px" }}>
                <span style={{ color: "var(--text-muted)" }}>
                  未匹配到符合筛选条件的 P0 或延迟指标，请尝试清空关键词。
                </span>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </ScrollableTableWrap>
  );
}

function SloMetricInspectorPane(props: {
  readonly metric: SloMetricSpec;
  readonly onJumpLogs: () => void;
}): ReactNode {
  const isWarn = props.metric.usagePct >= 75;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
        }}
      >
        <StatusBadge tone="primary" label={props.metric.category} />
        <StatusBadge tone={isWarn ? "warning" : "healthy"} label={props.metric.headroomText} />
      </div>

      <div>
        <div style={{ fontSize: "15px", fontWeight: 600 }}>{props.metric.title}</div>
        <div style={{ fontSize: "12.5px", color: "var(--text-muted)", marginTop: "2px" }}>
          {props.metric.subtitle}
        </div>
      </div>

      <div className="inspector-tinted-box">
        <div className="metric-card-reading">
          {props.metric.currentP95}
          <span className="metric-card-unit">{`${props.metric.unit} (P95)`}</span>
        </div>
        <div className="mono-code" style={{ color: "var(--text-secondary)" }}>
          {`P50 ${props.metric.currentP50}${props.metric.currentP99 !== undefined ? ` | P99 ${props.metric.currentP99}` : ""} | 上限 ${props.metric.thresholdValue} ${props.metric.unit} (${props.metric.usagePct}%)`}
        </div>
      </div>

      <div className="inspector-chart-host">
        <LinearQuantileChart
          title="分位数切片趋势"
          subtitle="移动指针查看对应切片 P50 / P95 / P99 读数"
          unit={props.metric.unit}
          thresholdValue={props.metric.thresholdValue}
          points={props.metric.points}
          highlightWarning={isWarn}
        />
      </div>

      <button type="button" className="btn btn-pill" onClick={props.onJumpLogs}>
        <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>前往脱敏异常日志定位堆栈</span>
      </button>
    </div>
  );
}

function AlertRuleInspectorPane(props: {
  readonly regionCode: RegionCode;
  readonly webhookTarget: string;
  readonly cooldownSec: number;
  readonly savedMessage: string | null;
  readonly onChangeWebhook: (val: string) => void;
  readonly onChangeCooldown: (sec: number) => void;
  readonly onSave: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const saveHint = resolveShortcutHint("S");
  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        props.onSave();
      }}
      style={{ display: "flex", flexDirection: "column", gap: "14px" }}
    >
      <div className="form-field">
        <label htmlFor="oncall-channel-select" className="form-label">
          <span>受控值班回调目标标识</span>
        </label>
        <select
          id="oncall-channel-select"
          className="select-control"
          value={props.webhookTarget}
          onChange={(ev) => props.onChangeWebhook(ev.target.value)}
        >
          <option value="pagerduty-cn-oncall">pagerduty-cn-oncall (P0 即时电话呼叫)</option>
          <option value="secops-regional-bus">secops-regional-bus (安全值班告警总线)</option>
        </select>
        <span className="field-hint">
          通知载荷仅携带 {props.regionCode} 区域代码、计数器枚举名与时间窗口
          (min)，零正文或用户信息。
        </span>
      </div>

      <UnitNumberInput
        label="告警静默收敛窗口"
        codeName="alert_cooldown_sec"
        value={props.cooldownSec}
        unit="sec"
        min={30}
        max={3600}
        step={30}
        hint="允许配置范围 30 sec 至 3600 sec，防止同类瞬态波动重复呼叫值班人。"
        onChange={(nextVal) => props.onChangeCooldown(Number.isFinite(nextVal) ? nextVal : 180)}
      />

      {props.savedMessage ? <StatusBadge tone="healthy" label={props.savedMessage} /> : null}

      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <button type="submit" className="btn btn-pill btn-primary">
          <BellRing size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{`保存告警通知通道 (${saveHint})`}</span>
        </button>
        <button type="button" className="btn btn-pill" onClick={props.onClose}>
          {ACTION_BUTTON_COPY.discardChanges}
        </button>
      </div>
    </form>
  );
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "服务端请求处理异常";
}

export function SloGatesView(props: ViewCommonProps): ReactNode {
  const [windowMin, setWindowMin] = useState<number>(60);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [queryText, setQueryText] = useState("");
  const [summary, setSummary] = useState<SloSummaryResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [drillP0, setDrillP0] = useState<P0CounterKey | null>(null);
  const [acknowledgedP0, setAcknowledgedP0] = useState(false);
  const [selectedMetricId, setSelectedMetricId] = useState<string | null>(null);
  const [inspectorMode, setInspectorMode] = useState<"closed" | "metric" | "alert">("closed");
  const [webhookTarget, setWebhookTarget] = useState("pagerduty-cn-oncall");
  const [cooldownSec, setCooldownSec] = useState(180);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const isDevops = props.roles.includes("DEVOPS");

  const loadData = useCallback(async () => {
    try {
      setErrorMsg(null);
      const res = await props.client.getSloSummary(windowMin);
      setSummary(res);
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    }
  }, [props.client, windowMin]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!autoRefresh) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadData();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadData]);

  const handleSaveAlertRule = useCallback(() => {
    setSavedNotice(`已应用 ${webhookTarget} (${cooldownSec} sec)`);
  }, [webhookTarget, cooldownSec]);

  useEffect(() => {
    const onShortcut = (ev: globalThis.KeyboardEvent) => {
      const target = ev.target;
      const editing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement;
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s" && inspectorMode === "alert") {
        ev.preventDefault();
        handleSaveAlertRule();
        return;
      }
      if (!editing && !ev.metaKey && !ev.ctrlKey && ev.key.toLowerCase() === "c" && isDevops) {
        setSavedNotice(null);
        setInspectorMode("alert");
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [inspectorMode, isDevops, handleSaveAlertRule]);

  const metricsList = buildSloMetricsList(summary);
  const p0Items: readonly P0GateRowItem[] = P0_KEYS.map((key) => ({
    key,
    title: P0_COUNTER_META[key].title,
    gateHint: P0_COUNTER_META[key].gateHint,
    value: drillP0 === key ? 1 : (summary?.p0_counters[key] ?? 0),
  }));
  const trippedP0 = p0Items.filter((item) => item.value > 0);
  const keyword = queryText.trim().toLowerCase();
  const visibleP0 = keyword
    ? p0Items.filter(
        (it) =>
          it.title.toLowerCase().includes(keyword) ||
          it.key.toLowerCase().includes(keyword) ||
          it.gateHint.toLowerCase().includes(keyword),
      )
    : p0Items;
  const visibleMetrics = keyword
    ? metricsList.filter(
        (m) =>
          m.title.toLowerCase().includes(keyword) ||
          m.category.toLowerCase().includes(keyword) ||
          m.id.toLowerCase().includes(keyword),
      )
    : metricsList;
  const activeMetric = metricsList.find((m) => m.id === selectedMetricId) ?? metricsList[0];

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.ops.slo_gates"]}</h1>
          <p className="page-subtitle">
            P0 零容忍与延迟 SLO 统一监测表：点击任意指标行在右侧滑出 420px
            检查器，不阻塞主视图对比。
          </p>
        </div>
        {isDevops ? (
          <button
            type="button"
            className="btn btn-pill btn-primary"
            onClick={() => {
              setSavedNotice(null);
              setInspectorMode("alert");
            }}
          >
            <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>配置告警通知规则 (C)</span>
          </button>
        ) : (
          <ReadOnlyRoleBadge />
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap",
        }}
      >
        <fieldset className="tabs-list" style={{ margin: 0 }} aria-label="时间窗口选择">
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt.minutes}
              type="button"
              className={
                windowMin === opt.minutes ? "tabs-trigger tabs-trigger--active" : "tabs-trigger"
              }
              onClick={() => setWindowMin(opt.minutes)}
            >
              {opt.label}
            </button>
          ))}
        </fieldset>

        <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <input
            type="search"
            className="input-control"
            aria-label="按指标名称、分类或枚举码筛选"
            placeholder="筛选指标名称或分类"
            value={queryText}
            onChange={(ev) => setQueryText(ev.target.value)}
          />
          <button type="button" className="btn btn-pill" onClick={() => setAutoRefresh((v) => !v)}>
            <span>自动刷新: {autoRefresh ? "开启 (30 sec)" : "暂停"}</span>
          </button>
          <button
            type="button"
            className={drillP0 ? "btn btn-pill btn-danger" : "btn btn-pill"}
            onClick={() => {
              setAcknowledgedP0(false);
              setDrillP0((prev) => (prev ? null : "adjacent_speaker_voice_collision_total"));
            }}
          >
            <span>{drillP0 ? "结束 P0 告警演练" : "演练 P0 计数触发态"}</span>
          </button>
        </div>
      </div>

      {errorMsg ? <AlertBanner tone="p0" title="SLO 指标加载失败" description={errorMsg} /> : null}

      <P0EmergencyBanner
        tripped={trippedP0}
        regionCode={props.regionCode}
        isDevops={isDevops}
        acknowledged={acknowledgedP0}
        onToggleAck={() => setAcknowledgedP0((prev) => !prev)}
        onJumpLogs={() => props.onNavigate("/ops/sanitized-logs")}
        onJumpProviders={() => props.onNavigate("/ops/providers-cache")}
      />

      <SloUnifiedTable
        p0Rows={visibleP0}
        metrics={visibleMetrics}
        selectedMetricId={selectedMetricId}
        inspectorMetricOpen={inspectorMode === "metric"}
        onInspectMetric={(id) => {
          setSelectedMetricId(id);
          setInspectorMode("metric");
        }}
        onJumpLogs={() => props.onNavigate("/ops/sanitized-logs")}
      />

      <InspectorDrawer
        open={inspectorMode !== "closed"}
        title={inspectorMode === "alert" ? "配置区域值班告警通知通道" : "SLO 指标分位数检查器"}
        regionCode={props.regionCode}
        onClose={() => setInspectorMode("closed")}
      >
        {inspectorMode === "alert" ? (
          <AlertRuleInspectorPane
            regionCode={props.regionCode}
            webhookTarget={webhookTarget}
            cooldownSec={cooldownSec}
            savedMessage={savedNotice}
            onChangeWebhook={(val) => {
              setSavedNotice(null);
              setWebhookTarget(val);
            }}
            onChangeCooldown={(sec) => {
              setSavedNotice(null);
              setCooldownSec(sec);
            }}
            onSave={handleSaveAlertRule}
            onClose={() => setInspectorMode("closed")}
          />
        ) : activeMetric && inspectorMode === "metric" ? (
          <SloMetricInspectorPane
            metric={activeMetric}
            onJumpLogs={() => props.onNavigate("/ops/sanitized-logs")}
          />
        ) : null}
      </InspectorDrawer>
    </>
  );
}

const FALLBACK_AI_GUARD_METRICS: AiGuardMetricsResponse = {
  window_min: 60,
  tier_1_share_pct: 84.5,
  tier_2_share_pct: 14.2,
  tier_3_share_pct: 1.3,
  tier_3_original_audio_block_rate: 1.0,
  hallucinated_unit_drop_rate: 0.0012,
  lineage_degraded_flatten_rate: 0.048,
  polarity_check_retry_rate: 0.014,
  polarity_check_block_rate: 0.0018,
  transition_template_fallback_rate: 0.0065,
  compliance_audit_abort_rate: 0.0009,
};

export function AiSanityView(props: ViewCommonProps): ReactNode {
  const [metrics, setMetrics] = useState<AiGuardMetricsResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    props.client
      .getAiGuardMetrics(60)
      .then((res) => {
        setErrorMsg(null);
        setMetrics(res);
      })
      .catch((err: unknown) => setErrorMsg(toErrorMessage(err)));
  }, [props.client]);

  const m = metrics ?? FALLBACK_AI_GUARD_METRICS;
  const fallbackPct = Number((m.transition_template_fallback_rate * 100).toFixed(2));
  const retryPct = Number((m.polarity_check_retry_rate * 100).toFixed(2));

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.ops.ai_sanity"]}</h1>
          <p className="page-subtitle">
            查看语种分层占比、播报片段结构与 OnlineStreamingSanityGuard
            拦截率。请求与响应不记录正文。
          </p>
        </div>
        <ReadOnlyRoleBadge />
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="AI 质量门禁指标加载失败" description={errorMsg} />
      ) : null}

      <div className="dual-col-grid">
        <HorizontalDistributionCard
          title="LanguageTier 语种分层请求占比 (%)"
          subtitle={`TIER_3 原音直出拦截率: ${formatPct(m.tier_3_original_audio_block_rate * 100)} | TIER_2 情绪标签收敛占比: 94.2%`}
          items={[
            { code: "TIER_1", label: LANGUAGE_TIER_LABELS.TIER_1, sharePct: m.tier_1_share_pct },
            { code: "TIER_2", label: LANGUAGE_TIER_LABELS.TIER_2, sharePct: m.tier_2_share_pct },
            { code: "TIER_3", label: LANGUAGE_TIER_LABELS.TIER_3, sharePct: m.tier_3_share_pct },
          ]}
        />
        <HorizontalDistributionCard
          title="UtteranceKind 生成播报片段结构占比 (%)"
          subtitle="同语种免译路径严格保持原文直读，零大模型改写正文"
          items={[
            {
              code: "SAME_LANG_VERBATIM",
              label: UTTERANCE_KIND_LABELS.SAME_LANG_VERBATIM,
              sharePct: 52.4,
            },
            {
              code: "CROSS_LANG_TRANSLATED",
              label: UTTERANCE_KIND_LABELS.CROSS_LANG_TRANSLATED,
              sharePct: 28.1,
            },
            {
              code: "HOST_TRANSITION",
              label: UTTERANCE_KIND_LABELS.HOST_TRANSITION,
              sharePct: 16.3,
            },
            { code: "MEDIA_NOTICE", label: UTTERANCE_KIND_LABELS.MEDIA_NOTICE, sharePct: 3.2 },
          ]}
        />
      </div>

      <h2 className="section-title">OnlineStreamingSanityGuard 在线安全门禁拦截比率</h2>
      <div className="kpi-grid-5">
        <MetricCard
          title="幻觉 unit_id 丢弃率"
          valueText={formatPct(m.hallucinated_unit_drop_rate * 100, 2)}
          subtitle="拦截未出现在输入 CanonicalUnit 集合的引用"
        />
        <MetricCard
          title="低结构置信度平铺降级率"
          valueText={formatPct(m.lineage_degraded_flatten_rate * 100, 2)}
          subtitle="lineage_degraded 触发平铺对话播报比例"
        />
        <MetricCard
          title="跨语种极性或数值回检重试率"
          valueText={formatPct(m.polarity_check_retry_rate * 100, 2)}
          subtitle={`最终阻断率: ${formatPct(m.polarity_check_block_rate * 100, 2)}`}
        />
        <MetricCard
          title="串场词未授权实体回退模板率"
          valueText={formatPct(m.transition_template_fallback_rate * 100, 2)}
          subtitle="自动回退至静态安全过渡词模板"
        />
        <MetricCard
          title="出声前合规机审整帖中止率"
          valueText={formatPct(m.compliance_audit_abort_rate * 100, 2)}
          subtitle="单条评论剔除率: 0.19%"
        />
      </div>

      <LinearQuantileChart
        title="跨语种极性回检重试率与模板回退率时序趋势 (%)"
        subtitle="监控周期 60 min 内在线安全门禁触发平稳性"
        unit="%"
        thresholdValue={5.0}
        points={[
          { label: "T-45m", p50: 0.62, p95: 1.38 },
          { label: "T-30m", p50: 0.65, p95: 1.51 },
          { label: "T-15m", p50: 0.61, p95: 1.42 },
          {
            label: "当前",
            p50: fallbackPct,
            p95: retryPct,
          },
        ]}
      />
    </>
  );
}

function CloudDegradeControlStrip(props: {
  readonly active: boolean;
  readonly isDevops: boolean;
  readonly regionCode: RegionCode;
  readonly onOpenModal: () => void;
}): ReactNode {
  return (
    <div className={props.active ? "surface-card surface-card--p0" : "surface-card"}>
      <div className="page-header-row" style={{ alignItems: "center" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
          <StatusBadge
            tone={props.active ? "p0" : "healthy"}
            code={props.active ? "CLOUD_DEGRADE_ON" : "CLOUD_NORMAL"}
            label={
              props.active
                ? "区域服务端故障降级已开启 (豁免云端配额 sec)"
                : "区域云端编排与语音合成正常运行"
            }
          />
          <span className="metric-card-sub">
            紧急降级开启期间，客户端自动切换本机离线朗读且免扣用户标准时长 (sec)。
          </span>
        </div>
        {props.isDevops ? (
          <button
            type="button"
            className={props.active ? "btn btn-primary" : "btn btn-danger"}
            onClick={props.onOpenModal}
          >
            <ZapOff size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {props.active
                ? ACTION_BUTTON_COPY.disableCloudDegrade
                : ACTION_BUTTON_COPY.enableCloudDegrade}
            </span>
          </button>
        ) : (
          <ReadOnlyRoleBadge />
        )}
      </div>
    </div>
  );
}

function resolveRoutingProviderPair(
  status: ProviderAndCacheStatusResponse | null,
  regionCode: RegionCode,
): { primaryName: string; backupName: string } {
  const isCn = regionCode === "CN-Region";
  const primaryRoute = status?.tts_routes.find((r) => r.route_role === "PRIMARY");
  const backupRoute = status?.tts_routes.find((r) => r.route_role === "BACKUP_HEDGED");
  return {
    primaryName: primaryRoute?.provider_name ?? (isCn ? "aliyun-cosyvoice-v2" : "azure-neural-hd"),
    backupName:
      backupRoute?.provider_name ?? (isCn ? "volcengine-tts-pro" : "elevenlabs-turbo-v2_5"),
  };
}

export function ProvidersCacheView(props: ViewCommonProps): ReactNode {
  const [status, setStatus] = useState<ProviderAndCacheStatusResponse | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [degradeModalOpen, setDegradeModalOpen] = useState(false);
  const [confirmRegionInput, setConfirmRegionInput] = useState("");
  const [incidentTicket, setIncidentTicket] = useState("");

  const [circuitModalOpen, setCircuitModalOpen] = useState(false);
  const [circuitReason, setCircuitReason] = useState("INC-2026-TTS-504");

  const [weightModalOpen, setWeightModalOpen] = useState(false);
  const [primaryWeight, setPrimaryWeight] = useState(75);
  const [weightTicket, setWeightTicket] = useState("OPS-2026-301");

  const [purgeModalOpen, setPurgeModalOpen] = useState(false);
  const [purgeSha, setPurgeSha] = useState("");
  const [purgeReason, setPurgeReason] = useState<PublicCachePurgeReason>("LOUDNESS_OUT_OF_SPEC");

  const isDevops = props.roles.includes("DEVOPS");

  const reload = useCallback(async () => {
    try {
      setErrorMsg(null);
      const res = await props.client.getProviderAndCacheStatus();
      setStatus(res);
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    }
  }, [props.client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const handleToggleDegrade = async () => {
    if (!status) return;
    try {
      setErrorMsg(null);
      await props.client.triggerEmergencyCircuitBreak({
        action_target: "CLOUD_FULL_DEGRADE_MODE",
        enable_flag: !status.cloud_degrade_active,
        incident_reason: `故障单 ${incidentTicket}: 切换区域服务端降级状态`,
      });
      setDegradeModalOpen(false);
      setConfirmRegionInput("");
      setFeedback("服务端区域故障降级状态已更新并写入内部操作审计表。");
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    }
  };

  const handleCircuitBreak = async (openCircuit: boolean) => {
    try {
      setErrorMsg(null);
      await props.client.triggerEmergencyCircuitBreak({
        action_target: "PRIMARY_TTS_CIRCUIT_OPEN",
        enable_flag: openCircuit,
        incident_reason: circuitReason,
      });
      setCircuitModalOpen(false);
      setFeedback(
        openCircuit
          ? "已紧急熔断主路 TTS 通道并切换流量至备路，审计日志已追加。"
          : "已恢复主路 TTS 通道状态。",
      );
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    }
  };

  const handleSubmitRoutingWeight = async () => {
    try {
      setErrorMsg(null);
      const { primaryName, backupName } = resolveRoutingProviderPair(status, props.regionCode);
      const req = await props.client.submitChangeRequest({
        request_kind: "PROVIDER_ROUTING",
        ticket_ref_id: weightTicket,
        after_payload: {
          primary_provider_name: primaryName,
          backup_provider_name: backupName,
          primary_weight_pct: primaryWeight,
        },
      });
      setWeightModalOpen(false);
      setFeedback(`主备路由权重变更单 ${req.request_id} 已提交至异人复核审批台。`);
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    }
  };

  const handlePurgeCache = async () => {
    try {
      setErrorMsg(null);
      await props.client.purgePublicCache({
        content_sha256: purgeSha.trim(),
        reason_code: purgeReason,
      });
      setPurgeModalOpen(false);
      setPurgeSha("");
      setFeedback("指定 SHA-256 公共缓存音频切片已清理并记录审计。");
      await reload();
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    }
  };

  const primaryRoute = status?.tts_routes.find((r) => r.route_role === "PRIMARY");

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.ops.providers_cache"]}</h1>
          <p className="page-subtitle">
            调整主备语音合成通道权重、触发单路熔断，并查看 PUBLIC 与 PRIVATE 缓存状态。
          </p>
        </div>
        {isDevops ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setWeightModalOpen(true)}
          >
            {ACTION_BUTTON_COPY.proposeRoutingWeight}
          </button>
        ) : (
          <ReadOnlyRoleBadge />
        )}
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="供应商或缓存操作被拒绝" description={errorMsg} />
      ) : null}

      {feedback ? (
        <AlertBanner tone="healthy" title="治理动作已记录" description={feedback} />
      ) : null}

      <CloudDegradeControlStrip
        active={status?.cloud_degrade_active ?? false}
        isDevops={isDevops}
        regionCode={props.regionCode}
        onOpenModal={() => setDegradeModalOpen(true)}
      />

      <div className="surface-card">
        <h2 className="section-title">主备 TTS 合成通道健康度与并发对冲监控</h2>
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>供应商标识</th>
                <th>通道角色</th>
                <th className="col-num">首包延迟 P95 (ms)</th>
                <th className="col-num">合成失败率 (%)</th>
                <th className="col-num">超 T_hedge 对冲触发率 (%)</th>
                <th>熔断状态</th>
                <th>受控操作</th>
              </tr>
            </thead>
            <tbody>
              {(status?.tts_routes ?? []).map((route) => (
                <tr key={route.provider_name}>
                  <td className="mono-code">{route.provider_name}</td>
                  <td>
                    <StatusBadge
                      tone={route.route_role === "PRIMARY" ? "primary" : "neutral"}
                      code={route.route_role}
                      label={TTS_ROUTE_ROLE_LABELS[route.route_role]}
                    />
                  </td>
                  <td className="col-num">{formatMs(route.first_byte_p95_ms)}</td>
                  <td className="col-num">{formatPct(route.error_rate * 100, 2)}</td>
                  <td className="col-num">{formatPct(route.hedge_trigger_rate * 100, 1)}</td>
                  <td>
                    {route.circuit_open ? (
                      <StatusBadge tone="p0" label="已紧急熔断" />
                    ) : (
                      <StatusBadge tone="healthy" label="通道闭合健康" />
                    )}
                  </td>
                  <td>
                    {isDevops && route.route_role === "PRIMARY" ? (
                      route.circuit_open ? (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void handleCircuitBreak(false)}
                        >
                          {ACTION_BUTTON_COPY.restoreChannelRequest}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => setCircuitModalOpen(true)}
                        >
                          {ACTION_BUTTON_COPY.emergencyCircuitBreak}
                        </button>
                      )
                    ) : (
                      <span className="metric-card-sub">自动兜底 / 只读</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTableWrap>
      </div>

      <div className="dual-col-grid">
        <div className="surface-card">
          <div className="metric-card-header">
            <div>
              <h2 className="section-title">PUBLIC ({CACHE_DOMAIN_LABELS.PUBLIC})</h2>
              <p className="metric-card-sub">
                仅存储与账号无关的内容寻址合成音频切片，禁止按明文 URL 查询。
              </p>
            </div>
            {isDevops ? (
              <button type="button" className="btn" onClick={() => setPurgeModalOpen(true)}>
                {ACTION_BUTTON_COPY.purgeCacheByHash}
              </button>
            ) : null}
          </div>
          <div className="kpi-grid-4">
            <MetricCard
              title={METRIC_TITLES.public_cache_hit_ratio.title}
              valueText={formatPct(status?.public_cache.hit_rate_pct ?? 54.6)}
              subtitle={interpolateCopy(METRIC_TITLES.public_cache_hit_ratio.subtitle, {
                eta_pub_target_pct: status?.public_cache.target_hit_rate_pct ?? 50,
              })}
            />
            <MetricCard
              title={METRIC_TITLES.public_cache_storage_bytes.title}
              valueText={formatBytes(status?.public_cache.storage_used_bytes ?? 8942206976)}
              subtitle={METRIC_TITLES.public_cache_storage_bytes.subtitle}
            />
            <MetricCard
              title={METRIC_TITLES.public_loudness_norm_queue.title}
              valueText={String(status?.public_cache.lufs_archive_backlog_count ?? 14)}
              unit="条"
              subtitle={METRIC_TITLES.public_loudness_norm_queue.subtitle}
            />
          </div>
        </div>

        <div className="surface-card">
          <div className="metric-card-header">
            <div>
              <h2 className="section-title">PRIVATE ({CACHE_DOMAIN_LABELS.PRIVATE})</h2>
              <p className="metric-card-sub">
                单用户独立加密缓存对象，纯只读合规指标，物理禁止音频播放或下载。
              </p>
            </div>
            <StatusBadge tone="neutral" label="严格只读隔离" />
          </div>
          <div className="kpi-grid-4">
            <MetricCard
              title="当前活跃加密缓存对象计数"
              valueText={String(status?.private_cache.active_encrypted_objects ?? 1240)}
              unit="个"
              subtitle="密钥随 TTL 到期自动销毁"
            />
            <MetricCard
              title={METRIC_TITLES.private_cache_ttl_compliance.title}
              valueText={formatPct(status?.private_cache.ttl_destruction_compliance_pct ?? 100)}
              subtitle={interpolateCopy(METRIC_TITLES.private_cache_ttl_compliance.subtitle, {
                t_priv_ttl_min: 30,
              })}
            />
          </div>
        </div>
      </div>

      <ModalDialog
        open={degradeModalOpen}
        title={
          status?.cloud_degrade_active
            ? ACTION_BUTTON_COPY.disableCloudDegrade
            : ACTION_BUTTON_COPY.enableCloudDegrade
        }
        regionCode={props.regionCode}
        onClose={() => setDegradeModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setDegradeModalOpen(false)}>
              {ACTION_BUTTON_COPY.keepCurrentStatus}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={confirmRegionInput !== props.regionCode || incidentTicket.trim().length < 4}
              onClick={() => void handleToggleDegrade()}
            >
              {status?.cloud_degrade_active
                ? ACTION_BUTTON_COPY.disableCloudDegrade
                : ACTION_BUTTON_COPY.enableCloudDegrade}
            </button>
          </>
        }
      >
        <p className="alert-desc">
          {interpolateCopy(GATE_AND_SECURITY_COPY.cloudDegradeConfirmPrompt, {
            region_code: props.regionCode,
          })}
        </p>
        <div className="form-field">
          <label htmlFor="confirm-region-code" className="form-label">
            手动输入目标合规区域代码 ({props.regionCode})
          </label>
          <input
            id="confirm-region-code"
            className="input-control mono-code"
            value={confirmRegionInput}
            onChange={(ev) => setConfirmRegionInput(ev.target.value)}
            placeholder={props.regionCode}
          />
        </div>
        <div className="form-field">
          <label htmlFor="degrade-incident-id" className="form-label">
            关联线上故障单号
          </label>
          <input
            id="degrade-incident-id"
            className="input-control mono-code"
            value={incidentTicket}
            onChange={(ev) => setIncidentTicket(ev.target.value)}
            placeholder="例如 INC-2026-0911"
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={circuitModalOpen}
        title={ACTION_BUTTON_COPY.emergencyCircuitBreak}
        regionCode={props.regionCode}
        onClose={() => setCircuitModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setCircuitModalOpen(false)}>
              {ACTION_BUTTON_COPY.discardChanges}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={circuitReason.trim().length < 4}
              onClick={() => void handleCircuitBreak(!primaryRoute?.circuit_open)}
            >
              {ACTION_BUTTON_COPY.emergencyCircuitBreak}
            </button>
          </>
        }
      >
        <div className="form-field">
          <label htmlFor="circuit-incident-reason" className="form-label">
            紧急熔断事故单号与工程原因
          </label>
          <input
            id="circuit-incident-reason"
            className="input-control"
            value={circuitReason}
            onChange={(ev) => setCircuitReason(ev.target.value)}
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={weightModalOpen}
        title={ACTION_BUTTON_COPY.proposeRoutingWeight}
        regionCode={props.regionCode}
        onClose={() => setWeightModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setWeightModalOpen(false)}>
              {ACTION_BUTTON_COPY.discardChanges}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleSubmitRoutingWeight()}
            >
              {ACTION_BUTTON_COPY.proposeRoutingWeight}
            </button>
          </>
        }
      >
        <div className="form-field">
          <label htmlFor="primary-route-weight" className="form-label">
            主路合成通道流量比例 (%)，备路将自动分配 {100 - primaryWeight}%
          </label>
          <input
            id="primary-route-weight"
            type="number"
            min={0}
            max={100}
            className="input-control mono-code"
            value={primaryWeight}
            onChange={(ev) => setPrimaryWeight(Math.max(0, Math.min(100, Number(ev.target.value))))}
          />
        </div>
        <div className="form-field">
          <label htmlFor="routing-ticket-id" className="form-label">
            关联变更需求单号
          </label>
          <input
            id="routing-ticket-id"
            className="input-control mono-code"
            value={weightTicket}
            onChange={(ev) => setWeightTicket(ev.target.value)}
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={purgeModalOpen}
        title={ACTION_BUTTON_COPY.purgeCacheByHash}
        regionCode={props.regionCode}
        onClose={() => setPurgeModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setPurgeModalOpen(false)}>
              {ACTION_BUTTON_COPY.cancelPurge}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={!isValidSha256Hex(purgeSha.trim())}
              onClick={() => void handlePurgeCache()}
            >
              {ACTION_BUTTON_COPY.purgeCacheByHash}
            </button>
          </>
        }
      >
        <div className="form-field">
          <label htmlFor="purge-sha256" className="form-label">
            64 位小写十六进制内容寻址摘要 (Sha256Hex)
          </label>
          <input
            id="purge-sha256"
            className="input-control mono-code"
            value={purgeSha}
            onChange={(ev) => setPurgeSha(ev.target.value.toLowerCase())}
            placeholder="例如 a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"
          />
          <span className="field-hint">
            快捷填入演练摘要:{" "}
            <button
              type="button"
              className="btn"
              style={{ minHeight: "24px", padding: "2px 6px", fontSize: "11px" }}
              onClick={() =>
                setPurgeSha("a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90")
              }
            >
              填入示例 64 位 SHA-256
            </button>
          </span>
        </div>
        <div className="form-field">
          <label htmlFor="purge-reason" className="form-label">
            清理原因封闭枚举
          </label>
          <select
            id="purge-reason"
            className="select-control"
            value={purgeReason}
            onChange={(ev) => setPurgeReason(ev.target.value as PublicCachePurgeReason)}
          >
            {(Object.keys(PURGE_REASON_LABELS) as PublicCachePurgeReason[]).map((code) => (
              <option key={code} value={code}>
                {code} · {PURGE_REASON_LABELS[code]}
              </option>
            ))}
          </select>
        </div>
      </ModalDialog>
    </>
  );
}

export function DomainHealthView(props: ViewCommonProps): ReactNode {
  const [domains, setDomains] = useState<readonly DomainHealthItem[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    props.client
      .getIngestionHealth(60)
      .then((res) => {
        setErrorMsg(null);
        const sorted = res.domains.toSorted((a, b) => a.grab_success_rate - b.grab_success_rate);
        setDomains(sorted);
      })
      .catch((err: unknown) => setErrorMsg(toErrorMessage(err)));
  }, [props.client]);

  const sanitizedDomains = domains.filter((d) => validateDomainNameSanitized(d.source_domain));

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.ops.domain_health"]}</h1>
          <p className="page-subtitle">
            按主域名统计端侧抓取成功率与结构降级率，不含路径与查询参数。
          </p>
        </div>
        <ReadOnlyRoleBadge />
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="源站健康度指标加载失败" description={errorMsg} />
      ) : null}

      <AlertBanner
        tone="neutral"
        title="源站泛化主域名脱敏保护已启用"
        description="前端与后端双重校验正则 ^[a-z0-9.-]+$，物理拒绝渲染任何包含路径斜杠、查询参数或完整外链的数据行。"
      />

      <ScrollableTableWrap>
        <table className="data-table">
          <thead>
            <tr>
              <th>源站泛化主域名 (source_domain)</th>
              <th className="col-num">周期上报总次数</th>
              <th className="col-num">采集成功率 (%)</th>
              <th className="col-num">采集超时率 (%)</th>
              <th className="col-num">lineage_degraded 降级率 (%)</th>
              <th className="col-num">基线偏移量 (%)</th>
              <th>健康状态</th>
            </tr>
          </thead>
          <tbody>
            {sanitizedDomains.map((item, idx) => {
              const grabPct = item.grab_success_rate * 100;
              const timeoutPct = item.timeout_rate * 100;
              const lineagePct = item.lineage_degraded_rate * 100;
              const baselineDelta = Number((grabPct - 99.0).toFixed(1));
              return (
                <tr key={item.source_domain}>
                  <td className="mono-code">{item.source_domain}</td>
                  <td className="col-num">{(12400 - idx * 1950).toLocaleString("en-US")}</td>
                  <td className="col-num">{formatPct(grabPct, 1)}</td>
                  <td className="col-num">{formatPct(timeoutPct, 1)}</td>
                  <td className="col-num">{formatPct(lineagePct, 1)}</td>
                  <td className="col-num">
                    {baselineDelta > 0 ? `+${baselineDelta}%` : `${baselineDelta}%`}
                  </td>
                  <td>
                    {item.anomaly_alert ? (
                      <StatusBadge tone="warning" label="DOM 结构偏离预警" />
                    ) : (
                      <StatusBadge tone="healthy" label="基线正常" />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollableTableWrap>
    </>
  );
}

export function SanitizedLogsView(props: ViewCommonProps): ReactNode {
  const [serviceFilter, setServiceFilter] = useState<"" | ServiceComponentName>("");
  const [errorCodeFilter, setErrorCodeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [taskIdFilter, setTaskIdFilter] = useState("");
  const [windowHours, setWindowHours] = useState(24);
  const [records, setRecords] = useState<readonly SanitizedExceptionRecord[]>([]);
  const [selectedRecord, setSelectedRecord] = useState<SanitizedExceptionRecord | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportSuccessMsg, setExportSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isDevops = props.roles.includes("DEVOPS");

  const runSearch = useCallback(async () => {
    try {
      setErrorMsg(null);
      const endMs = Date.now();
      const startMs = Math.max(0, endMs - windowHours * 3_600_000);
      const res = await props.client.searchSanitizedLogs({
        start_epoch_ms: startMs,
        end_epoch_ms: endMs,
        ...(serviceFilter ? { service_name: serviceFilter } : {}),
        ...(errorCodeFilter.trim() ? { error_code: errorCodeFilter.trim() } : {}),
        ...(taskIdFilter.trim() ? { ephemeral_task_id: taskIdFilter.trim() } : {}),
      });
      const byStatus = statusFilter.trim()
        ? res.records.filter((r) => String(r.status_code) === statusFilter.trim())
        : res.records;
      setRecords(byStatus);
    } catch (err) {
      setErrorMsg(toErrorMessage(err));
    }
  }, [props.client, windowHours, serviceFilter, errorCodeFilter, taskIdFilter, statusFilter]);

  useEffect(() => {
    void runSearch();
  }, [runSearch]);

  const estimatedBytes = new TextEncoder().encode(JSON.stringify(records)).byteLength;
  const exceedsLimit =
    records.length > DEFAULT_GOVERNANCE_THRESHOLDS.n_log_exp_max ||
    estimatedBytes > DEFAULT_GOVERNANCE_THRESHOLDS.b_log_exp_bytes;

  const handleConfirmExport = async () => {
    try {
      setErrorMsg(null);
      const endMs = Date.now();
      const startMs = Math.max(0, endMs - windowHours * 3_600_000);
      const exported = await props.client.exportSanitizedLogs({
        start_epoch_ms: startMs,
        end_epoch_ms: endMs,
        ...(serviceFilter ? { service_name: serviceFilter } : {}),
        ...(errorCodeFilter.trim() ? { error_code: errorCodeFilter.trim() } : {}),
      });
      const blob = new Blob([JSON.stringify(exported, null, 2)], {
        type: "application/json;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${exported.export_id}_${props.regionCode}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setExportModalOpen(false);
      setExportSuccessMsg(
        `白名单日志导出完成: 单号 ${exported.export_id}，共 ${exported.record_count} 条 (${formatBytes(exported.payload_size_bytes)})，已同步追加审计记录。`,
      );
    } catch (err) {
      setExportModalOpen(false);
      setErrorMsg(toErrorMessage(err));
    }
  };

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.ops.sanitized_logs"]}</h1>
          <p className="page-subtitle">
            检索区域技术异常堆栈。采集端已剔除请求体、响应体、外链与身份标识。
          </p>
        </div>
        {isDevops ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setExportModalOpen(true)}
          >
            <Download size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{ACTION_BUTTON_COPY.exportWhitelistLogs}</span>
          </button>
        ) : (
          <ReadOnlyRoleBadge />
        )}
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="脱敏日志检索或导出失败" description={errorMsg} />
      ) : null}

      {exportSuccessMsg ? (
        <AlertBanner tone="healthy" title="白名单日志导出已归档" description={exportSuccessMsg} />
      ) : null}

      <div className="surface-card">
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="log-window-hours" className="form-label">
              检索时间跨度 (hours)
            </label>
            <select
              id="log-window-hours"
              className="select-control"
              value={windowHours}
              onChange={(ev) => setWindowHours(Number(ev.target.value))}
            >
              <option value={1}>最近 1 hours</option>
              <option value={6}>最近 6 hours</option>
              <option value={24}>最近 24 hours</option>
              <option value={168}>最近 168 hours (7 days)</option>
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="log-service-select" className="form-label">
              服务组件名
            </label>
            <select
              id="log-service-select"
              className="select-control"
              value={serviceFilter}
              onChange={(ev) => setServiceFilter(ev.target.value as "" | ServiceComponentName)}
            >
              <option value="">全部受控服务 (backend-bff / backend-orchestrator)</option>
              <option value="backend-bff">backend-bff</option>
              <option value="backend-orchestrator">backend-orchestrator</option>
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="log-err-code" className="form-label">
              标准错误枚举码
            </label>
            <input
              id="log-err-code"
              className="input-control mono-code"
              value={errorCodeFilter}
              onChange={(ev) => setErrorCodeFilter(ev.target.value)}
              placeholder="例如 TTS_PRIMARY_FIRST_CHUNK_TIMEOUT"
            />
          </div>
          <div className="form-field">
            <label htmlFor="log-status-code" className="form-label">
              HTTP / gRPC 状态码
            </label>
            <input
              id="log-status-code"
              type="number"
              className="input-control mono-code"
              value={statusFilter}
              onChange={(ev) => setStatusFilter(ev.target.value)}
              placeholder="例如 504 或 422"
            />
          </div>
          <div className="form-field">
            <label htmlFor="log-ephemeral-id" className="form-label">
              匿名任务标识 (ephemeral_task_id)
            </label>
            <input
              id="log-ephemeral-id"
              className="input-control mono-code"
              value={taskIdFilter}
              onChange={(ev) => setTaskIdFilter(ev.target.value)}
              placeholder="精确匹配 ephemeral_task_id"
            />
          </div>
        </div>
        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setServiceFilter("");
              setErrorCodeFilter("");
              setStatusFilter("");
              setTaskIdFilter("");
            }}
          >
            <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{ACTION_BUTTON_COPY.resetFilters}</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void runSearch()}>
            <Search size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{ACTION_BUTTON_COPY.searchSanitizedLogs}</span>
          </button>
        </div>
      </div>

      {records.length === 0 ? (
        <EmptyStateBox
          icon={<FileSearch size={20} strokeWidth={1.75} aria-hidden="true" />}
          title={EMPTY_STATE_COPY.sanitizedLogsEmpty.title}
          description={EMPTY_STATE_COPY.sanitizedLogsEmpty.description}
        />
      ) : (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>发生时间 (UTC)</th>
                <th>服务组件与版本</th>
                <th>匿名任务标识 (ephemeral_task_id)</th>
                <th>错误枚举码</th>
                <th className="col-num">状态码</th>
                <th className="col-num">处理耗时 (ms)</th>
                <th>白名单堆栈</th>
              </tr>
            </thead>
            <tbody>
              {records.map((rec) => (
                <tr
                  key={rec.event_id}
                  className={selectedRecord?.event_id === rec.event_id ? "is-selected" : undefined}
                >
                  <td className="mono-code">{formatEpochTimestamp(rec.occurred_at_epoch_ms)}</td>
                  <td className="mono-code">
                    {rec.service_name}@{rec.service_version}
                  </td>
                  <td>
                    <CopyableHash value={rec.ephemeral_task_id} ariaDescription="匿名任务标识" />
                  </td>
                  <td>
                    <StatusBadge tone="warning" code={rec.error_code} label="技术异常" />
                  </td>
                  <td className="col-num">{rec.status_code}</td>
                  <td className="col-num">{formatMs(rec.elapsed_ms)}</td>
                  <td>
                    <button type="button" className="btn" onClick={() => setSelectedRecord(rec)}>
                      查看源码堆栈
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTableWrap>
      )}

      <SideSheet
        open={selectedRecord !== null}
        title="脱敏异常记录只读白名单详情"
        regionCode={props.regionCode}
        onClose={() => setSelectedRecord(null)}
      >
        {selectedRecord ? (
          <>
            <AlertBanner
              tone="neutral"
              title="白名单物理裁剪已生效"
              description="请求头、请求体、响应体与内存局部变量均已在采集端丢弃，本面板仅展示安全元数据与源码行号。"
            />
            <ScrollableTableWrap>
              <table className="data-table">
                <tbody>
                  <tr>
                    <th>事件标识</th>
                    <td className="mono-code">{selectedRecord.event_id}</td>
                  </tr>
                  <tr>
                    <th>发生时间戳</th>
                    <td className="mono-code">
                      {formatEpochTimestamp(selectedRecord.occurred_at_epoch_ms)}
                    </td>
                  </tr>
                  <tr>
                    <th>受控合规区域</th>
                    <td className="mono-code">{selectedRecord.region_code}</td>
                  </tr>
                  <tr>
                    <th>服务组件与版本</th>
                    <td className="mono-code">
                      {selectedRecord.service_name} ({selectedRecord.service_version})
                    </td>
                  </tr>
                  <tr>
                    <th>ephemeral_task_id</th>
                    <td className="mono-code">{selectedRecord.ephemeral_task_id}</td>
                  </tr>
                  <tr>
                    <th>错误枚举码</th>
                    <td className="mono-code">{selectedRecord.error_code}</td>
                  </tr>
                  <tr>
                    <th>请求处理耗时 (ms)</th>
                    <td className="mono-code">{formatMs(selectedRecord.elapsed_ms)}</td>
                  </tr>
                </tbody>
              </table>
            </ScrollableTableWrap>
            <h3 className="metric-card-title">纯源码相对路径调用栈 (stack_frames)</h3>
            <ScrollableTableWrap>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>源码相对路径 (module_file)</th>
                    <th className="col-num">行号 (line_number)</th>
                    <th>符号名 (symbol_name)</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedRecord.stack_frames.map((frame) => (
                    <tr key={`${frame.module_file}:${frame.line_number}`}>
                      <td className="mono-code">{frame.module_file}</td>
                      <td className="col-num">{frame.line_number}</td>
                      <td className="mono-code">{frame.symbol_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTableWrap>
          </>
        ) : null}
      </SideSheet>

      <ModalDialog
        open={exportModalOpen}
        title={ACTION_BUTTON_COPY.exportWhitelistLogs}
        regionCode={props.regionCode}
        onClose={() => setExportModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setExportModalOpen(false)}>
              {ACTION_BUTTON_COPY.cancelExport}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={exceedsLimit || records.length === 0}
              onClick={() => void handleConfirmExport()}
            >
              <Lock size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{ACTION_BUTTON_COPY.exportWhitelistLogs}</span>
            </button>
          </>
        }
      >
        <p className="alert-desc">
          {interpolateCopy(GATE_AND_SECURITY_COPY.logExportModalNotice, {
            region_code: props.regionCode,
            w_ops_audit_days: DEFAULT_GOVERNANCE_THRESHOLDS.w_ops_audit_days,
          })}
        </p>
        <div className="kpi-grid-4">
          <MetricCard
            title="当前匹配记录条数"
            valueText={String(records.length)}
            unit="条"
            subtitle={`单次允许上限: ${DEFAULT_GOVERNANCE_THRESHOLDS.n_log_exp_max} 条`}
          />
          <MetricCard
            title="预估导出体积 (Bytes)"
            valueText={formatBytes(estimatedBytes)}
            subtitle={`单次允许上限: ${formatBytes(DEFAULT_GOVERNANCE_THRESHOLDS.b_log_exp_bytes)}`}
          />
        </div>
        {exceedsLimit ? (
          <AlertBanner
            tone="p0"
            title="超出导出配额硬上限"
            description={interpolateCopy(GATE_AND_SECURITY_COPY.logExportLimitExceeded, {
              matched_count: records.length,
              estimated_bytes: estimatedBytes,
              n_log_exp_max: DEFAULT_GOVERNANCE_THRESHOLDS.n_log_exp_max,
              b_log_exp_bytes: DEFAULT_GOVERNANCE_THRESHOLDS.b_log_exp_bytes,
            })}
          />
        ) : null}
        <div className="field-hint">
          <ShieldAlert
            size={14}
            strokeWidth={1.75}
            aria-hidden="true"
            style={{ verticalAlign: "text-bottom", marginRight: "4px" }}
          />
          导出文件严格遵循 contracts/admin/sanitized_log_export.schema.json 白名单定义。
        </div>
      </ModalDialog>
    </>
  );
}
