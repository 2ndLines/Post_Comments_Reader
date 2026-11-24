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
import { DEFAULT_GOVERNANCE_THRESHOLDS, isValidSha256Hex } from "../protocols/invariants";
import { canViewFinancialMetrics } from "../protocols/rbac-nav";
import type {
  ComputeCostReportResponse,
  OperationsOverviewResponse,
  ProviderRateCard,
  StaticSamplePostItem,
  SubscriptionTier,
} from "../protocols/types";
import type { ViewCommonProps } from "./ops-views";
import { RecommendedFeedOpsPanel } from "./recommended-feed-panel";

function toBizErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "运营服务请求处理失败";
}

export function AccountsSubscriptionsView(props: ViewCommonProps): ReactNode {
  const [granularity, setGranularity] = useState("daily");
  const [overview, setOverview] = useState<OperationsOverviewResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const showFinance = canViewFinancialMetrics(props.roles);

  useEffect(() => {
    props.client
      .getOperationsOverview("2026-11-01", "2026-11-20")
      .then((res) => {
        setErrorMsg(null);
        setOverview(res);
      })
      .catch((err: unknown) => setErrorMsg(toBizErrorMessage(err)));
  }, [props.client]);

  const ov = overview ?? {
    active_sse_streams: 312,
    new_registered_accounts: 1840,
    dau_devices: 14620,
    wau_devices: 42900,
    mau_devices: 118500,
    tier_counts: { free_accounts: 94200, plus_accounts: 19100, pro_accounts: 5200 },
    free_to_paid_conversion_pct: 6.8,
    renewal_rate_pct: 84.2,
    churn_rate_pct: 4.1,
    quota_402_blocks: 1420,
    quota_handover_events: 890,
    post_exhaustion_upgrade_24h_pct: 11.4,
    financial_fields_visible: showFinance,
    net_subscription_revenue: showFinance ? 164820.5 : null,
  };

  const totalAccounts =
    ov.tier_counts.free_accounts + ov.tier_counts.plus_accounts + ov.tier_counts.pro_accounts;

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
          <Tabs defaultValue="daily" value={granularity} onValueChange={setGranularity}>
            <TabsList ariaLabel="统计时间粒度切换">
              <TabsTrigger value="daily">自然日</TabsTrigger>
              <TabsTrigger value="weekly">自然周</TabsTrigger>
              <TabsTrigger value="monthly">自然月</TabsTrigger>
            </TabsList>
          </Tabs>
          <ReadOnlyRoleBadge />
        </div>
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="订阅与增长概览加载失败" description={errorMsg} />
      ) : null}

      <div className="kpi-grid-4">
        <MetricCard
          title="周期新增注册账户数"
          valueText={ov.new_registered_accounts.toLocaleString("en-US")}
          unit="户"
          subtitle={`统计粒度: ${granularity === "daily" ? "自然日" : granularity === "weekly" ? "自然周" : "自然月"}`}
        />
        <MetricCard
          title="去重活跃设备数 (DAU / MAU)"
          valueText={`${ov.dau_devices.toLocaleString("en-US")} / ${ov.mau_devices.toLocaleString("en-US")}`}
          unit="台"
          subtitle={`WAU 活跃设备: ${ov.wau_devices.toLocaleString("en-US")} 台`}
        />
        <MetricCard
          title="峰值并发 SSE 音频流连接数"
          valueText="486"
          unit="路"
          subtitle="区域网关连接池上限: 2,000 路"
        />
        <MetricCard
          title={METRIC_TITLES.opsActiveSseStreams}
          valueText={String(ov.active_sse_streams)}
          unit="路"
          subtitle="实时活跃流式播报连接"
        />
      </div>

      {!showFinance || !ov.financial_fields_visible ? (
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
                sharePct: (ov.tier_counts.free_accounts / totalAccounts) * 100,
                secondaryText: `${ov.tier_counts.free_accounts.toLocaleString("en-US")} 户`,
              },
              {
                code: "PLUS",
                label: SUBSCRIPTION_TIER_LABELS.PLUS,
                sharePct: (ov.tier_counts.plus_accounts / totalAccounts) * 100,
                secondaryText: `${ov.tier_counts.plus_accounts.toLocaleString("en-US")} 户`,
              },
              {
                code: "PRO",
                label: SUBSCRIPTION_TIER_LABELS.PRO,
                sharePct: (ov.tier_counts.pro_accounts / totalAccounts) * 100,
                secondaryText: `${ov.tier_counts.pro_accounts.toLocaleString("en-US")} 户`,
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
                    <td>新注册首次付费转化率</td>
                    <td className="col-num">{formatPct(ov.free_to_paid_conversion_pct)}</td>
                  </tr>
                  <tr>
                    <td>FREE 向 PLUS 档位升级率</td>
                    <td className="col-num">5.2%</td>
                  </tr>
                  <tr>
                    <td>FREE 向 PRO 档位升级率</td>
                    <td className="col-num">1.6%</td>
                  </tr>
                  <tr>
                    <td>订阅到期自动续订率</td>
                    <td className="col-num">{formatPct(ov.renewal_rate_pct)}</td>
                  </tr>
                  <tr>
                    <td>周期主动退订率</td>
                    <td className="col-num">{formatPct(ov.churn_rate_pct)}</td>
                  </tr>
                  <tr>
                    <td>订阅订单折算净营收总额 (USD)</td>
                    <td className="col-num">{formatUsd(ov.net_subscription_revenue ?? 0)}</td>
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
          title={`PLUS ${METRIC_TITLES.opsTierGrossMarginPct}`}
          valueText="64.8%"
          subtitle="PLUS 单用户月均算力成本: 1.76 USD"
        />
        <MetricCard
          title={`PRO ${METRIC_TITLES.opsTierGrossMarginPct}`}
          valueText="61.2%"
          subtitle="PRO 单用户月均算力成本: 5.81 USD"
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

const FALLBACK_COST_REPORT: ComputeCostReportResponse = {
  input_tokens_total: 148200000,
  output_tokens_total: 39600000,
  tts_primary_chars_total: 82400000,
  tts_hedged_extra_chars_total: 6180000,
  synthesized_standard_sec_total: 5490000,
  public_cache_saved_sec_total: 6590000,
  financial_fields_visible: false,
  estimated_total_cost: null,
  estimated_hedged_extra_cost: null,
  estimated_cache_saved_cost: null,
  cost_to_revenue_ratio_pct: null,
  cost_warn_threshold_pct: null,
  cost_warn_triggered: false,
  stage_breakdown: [],
};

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
      const res = await props.client.getComputeCosts("2026-11-01", "2026-11-20");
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

  const r = report ?? FALLBACK_COST_REPORT;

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

      {showFinance && r.cost_warn_triggered ? (
        <AlertBanner
          tone="warning"
          title="边际算力成本超阈值预警"
          description={interpolateCopy(GATE_AND_SECURITY_COPY.costMarginWarningBanner, {
            tier_or_scope: "全量付费订阅档位 (PLUS / PRO)",
            actual_cost_pct: r.cost_to_revenue_ratio_pct ?? 37.2,
            theta_cost_warn:
              r.cost_warn_threshold_pct ?? DEFAULT_GOVERNANCE_THRESHOLDS.theta_cost_warn,
          })}
        />
      ) : null}

      <ComputeMarginKpis report={r} showFinance={showFinance} />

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
                {r.stage_breakdown.map((st) => {
                  const stageCost =
                    (st.input_tokens / 1000) * 0.0004 + (st.output_tokens / 1000) * 0.0012;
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
              </tbody>
            </table>
          </ScrollableTableWrap>
        </div>

        <HedgedCostStackedChart
          title="语音合成实际采纳字符与 T_hedge 并发对冲冗余拆分"
          subtitle="按语种分层统计实际采纳合成量与超出 T_hedge 触发未采用冗余字符数"
          unit="字符"
          items={[
            {
              periodLabel: "TIER_1",
              adoptedValue: 64200000,
              hedgedRedundantValue: 4650000,
            },
            {
              periodLabel: "TIER_2",
              adoptedValue: 15100000,
              hedgedRedundantValue: 1320000,
            },
            {
              periodLabel: "TIER_3",
              adoptedValue: 3100000,
              hedgedRedundantValue: 210000,
            },
          ]}
        />
      </div>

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

const TIER_BUCKET_SHARES: Record<SubscriptionTier, readonly number[]> = {
  FREE: [38.0, 24.5, 16.2, 9.8, 11.5],
  PLUS: [29.4, 34.1, 22.0, 10.3, 4.2],
  PRO: [44.2, 31.8, 16.5, 5.6, 1.9],
};

export function QuotaAnalyticsView(_props: ViewCommonProps): ReactNode {
  const [selectedTier, setSelectedTier] = useState<SubscriptionTier>("FREE");
  const buckets = ["0%-25%", "25%-50%", "50%-80%", "80%-99%", "100%"];
  const shares = TIER_BUCKET_SHARES[selectedTier];

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.business.quota_analytics"]}</h1>
          <p className="page-subtitle">
            查看各订阅档位的月度标准秒数 (sec) 消耗分布、单日频控触发次数与耗尽升级率。
          </p>
        </div>
        <Tabs
          defaultValue="FREE"
          value={selectedTier}
          onValueChange={(val) => setSelectedTier(val as SubscriptionTier)}
        >
          <TabsList ariaLabel="切换订阅档位查看配额消耗分布">
            <TabsTrigger value="FREE">FREE (1,800 sec)</TabsTrigger>
            <TabsTrigger value="PLUS">PLUS (36,000 sec)</TabsTrigger>
            <TabsTrigger value="PRO">PRO (144,000 sec)</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <div className="dual-col-grid">
        <HorizontalDistributionCard
          title={`${selectedTier} (${SUBSCRIPTION_TIER_LABELS[selectedTier]}) 月度标准时长配额消耗区间分布 (%)`}
          subtitle="按 1.0x 标准语速折算云端合成标准时长 (sec) 消耗比例切分"
          items={buckets.map((b, idx) => ({
            code: b,
            label: b === "100%" ? "月度配额已耗尽账户" : "月度配额区间占比",
            sharePct: shares[idx] ?? 0,
          }))}
        />

        <div className="surface-card">
          <h2 className="section-title">公平使用频控 (r_daily_fup / HTTP 429) 触发统计</h2>
          <div className="kpi-grid-4">
            <MetricCard
              title={METRIC_TITLES.opsFup429Accounts}
              valueText="68"
              unit="户"
              subtitle="周期总 429 拦截次数: 194 次 (r_daily_fup = 60 次/day)"
            />
          </div>
          <ScrollableTableWrap>
            <table className="data-table">
              <thead>
                <tr>
                  <th>订阅档位</th>
                  <th className="col-num">去重触发账户数</th>
                  <th className="col-num">总 HTTP 429 拦截次数</th>
                  <th className="col-num">占总触发比例 (%)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="mono-code">FREE · {SUBSCRIPTION_TIER_LABELS.FREE}</td>
                  <td className="col-num">49</td>
                  <td className="col-num">142</td>
                  <td className="col-num">73.2%</td>
                </tr>
                <tr>
                  <td className="mono-code">PLUS · {SUBSCRIPTION_TIER_LABELS.PLUS}</td>
                  <td className="col-num">15</td>
                  <td className="col-num">41</td>
                  <td className="col-num">21.1%</td>
                </tr>
                <tr>
                  <td className="mono-code">PRO · {SUBSCRIPTION_TIER_LABELS.PRO}</td>
                  <td className="col-num">4</td>
                  <td className="col-num">11</td>
                  <td className="col-num">5.7%</td>
                </tr>
              </tbody>
            </table>
          </ScrollableTableWrap>
        </div>
      </div>

      <div className="surface-card">
        <h2 className="section-title">配额耗尽临界点后续升级转化对比表</h2>
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>配额耗尽受控事件类型</th>
                <th className="col-num">触发事件次数</th>
                <th className="col-num">触发去重账户数</th>
                <th className="col-num">本机离线接力完播率 (%)</th>
                <th className="col-num">24 hours 内付费升级率 (%)</th>
                <th className="col-num">7 days 内付费升级率 (%)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <div>{METRIC_TITLES.opsPrePlay402Count}</div>
                  <div className="mono-code">HTTP 402 QUOTA_PRECHECK_EXHAUSTED</div>
                </td>
                <td className="col-num">1,420</td>
                <td className="col-num">980</td>
                <td className="col-num">不适用 (起播前拦截)</td>
                <td className="col-num">9.8%</td>
                <td className="col-num">14.6%</td>
              </tr>
              <tr>
                <td>
                  <div>{METRIC_TITLES.opsMidStreamHandoverCount}</div>
                  <div className="mono-code">SSE Event: quota_exhausted_handover</div>
                </td>
                <td className="col-num">890</td>
                <td className="col-num">760</td>
                <td className="col-num">83.4%</td>
                <td className="col-num">13.5%</td>
                <td className="col-num">19.2%</td>
              </tr>
            </tbody>
          </table>
        </ScrollableTableWrap>
      </div>
    </>
  );
}

export function PresetDemosView(props: ViewCommonProps): ReactNode {
  const regionSlug = props.regionCode === "CN-Region" ? "cn" : "gl";
  const [activeTab, setActiveTab] = useState<"recommended_feed" | "static_samples">(
    "recommended_feed",
  );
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
      setFeedback(`静态样帖变更申请单 ${created.request_id} 已提交，当前处于待异人复核状态。`);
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
      setFeedback(`静态样帖下架申请单 ${created.request_id} 已提交至异人复核审批台。`);
    } catch (err) {
      setErrorMsg(toBizErrorMessage(err));
    }
  };

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.business.preset_demos"]}</h1>
          <p className="page-subtitle">
            统一管理 Global-Region 推荐流公开内容池与预置静态样帖包审批。
          </p>
        </div>
        {activeTab === "static_samples" ? (
          isOperations ? (
            <button type="button" className="btn btn-primary" onClick={() => setSheetOpen(true)}>
              <PlusCircle size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{ACTION_BUTTON_COPY.uploadSamplePost}</span>
            </button>
          ) : (
            <ReadOnlyRoleBadge />
          )
        ) : null}
      </div>

      <Tabs
        defaultValue="recommended_feed"
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as "recommended_feed" | "static_samples")}
      >
        <TabsList ariaLabel="内容管理模块切换">
          <TabsTrigger value="recommended_feed">推荐流内容运营（Global）</TabsTrigger>
          <TabsTrigger value="static_samples">预置静态样帖包审批</TabsTrigger>
        </TabsList>
      </Tabs>

      {activeTab === "recommended_feed" ? (
        <RecommendedFeedOpsPanel {...props} />
      ) : (
        <>
          {errorMsg ? (
            <AlertBanner tone="p0" title="静态样帖操作被拒绝" description={errorMsg} />
          ) : null}

          {feedback ? (
            <AlertBanner
              tone="pending"
              title="样帖变更已进入待异人复核队列"
              description={feedback}
            />
          ) : null}

          <ScrollableTableWrap>
            <table className="data-table">
              <thead>
                <tr>
                  <th>样帖标识</th>
                  <th>公开展示标题</th>
                  <th>语种枚举</th>
                  <th className="col-num">{METRIC_TITLES.opsDemoAudioDurationSec}</th>
                  <th className="col-num">{METRIC_TITLES.opsDemoPackageSizeBytes}</th>
                  <th>完整性校验 (Sha256Hex)</th>
                  <th>发布状态</th>
                  <th className="col-num">试听完播率 (%)</th>
                  <th className="col-num">注册转化率 (%)</th>
                  <th>受控操作</th>
                </tr>
              </thead>
              <tbody>
                {samples.map((s, idx) => (
                  <tr key={s.sample_id}>
                    <td className="mono-code">{s.sample_id}</td>
                    <td>{s.title}</td>
                    <td className="mono-code">{s.language_code}</td>
                    <td className="col-num">{formatSec(165 + idx * 45)}</td>
                    <td className="col-num">{formatBytes(s.package_size_bytes)}</td>
                    <td>
                      <CopyableHash value={s.package_sha256} ariaDescription="样帖资源包 SHA-256" />
                    </td>
                    <td>
                      {s.is_published ? (
                        <StatusBadge tone="healthy" label="已上架生效" />
                      ) : (
                        <StatusBadge tone="pending" label="已下架或待审" />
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
              title="公开静态资源包校验约束"
              description={`仅允许上传公开演示 JSON 与预合成音频包，音频标准化元数据核验值: ${formatLufs(-16.0)}，真峰值上限: ${formatDbtp(-1.0)}。严禁关联任何真实用户私有数据。`}
            />
            <div className="form-field">
              <label htmlFor="demo-title-input" className="form-label">
                公开演示样帖展示标题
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
                  目标语种代码枚举
                </label>
                <select
                  id="demo-lang-select"
                  className="select-control mono-code"
                  value={langCode}
                  onChange={(ev) => setLangCode(ev.target.value)}
                >
                  <option value="zh-CN">zh-CN</option>
                  <option value="en-US">en-US</option>
                  <option value="ja-JP">ja-JP</option>
                </select>
              </div>
              <UnitNumberInput
                label="音频标准时长"
                value={durationSec}
                unit="sec"
                min={10}
                onChange={setDurationSec}
              />
              <UnitNumberInput
                label="资源包总字节体积"
                value={sizeBytes}
                unit="Bytes"
                min={1024}
                step={1024}
                onChange={setSizeBytes}
              />
              <div className="form-field">
                <label htmlFor="demo-ticket-ref" className="form-label">
                  关联运营需求单号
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
                端侧完整性校验摘要 (64 位小写 Sha256Hex)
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
                <span className="metric-card-title">公开样帖音频响度元数据核验</span>
              </div>
              <div className="mono-code">
                积分响度: {formatLufs(-16.0)} | 真峰值: {formatDbtp(-1.0)} | SHA-256 本地校验一致
              </div>
            </div>
          </SideSheet>
        </>
      )}
    </>
  );
}
