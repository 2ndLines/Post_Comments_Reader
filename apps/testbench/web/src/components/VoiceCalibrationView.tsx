import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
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

function RecommendationRow({ rec }: { readonly rec: VoiceRecommendationDto }) {
  return (
    <tr className="border-b border-rule last:border-b-0">
      <td className="px-3 py-2 font-mono text-xs text-ink">{rec.voice_id}</td>
      <td className="px-3 py-2 font-mono text-xs text-ink-2">{rec.resolved_voice_id}</td>
      <td className="num px-3 py-2 text-right font-mono text-xs">
        {rec.measured_lufs.toFixed(1)} LUFS
      </td>
      <td className="num px-3 py-2 text-right font-mono text-xs font-medium text-signal">
        {rec.recommended_gain_db > 0
          ? `+${rec.recommended_gain_db.toFixed(2)}`
          : rec.recommended_gain_db.toFixed(2)}{" "}
        dB
      </td>
      <td className="num px-3 py-2 text-right font-mono text-xs">
        {rec.peak_limit_dbtp.toFixed(1)} dBTP
      </td>
      <td className="px-3 py-2 text-right">
        <Badge variant={rec.true_peak_overshoot ? "destructive" : "ok"}>
          {rec.true_peak_overshoot ? "PEAK OVERSHOOT" : "SAFE <= -1.0 dBTP"}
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
  const canExport = appEnv === "local" && report.can_export_local;

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>Offline Voice Loudness Calibration</CardTitle>
          <CardDescription>
            Target <span className="measured">{report.target_loudness_lufs} LUFS</span> · Ceiling{" "}
            <span className="measured">{report.max_peak_limit_dbtp} dBTP</span> · File{" "}
            <span className="font-mono">{report.export_relative_path}</span>
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={running} onClick={onRunCalibration}>
            {running ? "Recalculating..." : "Compute Calibration Diff"}
          </Button>
          <Button
            size="sm"
            disabled={!canExport || exporting}
            data-export-disabled={canExport ? "false" : "true"}
            onClick={onExportLocalYaml}
          >
            {exporting ? "Exporting..." : "Export YAML to Local config/"}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!canExport ? (
          <div className="rounded-lg border border-warn/25 bg-warn-soft px-3 py-2 text-xs text-warn">
            APP_ENV=STAGING read-only policy active: direct writes to local config/ are disabled.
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
                  <th className="px-3 py-2 font-medium">voice_id</th>
                  <th className="px-3 py-2 font-medium">resolved_voice_id</th>
                  <th className="px-3 py-2 text-right font-medium">measured_lufs</th>
                  <th className="px-3 py-2 text-right font-medium">recommended_gain_db</th>
                  <th className="px-3 py-2 text-right font-medium">peak_limit_dbtp</th>
                  <th className="px-3 py-2 text-right font-medium">status</th>
                </tr>
              </thead>
              <tbody>
                {report.recommendations.map((rec) => (
                  <RecommendationRow key={`${rec.voice_id}-${rec.resolved_voice_id}`} rec={rec} />
                ))}
              </tbody>
            </table>
          </div>

          <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
            <div className="mb-2 flex items-center justify-between text-xs text-ink-muted">
              <span className="font-mono font-medium text-ink">Unified YAML Diff Preview</span>
              <span className="measured">SHA-256 {report.updated_yaml_sha256.slice(0, 12)}</span>
            </div>
            <pre className="max-h-72 overflow-x-auto font-mono text-[11px] leading-5 text-ink-2">
              {report.diff_patch || "No changes relative to current voices YAML."}
            </pre>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
