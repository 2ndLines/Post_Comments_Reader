import {
  CheckCircle2,
  FlaskConical,
  History,
  Lock,
  OctagonAlert,
  Play,
  RotateCcw,
  Send,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import {
  ConfidenceIntervalBar,
  HorizontalDistributionCard,
  LinearQuantileChart,
  ParamDiffTable,
} from "../components/governance-charts";
import {
  AlertBanner,
  CopyableHash,
  EmptyStateBox,
  MetricCard,
  ModalDialog,
  ReadOnlyRoleBadge,
  ScrollableTableWrap,
  SideSheet,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  UnitNumberInput,
} from "../components/ui-primitives";
import {
  ACTION_BUTTON_COPY,
  DENSITY_TIER_LABELS,
  DIRECTOR_MODE_LABELS,
  EMPTY_STATE_COPY,
  EXPERIMENT_STATUS_LABELS,
  GATE_AND_SECURITY_COPY,
  METRIC_TITLES,
  NAV_ITEM_LABELS,
  PER_POST_OVERRIDE_LABELS,
  RUNTIME_PARAM_LABELS,
  formatEpochTimestamp,
  formatMs,
  formatPct,
  formatSec,
  interpolateCopy,
} from "../protocols/copy-dict";
import {
  DEFAULT_GOVERNANCE_THRESHOLDS,
  DEFAULT_RUNTIME_PARAMS,
  RUNTIME_PARAM_FIELD_SPECS,
  cloneRuntimeParams,
  computeRuntimeParamsDiff,
  evaluateGoldenEvalPreview,
  readParamValueBySpec,
  updateRuntimeParamByPath,
  validateRuntimeParams,
} from "../protocols/invariants";
import { EXPERIMENT_WHITELIST_FIELDS, canEditRuntimeParamField } from "../protocols/rbac-nav";
import type {
  AbExperimentItem,
  ProductBehaviorInsightsResponse,
  RuntimeParamGroupKey,
  RuntimeParamSnapshotMeta,
  RuntimeParams,
} from "../protocols/types";
import type { ViewCommonProps } from "./ops-views";

function toProdErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "产品与参数服务请求处理失败";
}

