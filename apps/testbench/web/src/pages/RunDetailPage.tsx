import { AsrDiffView } from "@/components/AsrDiffView.tsx";
import { JobTimeline } from "@/components/JobTimeline.tsx";
import { RUN_DETAIL_ZH_CN } from "@/i18n/zh-CN/run-detail.ts";
import type { AsrBackcheckReportDto, InspectRunReportDto } from "@/lib/testbench-types.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export interface RunDetailPageProps {
  readonly runParamId: string | null;
  readonly inspectReport: InspectRunReportDto;
  readonly inspectRunning: boolean;
  readonly onRunInspect: () => void;
  readonly asrReport: AsrBackcheckReportDto;
  readonly expectedText: string;
  readonly actualText: string;
  readonly asrRunning: boolean;
  readonly onExpectedChange: (value: string) => void;
  readonly onActualChange: (value: string) => void;
  readonly onRunAsr: () => void;
}

export function RunDetailPage({
  runParamId,
  inspectReport,
  inspectRunning,
  onRunInspect,
  asrReport,
  expectedText,
  actualText,
  asrRunning,
  onExpectedChange,
  onActualChange,
  onRunAsr,
}: RunDetailPageProps) {
  const t = useT(RUN_DETAIL_ZH_CN);
  return (
    <div className="space-y-4">
      <StubPageLayout
        pageId="run-detail"
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        {...(runParamId ? { badgeText: runParamId } : {})}
      />
      <JobTimeline report={inspectReport} running={inspectRunning} onRunInspect={onRunInspect} />
      <AsrDiffView
        result={asrReport}
        expectedText={expectedText}
        actualText={actualText}
        maxCer={asrReport.max_cer}
        running={asrRunning}
        onExpectedChange={onExpectedChange}
        onActualChange={onActualChange}
        onRunBackcheck={onRunAsr}
      />
    </div>
  );
}
