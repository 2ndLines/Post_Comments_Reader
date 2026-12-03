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
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import type {
  TestbenchAppEnv,
  VoiceCalibrationReportDto,
  VoiceRecommendationDto,
} from "@/lib/testbench-types.ts";

interface VoiceCalibrationViewProps {
  readonly appEnv: TestbenchAppEnv;
  readonly report: VoiceCalibrationReportDto;
  readonly running: boolean;
  readonly exporting: boolean;
  readonly exportStatus: string | null;
  readonly onRunCalibration: () => void;
  readonly onExportLocalYaml: () => void;
}

function buildPrimaryLufsBySlot(
  recommendations: readonly VoiceRecommendationDto[],
): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (const rec of recommendations) {
    if (!map.has(rec.voice_id)) {
      map.set(rec.voice_id, rec.measured_lufs);
    }
  }
  return map;
}

function RecommendationRow({
  rec,
  isPrimary,
  slotDeltaLufs,
}: {
  readonly rec: VoiceRecommendationDto;
  readonly isPrimary: boolean;
  readonly slotDeltaLufs: number | null;
}) {
  const t = useT(COMMON_ZH_CN);
  const deltaText =
    slotDeltaLufs === null
      ? "--"
      : `${slotDeltaLufs > 0 ? "+" : ""}${slotDeltaLufs.toFixed(2)} ${t("term.lufs")}`;

  return (
    <tr className="border-b border-rule last:border-b-0">
      <td className="px-3 py-2 font-mono text-xs text-ink">{rec.voice_id}</td>
      <td className="px-3 py-2">
        <Badge variant={isPrimary ? "cool" : "secondary"}>
          {isPrimary ? t("calibration.role_primary") : t("calibration.role_backup")}
        </Badge>
      </td>
      <td className="px-3 py-2 font-mono text-xs text-ink-2">
        {rec.provider_id} / {rec.resolved_voice_id}
      </td>
      <td className="measured px-3 py-2 text-right font-mono text-xs">
        {rec.measured_lufs.toFixed(1)} {t("term.lufs")}
      </td>
      <td className="measured px-3 py-2 text-right font-mono text-xs text-ink-2">{deltaText}</td>
      <td className="measured px-3 py-2 text-right font-mono text-xs font-medium text-signal">
        {rec.recommended_gain_db > 0
          ? `+${rec.recommended_gain_db.toFixed(2)}`
          : rec.recommended_gain_db.toFixed(2)}{" "}
        {t("term.db")}
      </td>
      <td className="measured px-3 py-2 text-right font-mono text-xs">
        {rec.measured_true_peak_dbtp.toFixed(1)} / {rec.peak_limit_dbtp.toFixed(1)} {t("term.dbtp")}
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
  const primaryLufsMap = buildPrimaryLufsBySlot(report.recommendations);
  const seenPrimarySlots = new Set<string>();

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

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
            <table className="w-full min-w-[740px] border-collapse text-left text-xs">
              <thead className="bg-paper-2 text-[11px] text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("calibration.col_slot")}</th>
                  <th className="px-3 py-2 font-medium">{t("calibration.col_role")}</th>
                  <th className="px-3 py-2 font-medium">{t("calibration.col_resolved")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("calibration.col_lufs")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("calibration.col_delta")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("calibration.col_gain")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("calibration.col_peak")}</th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t("calibration.col_status")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.recommendations.map((rec) => {
                  const isPrimary = !seenPrimarySlots.has(rec.voice_id);
                  seenPrimarySlots.add(rec.voice_id);
                  const primaryLufs = primaryLufsMap.get(rec.voice_id);
                  const delta =
                    !isPrimary && primaryLufs !== undefined
                      ? rec.measured_lufs - primaryLufs
                      : null;
                  return (
                    <RecommendationRow
                      key={`${rec.voice_id}-${rec.provider_id}-${rec.resolved_voice_id}`}
                      rec={rec}
                      isPrimary={isPrimary}
                      slotDeltaLufs={delta}
                    />
                  );
                })}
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
