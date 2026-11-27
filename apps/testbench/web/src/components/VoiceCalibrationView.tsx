import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import type {
  TestbenchAppEnv,
  VoiceCalibrationReportDto,
  VoiceRecommendationDto,
} from "@/lib/testbench-types.ts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigDiffViewer,
  useT,
} from "@pcr/ui";

interface VoiceCalibrationViewProps {
  readonly appEnv: TestbenchAppEnv;
  readonly report: VoiceCalibrationReportDto;
  readonly running: boolean;
  readonly exporting: boolean;
  readonly exportStatus: string | null;
  readonly onRunCalibration: () => void;
  readonly onExportLocalYaml: () => void;
}

function RecommendationRow({ rec }: { readonly rec: VoiceRecommendationDto }) {
  const t = useT(COMMON_ZH_CN);
  return (
    <tr className="border-b border-rule last:border-b-0">
      <td className="px-3 py-2 font-mono text-xs text-ink">{rec.voice_id}</td>
      <td className="px-3 py-2 font-mono text-xs text-ink-2">{rec.resolved_voice_id}</td>
      <td className="num px-3 py-2 text-right font-mono text-xs">
        {rec.measured_lufs.toFixed(1)} {t("term.lufs")}
      </td>
      <td className="num px-3 py-2 text-right font-mono text-xs font-medium text-signal">
        {rec.recommended_gain_db > 0
          ? `+${rec.recommended_gain_db.toFixed(2)}`
          : rec.recommended_gain_db.toFixed(2)}{" "}
        {t("term.db")}
      </td>
      <td className="num px-3 py-2 text-right font-mono text-xs">
        {rec.peak_limit_dbtp.toFixed(1)} {t("term.dbtp")}
      </td>
      <td className="px-3 py-2 text-right">
        <Badge variant={rec.true_peak_overshoot ? "destructive" : "ok"}>
          {rec.true_peak_overshoot ? t("calibration.badge_overshoot") : t("calibration.badge_safe")}
        </Badge>
      </td>
    </tr>
  );
}

export function VoiceCalibrationView({
  appEnv,
  report,
  running,
  exporting,
  exportStatus,
  onRunCalibration,
  onExportLocalYaml,
}: VoiceCalibrationViewProps) {
  const t = useT(COMMON_ZH_CN);
  const canExport = appEnv === "local" && report.can_export_local;

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{t("calibration.title")}</CardTitle>
          <CardDescription>
            {t("calibration.target")}{" "}
            <span className="measured">
              {report.target_loudness_lufs} {t("term.lufs")}
            </span>{" "}
            · {t("calibration.ceiling")}{" "}
            <span className="measured">
              {report.max_peak_limit_dbtp} {t("term.dbtp")}
            </span>{" "}
            · {t("calibration.file")}{" "}
            <span className="font-mono">{report.export_relative_path}</span>
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={running} onClick={onRunCalibration}>
            {running ? t("calibration.btn_recalculating") : t("calibration.btn_compute")}
          </Button>
          <Button
            size="sm"
            disabled={!canExport || exporting}
            data-export-disabled={canExport ? "false" : "true"}
            onClick={onExportLocalYaml}
          >
            {exporting ? t("calibration.btn_exporting") : t("calibration.btn_export")}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!canExport ? (
          <div className="rounded-lg border border-warn/25 bg-warn-soft px-3 py-2 text-xs text-warn">
            {t("calibration.staging_notice")}
          </div>
        ) : null}
        {exportStatus !== null ? (
          <div className="rounded-lg border border-ok/25 bg-ok-soft px-3 py-2 text-xs text-ok">
            {exportStatus}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs">
              <thead className="bg-paper-2 text-[11px] text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("calibration.col_slot")}</th>
                  <th className="px-3 py-2 font-medium">{t("calibration.col_resolved")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("calibration.col_lufs")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("calibration.col_gain")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("calibration.col_peak")}</th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t("calibration.col_status")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.recommendations.map((rec) => (
                  <RecommendationRow key={`${rec.voice_id}-${rec.resolved_voice_id}`} rec={rec} />
                ))}
              </tbody>
            </table>
          </div>

          <ConfigDiffViewer
            title={t("calibration.diff_title")}
            localizedOnly
            diffText={report.diff_patch}
            checksumSha256={report.updated_yaml_sha256}
            emptyMessage={t("calibration.diff_empty")}
          />
        </div>
      </CardContent>
    </Card>
  );
}
