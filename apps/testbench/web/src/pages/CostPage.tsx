import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CreditText,
  UsageBreakdown,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import {
  formatCountdownZh,
  formatCurrencyZh,
  formatEpochMsZh,
  formatMcZh,
  formatTierCodeZh,
  mapOpsErrorToZh,
} from "@/components/ops/ops-formatters.ts";
import { COST_ZH_CN } from "@/i18n/zh-CN/cost.ts";
import {
  type BudgetLedgerEntry,
  type BudgetOverrideRecord,
  type CostBreakdownReport,
  type CostModelCategory,
  createBudgetOverride,
  fetchCostBreakdown,
  listBudgetLedger,
  listBudgetOverrides,
  type RegionCode,
} from "@/lib/api/ops.ts";
import { type OpsSessionState, useOpsSession } from "@/lib/use-ops-session.ts";

type BreakdownDimension = "category" | "tier" | "vendor" | "task" | "branch";

const MAX_OVERRIDE_HOURS = 168;

interface DimensionRow {
  readonly key: string;
  readonly label: string;
  readonly costMicros: number;
  readonly debitMc: number;
  readonly durationSec: number;
  readonly count: number;
}

function aggregateByVendor(entries: readonly BudgetLedgerEntry[]): readonly DimensionRow[] {
  const map = new Map<string, DimensionRow>();
  for (const e of entries) {
    const cur = map.get(e.vendor_id);
    map.set(e.vendor_id, {
      key: e.vendor_id,
      label: e.vendor_id,
      costMicros: (cur?.costMicros ?? 0) + e.cost_micros,
      debitMc: (cur?.debitMc ?? 0) + e.debit_mc,
      durationSec: 0,
      count: (cur?.count ?? 0) + 1,
    });
  }
  return [...map.values()];
}

function aggregateByTask(entries: readonly BudgetLedgerEntry[]): readonly DimensionRow[] {
  return entries.map((e) => ({
    key: e.ledger_id,
    label: e.suite_run_id ? `${e.suite_run_id} / ${e.run_id}` : e.run_id,
    costMicros: e.cost_micros,
    debitMc: e.debit_mc,
    durationSec: 0,
    count: 1,
  }));
}

function aggregateByTier(report: CostBreakdownReport | null): readonly DimensionRow[] {
  if (!report) {
    return [];
  }
  const map = new Map<string, DimensionRow>();
  for (const b of report.buckets) {
    const cur = map.get(b.tier_code);
    map.set(b.tier_code, {
      key: b.tier_code,
      label: formatTierCodeZh(b.tier_code),
      costMicros: (cur?.costMicros ?? 0) + b.cost_micros,
      debitMc: (cur?.debitMc ?? 0) + b.debit_mc,
      durationSec: (cur?.durationSec ?? 0) + b.audio_duration_sec,
      count: (cur?.count ?? 0) + b.post_count,
    });
  }
  return [...map.values()];
}

function aggregateByCategory(
  report: CostBreakdownReport | null,
  t: (k: keyof typeof COST_ZH_CN) => string,
): readonly DimensionRow[] {
  if (!report) {
    return [];
  }
  const map = new Map<CostModelCategory, DimensionRow>();
  for (const b of report.buckets) {
    const cur = map.get(b.model_category);
    map.set(b.model_category, {
      key: b.model_category,
      label: t(`cat.${b.model_category}`),
      costMicros: (cur?.costMicros ?? 0) + b.cost_micros,
      debitMc: (cur?.debitMc ?? 0) + b.debit_mc,
      durationSec: (cur?.durationSec ?? 0) + b.audio_duration_sec,
      count: (cur?.count ?? 0) + b.post_count,
    });
  }
  return [...map.values()];
}

function computeBranchRow(
  breakdown: CostBreakdownReport | null,
  ledger: readonly BudgetLedgerEntry[],
  appEnv: OpsSessionState["appEnv"],
  regionCode: RegionCode,
): readonly DimensionRow[] {
  const durationSec = (breakdown?.buckets ?? []).reduce((acc, b) => acc + b.audio_duration_sec, 0);
  const debitMc = ledger.reduce((acc, i) => acc + i.debit_mc, 0);
  return [
    {
      key: `${appEnv}-${regionCode}`,
      label: appEnv === "local" ? "本机实验分支" : "预发门禁分支",
      costMicros: breakdown?.total_cost_micros ?? 0,
      debitMc,
      durationSec,
      count: ledger.length,
    },
  ];
}

