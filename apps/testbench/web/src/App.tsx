import { AsrDiffView } from "@/components/AsrDiffView.tsx";
import { EvidenceBadge } from "@/components/EvidenceBadge.tsx";
import { GatesReportView } from "@/components/GatesReportView.tsx";
import { JobTimeline } from "@/components/JobTimeline.tsx";
import { VoiceCalibrationView } from "@/components/VoiceCalibrationView.tsx";
import {
  SAMPLE_ASR_REPORT,
  SAMPLE_CALIBRATION_REPORT,
  SAMPLE_GATES_REPORT,
  SAMPLE_INSPECT_REPORT,
} from "@/lib/sample-data.ts";
import {
  fetchRunnerHealth,
  postAsrBackcheck,
  postGatesRun,
  postInspectSampleRun,
  postLocalExportVoicesYaml,
  postVoiceCalibration,
} from "@/lib/testbench-api.ts";
import type {
  AsrBackcheckReportDto,
  GateSuiteName,
  GatesReportDto,
  InspectRunReportDto,
  RegionCode,
  TestbenchAppEnv,
  VoiceCalibrationReportDto,
} from "@/lib/testbench-types.ts";
import { Badge, Button, RegionBadge } from "@pcr/ui";
import { Activity, AudioWaveform, ShieldCheck, Sliders } from "lucide-react";
import { useEffect, useState } from "react";

type ActiveTab = "timeline" | "asr" | "calibration" | "gates";

const TAB_ITEMS: readonly { readonly id: ActiveTab; readonly label: string }[] = [
  { id: "timeline", label: "Inspect Timeline" },
  { id: "asr", label: "ASR Diff" },
  { id: "calibration", label: "Voice Calibration" },
  { id: "gates", label: "Gates & Attestation" },
];