export function ListeningBehaviorView(props: ViewCommonProps): ReactNode {
  const [insights, setInsights] = useState<ProductBehaviorInsightsResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    props.client
      .getBehaviorInsights("2026-11-01", "2026-11-20")
      .then((res) => {
        setErrorMsg(null);
        setInsights(res);
      })
      .catch((err: unknown) => setErrorMsg(toProdErrorMessage(err)));
  }, [props.client]);

  const data = insights ?? {
    overall_completion_rate_pct: 71.4,
    target_completion_rate_pct: 68.0,
    post_body_early_skip_pct: 11.8,
    comment_mid_skip_pct: 16.8,
    rewind_trigger_rate_pct: 22.5,
    offline_fallback_play_pct: 3.4,
    density_distribution: { brief_pct: 24.0, standard_pct: 58.5, deep_pct: 17.5 },
    director_mode_distribution: [
      { director_mode: "ROUNDTABLE", share_pct: 41.2, completion_rate_pct: 74.8 },
      { director_mode: "SOLO_RADIO", share_pct: 26.4, completion_rate_pct: 69.5 },
      { director_mode: "FIRESIDE", share_pct: 16.1, completion_rate_pct: 73.1 },
      { director_mode: "RAPID_FIRE", share_pct: 10.8, completion_rate_pct: 66.2 },
      { director_mode: "CROWDSOURCED_LIST", share_pct: 5.5, completion_rate_pct: 70.9 },
    ],
  };

  const deltaVsTarget = (
    data.overall_completion_rate_pct - data.target_completion_rate_pct
  ).toFixed(1);

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.product.listening"]}</h1>
          <p className="page-subtitle">
            基于不含正文的脱敏事件，统计分段完播率与导播偏好枚举分布。
          </p>
        </div>
        <ReadOnlyRoleBadge />
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="收听行为洞察加载失败" description={errorMsg} />
      ) : null}

      <div className="kpi-grid-5">
        <MetricCard
          title={METRIC_TITLES.prodSessionCompletionRate}
          valueText={formatPct(data.overall_completion_rate_pct)}
          subtitle={`目标完播率基准: ${formatPct(data.target_completion_rate_pct)} (差值 +${deltaVsTarget}%)`}
        />
        <MetricCard
          title={METRIC_TITLES.prodPostBodySkipRate}
          valueText={formatPct(data.post_body_early_skip_pct)}
          subtitle="含 VIDEO_TRANSCRIPT 阶段离开比例"
        />
        <MetricCard
          title="COMMENT 序列中段跳过率 (%)"
          valueText={formatPct(data.comment_mid_skip_pct)}
          subtitle="网友评论播报中段主动切帖率"
        />
        <MetricCard
          title={METRIC_TITLES.prodRewindTriggerFreq}
          valueText="0.42"
          unit="次/会话"
          subtitle={`触发会话占比: ${formatPct(data.rewind_trigger_rate_pct)} (步进 15 sec)`}
        />
        <MetricCard
          title="弱网或离线本机语音接力占比 (%)"
          valueText={formatPct(data.offline_fallback_play_pct)}
          subtitle="无网或中途切换本机合成比例"
        />
      </div>

      <LinearQuantileChart
        title="播报序列归一化进度在线留存曲线 (%)"
        subtitle="进度 25% 处为 POST_BODY 转入 COMMENT 阶段平均边界，红线为目标完播率基准"
        unit="%"
        thresholdValue={data.target_completion_rate_pct}
        points={[
          { label: "0% 起播", p50: 100, p95: 100 },
          { label: "25% 转评论", p50: 88.2, p95: 90.4 },
          { label: "50% 中段", p50: 79.5, p95: 82.1 },
          { label: "75% 后段", p50: 74.0, p95: 76.8 },
          { label: "100% 完播", p50: 69.8, p95: data.overall_completion_rate_pct },
        ]}
      />

      <div className="dual-col-grid">
        <HorizontalDistributionCard
          title="DirectorMode 导播模式选配占比与完播率 (%)"
          subtitle="纯封闭枚举选配，零自由文本提示词输入"
          items={data.director_mode_distribution.map((m) => ({
            code: m.director_mode,
            label: DIRECTOR_MODE_LABELS[m.director_mode],
            sharePct: m.share_pct,
            secondaryText: `完播率 ${formatPct(m.completion_rate_pct)}`,
          }))}
        />

        <HorizontalDistributionCard
          title="DensityTier 与 PerPostOverride 封闭策略分布 (%)"
          subtitle="倍速 1.25x 占比 44.2% | 观点反转加权开关开启率 31.6%"
          items={[
            {
              code: "BRIEF",
              label: DENSITY_TIER_LABELS.BRIEF,
              sharePct: data.density_distribution.brief_pct,
            },
            {
              code: "STANDARD",
              label: DENSITY_TIER_LABELS.STANDARD,
              sharePct: data.density_distribution.standard_pct,
            },
            {
              code: "DEEP",
              label: DENSITY_TIER_LABELS.DEEP,
              sharePct: data.density_distribution.deep_pct,
            },
            {
              code: "AUTO",
              label: PER_POST_OVERRIDE_LABELS.AUTO,
              sharePct: 79.4,
            },
            {
              code: "ORIGINAL_AUDIO",
              label: PER_POST_OVERRIDE_LABELS.ORIGINAL_AUDIO,
              sharePct: 12.1,
            },
          ]}
        />
      </div>

      <div className="surface-card">
        <h2 className="section-title">高频导播偏好封闭枚举组合交叉表现矩阵</h2>
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>导播枚举组合 (DirectorMode + DensityTier + PerPostOverride)</th>
                <th className="col-num">有效会话占比 (%)</th>
                <th className="col-num">平均收听时长 (sec)</th>
                <th className="col-num">整体完播率 (%)</th>
                <th className="col-num">次周留存率 (%)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="mono-code">ROUNDTABLE + STANDARD + AUTO</td>
                <td className="col-num">28.6%</td>
                <td className="col-num">{formatSec(214)}</td>
                <td className="col-num">75.4%</td>
                <td className="col-num">63.2%</td>
              </tr>
              <tr>
                <td className="mono-code">SOLO_RADIO + BRIEF + AUTO</td>
                <td className="col-num">15.2%</td>
                <td className="col-num">{formatSec(98)}</td>
                <td className="col-num">81.1%</td>
                <td className="col-num">58.9%</td>
              </tr>
              <tr>
                <td className="mono-code">FIRESIDE + DEEP + TRANSLATED_ONLY</td>
                <td className="col-num">9.4%</td>
                <td className="col-num">{formatSec(362)}</td>
                <td className="col-num">72.8%</td>
                <td className="col-num">67.5%</td>
              </tr>
            </tbody>
          </table>
        </ScrollableTableWrap>
      </div>
    </>
  );
}

const PARAM_GROUP_TITLES: Record<RuntimeParamGroupKey, string> = {
  selection: "selection · 评论密度条数边界",
  ingestion: "ingestion · 采集抓取与体积阈值",
  reranker: "reranker · 重排权重与过滤阈值",
  synthesis: "synthesis · 声线对冲与响度归档",
  client_limits: "client_limits · 客户端内存与磁盘上限",
  commercial: "commercial · 商业配额与公平使用上限",
};

