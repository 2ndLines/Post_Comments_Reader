import { VoiceCalibrationView } from "@/components/VoiceCalibrationView.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { CALIBRATION_ZH_CN } from "@/i18n/zh-CN/calibration.ts";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import type { TestbenchAppEnv, VoiceCalibrationReportDto } from "@/lib/testbench-types.ts";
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

function computeMaxDualDeltaLufs(report: VoiceCalibrationReportDto): number {
  const primaryMap = new Map<string, number>();
  let maxDelta = 0;
  for (const rec of report.recommendations) {
    const first = primaryMap.get(rec.voice_id);
    if (first === undefined) {
      primaryMap.set(rec.voice_id, rec.measured_lufs);
    } else {
      const delta = Math.abs(rec.measured_lufs - first);
      if (delta > maxDelta) {
        maxDelta = delta;
      }
    }
  }
  return maxDelta;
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
  const tCommon = useT(COMMON_ZH_CN);
  const maxDualDelta = computeMaxDualDeltaLufs(report);
  const overshootCount = report.recommendations.filter((r) => r.true_peak_overshoot).length;

  return (
    <section data-stub-page="calibration" className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("page.title")}</CardTitle>
            <CardDescription>{t("page.subtitle")}</CardDescription>
          </div>
          <Badge variant={overshootCount === 0 ? "ok" : "destructive"} className="measured">
            {t("page.summary_overshoot")}: {overshootCount}
          </Badge>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-rule bg-paper p-3 text-xs">
            <div className="text-[11px] text-ink-muted">{t("page.summary_slots")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">
              {report.recommendations.length}
            </div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-3 text-xs">
            <div className="text-[11px] text-ink-muted">{t("page.summary_dual_delta")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">
              {maxDualDelta.toFixed(2)} {tCommon("term.lufs")}
            </div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-3 text-xs">
            <div className="text-[11px] text-ink-muted">{t("page.summary_overshoot")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">{overshootCount}</div>
          </div>
        </CardContent>
      </Card>

      <VoiceCalibrationView
        appEnv={appEnv}
        report={report}
        running={running}
        exporting={exporting}
        exportStatus={exportStatus}
        onRunCalibration={onRunCalibration}
        onExportLocalYaml={onExportLocalYaml}
      />
    </section>
  );
}
