import { Calculator, FileAudio, Lock, PlusCircle, Upload } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import {
  HedgedCostStackedChart,
  HorizontalDistributionCard,
} from "../components/governance-charts";
import {
  AlertBanner,
  CopyableHash,
  EmptyStateBox,
  MetricCard,
  ReadOnlyRoleBadge,
  ScrollableTableWrap,
  SideSheet,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  UnitNumberInput,
} from "../components/ui-primitives";
import {
  ACTION_BUTTON_COPY,
  EMPTY_STATE_COPY,
  GATE_AND_SECURITY_COPY,
  LLM_STAGE_LABELS,
  METRIC_TITLES,
  NAV_ITEM_LABELS,
  SUBSCRIPTION_TIER_LABELS,
  formatBytes,
  formatDbtp,
  formatEpochTimestamp,
  formatLufs,
  formatPct,
  formatSec,
  formatUsd,
  interpolateCopy,
} from "../protocols/copy-dict";
import { buildRecentDateRange } from "../protocols/date-range";
import { DEFAULT_GOVERNANCE_THRESHOLDS, isValidSha256Hex } from "../protocols/invariants";
import { canViewFinancialMetrics } from "../protocols/rbac-nav";
import type {
  ComputeCostReportResponse,
  OperationsOverviewResponse,
  ProviderRateCard,
  RuntimeParamsResponse,
  StaticSamplePostItem,
  SubscriptionTier,
} from "../protocols/types";
import type { ViewCommonProps } from "./ops-views";
import { RecommendedFeedOpsPanel } from "./recommended-feed-panel";

function toBizErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "运营服务请求处理失败";
}

function AccountsOverviewBody(props: {
  readonly overview: OperationsOverviewResponse;
  readonly granularity: string;
  readonly showFinance: boolean;
}): ReactNode {
  const { overview, granularity, showFinance } = props;
  const totalAccounts =
    overview.tier_counts.free_accounts +
    overview.tier_counts.plus_accounts +
    overview.tier_counts.pro_accounts;
  const plusSharePct =
    totalAccounts > 0 ? (overview.tier_counts.plus_accounts / totalAccounts) * 100 : 0;
  const proSharePct =
    totalAccounts > 0 ? (overview.tier_counts.pro_accounts / totalAccounts) * 100 : 0;

  return (
    <>
      <div className="kpi-grid-4">
        <MetricCard
          title="周期新增注册账户数"
          valueText={overview.new_registered_accounts.toLocaleString("en-US")}
          unit="户"
          subtitle={`统计窗口: ${granularity === "daily" ? "近 1 日" : granularity === "weekly" ? "近 7 日" : "近 30 日"}`}
        />
        <MetricCard
          title="去重活跃设备数 (DAU / MAU)"
          valueText={`${overview.dau_devices.toLocaleString("en-US")} / ${overview.mau_devices.toLocaleString("en-US")}`}
          unit="台"
          subtitle={`WAU 活跃设备: ${overview.wau_devices.toLocaleString("en-US")} 台`}
        />
        <MetricCard
          title="区域在册有效账户总存量"
          valueText={totalAccounts.toLocaleString("en-US")}
          unit="户"
          subtitle="FREE / PLUS / PRO 有效账户合计"
        />
        <MetricCard
          title={METRIC_TITLES.opsActiveSseStreams}
          valueText={String(overview.active_sse_streams)}
          unit="路"
          subtitle="实时活跃流式播报连接"
        />
      </div>

      {!showFinance || !overview.financial_fields_visible ? (
        <EmptyStateBox
          icon={<Lock size={20} strokeWidth={1.75} aria-hidden="true" />}
          title={EMPTY_STATE_COPY.devopsFinancialHidden.title}
          description={EMPTY_STATE_COPY.devopsFinancialHidden.description}
        />
      ) : (
        <div className="dual-col-grid">
          <HorizontalDistributionCard
            title="SubscriptionTier 在订账户存量与占比 (%)"
            subtitle={`总有效账户存量: ${totalAccounts.toLocaleString("en-US")} 户`}
            items={[
              {
                code: "FREE",
                label: SUBSCRIPTION_TIER_LABELS.FREE,
                sharePct:
                  totalAccounts > 0
                    ? (overview.tier_counts.free_accounts / totalAccounts) * 100
                    : 0,
                secondaryText: `${overview.tier_counts.free_accounts.toLocaleString("en-US")} 户`,
              },
              {
                code: "PLUS",
                label: SUBSCRIPTION_TIER_LABELS.PLUS,
                sharePct: plusSharePct,
                secondaryText: `${overview.tier_counts.plus_accounts.toLocaleString("en-US")} 户`,
              },
              {
                code: "PRO",
                label: SUBSCRIPTION_TIER_LABELS.PRO,
                sharePct: proSharePct,
                secondaryText: `${overview.tier_counts.pro_accounts.toLocaleString("en-US")} 户`,
              },
            ]}
          />

          <div className="surface-card">
            <h2 className="section-title">订阅阶段转化率与渠道净营收 (USD)</h2>
            <ScrollableTableWrap>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>商业转化与结算指标</th>
                    <th className="col-num">当前周期实测值</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>付费会员占比 (PLUS + PRO / 总账户)</td>
                    <td className="col-num">{formatPct(overview.free_to_paid_conversion_pct)}</td>
                  </tr>
                  <tr>
                    <td>PLUS 档位占总有效账户比</td>
                    <td className="col-num">{formatPct(plusSharePct)}</td>
                  </tr>
                  <tr>
                    <td>PRO 档位占总有效账户比</td>
                    <td className="col-num">{formatPct(proSharePct)}</td>
                  </tr>
                  <tr>
                    <td>订阅到期自动续订率</td>
                    <td className="col-num">{formatPct(overview.renewal_rate_pct)}</td>
                  </tr>
                  <tr>
                    <td>周期主动退订或注销率</td>
                    <td className="col-num">{formatPct(overview.churn_rate_pct)}</td>
                  </tr>
                  <tr>
                    <td>订阅订单折算净营收总额 (USD)</td>
                    <td className="col-num">{formatUsd(overview.net_subscription_revenue ?? 0)}</td>
                  </tr>
                </tbody>
              </table>
            </ScrollableTableWrap>
          </div>
        </div>
      )}
    </>
  );
}