function computeDimensionRows(
  dimension: BreakdownDimension,
  breakdown: CostBreakdownReport | null,
  ledger: readonly BudgetLedgerEntry[],
  session: OpsSessionState,
  t: (k: keyof typeof COST_ZH_CN) => string,
): readonly DimensionRow[] {
  if (dimension === "vendor") {
    return aggregateByVendor(ledger);
  }
  if (dimension === "task") {
    return aggregateByTask(ledger);
  }
  if (dimension === "tier") {
    return aggregateByTier(breakdown);
  }
  if (dimension === "branch") {
    return computeBranchRow(breakdown, ledger, session.appEnv, session.regionCode);
  }
  return aggregateByCategory(breakdown, t);
}

interface BudgetOverrideFormProps {
  readonly runCapUsd: number;
  readonly suiteCapUsd: number;
  readonly dayCapUsd: number;
  readonly ttlHours: number;
  readonly reason: string;
  readonly submitting: boolean;
  readonly onRunCapChange: (val: number) => void;
  readonly onSuiteCapChange: (val: number) => void;
  readonly onDayCapChange: (val: number) => void;
  readonly onTtlChange: (val: number) => void;
  readonly onReasonChange: (val: string) => void;
  readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  readonly t: (k: keyof typeof COST_ZH_CN) => string;
}

function BudgetOverrideForm({
  runCapUsd,
  suiteCapUsd,
  dayCapUsd,
  ttlHours,
  reason,
  submitting,
  onRunCapChange,
  onSuiteCapChange,
  onDayCapChange,
  onTtlChange,
  onReasonChange,
  onSubmit,
  t,
}: BudgetOverrideFormProps) {
  return (
    <form onSubmit={onSubmit} className="space-y-3 rounded-lg border border-rule bg-paper p-3">
      <div className="font-semibold text-ink">{t("override.title")}</div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <label className="flex flex-col gap-1">
          <span className="text-ink-2">{t("override.run_usd")}</span>
          <input
            type="number"
            min={1}
            required
            value={runCapUsd}
            onChange={(e) => onRunCapChange(Number(e.target.value))}
            className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-ink-2">{t("override.suite_usd")}</span>
          <input
            type="number"
            min={1}
            required
            value={suiteCapUsd}
            onChange={(e) => onSuiteCapChange(Number(e.target.value))}
            className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-ink-2">{t("override.day_usd")}</span>
          <input
            type="number"
            min={1}
            required
            value={dayCapUsd}
            onChange={(e) => onDayCapChange(Number(e.target.value))}
            className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-ink-2">{t("override.ttl_hours")}</span>
          <input
            type="number"
            min={1}
            max={MAX_OVERRIDE_HOURS}
            required
            value={ttlHours}
            onChange={(e) => onTtlChange(Number(e.target.value))}
            className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs tabular-nums"
          />
        </label>
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-ink-2">{t("override.reason")}</span>
        <input
          type="text"
          required
          minLength={4}
          value={reason}
          onChange={(e) => onReasonChange(e.target.value)}
          placeholder={t("override.reason_placeholder")}
          className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
        />
      </label>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={submitting}>
          {t("override.btn_submit")}
        </Button>
      </div>
    </form>
  );
}

