import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDualCurrencyFromCny } from "@/lib/formatters";
import { VERDICT_LABELS } from "@/lib/report-recorder";
import { TIER_LABELS } from "@/lib/ui-labels";
import type { GateVerdict, TestRunRecord } from "@/types/workbench";
import { useEffect, useState } from "react";

interface TierProjectionRow {
  tier: "FREE" | "PLUS" | "PRO";
  sharePct: number;
  monthlyCloudPosts: number;
  monthlyRevenueCny: number;
  monthlyComputeCostCny: number;
  grossMarginPct: number | null;
  verdict: GateVerdict;
}

function deriveSinglePostCosts(
  run: TestRunRecord,
  targetCacheHitPct: number,
): { rawPostCostCny: number; projectedNetPostCostCny: number } {
  const m = run.metrics;
  const observedNetCny = Math.max(0, m.estimated_single_post_cost_cny);
  const observedSavedCny = Math.max(0, m.cache_saved_cost_cny);
  const llmFixedCny = Math.max(0, m.llm_cost_cny);

  const rawTotalCny = observedNetCny + observedSavedCny;
  const discountableTtsRawCny = Math.max(0, rawTotalCny - llmFixedCny);
  const clampedHitRatio = Math.min(1, Math.max(0, targetCacheHitPct / 100));
  const projectedNetPostCostCny = llmFixedCny + discountableTtsRawCny * (1 - clampedHitRatio);

  return {
    rawPostCostCny: rawTotalCny,
    projectedNetPostCostCny,
  };
}

function evaluateMarginVerdict(grossMarginPct: number | null): GateVerdict {
  if (grossMarginPct === null) {
    return "PASS";
  }
  if (grossMarginPct < 25) {
    return "FAIL";
  }
  if (grossMarginPct < 75) {
    return "WARN";
  }
  return "PASS";
}

function buildTierRows(params: {
  dailyPostsPerUser: number;
  singlePostNetCny: number;
  plusMonthlyPriceCny: number;
  proMonthlyPriceCny: number;
}): TierProjectionRow[] {
  const { dailyPostsPerUser, singlePostNetCny, plusMonthlyPriceCny, proMonthlyPriceCny } = params;
  const freeMonthlyPosts = Math.min(10, Math.round(dailyPostsPerUser * 30 * 0.25));
  const plusMonthlyPosts = Math.round(dailyPostsPerUser * 30);
  const proMonthlyPosts = Math.round(dailyPostsPerUser * 60);

  const freeCost = freeMonthlyPosts * singlePostNetCny;
  const plusCost = plusMonthlyPosts * singlePostNetCny;
  const proCost = proMonthlyPosts * singlePostNetCny;

  const plusMargin =
    plusMonthlyPriceCny > 0 ? ((plusMonthlyPriceCny - plusCost) / plusMonthlyPriceCny) * 100 : 0;
  const proMargin =
    proMonthlyPriceCny > 0 ? ((proMonthlyPriceCny - proCost) / proMonthlyPriceCny) * 100 : 0;

  return [
    {
      tier: "FREE",
      sharePct: 70,
      monthlyCloudPosts: freeMonthlyPosts,
      monthlyRevenueCny: 0,
      monthlyComputeCostCny: freeCost,
      grossMarginPct: null,
      verdict: "PASS",
    },
    {
      tier: "PLUS",
      sharePct: 20,
      monthlyCloudPosts: plusMonthlyPosts,
      monthlyRevenueCny: plusMonthlyPriceCny,
      monthlyComputeCostCny: plusCost,
      grossMarginPct: plusMargin,
      verdict: evaluateMarginVerdict(plusMargin),
    },
    {
      tier: "PRO",
      sharePct: 10,
      monthlyCloudPosts: proMonthlyPosts,
      monthlyRevenueCny: proMonthlyPriceCny,
      monthlyComputeCostCny: proCost,
      grossMarginPct: proMargin,
      verdict: evaluateMarginVerdict(proMargin),
    },
  ];
}