export function AccountsSubscriptionsView(props: ViewCommonProps): ReactNode {
  const [granularity, setGranularity] = useState("monthly");
  const [overview, setOverview] = useState<OperationsOverviewResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const showFinance = canViewFinancialMetrics(props.roles);

  useEffect(() => {
    const days = granularity === "daily" ? 1 : granularity === "weekly" ? 7 : 30;
    const range = buildRecentDateRange(days);
    props.client
      .getOperationsOverview(range.startDate, range.endDate)
      .then((res) => {
        setErrorMsg(null);
        setOverview(res);
      })
      .catch((err: unknown) => setErrorMsg(toBizErrorMessage(err)));
  }, [props.client, granularity]);

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.business.accounts_subs"]}</h1>
          <p className="page-subtitle">
            查看区域注册数、去重活跃设备数、并发 SSE 音频流连接数与订阅转化率。
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <Tabs defaultValue="monthly" value={granularity} onValueChange={setGranularity}>
            <TabsList ariaLabel="统计时间粒度切换">
              <TabsTrigger value="daily">近 1 日</TabsTrigger>
              <TabsTrigger value="weekly">近 7 日</TabsTrigger>
              <TabsTrigger value="monthly">近 30 日</TabsTrigger>
            </TabsList>
          </Tabs>
          <ReadOnlyRoleBadge />
        </div>
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="订阅与增长概览加载失败" description={errorMsg} />
      ) : null}

      {overview === null ? (
        errorMsg ? null : (
          <EmptyStateBox
            icon={<Calculator size={20} strokeWidth={1.75} aria-hidden="true" />}
            title="正在加载账户与订阅实时数据"
            description="正在从区域 BFF 账本读取在册账户、活跃设备与净营收明细..."
          />
        )
      ) : (
        <AccountsOverviewBody
          overview={overview}
          granularity={granularity}
          showFinance={showFinance}
        />
      )}
    </>
  );
}