function CostKpiGrid({
  breakdown,
  currency,
  t,
}: {
  readonly breakdown: CostBreakdownReport | null;
  readonly currency: "CNY" | "USD";
  readonly t: (k: keyof typeof COST_ZH_CN) => string;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Card className="min-w-0">
        <CardContent className="pt-4 text-xs">
          <div className="text-ink-muted">{t("kpi.total_cost")}</div>
          <div className="mt-1 text-lg font-semibold">
            <CreditText
              kind="currency"
              amountMicros={breakdown?.total_cost_micros ?? 0}
              currency={currency}
              financialVisible={true}
              localizedOnly
            />
          </div>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardContent className="pt-4 text-xs">
          <div className="text-ink-muted">{t("kpi.cost_per_min")}</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatCurrencyZh(breakdown?.cost_per_audio_min_micros ?? 0, currency)}
          </div>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardContent className="pt-4 text-xs">
          <div className="text-ink-muted">{t("kpi.cost_per_post")}</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatCurrencyZh(breakdown?.cost_per_post_micros ?? 0, currency)}
          </div>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardContent className="pt-4 text-xs">
          <div className="text-ink-muted">{t("kpi.avg_debit")}</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatMcZh(breakdown?.avg_debit_mc_per_post ?? 0)}
          </div>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardContent className="pt-4 text-xs">
          <div className="text-ink-muted">{t("kpi.ratio")}</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {(breakdown?.cost_to_debit_ratio ?? 0).toFixed(2)}
          </div>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardContent className="pt-4 text-xs">
          <div className="text-ink-muted">{t("kpi.pricing_ver")}</div>
          <div className="mt-1 font-mono text-lg font-semibold">
            {breakdown?.pricing_config_version ?? "price-2026-11"}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function CostDimensionTable({
  dimension,
  dimensionRows,
  currency,
  onSelectDimension,
  t,
}: {
  readonly dimension: BreakdownDimension;
  readonly dimensionRows: readonly DimensionRow[];
  readonly currency: "CNY" | "USD";
  readonly onSelectDimension: (dim: BreakdownDimension) => void;
  readonly t: (k: keyof typeof COST_ZH_CN) => string;
}) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="text-sm">{t("dim.title")}</CardTitle>
        <div className="flex flex-wrap gap-1.5">
          {(["category", "tier", "vendor", "task", "branch"] as const).map((dim) => (
            <Button
              key={dim}
              size="sm"
              variant={dimension === dim ? "default" : "outline"}
              onClick={() => onSelectDimension(dim)}
            >
              {t(`dim.${dim}`)}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        {dimensionRows.length === 0 ? (
          <div className="rounded-lg border border-rule bg-paper px-4 py-6 text-center text-xs text-ink-muted">
            {t("empty.text")}
          </div>
        ) : (
          <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs">
              <thead className="bg-paper-2 text-[11px] text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("col.dimension")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("col.cost")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("col.debit")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("col.duration")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("col.posts")}</th>
                </tr>
              </thead>
              <tbody>
                {dimensionRows.map((row) => (
                  <tr key={row.key} className="border-b border-rule last:border-b-0">
                    <td className="px-3 py-2 font-mono text-ink">{row.label}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {formatCurrencyZh(row.costMicros, currency)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {formatMcZh(row.debitMc)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {row.durationSec} 秒
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{row.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function CostPage() {
  const t = useT(COST_ZH_CN);
  const session = useOpsSession();
  const [breakdown, setBreakdown] = useState<CostBreakdownReport | null>(null);
  const [ledger, setLedger] = useState<readonly BudgetLedgerEntry[]>([]);
  const [overrides, setOverrides] = useState<readonly BudgetOverrideRecord[]>([]);
  const [dimension, setDimension] = useState<BreakdownDimension>("category");
  const [runCapUsd, setRunCapUsd] = useState(2);
  const [suiteCapUsd, setSuiteCapUsd] = useState(80);
  const [dayCapUsd, setDayCapUsd] = useState(200);
  const [ttlHours, setTtlHours] = useState(24);
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [bd, led, ov] = await Promise.all([
        fetchCostBreakdown(ctx),
        listBudgetLedger(ctx),
        listBudgetOverrides(ctx),
      ]);
      setBreakdown(bd);
      setLedger(led);
      setOverrides(ov);
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleSubmitOverride(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const runMicros = Math.max(1, Math.round(runCapUsd * 1_000_000));
      const suiteMicros = Math.max(runMicros, Math.round(suiteCapUsd * 1_000_000));
      const dayMicros = Math.max(suiteMicros, Math.round(dayCapUsd * 1_000_000));
      const created = await createBudgetOverride(
        {
          region_code: session.regionCode,
          run_max_micros: runMicros,
          suite_max_micros: suiteMicros,
          day_max_micros: dayMicros,
          currency: session.regionCode === "CN-Region" ? "CNY" : "USD",
          ttl_hours: Math.min(MAX_OVERRIDE_HOURS, Math.max(1, Math.trunc(ttlHours))),
          reason: reason.trim(),
          requested_by: session.activeRole,
          approved_by: session.activeRole,
        },
        ctx,
      );
      setNoticeMsg(`${t("msg.override_ok")}${created.override_id}`);
      setReason("");
      await loadData();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  const dimensionRows = useMemo(
    () => computeDimensionRows(dimension, breakdown, ledger, session, t),
    [breakdown, dimension, ledger, session, t],
  );

  const currency = breakdown?.currency ?? (session.regionCode === "CN-Region" ? "CNY" : "USD");
  const isApprover = session.activeRole === "tb-approver";
  const activeOverride = overrides.find(
    (o) => o.status === "active" && o.expires_at_epoch_ms > Date.now(),
  );

  return (
    <section data-stub-page="cost" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.tier_notice"), variant: "warn" }}
        refreshing={loading}
        onRefresh={() => void loadData()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />

      <CostKpiGrid breakdown={breakdown} currency={currency} t={t} />

      <UsageBreakdown
        regionCode={session.regionCode}
        windowHours={24}
        financialVisible={true}
        localizedOnly
        llmInputTokensTotal={ledger.length * 1200}
        llmOutputTokensTotal={ledger.length * 480}
        ttsPrimaryCharsTotal={ledger.length * 850}
        ttsHedgedExtraCharsTotal={0}
        ttsHedgedExtraCost={{
          amount_micros: 0,
          currency,
          extra_chars: 0,
        }}
      />

      <CostDimensionTable
        dimension={dimension}
        dimensionRows={dimensionRows}
        currency={currency}
        onSelectDimension={setDimension}
        t={t}
      />

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("caps.title")}</CardTitle>
          {activeOverride ? (
            <Badge variant="warn">
              {formatCountdownZh(activeOverride.expires_at_epoch_ms, Date.now())}
            </Badge>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 tabular-nums">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">{t("caps.run")}</div>
              <div className="mt-1 font-mono font-semibold">
                {formatCurrencyZh(activeOverride?.run_max_micros ?? 1_000_000, currency)}
              </div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">{t("caps.suite")}</div>
              <div className="mt-1 font-mono font-semibold">
                {formatCurrencyZh(activeOverride?.suite_max_micros ?? 50_000_000, currency)}
              </div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-ink-muted">{t("caps.day")}</div>
              <div className="mt-1 font-mono font-semibold">
                {formatCurrencyZh(activeOverride?.day_max_micros ?? 100_000_000, currency)}
              </div>
            </div>
          </div>

          {!isApprover ? (
            <OpsNoticeBanner kind="warn" message={t("override.approver_only")} />
          ) : (
            <BudgetOverrideForm
              runCapUsd={runCapUsd}
              suiteCapUsd={suiteCapUsd}
              dayCapUsd={dayCapUsd}
              ttlHours={ttlHours}
              reason={reason}
              submitting={submitting}
              onRunCapChange={setRunCapUsd}
              onSuiteCapChange={setSuiteCapUsd}
              onDayCapChange={setDayCapUsd}
              onTtlChange={setTtlHours}
              onReasonChange={setReason}
              onSubmit={(e) => void handleSubmitOverride(e)}
              t={t}
            />
          )}

          {overrides.length > 0 ? (
            <div className="space-y-1.5">
              {overrides.map((ov) => (
                <div
                  key={ov.override_id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rule bg-paper px-3 py-2"
                >
                  <span className="font-mono">{ov.override_id}</span>
                  <span>{ov.reason}</span>
                  <span className="font-mono tabular-nums text-ink-muted">
                    {formatEpochMsZh(ov.expires_at_epoch_ms)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </section>
  );
}