function RuntimeParamGroupForm(props: {
  readonly group: RuntimeParamGroupKey;
  readonly draft: RuntimeParams;
  readonly roles: ViewCommonProps["roles"];
  readonly violationByField: ReadonlyMap<string, string>;
  readonly onUpdateDraft: (next: RuntimeParams) => void;
}): ReactNode {
  const specs = RUNTIME_PARAM_FIELD_SPECS.filter((s) => s.group === props.group);
  const anyEditable = specs.some((s) => canEditRuntimeParamField(props.roles, s.group, s.field));

  return (
    <div className="surface-card">
      <div className="metric-card-header">
        <h2 className="section-title">{PARAM_GROUP_TITLES[props.group]}</h2>
        {anyEditable ? (
          <StatusBadge tone="primary" label="当前角色允许编辑本组受控数值字段" />
        ) : (
          <StatusBadge tone="neutral" label="当前角色只读" />
        )}
      </div>
      <div className="form-grid">
        {specs.map((spec) => {
          const editable = canEditRuntimeParamField(props.roles, spec.group, spec.field);
          const meta = RUNTIME_PARAM_LABELS[spec.path];
          return (
            <UnitNumberInput
              key={spec.path}
              label={meta?.label ?? spec.field}
              codeName={spec.field}
              value={readParamValueBySpec(props.draft, spec)}
              unit={spec.unit}
              step={spec.step}
              {...(spec.min !== undefined ? { min: spec.min } : {})}
              {...(spec.max !== undefined ? { max: spec.max } : {})}
              readOnly={!editable}
              hint={meta?.hint ?? ""}
              {...(props.violationByField.has(spec.path)
                ? { errorMessage: props.violationByField.get(spec.path) ?? "" }
                : {})}
              onChange={(val) =>
                props.onUpdateDraft(updateRuntimeParamByPath(props.draft, spec, val))
              }
            />
          );
        })}
      </div>
    </div>
  );
}

function collectFieldViolationMap(
  violations: ReturnType<typeof validateRuntimeParams>["violations"],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const v of violations) {
    for (const p of v.fieldPaths) {
      if (!map.has(p)) map.set(p, v.message);
    }
  }
  return map;
}

function GoldenEvalStatusNotice(props: {
  readonly status: "IDLE" | "PASSED" | "FAILED";
  readonly failureReason: string | null;
  readonly requiresGoldenEval: boolean;
}): ReactNode {
  if (props.status === "PASSED") {
    return (
      <AlertBanner
        tone="healthy"
        title="离线黄金评测集回归门禁已通过 (eval/fixtures/golden_suite.json)"
        description="重排忠实度达标 | 相邻与父子发言人零声线碰撞计数: 0 次 | 首包延迟预估 P95: 1,160 ms (门禁 <= 1,500 ms)。"
      />
    );
  }
  if (props.status === "FAILED") {
    return (
      <AlertBanner
        tone="p0"
        title="离线黄金评测集回归阻断"
        description={interpolateCopy(GATE_AND_SECURITY_COPY.goldenGateRejected, {
          failed_gate_names: props.failureReason ?? "黄金评测集安全门禁回归失败",
        })}
      />
    );
  }
  if (props.requiresGoldenEval) {
    return (
      <div className="metric-card-sub">
        检测到 selection / reranker / synthesis 参数修改，请先点击「
        {ACTION_BUTTON_COPY.runGoldenGateEval}」后再提交审批。
      </div>
    );
  }
  return null;
}

