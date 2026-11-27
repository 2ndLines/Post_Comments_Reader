import { VoiceCalibrationView } from "@/components/VoiceCalibrationView.tsx";
import { CALIBRATION_ZH_CN } from "@/i18n/zh-CN/calibration.ts";
import type { TestbenchAppEnv, VoiceCalibrationReportDto } from "@/lib/testbench-types.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export interface CalibrationPageProps {
  readonly appEnv: TestbenchAppEnv;
  readonly report: VoiceCalibrationReportDto;
  readonly running: boolean;
  readonly exporting: boolean;
  readonly exportStatus: string | null;
  readonly onRunCalibration: () => void;
  readonly onExportLocalYaml: () => void;
}

export function CalibrationPage({
  appEnv,
  report,
  running,
  exporting,
  exportStatus,
  onRunCalibration,
  onExportLocalYaml,
}: CalibrationPageProps) {
  const t = useT(CALIBRATION_ZH_CN);
  return (
    <div className="space-y-4">
      <StubPageLayout pageId="calibration" title={t("page.title")} subtitle={t("page.subtitle")} />
      <VoiceCalibrationView
        appEnv={appEnv}
        report={report}
        running={running}
        exporting={exporting}
        exportStatus={exportStatus}
        onRunCalibration={onRunCalibration}
        onExportLocalYaml={onExportLocalYaml}
      />
    </div>
  );
}