const VERDICT_BADGE_MAP: Readonly<Record<GateVerdict, "ok" | "warn" | "destructive">> = {
  PASS: "ok",
  WARN: "warn",
  FAIL: "destructive",
};

const VERDICT_BAR_CLASS: Readonly<Record<GateVerdict, string>> = {
  PASS: "bg-ok",
  WARN: "bg-warn",
  FAIL: "bg-bad",
};

const VERDICT_TEXT_CLASS: Readonly<Record<GateVerdict, string>> = {
  PASS: "text-ok",
  WARN: "text-warn",
  FAIL: "text-bad",
};

export function FinopsBudgetPanel({ run }: { run: TestRunRecord }) {
  const [mauCount, setMauCount] = useState<number>(10_000);
  const [dailyPostsPerUser, setDailyPostsPerUser] = useState<number>(3);
  const [targetCacheHitPct, setTargetCacheHitPct] = useState<number>(
    run.metrics.cache_hit_rate_pct > 0 ? Math.round(run.metrics.cache_hit_rate_pct) : 65,
  );
  const [plusPriceCny, setPlusPriceCny] = useState<number>(18);
  const [proPriceCny, setProPriceCny] = useState<number>(45);

  useEffect(() => {
    setTargetCacheHitPct(
      run.metrics.cache_hit_rate_pct > 0 ? Math.round(run.metrics.cache_hit_rate_pct) : 65,
    );
  }, [run.metrics.cache_hit_rate_pct]);

  const rate = run.metrics.usd_to_cny_rate > 0 ? run.metrics.usd_to_cny_rate : 7.2;
  const { rawPostCostCny, projectedNetPostCostCny } = deriveSinglePostCosts(run, targetCacheHitPct);
  const tenKPostsNetCny = projectedNetPostCostCny * 10_000;
  const unitSavingsPct =
    rawPostCostCny > 0 ? ((rawPostCostCny - projectedNetPostCostCny) / rawPostCostCny) * 100 : 0;

  const tierRows = buildTierRows({
    dailyPostsPerUser,
    singlePostNetCny: projectedNetPostCostCny,
    plusMonthlyPriceCny: plusPriceCny,
    proMonthlyPriceCny: proPriceCny,
  });

  const blendedMonthlyRevCny = tierRows.reduce(
    (sum, r) => sum + mauCount * (r.sharePct / 100) * r.monthlyRevenueCny,
    0,
  );
  const blendedMonthlyCostCny = tierRows.reduce(
    (sum, r) => sum + mauCount * (r.sharePct / 100) * r.monthlyComputeCostCny,
    0,
  );
  const blendedMarginPct =
    blendedMonthlyRevCny > 0
      ? ((blendedMonthlyRevCny - blendedMonthlyCostCny) / blendedMonthlyRevCny) * 100
      : 0;
  const overallVerdict: GateVerdict =
    blendedMarginPct < 25 || tierRows.some((r) => r.verdict === "FAIL")
      ? "FAIL"
      : blendedMarginPct < 75 || tierRows.some((r) => r.verdict === "WARN")
        ? "WARN"
        : "PASS";
  const clampedMarginBarPct = Math.min(100, Math.max(0, blendedMarginPct));

  return (
    <div className="min-w-0 space-y-5">
      <div className="relative overflow-hidden rounded-[12px] border border-rule bg-paper-2/60 p-4">
        <div
          className={`absolute inset-x-0 top-0 h-1 ${VERDICT_BAR_CLASS[overallVerdict]}`}
          aria-hidden="true"
        />
        <div className="grid gap-4 pt-1 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-ink-2">综合毛利率测算</span>
              <Badge variant={VERDICT_BADGE_MAP[overallVerdict]}>
                25% 毛利底线{VERDICT_LABELS[overallVerdict]}
              </Badge>
            </div>
            <div
              className={`measured text-3xl font-semibold tracking-tight ${VERDICT_TEXT_CLASS[overallVerdict]}`}
            >
              {blendedMarginPct.toFixed(1)}%
            </div>
            <div className="space-y-1">
              <div className="relative h-2 w-full overflow-hidden rounded-full bg-paper-3">
                <div
                  className={`h-full rounded-full ${VERDICT_BAR_CLASS[overallVerdict]}`}
                  style={{ width: `${clampedMarginBarPct}%` }}
                />
                <span
                  className="absolute inset-y-0 w-0.5 bg-bad/80"
                  style={{ left: "25%" }}
                  title="25% 毛利底线"
                />
                <span
                  className="absolute inset-y-0 w-0.5 bg-ok/80"
                  style={{ left: "75%" }}
                  title="75% 健康线"
                />
              </div>
              <div className="text-[11px] text-ink-muted">
                红线 25% · 健康目标 75% · 基准报告：{run.title}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 md:border-l md:border-rule md:pl-4">
            <div className="rounded-[8px] bg-surface p-3">
              <div className="text-[11px] text-ink-muted">预估月度订阅营收</div>
              <div className="measured mt-1 text-base font-semibold text-ink">
                ¥{blendedMonthlyRevCny.toFixed(0)}
              </div>
              <div className="measured mt-0.5 text-[11px] text-ink-muted">
                {mauCount.toLocaleString()} 月活 · 汇率 {rate}
              </div>
            </div>

            <div className="rounded-[8px] bg-surface p-3">
              <div className="text-[11px] text-ink-muted">全站月度算力支出</div>
              <div className="measured mt-1 text-base font-semibold text-ink">
                ¥{blendedMonthlyCostCny.toFixed(2)}
              </div>
              <div className="measured mt-0.5 text-[11px] text-ink-muted">
                折合 ${(blendedMonthlyCostCny / rate).toFixed(2)}
              </div>
            </div>

            <div className="rounded-[8px] bg-surface p-3">
              <div className="text-[11px] text-ink-muted">单帖目标净成本</div>
              <div className="measured mt-1 text-sm font-semibold text-ink">
                ¥{projectedNetPostCostCny.toFixed(4)}
              </div>
              <div className="measured mt-0.5 text-[11px] text-ok">
                原价 ¥{rawPostCostCny.toFixed(4)}
                {unitSavingsPct > 0 ? `（省 ${unitSavingsPct.toFixed(0)}%）` : ""}
              </div>
            </div>

            <div className="rounded-[8px] bg-surface p-3">
              <div className="text-[11px] text-ink-muted">万帖净成本</div>
              <div className="measured mt-1 text-sm font-semibold text-ink">
                ¥{tenKPostsNetCny.toFixed(2)}
              </div>
              <div className="measured mt-0.5 text-[11px] text-ink-muted">
                折合 ${(tenKPostsNetCny / rate).toFixed(2)}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-2.5 rounded-[10px] border border-rule bg-paper-2/40 p-3.5">
        <div className="text-xs font-medium text-ink-2">经营测算假设参数（实时联动下方预算表）</div>
        <div className="grid gap-3 sm:grid-cols-5">
          <div className="space-y-1">
            <Label htmlFor="finops-mau" className="text-[11px] text-ink-muted">
              月活跃用户数
            </Label>
            <Input
              id="finops-mau"
              type="number"
              min={100}
              step={1000}
              value={mauCount}
              onChange={(e) => setMauCount(Math.max(100, Number(e.target.value) || 10_000))}
              className="measured h-8 bg-surface text-xs"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="finops-daily" className="text-[11px] text-ink-muted">
              人均每日收听帖数
            </Label>
            <Input
              id="finops-daily"
              type="number"
              min={1}
              max={50}
              value={dailyPostsPerUser}
              onChange={(e) =>
                setDailyPostsPerUser(Math.min(50, Math.max(1, Number(e.target.value) || 3)))
              }
              className="measured h-8 bg-surface text-xs"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="finops-hit" className="text-[11px] text-ink-muted">
              目标缓存命中率（%）
            </Label>
            <Input
              id="finops-hit"
              type="number"
              min={0}
              max={98}
              value={targetCacheHitPct}
              onChange={(e) =>
                setTargetCacheHitPct(Math.min(98, Math.max(0, Number(e.target.value) || 0)))
              }
              className="measured h-8 bg-surface text-xs"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="finops-plus" className="text-[11px] text-ink-muted">
              进阶版月费定价（元）
            </Label>
            <Input
              id="finops-plus"
              type="number"
              min={1}
              value={plusPriceCny}
              onChange={(e) => setPlusPriceCny(Math.max(1, Number(e.target.value) || 18))}
              className="measured h-8 bg-surface text-xs"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="finops-pro" className="text-[11px] text-ink-muted">
              专业版月费定价（元）
            </Label>
            <Input
              id="finops-pro"
              type="number"
              min={1}
              value={proPriceCny}
              onChange={(e) => setProPriceCny(Math.max(1, Number(e.target.value) || 45))}
              className="measured h-8 bg-surface text-xs"
            />
          </div>
        </div>
      </div>

      <div className="min-w-0 space-y-2">
        <div className="text-xs font-semibold text-ink">
          各会员档位单用户月均成本与 25% 毛利底线测算（默认用户占比 70% / 20% / 10%）
        </div>
        <Table className="w-full text-xs">
          <TableHeader>
            <TableRow>
              <TableHead className="px-2">会员档位</TableHead>
              <TableHead className="px-2 text-right">用户占比</TableHead>
              <TableHead className="px-2 text-right">月均云端帖</TableHead>
              <TableHead className="px-2 text-right">单户月成本</TableHead>
              <TableHead className="px-2 text-right">月订阅定价</TableHead>
              <TableHead className="px-2 text-right">单户毛利率</TableHead>
              <TableHead className="px-2 text-right">25% 底线核验</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tierRows.map((row) => (
              <TableRow key={row.tier}>
                <TableCell className="px-2 py-2 font-medium text-ink">
                  <Badge variant={row.tier === "PRO" ? "default" : "secondary"}>
                    {TIER_LABELS[row.tier]}
                  </Badge>
                </TableCell>
                <TableCell className="measured px-2 py-2 text-right">{row.sharePct}%</TableCell>
                <TableCell className="measured px-2 py-2 text-right">
                  {row.monthlyCloudPosts} 帖
                </TableCell>
                <TableCell className="measured px-2 py-2 text-right whitespace-normal">
                  {formatDualCurrencyFromCny(row.monthlyComputeCostCny, rate)}
                </TableCell>
                <TableCell className="measured px-2 py-2 text-right">
                  {row.monthlyRevenueCny > 0
                    ? `¥${row.monthlyRevenueCny.toFixed(2)}`
                    : "¥0（本机语音）"}
                </TableCell>
                <TableCell className="measured px-2 py-2 text-right">
                  <span
                    className={
                      row.grossMarginPct === null
                        ? "text-ink-muted"
                        : `font-semibold ${VERDICT_TEXT_CLASS[row.verdict]}`
                    }
                  >
                    {row.grossMarginPct !== null ? `${row.grossMarginPct.toFixed(1)}%` : "免费补贴"}
                  </span>
                </TableCell>
                <TableCell className="px-2 py-2 text-right">
                  <Badge variant={VERDICT_BADGE_MAP[row.verdict]}>
                    {row.verdict === "PASS"
                      ? "达标（75% 以上）"
                      : row.verdict === "WARN"
                        ? "偏低（25% 至 75%）"
                        : "低于 25% 底线"}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
