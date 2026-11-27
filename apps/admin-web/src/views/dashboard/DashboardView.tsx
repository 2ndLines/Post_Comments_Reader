import { type AdminTranslator, getAdminRoleLabel, getRegionLabel } from "@/i18n/labels.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { DASHBOARD_ZH_CN } from "@/i18n/zh-CN/dashboard.ts";
import { isFinancialVisible } from "@/lib/sample-admin-state.ts";
import type { AdminComputeCostReport, AdminRole, RegionCode } from "@pcr/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  UsageBreakdown,
  useT,
} from "@pcr/ui";

export interface DashboardViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly costReport: AdminComputeCostReport;
}

interface KpiMetricItem {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
  readonly variant: "ok" | "cool" | "warn";
}

const DASHBOARD_DICT = { ...ADMIN_COMMON_ZH_CN, ...DASHBOARD_ZH_CN } as const;

function buildRegionKpis(t: AdminTranslator, regionCode: RegionCode): readonly KpiMetricItem[] {
  const isCn = regionCode === "CN-Region";
  return [
    {
      label: t("dashboard.kpi_cache_hit_label"),
      value: isCn ? t("dashboard.kpi_cache_hit_cn") : t("dashboard.kpi_cache_hit_global"),
      hint: t("dashboard.kpi_cache_hit_hint"),
      variant: "ok",
    },
    {
      label: t("dashboard.kpi_ttfa_label"),
      value: isCn ? t("dashboard.kpi_ttfa_cn") : t("dashboard.kpi_ttfa_global"),
      hint: t("dashboard.kpi_ttfa_hint"),
      variant: "ok",
    },
    {
      label: t("dashboard.kpi_hedge_label"),
      value: isCn ? t("dashboard.kpi_hedge_cn") : t("dashboard.kpi_hedge_global"),
      hint: t("dashboard.kpi_hedge_hint"),
      variant: "cool",
    },
    {
      label: t("dashboard.kpi_maker_checker_label"),
      value: isCn ? t("dashboard.kpi_maker_checker_cn") : t("dashboard.kpi_maker_checker_global"),
      hint: t("dashboard.kpi_maker_checker_hint"),
      variant: "warn",
    },
  ];
}

export function DashboardView({ activeRole, regionCode, costReport }: DashboardViewProps) {
  const t = useT(DASHBOARD_DICT) as AdminTranslator;
  const financialVisible = isFinancialVisible(activeRole);
  const regionLabel = getRegionLabel(regionCode);
  const kpis = buildRegionKpis(t, regionCode);

  return (
    <div data-view="dashboard" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("dashboard.title")}</CardTitle>
            <CardDescription>
              {t("dashboard.description", {
                区域: regionLabel,
                角色: getAdminRoleLabel(activeRole),
              })}
            </CardDescription>
          </div>
          <Badge variant={financialVisible ? "ok" : "outline"}>
            {financialVisible ? t("dashboard.badge_owner") : t("dashboard.badge_non_owner")}
          </Badge>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {kpis.map((item) => (
              <div
                key={item.label}
                className="min-w-0 rounded-lg border border-rule bg-paper p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-ink-muted">{item.label}</span>
                  <Badge variant={item.variant}>{regionLabel}</Badge>
                </div>
                <div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-ink">
                  {item.value}
                </div>
                <div className="mt-1 text-[11px] text-ink-muted">{item.hint}</div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <UsageBreakdown
        regionCode={regionCode}
        windowHours={costReport.window_hours}
        financialVisible={financialVisible}
        localizedOnly
        llmInputTokensTotal={costReport.llm_input_tokens_total}
        llmOutputTokensTotal={costReport.llm_output_tokens_total}
        ttsPrimaryCharsTotal={costReport.tts_primary_chars_total}
        ttsHedgedExtraCharsTotal={costReport.tts_hedged_extra_chars_total}
        ttsHedgedExtraCost={financialVisible ? costReport.tts_hedged_extra_cost : null}
      />
    </div>
  );
}