export function RuntimeParamsView(props: ViewCommonProps): ReactNode {
  const [activeVersionSeq, setActiveVersionSeq] = useState(1);
  const [activeParams, setActiveParams] = useState<RuntimeParams>(() =>
    cloneRuntimeParams(DEFAULT_RUNTIME_PARAMS),
  );
  const [draftParams, setDraftParams] = useState<RuntimeParams>(() =>
    cloneRuntimeParams(DEFAULT_RUNTIME_PARAMS),
  );
  const [history, setHistory] = useState<readonly RuntimeParamSnapshotMeta[]>([]);
  const [goldenStatus, setGoldenStatus] = useState<"IDLE" | "PASSED" | "FAILED">("IDLE");
  const [goldenFailureReason, setGoldenFailureReason] = useState<string | null>(null);
  const [historySheetOpen, setHistorySheetOpen] = useState(false);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [changeReason, setChangeReason] = useState("SLO_LATENCY_TUNING");
  const [ticketRef, setTicketRef] = useState("CFG-2026-205");
  const [submitBanner, setSubmitBanner] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadParams = useCallback(async () => {
    try {
      setErrorMsg(null);
      const res = await props.client.getRuntimeParams();
      setActiveVersionSeq(res.active_version_seq);
      setActiveParams(res.active_params);
      setDraftParams(cloneRuntimeParams(res.active_params));
      setHistory(res.history);
      setGoldenStatus("IDLE");
      setGoldenFailureReason(null);
    } catch (err) {
      setErrorMsg(toProdErrorMessage(err));
    }
  }, [props.client]);

  useEffect(() => {
    void loadParams();
  }, [loadParams]);

  const validation = validateRuntimeParams(draftParams);
  const diffs = computeRuntimeParamsDiff(activeParams, draftParams);
  const requiresGoldenEval = diffs.some(
    (d) => d.group === "selection" || d.group === "reranker" || d.group === "synthesis",
  );
  const violationMap = collectFieldViolationMap(validation.violations);

  const runGoldenCheck = () => {
    if (!validation.valid) return;
    const evalRes = evaluateGoldenEvalPreview(draftParams);
    setGoldenFailureReason(evalRes.reason);
    setGoldenStatus(evalRes.passed ? "PASSED" : "FAILED");
  };

  const canOpenDiffSubmit =
    validation.valid && diffs.length > 0 && (!requiresGoldenEval || goldenStatus === "PASSED");

  const handleSubmitApproval = async () => {
    try {
      setErrorMsg(null);
      const created = await props.client.submitChangeRequest({
        request_kind: "RUNTIME_PARAMS",
        ticket_ref_id: `${changeReason}:${ticketRef.trim()}`,
        after_payload: draftParams,
      });
      setDiffModalOpen(false);
      setSubmitBanner(
        `动态运行时参数变更单 ${created.request_id} 已通过前置校验并进入异人复核审批台。可切换演示角色为 APPROVER 执行复核生效。`,
      );
    } catch (err) {
      setDiffModalOpen(false);
      setErrorMsg(toProdErrorMessage(err));
    }
  };

  const handleProposeRollback = () => {
    setDraftParams(cloneRuntimeParams(DEFAULT_RUNTIME_PARAMS));
    setHistorySheetOpen(false);
    setGoldenFailureReason(null);
    setGoldenStatus("PASSED");
    setDiffModalOpen(true);
  };

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.product.runtime_params"]}</h1>
          <p className="page-subtitle">
            修改 contracts/runtime_params.schema.json
            定义的运行参数。提交前执行数学约束校验、黄金评测集验证与异人复核。
          </p>
        </div>
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" }}>
          <StatusBadge tone="healthy" code={`v${activeVersionSeq}`} label="当前线上生效参数版本" />
          <button type="button" className="btn" onClick={() => setHistorySheetOpen(true)}>
            <History size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>查看生效版本历史</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setDraftParams(cloneRuntimeParams(activeParams));
              setGoldenStatus("IDLE");
            }}
          >
            <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{ACTION_BUTTON_COPY.restoreActiveValues}</span>
          </button>
        </div>
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="运行时参数变更被门禁拒绝" description={errorMsg} />
      ) : null}

      {submitBanner ? (
        <AlertBanner
          tone="pending"
          title="参数变更申请已排队等待异人复核"
          description={submitBanner}
          action={
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => props.onNavigate("/governance/approvals")}
            >
              前往异人复核审批台
            </button>
          }
        />
      ) : null}

      <Tabs defaultValue="selection">
        <TabsList ariaLabel="动态运行时参数六大分组">
          {(Object.keys(PARAM_GROUP_TITLES) as RuntimeParamGroupKey[]).map((gk) => (
            <TabsTrigger key={gk} value={gk}>
              {PARAM_GROUP_TITLES[gk]}
            </TabsTrigger>
          ))}
        </TabsList>

        {(Object.keys(PARAM_GROUP_TITLES) as RuntimeParamGroupKey[]).map((gk) => (
          <TabsContent key={gk} value={gk}>
            <RuntimeParamGroupForm
              group={gk}
              draft={draftParams}
              roles={props.roles}
              violationByField={violationMap}
              onUpdateDraft={(next) => {
                setDraftParams(next);
                setGoldenStatus("IDLE");
              }}
            />
          </TabsContent>
        ))}
      </Tabs>

      <div className="surface-card" aria-live="polite">
        <div className="page-header-row" style={{ alignItems: "center" }}>
          <div>
            <h2 className="section-title">多级前置自动校验门禁与差异提审面板</h2>
            <p className="metric-card-sub">
              步骤 1: Schema 与跨字段数学不等式校验 | 步骤 2: 离线黄金评测集回归 | 步骤 3: 字段级
              Diff 提审
            </p>
          </div>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn"
              disabled={!validation.valid || diffs.length === 0}
              onClick={runGoldenCheck}
            >
              <Play size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{ACTION_BUTTON_COPY.runGoldenGateEval}</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canOpenDiffSubmit}
              onClick={() => setDiffModalOpen(true)}
            >
              <Send size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{ACTION_BUTTON_COPY.previewDiffAndSubmit}</span>
            </button>
          </div>
        </div>

        <div className="kpi-grid-4">
          {validation.checklist.map((item) => (
            <div
              key={item.id}
              className={item.passed ? "surface-card" : "surface-card surface-card--p0"}
              style={{ padding: "10px 12px" }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                {item.passed ? (
                  <CheckCircle2
                    size={16}
                    strokeWidth={1.75}
                    color="var(--status-healthy-border)"
                    aria-hidden="true"
                  />
                ) : (
                  <OctagonAlert
                    size={16}
                    strokeWidth={1.75}
                    color="var(--status-p0-critical-border)"
                    aria-hidden="true"
                  />
                )}
                <span className="mono-code">{item.formula}</span>
              </div>
              {!item.passed ? <span className="field-error">{item.detailMessage}</span> : null}
            </div>
          ))}
        </div>

        <GoldenEvalStatusNotice
          status={goldenStatus}
          failureReason={goldenFailureReason}
          requiresGoldenEval={requiresGoldenEval}
        />

        <ParamDiffTable activeVersionSeq={activeVersionSeq} diffs={diffs} />
      </div>

      <ModalDialog
        open={diffModalOpen}
        title={ACTION_BUTTON_COPY.previewDiffAndSubmit}
        regionCode={props.regionCode}
        onClose={() => setDiffModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setDiffModalOpen(false)}>
              {ACTION_BUTTON_COPY.discardChanges}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!validation.valid || diffs.length === 0 || ticketRef.trim().length < 4}
              onClick={() => void handleSubmitApproval()}
            >
              {ACTION_BUTTON_COPY.previewDiffAndSubmit}
            </button>
          </>
        }
      >
        <ParamDiffTable activeVersionSeq={activeVersionSeq} diffs={diffs} />
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="param-change-reason" className="form-label">
              封闭变更事由枚举
            </label>
            <select
              id="param-change-reason"
              className="select-control mono-code"
              value={changeReason}
              onChange={(ev) => setChangeReason(ev.target.value)}
            >
              <option value="SLO_LATENCY_TUNING">SLO_LATENCY_TUNING · 首包时延与对冲调优</option>
              <option value="RERANKER_QUALITY_ITERATION">
                RERANKER_QUALITY_ITERATION · 重排质量优化
              </option>
              <option value="COMMERCIAL_QUOTA_ADJUST">
                COMMERCIAL_QUOTA_ADJUST · 商业配额精算调整
              </option>
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="param-ticket-ref" className="form-label">
              关联需求单号或工单号
            </label>
            <input
              id="param-ticket-ref"
              className="input-control mono-code"
              value={ticketRef}
              onChange={(ev) => setTicketRef(ev.target.value)}
            />
          </div>
        </div>
      </ModalDialog>

      <SideSheet
        open={historySheetOpen}
        title="区域生效参数历史快照与原子回滚"
        regionCode={props.regionCode}
        onClose={() => setHistorySheetOpen(false)}
      >
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>版本序号</th>
                <th>快照摘要 (Sha256Hex)</th>
                <th>来源审批单</th>
                <th>激活时间</th>
                <th>回滚操作</th>
              </tr>
            </thead>
            <tbody>
              {history.map((snap) => (
                <tr key={snap.snapshot_id}>
                  <td className="mono-code">v{snap.version_seq}</td>
                  <td>
                    <CopyableHash value={snap.params_sha256} ariaDescription="参数快照 SHA-256" />
                  </td>
                  <td className="mono-code">{snap.source_request_id}</td>
                  <td className="mono-code">{formatEpochTimestamp(snap.activated_at_epoch_ms)}</td>
                  <td>
                    <button type="button" className="btn" onClick={handleProposeRollback}>
                      {ACTION_BUTTON_COPY.proposeRollbackToVersion}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTableWrap>
      </SideSheet>
    </>
  );
}

interface SignificanceRow {
  readonly metricTitle: string;
  readonly controlText: string;
  readonly treatmentText: string;
  readonly deltaText: string;
  readonly ciText: string;
  readonly ciLow: number;
  readonly ciHigh: number;
  readonly point: number;
  readonly pValue: string;
  readonly degraded: boolean;
  readonly badgeTone: "healthy" | "warning" | "p0";
  readonly badgeLabel: string;
}

function formatSignedPct(val: number): string {
  return val >= 0 ? `+${val}%` : `${val}%`;
}

function buildPrimaryOutcomeRows(
  exp: AbExperimentItem,
  compDelta: number,
  degraded: boolean,
): readonly SignificanceRow[] {
  const listenPoint = degraded ? -6.1 : 9.1;
  return [
    {
      metricTitle: METRIC_TITLES.prodSessionCompletionRate,
      controlText: formatPct(exp.control_completion_rate_pct),
      treatmentText: formatPct(exp.treatment_completion_rate_pct),
      deltaText: formatSignedPct(compDelta),
      ciText: `[${(compDelta - 1.1).toFixed(1)}%, ${(compDelta + 1.1).toFixed(1)}%]`,
      ciLow: compDelta - 1.1,
      ciHigh: compDelta + 1.1,
      point: compDelta,
      pValue: "0.0042",
      degraded: compDelta < 0,
      badgeTone: compDelta > 0 ? "healthy" : "warning",
      badgeLabel: compDelta > 0 ? "显著正向提升" : "完播下降",
    },
    {
      metricTitle: METRIC_TITLES.prodExpAvgListenSec,
      controlText: formatSec(198),
      treatmentText: formatSec(degraded ? 186 : 216),
      deltaText: formatSignedPct(listenPoint),
      ciText: degraded ? "[-9.2%, -3.0%]" : "[+5.4%, +12.8%]",
      ciLow: degraded ? -9.2 : 5.4,
      ciHigh: degraded ? -3.0 : 12.8,
      point: listenPoint,
      pValue: "0.0089",
      degraded,
      badgeTone: degraded ? "warning" : "healthy",
      badgeLabel: degraded ? "负向波动" : "显著提升",
    },
  ];
}

function buildGuardrailRows(
  exp: AbExperimentItem,
  ttfaDelta: number,
  degraded: boolean,
): readonly SignificanceRow[] {
  const ttfaUpper = Math.max(2.5, ttfaDelta + 2.0);
  const skipPoint = degraded ? 3.3 : -0.7;
  return [
    {
      metricTitle: "首包出声延迟护栏 P95 (ms)",
      controlText: formatMs(exp.control_ttfa_p95_ms),
      treatmentText: formatMs(exp.treatment_ttfa_p95_ms),
      deltaText: formatSignedPct(ttfaDelta),
      ciText: `[+0.2%, +${ttfaUpper.toFixed(1)}%]`,
      ciLow: 0.2,
      ciHigh: ttfaUpper,
      point: ttfaDelta,
      pValue: degraded ? "0.0003" : "0.4120",
      degraded,
      badgeTone: degraded ? "p0" : "healthy",
      badgeLabel: degraded ? "护栏显著劣化" : "护栏平稳无退化",
    },
    {
      metricTitle: "主动切帖率护栏 (%)",
      controlText: "12.1%",
      treatmentText: degraded ? "15.4%" : "11.4%",
      deltaText: formatSignedPct(skipPoint),
      ciText: "[-1.8%, +0.4%]",
      ciLow: -1.8,
      ciHigh: 0.4,
      point: skipPoint,
      pValue: "0.2910",
      degraded,
      badgeTone: "healthy",
      badgeLabel: "护栏正常",
    },
    {
      metricTitle: "单会话平均估算算力成本 (USD)",
      controlText: "0.0084 USD",
      treatmentText: "0.0085 USD",
      deltaText: "+1.2%",
      ciText: "[-0.5%, +2.9%]",
      ciLow: -0.5,
      ciHigh: 2.9,
      point: 1.2,
      pValue: "0.3640",
      degraded: false,
      badgeTone: "healthy",
      badgeLabel: "成本中性",
    },
  ];
}

function buildSignificanceRows(exp: AbExperimentItem): readonly SignificanceRow[] {
  const ttfaDelta = Number(
    (
      ((exp.treatment_ttfa_p95_ms - exp.control_ttfa_p95_ms) / exp.control_ttfa_p95_ms) *
      100
    ).toFixed(1),
  );
  const compDelta = Number(
    (exp.treatment_completion_rate_pct - exp.control_completion_rate_pct).toFixed(1),
  );
  const degraded = exp.treatment_ttfa_p95_ms > 1400;
  return [
    ...buildPrimaryOutcomeRows(exp, compDelta, degraded),
    ...buildGuardrailRows(exp, ttfaDelta, degraded),
  ];
}

function ExperimentSignificancePanel(props: {
  readonly experiment: AbExperimentItem;
  readonly isPm: boolean;
  readonly onPromote: () => void;
  readonly onStop: () => void;
}): ReactNode {
  const guardrailDegraded = props.experiment.treatment_ttfa_p95_ms > 1400;
  const rows = buildSignificanceRows(props.experiment);

  return (
    <div className="surface-card">
      <div className="page-header-row" style={{ alignItems: "center" }}>
        <div>
          <h2 className="section-title">
            实验统计显著性对比表: {props.experiment.experiment_name}
          </h2>
          <p className="metric-card-sub">
            实验编码: {props.experiment.experiment_id} | 分桶层: {props.experiment.layer_key} |
            流量占比: {formatPct(props.experiment.traffic_allocation_pct)}
          </p>
        </div>
        {props.isPm ? (
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button type="button" className="btn btn-danger" onClick={props.onStop}>
              {ACTION_BUTTON_COPY.proposeStopExperiment}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={guardrailDegraded}
              onClick={props.onPromote}
            >
              {ACTION_BUTTON_COPY.proposePromoteWinner}
            </button>
          </div>
        ) : null}
      </div>

      {guardrailDegraded ? (
        <AlertBanner
          tone="p0"
          title="护栏指标统计显著退化，已阻断一键转全量"
          description={`实验组首包出声延迟 P95 升至 ${formatMs(props.experiment.treatment_ttfa_p95_ms)}，超出安全护栏基线，仅允许申请关停并回退对照组。`}
        />
      ) : null}

      <ScrollableTableWrap>
        <table className="data-table">
          <thead>
            <tr>
              <th>核心评估与护栏指标 (含物理单位)</th>
              <th className="col-num">基准对照组均值 (n=18,400)</th>
              <th className="col-num">实验组均值 (n=4,600)</th>
              <th className="col-num">相对/绝对变化</th>
              <th className="col-num">95% 置信区间</th>
              <th>置信误差棒</th>
              <th className="col-num">双侧 p-value</th>
              <th>统计结论</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.metricTitle}>
                <td>{row.metricTitle}</td>
                <td className="col-num">{row.controlText}</td>
                <td className="col-num">{row.treatmentText}</td>
                <td className="col-num">{row.deltaText}</td>
                <td className="col-num">{row.ciText}</td>
                <td>
                  <ConfidenceIntervalBar
                    ciLowPct={row.ciLow}
                    ciHighPct={row.ciHigh}
                    pointPct={row.point}
                    degraded={row.degraded}
                  />
                </td>
                <td className="col-num">{row.pValue}</td>
                <td>
                  <StatusBadge tone={row.badgeTone} label={row.badgeLabel} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTableWrap>
    </div>
  );
}