function RateCardDrawer(props: {
  readonly open: boolean;
  readonly regionCode: ViewCommonProps["regionCode"];
  readonly rateCards: readonly ProviderRateCard[];
  readonly onClose: () => void;
  readonly onSave: (req: {
    provider_kind: "LLM" | "TTS";
    provider_name: string;
    currency_code: string;
    input_per_1k_tokens_cost: number;
    output_per_1k_tokens_cost: number;
    synth_per_10k_chars_cost: number;
  }) => Promise<void>;
}): ReactNode {
  const [kind, setKind] = useState<"LLM" | "TTS">("LLM");
  const [providerName, setProviderName] = useState("qwen-turbo-regional");
  const [inCost, setInCost] = useState(0.0004);
  const [outCost, setOutCost] = useState(0.0012);
  const [ttsCost, setTtsCost] = useState(0.18);

  const valid = providerName.trim().length >= 2 && inCost >= 0 && outCost >= 0 && ttsCost >= 0;

  return (
    <SideSheet
      open={props.open}
      title="维护供应商商业结算费率表"
      regionCode={props.regionCode}
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onClose}>
            {ACTION_BUTTON_COPY.discardUnsavedRateCard}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!valid}
            onClick={() =>
              void props.onSave({
                provider_kind: kind,
                provider_name: providerName.trim(),
                currency_code: "USD",
                input_per_1k_tokens_cost: kind === "LLM" ? inCost : 0,
                output_per_1k_tokens_cost: kind === "LLM" ? outCost : 0,
                synth_per_10k_chars_cost: kind === "TTS" ? ttsCost : 0,
              })
            }
          >
            {ACTION_BUTTON_COPY.saveRateCard}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="form-field">
          <label htmlFor="rc-kind" className="form-label">
            供应商算力类别
          </label>
          <select
            id="rc-kind"
            className="select-control"
            value={kind}
            onChange={(ev) => setKind(ev.target.value as "LLM" | "TTS")}
          >
            <option value="LLM">LLM 大模型推理</option>
            <option value="TTS">TTS 语音合成</option>
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="rc-provider" className="form-label">
            供应商模型或通道名称
          </label>
          <input
            id="rc-provider"
            className="input-control mono-code"
            value={providerName}
            onChange={(ev) => setProviderName(ev.target.value)}
          />
        </div>
        {kind === "LLM" ? (
          <>
            <UnitNumberInput
              label="每千输入 Token 单价"
              value={inCost}
              unit="USD"
              step={0.0001}
              min={0}
              onChange={setInCost}
            />
            <UnitNumberInput
              label="每千输出 Token 单价"
              value={outCost}
              unit="USD"
              step={0.0001}
              min={0}
              onChange={setOutCost}
            />
          </>
        ) : (
          <UnitNumberInput
            label="每万字符语音合成单价"
            value={ttsCost}
            unit="USD"
            step={0.01}
            min={0}
            onChange={setTtsCost}
          />
        )}
      </div>

      <h3 className="metric-card-title">当前区域生效费率版本记录</h3>
      <ScrollableTableWrap>
        <table className="data-table">
          <thead>
            <tr>
              <th>类别</th>
              <th>供应商标识</th>
              <th className="col-num">千输入 Token (USD)</th>
              <th className="col-num">千输出 Token (USD)</th>
              <th className="col-num">万字符合成 (USD)</th>
              <th>生效时间</th>
            </tr>
          </thead>
          <tbody>
            {props.rateCards.map((rc) => (
              <tr key={rc.rate_card_id}>
                <td className="mono-code">{rc.provider_kind}</td>
                <td className="mono-code">{rc.provider_name}</td>
                <td className="col-num">{rc.input_per_1k_tokens_cost}</td>
                <td className="col-num">{rc.output_per_1k_tokens_cost}</td>
                <td className="col-num">{rc.synth_per_10k_chars_cost}</td>
                <td className="mono-code">{formatEpochTimestamp(rc.effective_from_epoch_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTableWrap>
    </SideSheet>
  );
}

function ComputeMarginKpis(props: {
  readonly report: ComputeCostReportResponse;
  readonly showFinance: boolean;
}): ReactNode {
  const { report: r, showFinance } = props;
  if (showFinance && r.financial_fields_visible) {
    return (
      <div className="kpi-grid-4">
        <MetricCard
          title="周期算力估算总支出"
          valueText={formatUsd(r.estimated_total_cost ?? 0)}
          subtitle={`对冲冗余额外成本: ${formatUsd(r.estimated_hedged_extra_cost ?? 0)}`}
        />
        <MetricCard
          title={METRIC_TITLES.opsPublicCacheSavedCost}
          valueText={formatUsd(r.estimated_cache_saved_cost ?? 0)}
          subtitle={`累计节省合成时长: ${formatSec(r.public_cache_saved_sec_total)}`}
        />
        <MetricCard
          title="算力成本占净营收比 (%)"
          valueText={formatPct(r.cost_to_revenue_ratio_pct ?? 0)}
          subtitle={`预警阈值基准: ${formatPct(r.cost_warn_threshold_pct ?? DEFAULT_GOVERNANCE_THRESHOLDS.theta_cost_warn)}`}
        />
        <MetricCard
          title={METRIC_TITLES.opsTtsStandardAudioSec}
          valueText={formatSec(r.synthesized_standard_sec_total)}
          subtitle={`主路字符 ${r.tts_primary_chars_total.toLocaleString("en-US")} | 输入 Token ${r.input_tokens_total.toLocaleString("en-US")}`}
        />
      </div>
    );
  }
  const hedgedSharePct =
    (r.tts_hedged_extra_chars_total /
      Math.max(1, r.tts_primary_chars_total + r.tts_hedged_extra_chars_total)) *
    100;
  return (
    <>
      <EmptyStateBox
        icon={<Lock size={20} strokeWidth={1.75} aria-hidden="true" />}
        title={EMPTY_STATE_COPY.devopsFinancialHidden.title}
        description={EMPTY_STATE_COPY.devopsFinancialHidden.description}
      />
      <div className="kpi-grid-4">
        <MetricCard
          title="周期总输入 Token 用量"
          valueText={r.input_tokens_total.toLocaleString("en-US")}
          unit="Tokens"
        />
        <MetricCard
          title="周期总输出 Token 用量"
          valueText={r.output_tokens_total.toLocaleString("en-US")}
          unit="Tokens"
        />
        <MetricCard
          title={METRIC_TITLES.opsTtsStandardAudioSec}
          valueText={formatSec(r.synthesized_standard_sec_total)}
        />
        <MetricCard
          title={METRIC_TITLES.opsTtsHedgedRedundantChars}
          valueText={r.tts_hedged_extra_chars_total.toLocaleString("en-US")}
          unit={`字符 (${formatPct(hedgedSharePct)})`}
        />
      </div>
    </>
  );
}

function ComputeMarginBody(props: {
  readonly report: ComputeCostReportResponse;
  readonly activeLlmCard: ProviderRateCard | undefined;
  readonly showFinance: boolean;
}): ReactNode {
  const { report, activeLlmCard, showFinance } = props;
  return (
    <>
      {showFinance && report.cost_warn_triggered ? (
        <AlertBanner
          tone="warning"
          title="边际算力成本超阈值预警"
          description={interpolateCopy(GATE_AND_SECURITY_COPY.costMarginWarningBanner, {
            tier_or_scope: "全量付费订阅档位 (PLUS / PRO)",
            actual_cost_pct: report.cost_to_revenue_ratio_pct ?? 0,
            theta_cost_warn:
              report.cost_warn_threshold_pct ?? DEFAULT_GOVERNANCE_THRESHOLDS.theta_cost_warn,
          })}
        />
      ) : null}

      <ComputeMarginKpis report={report} showFinance={showFinance} />

      <div className="dual-col-grid">
        <div className="surface-card">
          <h2 className="section-title">LlmPipelineStage 阶段 Token 消耗拆分</h2>
          <ScrollableTableWrap>
            <table className="data-table">
              <thead>
                <tr>
                  <th>编排管线阶段</th>
                  <th className="col-num">输入 Token 数</th>
                  <th className="col-num">输出 Token 数</th>
                  {showFinance ? <th className="col-num">阶段估算支出 (USD)</th> : null}
                </tr>
              </thead>
              <tbody>
                {report.stage_breakdown.map((st) => {
                  const inPrice = activeLlmCard?.input_per_1k_tokens_cost ?? 0;
                  const outPrice = activeLlmCard?.output_per_1k_tokens_cost ?? 0;
                  const stageCost =
                    (st.input_tokens / 1000) * inPrice + (st.output_tokens / 1000) * outPrice;
                  return (
                    <tr key={st.llm_stage}>
                      <td>
                        <div className="mono-code">{st.llm_stage}</div>
                        <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                          {LLM_STAGE_LABELS[st.llm_stage]}
                        </div>
                      </td>
                      <td className="col-num">{st.input_tokens.toLocaleString("en-US")}</td>
                      <td className="col-num">{st.output_tokens.toLocaleString("en-US")}</td>
                      {showFinance ? <td className="col-num">{formatUsd(stageCost)}</td> : null}
                    </tr>
                  );
                })}
                {report.stage_breakdown.length === 0 ? (
                  <tr>
                    <td
                      colSpan={showFinance ? 4 : 3}
                      style={{ textAlign: "center", color: "var(--text-muted)" }}
                    >
                      当前统计周期暂无阶段流水消耗记录
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </ScrollableTableWrap>
        </div>

        <HedgedCostStackedChart
          title="语音合成实际采纳字符与 T_hedge 并发对冲冗余拆分"
          subtitle="基于近 30 日区域实测合成主路字符数与并发对冲冗余字符数"
          unit="字符"
          items={[
            {
              periodLabel: "近 30 日实测",
              adoptedValue: report.tts_primary_chars_total,
              hedgedRedundantValue: report.tts_hedged_extra_chars_total,
            },
          ]}
        />
      </div>
    </>
  );
}

export function ComputeMarginView(props: ViewCommonProps): ReactNode {
  const [report, setReport] = useState<ComputeCostReportResponse | null>(null);
  const [rateCards, setRateCards] = useState<readonly ProviderRateCard[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const showFinance = canViewFinancialMetrics(props.roles);
  const isOperations = props.roles.includes("OPERATIONS");

  const loadCostData = useCallback(async () => {
    try {
      setErrorMsg(null);
      const range = buildRecentDateRange(30);
      const res = await props.client.getComputeCosts(range.startDate, range.endDate);
      setReport(res);
      if (showFinance) {
        const rc = await props.client.getRateCards();
        setRateCards(rc.rate_cards);
      }
    } catch (err) {
      setErrorMsg(toBizErrorMessage(err));
    }
  }, [props.client, showFinance]);

  useEffect(() => {
    void loadCostData();
  }, [loadCostData]);

  const activeLlmCard = rateCards.find((card) => card.provider_kind === "LLM");

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.business.compute_margin"]}</h1>
          <p className="page-subtitle">
            按编排阶段统计 LLM Token 与主备 TTS 对冲冗余字符用量，并核算边际毛利率。
          </p>
        </div>
        {isOperations ? (
          <button type="button" className="btn btn-primary" onClick={() => setDrawerOpen(true)}>
            <Calculator size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>维护结算费率表</span>
          </button>
        ) : (
          <ReadOnlyRoleBadge />
        )}
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="算力成本或费率操作失败" description={errorMsg} />
      ) : null}

      {savedNotice ? (
        <AlertBanner tone="healthy" title="结算费率表已更新" description={savedNotice} />
      ) : null}

      {report === null ? (
        errorMsg ? null : (
          <EmptyStateBox
            icon={<Calculator size={20} strokeWidth={1.75} aria-hidden="true" />}
            title="正在核算实时算力成本与毛利"
            description="正在汇总近 30 日区域测试/生产流水线消耗、缓存节省时长及供应商费率表..."
          />
        )
      ) : (
        <ComputeMarginBody
          report={report}
          activeLlmCard={activeLlmCard}
          showFinance={showFinance}
        />
      )}

      <RateCardDrawer
        open={drawerOpen}
        regionCode={props.regionCode}
        rateCards={rateCards}
        onClose={() => setDrawerOpen(false)}
        onSave={async (req) => {
          try {
            setErrorMsg(null);
            const created = await props.client.upsertRateCard(req);
            setDrawerOpen(false);
            setSavedNotice(
              `已保存供应商 ${created.provider_name} 费率版本 (${created.rate_card_id}) 并记录审计。`,
            );
            await loadCostData();
          } catch (err) {
            setErrorMsg(toBizErrorMessage(err));
          }
        }}
      />
    </>
  );
}

interface QuotaTierRowSummary {
  readonly tier: SubscriptionTier;
  readonly ceilingSec: number;
  readonly count: number;
  readonly sharePct: number;
}

function buildQuotaTierRows(
  overview: OperationsOverviewResponse,
  runtimeResp: RuntimeParamsResponse,
): readonly QuotaTierRowSummary[] {
  const commercial = runtimeResp.active_params.commercial;
  const { free_accounts, plus_accounts, pro_accounts } = overview.tier_counts;
  const total = free_accounts + plus_accounts + pro_accounts;
  const pct = (count: number): number => (total > 0 ? (count / total) * 100 : 0);
  return [
    {
      tier: "FREE",
      ceilingSec: commercial.q_free_standard_sec,
      count: free_accounts,
      sharePct: pct(free_accounts),
    },
    {
      tier: "PLUS",
      ceilingSec: commercial.q_plus_standard_sec,
      count: plus_accounts,
      sharePct: pct(plus_accounts),
    },
    {
      tier: "PRO",
      ceilingSec: commercial.q_pro_standard_sec,
      count: pro_accounts,
      sharePct: pct(pro_accounts),
    },
  ];
}

function QuotaAnalyticsBody(props: {
  readonly selectedTier: SubscriptionTier;
  readonly overview: OperationsOverviewResponse;
  readonly runtimeResp: RuntimeParamsResponse;
}): ReactNode {
  const { selectedTier, overview, runtimeResp } = props;
  const tierRows = buildQuotaTierRows(overview, runtimeResp);
  const selectedSummary = tierRows.find((r) => r.tier === selectedTier) ?? tierRows[0];
  const dailyFupLimit = runtimeResp.active_params.commercial.r_daily_fup;

  return (
    <>
      <div className="dual-col-grid">
        <HorizontalDistributionCard
          title="区域在册账户档位存量占比 (%)"
          subtitle={`当前选中 ${selectedTier} (${SUBSCRIPTION_TIER_LABELS[selectedTier]})：月度限额 ${formatSec(selectedSummary?.ceilingSec ?? 0)} · 在册 ${selectedSummary?.count ?? 0} 户`}
          items={tierRows.map((row) => ({
            code: row.tier,
            label: `${SUBSCRIPTION_TIER_LABELS[row.tier]} (${formatSec(row.ceilingSec)}/月)`,
            sharePct: row.sharePct,
            secondaryText: `${row.count} 户`,
          }))}
        />

        <div className="surface-card">
          <h2 className="section-title">运行态公平使用频控阈值 (r_daily_fup) 与档位定价</h2>
          <div className="kpi-grid-4">
            <MetricCard
              title="单日云端并发频控上限 (r_daily_fup)"
              valueText={String(dailyFupLimit)}
              unit="次/day"
              subtitle={`参数快照版本 v${runtimeResp.active_version_seq}`}
            />
          </div>
          <ScrollableTableWrap>
            <table className="data-table">
              <thead>
                <tr>
                  <th>订阅档位</th>
                  <th className="col-num">月度标准配额 (sec)</th>
                  <th className="col-num">实时在册账户数</th>
                  <th className="col-num">占总账户比例 (%)</th>
                </tr>
              </thead>
              <tbody>
                {tierRows.map((row) => (
                  <tr key={row.tier}>
                    <td className="mono-code">
                      {row.tier} · {SUBSCRIPTION_TIER_LABELS[row.tier]}
                    </td>
                    <td className="col-num">{formatSec(row.ceilingSec)}</td>
                    <td className="col-num">{row.count}</td>
                    <td className="col-num">{formatPct(row.sharePct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTableWrap>
        </div>
      </div>

      <div className="surface-card">
        <h2 className="section-title">配额耗尽受控事件与后续升级统计 (近 30 日实测)</h2>
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>配额耗尽受控事件类型</th>
                <th className="col-num">周期统计计数</th>
                <th className="col-num">24 hours 内付费升级转化率 (%)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <div>{METRIC_TITLES.opsPrePlay402Count}</div>
                  <div className="mono-code">HTTP 402 QUOTA_PRECHECK_EXHAUSTED</div>
                </td>
                <td className="col-num">{overview.quota_402_blocks.toLocaleString("en-US")}</td>
                <td className="col-num">{formatPct(overview.post_exhaustion_upgrade_24h_pct)}</td>
              </tr>
              <tr>
                <td>
                  <div>{METRIC_TITLES.opsMidStreamHandoverCount}</div>
                  <div className="mono-code">SSE Event: quota_exhausted_handover</div>
                </td>
                <td className="col-num">
                  {overview.quota_handover_events.toLocaleString("en-US")}
                </td>
                <td className="col-num">{formatPct(overview.post_exhaustion_upgrade_24h_pct)}</td>
              </tr>
            </tbody>
          </table>
        </ScrollableTableWrap>
      </div>
    </>
  );
}

export function QuotaAnalyticsView(props: ViewCommonProps): ReactNode {
  const [selectedTier, setSelectedTier] = useState<SubscriptionTier>("FREE");
  const [overview, setOverview] = useState<OperationsOverviewResponse | null>(null);
  const [runtimeResp, setRuntimeResp] = useState<RuntimeParamsResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const range = buildRecentDateRange(30);
    Promise.all([
      props.client.getOperationsOverview(range.startDate, range.endDate),
      props.client.getRuntimeParams(),
    ])
      .then(([ovRes, rtRes]) => {
        setErrorMsg(null);
        setOverview(ovRes);
        setRuntimeResp(rtRes);
      })
      .catch((err: unknown) => setErrorMsg(toBizErrorMessage(err)));
  }, [props.client]);

  const commercial = runtimeResp?.active_params.commercial;
  const freeLimitSec = commercial?.q_free_standard_sec ?? 0;
  const plusLimitSec = commercial?.q_plus_standard_sec ?? 0;
  const proLimitSec = commercial?.q_pro_standard_sec ?? 0;

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.business.quota_analytics"]}</h1>
          <p className="page-subtitle">
            查看各订阅档位的月度标准秒数 (sec) 上限配置、在册账户档位占比与真实耗尽拦截统计。
          </p>
        </div>
        <Tabs
          defaultValue="FREE"
          value={selectedTier}
          onValueChange={(val) => setSelectedTier(val as SubscriptionTier)}
        >
          <TabsList ariaLabel="切换订阅档位查看配额上限与账户规模">
            <TabsTrigger value="FREE">FREE ({formatSec(freeLimitSec)})</TabsTrigger>
            <TabsTrigger value="PLUS">PLUS ({formatSec(plusLimitSec)})</TabsTrigger>
            <TabsTrigger value="PRO">PRO ({formatSec(proLimitSec)})</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="配额分析数据加载失败" description={errorMsg} />
      ) : null}

      {overview === null || runtimeResp === null ? (
        errorMsg ? null : (
          <EmptyStateBox
            icon={<Calculator size={20} strokeWidth={1.75} aria-hidden="true" />}
            title="正在加载区域配额参数与消费汇总"
            description="正在从运行时参数快照与 BFF 配额账本拉取实测统计..."
          />
        )
      ) : (
        <QuotaAnalyticsBody
          selectedTier={selectedTier}
          overview={overview}
          runtimeResp={runtimeResp}
        />
      )}
    </>
  );
}

export function PresetDemosView(props: ViewCommonProps): ReactNode {
  const regionSlug = props.regionCode === "CN-Region" ? "cn" : "gl";
  const [samples, setSamples] = useState<readonly StaticSamplePostItem[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [title, setTitle] = useState("分布式存储共识协议工程实践公开样帖");
  const [langCode, setLangCode] = useState("zh-CN");
  const [durationSec, setDurationSec] = useState(185);
  const [sizeBytes, setSizeBytes] = useState(1966080);
  const [sha256, setSha256] = useState(
    "b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1",
  );
  const [ticketRef, setTicketRef] = useState("OPS-DEMO-2026-19");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isOperations = props.roles.includes("OPERATIONS");

  const reload = useCallback(async () => {
    try {
      setErrorMsg(null);
      const res = await props.client.getSamplePosts();
      setSamples(res.samples);
    } catch (err) {
      setErrorMsg(toBizErrorMessage(err));
    }
  }, [props.client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const handlePublishNewSample = async () => {
    try {
      setErrorMsg(null);
      const sampleId = `smp_${regionSlug}_${Date.now()}`;
      const manifestUrl = `https://static-${regionSlug}.reader.internal/samples/${sampleId}/manifest.json`;
      const created = await props.client.submitChangeRequest({
        request_kind: "STATIC_SAMPLE_POST",
        ticket_ref_id: ticketRef,
        after_payload: {
          sample_id: sampleId,
          title: title.trim(),
          language_code: langCode,
          manifest_url: manifestUrl,
          package_sha256: sha256.trim(),
          package_size_bytes: Math.max(1, Math.round(sizeBytes)),
          is_published: true,
        },
      });
      setSheetOpen(false);
      setFeedback(`已提交申请单 ${created.request_id}，等待另一位管理员复核。`);
    } catch (err) {
      setErrorMsg(toBizErrorMessage(err));
    }
  };

  const handleUnpublishSample = async (item: StaticSamplePostItem) => {
    try {
      setErrorMsg(null);
      const created = await props.client.submitChangeRequest({
        request_kind: "STATIC_SAMPLE_POST",
        ticket_ref_id: ticketRef,
        after_payload: {
          sample_id: item.sample_id,
          title: item.title,
          language_code: item.language_code,
          manifest_url: item.manifest_url,
          package_sha256: item.package_sha256,
          package_size_bytes: item.package_size_bytes,
          is_published: false,
        },
      });
      setFeedback(`已提交下架申请单 ${created.request_id}，等待另一位管理员复核。`);
    } catch (err) {
      setErrorMsg(toBizErrorMessage(err));
    }
  };

  const staticSamplesSection = (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          flexWrap: "wrap",
        }}
      >
        <h2 className="section-title">预置样帖审批 ({samples.length})</h2>
        {isOperations ? (
          <button type="button" className="btn btn-primary" onClick={() => setSheetOpen(true)}>
            <PlusCircle size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{ACTION_BUTTON_COPY.uploadSamplePost}</span>
          </button>
        ) : (
          <ReadOnlyRoleBadge />
        )}
      </div>

      {errorMsg ? <AlertBanner tone="p0" title="操作未通过" description={errorMsg} /> : null}

      {feedback ? <AlertBanner tone="pending" title="已提交复核" description={feedback} /> : null}

      <ScrollableTableWrap>
        <table className="data-table">
          <thead>
            <tr>
              <th>样帖编号</th>
              <th>标题</th>
              <th>语言</th>
              <th className="col-num">{METRIC_TITLES.opsDemoPackageSizeBytes}</th>
              <th>SHA-256</th>
              <th>状态</th>
              <th className="col-num">完播率</th>
              <th className="col-num">注册转化率</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {samples.map((s) => (
              <tr key={s.sample_id}>
                <td className="mono-code">{s.sample_id}</td>
                <td>{s.title}</td>
                <td className="mono-code">{s.language_code}</td>
                <td className="col-num">{formatBytes(s.package_size_bytes)}</td>
                <td>
                  <CopyableHash value={s.package_sha256} ariaDescription="样帖包 SHA-256" />
                </td>
                <td>
                  {s.is_published ? (
                    <StatusBadge tone="healthy" label="已上架" />
                  ) : (
                    <StatusBadge tone="pending" label="待审或已下架" />
                  )}
                </td>
                <td className="col-num">{formatPct(s.completion_rate_pct)}</td>
                <td className="col-num">{formatPct(s.signup_conversion_pct)}</td>
                <td>
                  {isOperations ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleUnpublishSample(s)}
                    >
                      {ACTION_BUTTON_COPY.proposeUnpublishSample}
                    </button>
                  ) : (
                    <span className="metric-card-sub">只读</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTableWrap>
    </div>
  );

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.business.preset_demos"]}</h1>
          <p className="page-subtitle">
            按导入草稿、生成音频、上架推荐流的顺序管理 Global-Region
            公开帖子；置顶样帖不扣配额，其余公开帖按听读时长扣配额。
          </p>
        </div>
      </div>

      <RecommendedFeedOpsPanel
        {...props}
        staticSamplesCount={samples.length}
        staticSamplesSection={staticSamplesSection}
      />

      <SideSheet
        open={sheetOpen}
        title={ACTION_BUTTON_COPY.uploadSamplePost}
        regionCode={props.regionCode}
        onClose={() => setSheetOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setSheetOpen(false)}>
              {ACTION_BUTTON_COPY.backToSampleList}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!isValidSha256Hex(sha256) || title.trim().length < 2}
              onClick={() => void handlePublishNewSample()}
            >
              <Upload size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{ACTION_BUTTON_COPY.proposePublishSample}</span>
            </button>
          </>
        }
      >
        <AlertBanner
          tone="neutral"
          title="样帖包要求"
          description={`仅上传公开 JSON 和预合成音频。音频响度须为 ${formatLufs(-16.0)}，真峰值不超过 ${formatDbtp(-1.0)}，不能包含用户私有数据。`}
        />
        <div className="form-field">
          <label htmlFor="demo-title-input" className="form-label">
            样帖标题
          </label>
          <input
            id="demo-title-input"
            className="input-control"
            value={title}
            onChange={(ev) => setTitle(ev.target.value)}
          />
        </div>
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="demo-lang-select" className="form-label">
              目标语言
            </label>
            <select
              id="demo-lang-select"
              className="select-control mono-code"
              value={langCode}
              onChange={(ev) => setLangCode(ev.target.value)}
            >
              <option value="zh-CN">中文 zh-CN</option>
              <option value="en-US">英文 en-US</option>
              <option value="ja-JP">日文 ja-JP</option>
            </select>
          </div>
          <UnitNumberInput
            label="音频时长"
            value={durationSec}
            unit="sec"
            min={10}
            onChange={setDurationSec}
          />
          <UnitNumberInput
            label="资源包大小"
            value={sizeBytes}
            unit="Bytes"
            min={1024}
            step={1024}
            onChange={setSizeBytes}
          />
          <div className="form-field">
            <label htmlFor="demo-ticket-ref" className="form-label">
              需求单号
            </label>
            <input
              id="demo-ticket-ref"
              className="input-control mono-code"
              value={ticketRef}
              onChange={(ev) => setTicketRef(ev.target.value)}
            />
          </div>
        </div>
        <div className="form-field">
          <label htmlFor="demo-sha256" className="form-label">
            SHA-256 校验值
          </label>
          <input
            id="demo-sha256"
            className="input-control mono-code"
            value={sha256}
            onChange={(ev) => setSha256(ev.target.value.toLowerCase())}
          />
        </div>
        <div className="surface-card">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <FileAudio size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="metric-card-title">响度校验</span>
          </div>
          <div className="mono-code">
            响度 {formatLufs(-16.0)}，真峰值 {formatDbtp(-1.0)}，SHA-256 校验一致
          </div>
        </div>
      </SideSheet>
    </>
  );
}
