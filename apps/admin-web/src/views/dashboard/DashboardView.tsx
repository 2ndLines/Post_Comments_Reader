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

function buildRegionKpis(regionCode: RegionCode): readonly KpiMetricItem[] {
  const isCn = regionCode === "CN-Region";
  return [
    {
      label: "公共缓存命中 P95 耗时",
      value: isCn ? "182 ms" : "205 ms",
      hint: "门禁基线 <= 300 ms",
      variant: "ok",
    },
    {
      label: "同语种冷启动 TTFA P95",
      value: isCn ? "1,180 ms" : "1,240 ms",
      hint: "门禁基线 <= 1,500 ms",
      variant: "ok",
    },
    {
      label: "语音对冲切换延迟 P95",
      value: isCn ? "34 ms" : "38 ms",
      hint: "门禁基线 <= 50 ms",
      variant: "cool",
    },
    {
      label: "待复核 Maker-Checker 工单",
      value: isCn ? "1 项" : "0 项",
      hint: "跨审批人复核队列",
      variant: "warn",
    },
  ];
}

export function DashboardView({ activeRole, regionCode, costReport }: DashboardViewProps) {
  const financialVisible = isFinancialVisible(activeRole);
  const kpis = buildRegionKpis(regionCode);

  return (
    <div data-view="dashboard" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>区域运行总览与 SLO 健康基线</CardTitle>
            <CardDescription>
              当前隔离域 <span className="font-mono">{regionCode}</span> · 活跃角色{" "}
              <span className="font-mono">{activeRole}</span> · 仅展示 SLO 延时与算力健康指标
            </CardDescription>
          </div>
          <Badge variant={financialVisible ? "ok" : "outline"}>
            {financialVisible ? "财务金额已解锁（owner）" : "技术运维视角（金额列隐藏）"}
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
                  <Badge variant={item.variant}>{regionCode === "CN-Region" ? "CN" : "GL"}</Badge>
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
        llmInputTokensTotal={costReport.llm_input_tokens_total}
        llmOutputTokensTotal={costReport.llm_output_tokens_total}
        ttsPrimaryCharsTotal={costReport.tts_primary_chars_total}
        ttsHedgedExtraCharsTotal={costReport.tts_hedged_extra_chars_total}
        ttsHedgedExtraCost={financialVisible ? costReport.tts_hedged_extra_cost : null}
      />
    </div>
  );
}