function buildExperimentTreatmentParams(
  baseParams: RuntimeParams,
  targetFieldPath: string,
  targetVal: number,
): RuntimeParams {
  const spec = RUNTIME_PARAM_FIELD_SPECS.find((s) => s.path === targetFieldPath);
  if (!spec) {
    return cloneRuntimeParams(baseParams);
  }
  return updateRuntimeParamByPath(baseParams, spec, targetVal);
}

export function AbExperimentsView(props: ViewCommonProps): ReactNode {
  const [experiments, setExperiments] = useState<readonly AbExperimentItem[]>([]);
  const [activeParams, setActiveParams] = useState<RuntimeParams>(() =>
    cloneRuntimeParams(DEFAULT_RUNTIME_PARAMS),
  );
  const [selectedExpId, setSelectedExpId] = useState<string>("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expName, setExpName] = useState("BRIEF 准入阈值微调实验 (theta_brief=0.48)");
  const [layerKey, setLayerKey] = useState("reranker_weights");
  const [targetField, setTargetField] = useState<string>(
    EXPERIMENT_WHITELIST_FIELDS[4] ?? "reranker.theta_brief",
  );
  const [targetVal, setTargetVal] = useState(0.48);
  const [trafficPct, setTrafficPct] = useState(15);
  const [ticketRef, setTicketRef] = useState("EXP-2026-077");
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isPm = props.roles.includes("PM");

  const reload = useCallback(async () => {
    try {
      setErrorMsg(null);
      const [expRes, paramRes] = await Promise.all([
        props.client.getAbExperiments(),
        props.client.getRuntimeParams(),
      ]);
      setExperiments(expRes.experiments);
      setActiveParams(paramRes.active_params);
      if (expRes.experiments[0] && !selectedExpId) {
        setSelectedExpId(expRes.experiments[0].experiment_id);
      }
    } catch (err) {
      setErrorMsg(toProdErrorMessage(err));
    }
  }, [props.client, selectedExpId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const overTrafficCap =
    trafficPct > DEFAULT_GOVERNANCE_THRESHOLDS.alpha_exp_max || trafficPct <= 0;
  const activeExp =
    experiments.find((e) => e.experiment_id === selectedExpId) ?? experiments[0] ?? null;

  const handleCreateExperiment = async () => {
    try {
      setErrorMsg(null);
      const controlParams = cloneRuntimeParams(activeParams);
      const treatmentParams = buildExperimentTreatmentParams(activeParams, targetField, targetVal);
      const req = await props.client.submitChangeRequest({
        request_kind: "AB_EXPERIMENT",
        ticket_ref_id: ticketRef,
        after_payload: {
          experiment_name: expName.trim(),
          layer_key: layerKey,
          traffic_allocation_pct: trafficPct,
          control_params: controlParams,
          treatment_params: treatmentParams,
        },
      });
      setDrawerOpen(false);
      setBannerMsg(`新建参数对照实验申请单据 ${req.request_id} 已提交至异人复核审批台。`);
    } catch (err) {
      setErrorMsg(toProdErrorMessage(err));
    }
  };

  const handlePromoteOrRevert = async (targetRuntimeParams: RuntimeParams, label: string) => {
    try {
      setErrorMsg(null);
      const req = await props.client.submitChangeRequest({
        request_kind: "RUNTIME_PARAMS",
        ticket_ref_id: ticketRef,
        after_payload: targetRuntimeParams,
      });
      setBannerMsg(`${label}参数变更单 ${req.request_id} 已提交至异人复核审批台。`);
    } catch (err) {
      setErrorMsg(toProdErrorMessage(err));
    }
  };

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.product.ab_experiments"]}</h1>
          <p className="page-subtitle">
            配置白名单数值参数的在线 A/B 分桶实验，单组流量上限{" "}
            {DEFAULT_GOVERNANCE_THRESHOLDS.alpha_exp_max}%。
          </p>
        </div>
        {isPm ? (
          <button type="button" className="btn btn-primary" onClick={() => setDrawerOpen(true)}>
            <FlaskConical size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{ACTION_BUTTON_COPY.submitExperimentRequest}</span>
          </button>
        ) : (
          <ReadOnlyRoleBadge />
        )}
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="实验操作被门禁拦截" description={errorMsg} />
      ) : null}

      {bannerMsg ? (
        <AlertBanner tone="pending" title="实验变更申请已进入审批流" description={bannerMsg} />
      ) : null}

      {experiments.length === 0 ? (
        <EmptyStateBox
          icon={<FlaskConical size={20} strokeWidth={1.75} aria-hidden="true" />}
          title={EMPTY_STATE_COPY.experimentsEmpty.title}
          description={interpolateCopy(EMPTY_STATE_COPY.experimentsEmpty.description, {
            region_code: props.regionCode,
          })}
        />
      ) : (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>实验编码</th>
                <th>实验名称</th>
                <th>互斥分桶层 (layer_key)</th>
                <th className="col-num">实验组流量占比 (%)</th>
                <th className="col-num">累计运行时长</th>
                <th>运行状态</th>
                <th>详情对比</th>
              </tr>
            </thead>
            <tbody>
              {experiments.map((exp, idx) => (
                <tr key={exp.experiment_id}>
                  <td className="mono-code">{exp.experiment_id}</td>
                  <td>{exp.experiment_name}</td>
                  <td className="mono-code">{exp.layer_key}</td>
                  <td className="col-num">{formatPct(exp.traffic_allocation_pct)}</td>
                  <td className="col-num">
                    {idx === 0 ? "96 hours (4 days)" : "48 hours (2 days)"}
                  </td>
                  <td>
                    <StatusBadge
                      tone={exp.experiment_status === "RUNNING" ? "healthy" : "warning"}
                      code={exp.experiment_status}
                      label={EXPERIMENT_STATUS_LABELS[exp.experiment_status]}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setSelectedExpId(exp.experiment_id)}
                    >
                      查看显著性报表
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTableWrap>
      )}

      {activeExp ? (
        <ExperimentSignificancePanel
          experiment={activeExp}
          isPm={isPm}
          onPromote={() => {
            const promoted = cloneRuntimeParams(activeParams);
            promoted.reranker = { ...promoted.reranker, w_d: 0.4, w_u: 0.3 };
            void handlePromoteOrRevert(promoted, "胜出实验转全量");
          }}
          onStop={() => {
            void handlePromoteOrRevert(cloneRuntimeParams(activeParams), "关停实验回退对照组");
          }}
        />
      ) : null}

      <SideSheet
        open={drawerOpen}
        title={ACTION_BUTTON_COPY.submitExperimentRequest}
        regionCode={props.regionCode}
        onClose={() => setDrawerOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setDrawerOpen(false)}>
              {ACTION_BUTTON_COPY.backToExperimentList}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={overTrafficCap || expName.trim().length < 2}
              onClick={() => void handleCreateExperiment()}
            >
              {ACTION_BUTTON_COPY.submitExperimentRequest}
            </button>
          </>
        }
      >
        <div className="form-field">
          <label htmlFor="exp-name-input" className="form-label">
            实验名称
          </label>
          <input
            id="exp-name-input"
            className="input-control"
            value={expName}
            onChange={(ev) => setExpName(ev.target.value)}
          />
        </div>
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="exp-layer-select" className="form-label">
              互斥分桶实验层
            </label>
            <select
              id="exp-layer-select"
              className="select-control mono-code"
              value={layerKey}
              onChange={(ev) => setLayerKey(ev.target.value)}
            >
              <option value="reranker_weights">reranker_weights (剩余容量 80%)</option>
              <option value="prosody_pauses">prosody_pauses (剩余容量 100%)</option>
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="exp-param-select" className="form-label">
              受控白名单实验参数字段
            </label>
            <select
              id="exp-param-select"
              className="select-control mono-code"
              value={targetField}
              onChange={(ev) => setTargetField(ev.target.value)}
            >
              {EXPERIMENT_WHITELIST_FIELDS.map((fieldPath) => (
                <option key={fieldPath} value={fieldPath}>
                  {fieldPath} · {RUNTIME_PARAM_LABELS[fieldPath]?.label ?? fieldPath}
                </option>
              ))}
            </select>
          </div>
          <UnitNumberInput
            label="实验组目标参数值"
            value={targetVal}
            unit={targetField.endsWith("_ms") ? "ms" : "系数"}
            step={targetField.endsWith("_ms") ? 10 : 0.02}
            onChange={setTargetVal}
          />
          <UnitNumberInput
            label="实验组线上流量分配比例"
            value={trafficPct}
            unit="%"
            min={1}
            max={DEFAULT_GOVERNANCE_THRESHOLDS.alpha_exp_max}
            hint={`单实验组最大允许上限: ${DEFAULT_GOVERNANCE_THRESHOLDS.alpha_exp_max}%`}
            {...(overTrafficCap
              ? {
                  errorMessage: interpolateCopy(
                    GATE_AND_SECURITY_COPY.experimentTrafficCapExceeded,
                    { alpha_exp_max: DEFAULT_GOVERNANCE_THRESHOLDS.alpha_exp_max },
                  ),
                }
              : {})}
            onChange={setTrafficPct}
          />
        </div>
        <div className="form-field">
          <label htmlFor="exp-ticket-input" className="form-label">
            关联产品需求单号
          </label>
          <input
            id="exp-ticket-input"
            className="input-control mono-code"
            value={ticketRef}
            onChange={(ev) => setTicketRef(ev.target.value)}
          />
        </div>
        <div className="field-hint">
          <Lock
            size={13}
            strokeWidth={1.75}
            aria-hidden="true"
            style={{ verticalAlign: "text-bottom", marginRight: "4px" }}
          />
          实验参数严格限制在封闭数值白名单内，禁止注入任何自定义提示词字符串。
        </div>
      </SideSheet>
    </>
  );
}
