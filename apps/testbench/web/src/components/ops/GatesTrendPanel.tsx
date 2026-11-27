import { formatDurationZh } from "@/components/ops/ops-formatters.ts";
import type {
  GatesDashboardTrendPoint,
  RegionCode,
  TestbenchGateResultRecord,
  TestbenchSuiteRunRecord,
} from "@/lib/api/ops.ts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  GATE_FULL_NAMES,
  REGION_LABELS,
  SUITE_LABELS,
} from "@pcr/ui";

export interface GatesTrendPanelProps {
  readonly enabledRegions: readonly RegionCode[];
  readonly latestReleaseByRegion: Readonly<
    Partial<Record<RegionCode, TestbenchSuiteRunRecord | null>>
  >;
  readonly trend30d: readonly GatesDashboardTrendPoint[];
  readonly gateRecords: readonly TestbenchGateResultRecord[];
}

function getConclusionLabel(conclusion: TestbenchGateResultRecord["conclusion"]): string {
  if (conclusion === "pass") {
    return "通过";
  }
  if (conclusion === "fail") {
    return "未通过";
  }
  if (conclusion === "waived") {
    return "已豁免";
  }
  if (conclusion === "skipped") {
    return "已跳过";
  }
  return "未完成";
}

function getConclusionVariant(
  conclusion: TestbenchGateResultRecord["conclusion"],
): "ok" | "destructive" | "warn" | "secondary" {
  if (conclusion === "pass") {
    return "ok";
  }
  if (conclusion === "fail") {
    return "destructive";
  }
  if (conclusion === "waived") {
    return "warn";
  }
  return "secondary";
}

function getSuiteStatusLabel(status: TestbenchSuiteRunRecord["status"] | undefined): string {
  if (status === "completed") {
    return "通过";
  }
  if (status === "failed") {
    return "未通过";
  }
  if (status === "running" || status === "queued") {
    return "执行中";
  }
  if (status === "aborted" || status === "incomplete" || status === "budget_exceeded") {
    return "未完成";
  }
  return "暂无记录";
}

const ALL_REGIONS: readonly RegionCode[] = ["CN-Region", "Global-Region"];

export function GatesTrendPanel({
  enabledRegions,
  latestReleaseByRegion,
  trend30d,
  gateRecords,
}: GatesTrendPanelProps) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {ALL_REGIONS.map((region) => {
          const isEnabled = enabledRegions.includes(region);
          const releaseRun = latestReleaseByRegion[region] ?? null;
          return (
            <Card key={region} className="min-w-0">
              <CardHeader>
                <div className="space-y-1">
                  <CardTitle className="text-sm">{REGION_LABELS[region]}</CardTitle>
                  <CardDescription>
                    {isEnabled
                      ? "已启用区域，计入最终发布门禁总结论"
                      : "未启用区域，不参与最终发布门禁总结论"}
                  </CardDescription>
                </div>
                <Badge variant={isEnabled ? "ok" : "secondary"}>
                  {isEnabled ? "已启用" : "未启用"}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-ink-muted">最近一次{SUITE_LABELS.release}套件结论</span>
                  <Badge variant={releaseRun?.status === "completed" ? "ok" : "secondary"}>
                    {getSuiteStatusLabel(releaseRun?.status)}
                  </Badge>
                </div>
                {releaseRun ? (
                  <div className="grid grid-cols-3 gap-2 rounded-lg border border-rule bg-paper p-2.5 tabular-nums">
                    <div>
                      <div className="text-[11px] text-ink-muted">通过项</div>
                      <div className="font-mono font-semibold text-ok">
                        {releaseRun.passed_count}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-ink-muted">失败项</div>
                      <div className="font-mono font-semibold text-bad">
                        {releaseRun.failed_count}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-ink-muted">执行耗时</div>
                      <div className="font-mono font-semibold text-ink">
                        {formatDurationZh(releaseRun.duration_ms)}
                      </div>
                    </div>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card className="min-w-0">
        <CardHeader>
          <div className="space-y-1">
            <CardTitle className="text-sm">两区过去三十天发布门禁趋势</CardTitle>
            <CardDescription>
              展示中国大陆区与海外区近三十天门禁通过率及首段音频就绪耗时走势
            </CardDescription>
          </div>
          <Badge variant="secondary">近三十天</Badge>
        </CardHeader>
        <CardContent>
          {trend30d.length === 0 ? (
            <div className="rounded-lg border border-rule bg-paper px-4 py-6 text-center text-xs text-ink-muted">
              暂无历史三十天趋势数据，触发发布或每夜套件后自动汇总。
            </div>
          ) : (
            <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
              <table className="w-full min-w-[520px] border-collapse text-left text-xs">
                <thead className="bg-paper-2 text-[11px] text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">日期</th>
                    <th className="px-3 py-2 font-medium">运营区域</th>
                    <th className="px-3 py-2 font-medium">套件编号</th>
                    <th className="px-3 py-2 text-right font-medium">门禁通过率</th>
                    <th className="px-3 py-2 text-right font-medium">首段音频就绪耗时 95 分位</th>
                  </tr>
                </thead>
                <tbody>
                  {trend30d.map((pt) => (
                    <tr
                      key={`${pt.region_code}-${pt.suite_run_id}-${pt.date_label}`}
                      className="border-b border-rule last:border-b-0"
                    >
                      <td className="px-3 py-2 font-mono tabular-nums text-ink">{pt.date_label}</td>
                      <td className="px-3 py-2 text-ink-2">{REGION_LABELS[pt.region_code]}</td>
                      <td className="px-3 py-2 font-mono text-ink-muted">{pt.suite_run_id}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-ink">
                        {(pt.pass_rate * 100).toFixed(1)}%
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-ink">
                        {formatDurationZh(pt.ttfa_p95_ms)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {gateRecords.length > 0 ? (
        <Card className="min-w-0">
          <CardHeader>
            <div className="space-y-1">
              <CardTitle className="text-sm">十六项门禁明细汇总</CardTitle>
              <CardDescription>覆盖门禁一至门禁十六的实测指标、阈值与失败样本定位</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
              <table className="w-full min-w-[600px] border-collapse text-left text-xs">
                <thead className="bg-paper-2 text-[11px] text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">门禁全称</th>
                    <th className="px-3 py-2 font-medium">区域</th>
                    <th className="px-3 py-2 text-right font-medium">实测 / 阈值</th>
                    <th className="px-3 py-2 font-medium">说明</th>
                    <th className="px-3 py-2 text-right font-medium">结论</th>
                  </tr>
                </thead>
                <tbody>
                  {gateRecords.map((rec) => (
                    <tr key={rec.gate_result_id} className="border-b border-rule last:border-b-0">
                      <td className="px-3 py-2 font-medium text-ink">
                        {GATE_FULL_NAMES[rec.gate_id]}
                      </td>
                      <td className="px-3 py-2 text-ink-2">{REGION_LABELS[rec.region_code]}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-ink">
                        {rec.metric_value} / {rec.threshold_value}
                      </td>
                      <td className="px-3 py-2 text-ink-muted">{rec.detail}</td>
                      <td className="px-3 py-2 text-right">
                        <Badge variant={getConclusionVariant(rec.conclusion)}>
                          {getConclusionLabel(rec.conclusion)}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