function TabIcon({ id }: { readonly id: ActiveTab }) {
  if (id === "timeline") {
    return <Activity className="size-3.5" aria-hidden="true" />;
  }
  if (id === "asr") {
    return <AudioWaveform className="size-3.5" aria-hidden="true" />;
  }
  if (id === "calibration") {
    return <Sliders className="size-3.5" aria-hidden="true" />;
  }
  return <ShieldCheck className="size-3.5" aria-hidden="true" />;
}

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("gates");
  const [appEnv, setAppEnv] = useState<TestbenchAppEnv>("staging");
  const [regionCode, setRegionCode] = useState<RegionCode>("CN-Region");
  const [selectedSuite, setSelectedSuite] = useState<GateSuiteName>("smoke");
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [inspectReport, setInspectReport] = useState<InspectRunReportDto>(SAMPLE_INSPECT_REPORT);
  const [inspectRunning, setInspectRunning] = useState(false);

  const [asrReport, setAsrReport] = useState<AsrBackcheckReportDto>(SAMPLE_ASR_REPORT);
  const [expectedText, setExpectedText] = useState<string>(SAMPLE_ASR_REPORT.normalized_expected);
  const [actualText, setActualText] = useState<string>(SAMPLE_ASR_REPORT.normalized_actual);
  const [asrRunning, setAsrRunning] = useState(false);

  const [calReport, setCalReport] = useState<VoiceCalibrationReportDto>(SAMPLE_CALIBRATION_REPORT);
  const [calRunning, setCalRunning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  const [gatesReport, setGatesReport] = useState<GatesReportDto>(SAMPLE_GATES_REPORT);
  const [gatesRunning, setGatesRunning] = useState(false);

  useEffect(() => {
    let mounted = true;
    fetchRunnerHealth()
      .then((health) => {
        if (!mounted) {
          return;
        }
        setAppEnv(health.app_env);
        setRegionCode(health.region_code);
        setCalReport((prev) => ({
          ...prev,
          can_export_local: health.capabilities.export_to_config,
        }));
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, []);

  async function handleRunInspect() {
    setInspectRunning(true);
    setErrorBanner(null);
    try {
      const next = await postInspectSampleRun(regionCode);
      setInspectReport(next);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setInspectRunning(false);
    }
  }

  async function handleRunAsr() {
    setAsrRunning(true);
    setErrorBanner(null);
    try {
      const next = await postAsrBackcheck({
        expected_text: expectedText,
        actual_text: actualText,
        max_cer: asrReport.max_cer,
      });
      setAsrReport(next);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setAsrRunning(false);
    }
  }

  async function handleRunCalibration() {
    setCalRunning(true);
    setErrorBanner(null);
    setExportStatus(null);
    try {
      const samples =
        regionCode === "CN-Region"
          ? [
              {
                voice_id: "HOST_PRIMARY",
                resolved_voice_id: "longxiaochun_v2",
                measured_lufs: -13.8,
                measured_true_peak_dbtp: -1.6,
              },
              {
                voice_id: "OP_DEDICATED",
                resolved_voice_id: "longwan_v2",
                measured_lufs: -15.6,
                measured_true_peak_dbtp: -2.1,
              },
            ]
          : [
              {
                voice_id: "HOST_PRIMARY",
                resolved_voice_id: "coral",
                measured_lufs: -14.1,
                measured_true_peak_dbtp: -1.8,
              },
              {
                voice_id: "OP_DEDICATED",
                resolved_voice_id: "onyx",
                measured_lufs: -15.4,
                measured_true_peak_dbtp: -2.2,
              },
            ];
      const next = await postVoiceCalibration({ region_code: regionCode, samples });
      setCalReport(next);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setCalRunning(false);
    }
  }

  async function handleExportLocal() {
    setExporting(true);
    setErrorBanner(null);
    setExportStatus(null);
    try {
      const res = await postLocalExportVoicesYaml({
        relative_path: calReport.export_relative_path,
        yaml_content: calReport.updated_yaml,
      });
      setExportStatus(
        `Exported ${res.written_path} (${res.written_bytes} bytes, sha256=${res.sha256.slice(0, 12)})`,
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }

  async function handleRunGates() {
    setGatesRunning(true);
    setErrorBanner(null);
    try {
      const next = await postGatesRun({ region: regionCode, suite: selectedSuite });
      setGatesReport(next);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setGatesRunning(false);
    }
  }

  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="tb-toolbar sticky top-0 z-20">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="flex items-center gap-3">
            <h1 className="font-heading text-base font-semibold tracking-tight text-ink">
              PCR Converged Testbench
            </h1>
            <RegionBadge regionCode={regionCode} compact />
            <Badge variant={appEnv === "local" ? "ok" : "warn"} data-app-env={appEnv}>
              {appEnv.toUpperCase()}
            </Badge>
            <EvidenceBadge level={gatesReport.evidence_level} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Region"
              value={regionCode}
              onChange={(e) => setRegionCode(e.target.value as RegionCode)}
              className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs text-ink"
            >
              <option value="CN-Region">CN-Region</option>
              <option value="Global-Region">Global-Region</option>
            </select>

            <nav aria-label="Testbench Views" className="flex flex-wrap items-center gap-1">
              {TAB_ITEMS.map((tab) => (
                <Button
                  key={tab.id}
                  size="sm"
                  variant={activeTab === tab.id ? "default" : "ghost"}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <TabIcon id={tab.id} />
                  <span>{tab.label}</span>
                </Button>
              ))}
            </nav>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-5 px-6 py-6">
        {errorBanner !== null ? (
          <div className="rounded-lg border border-bad/25 bg-bad-soft px-4 py-2.5 text-xs text-bad">
            {errorBanner}
          </div>
        ) : null}

        {activeTab === "timeline" ? (
          <JobTimeline
            report={inspectReport}
            running={inspectRunning}
            onRunInspect={() => void handleRunInspect()}
          />
        ) : null}
        {activeTab === "asr" ? (
          <AsrDiffView
            result={asrReport}
            expectedText={expectedText}
            actualText={actualText}
            maxCer={asrReport.max_cer}
            running={asrRunning}
            onExpectedChange={setExpectedText}
            onActualChange={setActualText}
            onRunBackcheck={() => void handleRunAsr()}
          />
        ) : null}
        {activeTab === "calibration" ? (
          <VoiceCalibrationView
            appEnv={appEnv}
            report={calReport}
            running={calRunning}
            exporting={exporting}
            exportStatus={exportStatus}
            onRunCalibration={() => void handleRunCalibration()}
            onExportLocalYaml={() => void handleExportLocal()}
          />
        ) : null}
        {activeTab === "gates" ? (
          <GatesReportView
            report={gatesReport}
            running={gatesRunning}
            selectedSuite={selectedSuite}
            onSelectSuite={setSelectedSuite}
            onRunGates={() => void handleRunGates()}
          />
        ) : null}
      </main>
    </div>
  );
}

export default App;
