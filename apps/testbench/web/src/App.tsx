import { ErrorBoundary, LocaleProvider, type PcrThemeMode, PcrUiProvider, useT } from "@pcr/ui";
import { type ErrorInfo, type ReactNode, Suspense, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { setActiveTestbenchRole } from "@/lib/api/run.ts";
import { useHashRoute } from "@/lib/router.ts";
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
  EvidenceLevel,
  GateSuiteName,
  GatesReportDto,
  InspectRunReportDto,
  RegionCode,
  TestbenchAppEnv,
  TestbenchPageId,
  TestbenchRole,
  VoiceCalibrationReportDto,
} from "@/lib/testbench-types.ts";
import { PAGE_RENDERERS } from "@/pages/registry.tsx";

function PageLoadingFallback() {
  const t = useT(COMMON_ZH_CN);
  return (
    <output
      data-slot="page-loading"
      aria-live="polite"
      className="block rounded-[var(--radius-card)] border border-rule bg-surface px-4 py-6 text-xs text-ink-2"
    >
      {t("shell.page_loading")}
    </output>
  );
}

export interface TestbenchRootProviderProps {
  readonly children: ReactNode;
  readonly themeMode?: PcrThemeMode;
  readonly onError?: (error: Error, errorInfo: ErrorInfo) => void;
  readonly onReset?: () => void;
}

export function TestbenchRootProvider({
  children,
  themeMode = "light",
  onError,
  onReset,
}: TestbenchRootProviderProps) {
  return (
    <PcrUiProvider themeMode={themeMode}>
      <LocaleProvider>
        <ErrorBoundary {...(onError ? { onError } : {})} {...(onReset ? { onReset } : {})}>
          {children}
        </ErrorBoundary>
      </LocaleProvider>
    </PcrUiProvider>
  );
}

export interface AppProps {
  readonly initialPageId?: TestbenchPageId;
}

function buildCalibrationSamples(regionCode: RegionCode) {
  if (regionCode === "CN-Region") {
    return [
      {
        voice_id: "HOST_PRIMARY",
        provider_id: "dashscope",
        resolved_voice_id: "longxiaochun_v2",
        measured_lufs: -13.8,
        measured_true_peak_dbtp: -1.6,
      },
      {
        voice_id: "HOST_PRIMARY",
        provider_id: "volcengine",
        resolved_voice_id: "zh_female_shuangkuaisisi_moon_bigtts",
        measured_lufs: -14.7,
        measured_true_peak_dbtp: -1.9,
      },
      {
        voice_id: "OP_DEDICATED",
        provider_id: "dashscope",
        resolved_voice_id: "longwan_v2",
        measured_lufs: -15.6,
        measured_true_peak_dbtp: -2.1,
      },
      {
        voice_id: "OP_DEDICATED",
        provider_id: "volcengine",
        resolved_voice_id: "zh_male_aojiaobazong_moon_bigtts",
        measured_lufs: -15.2,
        measured_true_peak_dbtp: -2.0,
      },
    ];
  }
  return [
    {
      voice_id: "HOST_PRIMARY",
      provider_id: "openai",
      resolved_voice_id: "coral",
      measured_lufs: -14.1,
      measured_true_peak_dbtp: -1.8,
    },
    {
      voice_id: "HOST_PRIMARY",
      provider_id: "elevenlabs",
      resolved_voice_id: "Rachel",
      measured_lufs: -14.9,
      measured_true_peak_dbtp: -1.7,
    },
    {
      voice_id: "OP_DEDICATED",
      provider_id: "openai",
      resolved_voice_id: "onyx",
      measured_lufs: -15.4,
      measured_true_peak_dbtp: -2.2,
    },
    {
      voice_id: "OP_DEDICATED",
      provider_id: "elevenlabs",
      resolved_voice_id: "Drew",
      measured_lufs: -15.0,
      measured_true_peak_dbtp: -2.0,
    },
  ];
}

export function App({ initialPageId = "gates" }: AppProps) {
  const { route, navigate } = useHashRoute(initialPageId);
  const [appEnv, setAppEnv] = useState<TestbenchAppEnv>("staging");
  const [regionCode, setRegionCode] = useState<RegionCode>("CN-Region");
  const [evidenceMode, setEvidenceMode] = useState<EvidenceLevel>(
    SAMPLE_GATES_REPORT.evidence_level,
  );
  const [activeRole, setActiveRole] = useState<TestbenchRole>("tb-dev");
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
    setActiveTestbenchRole(activeRole);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("pcr-tb-session-change", {
          detail: { regionCode, activeRole, appEnv, evidenceMode },
        }),
      );
    }
  }, [regionCode, activeRole, appEnv, evidenceMode]);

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
      setInspectReport(await postInspectSampleRun(regionCode));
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
      setAsrReport(
        await postAsrBackcheck({
          expected_text: expectedText,
          actual_text: actualText,
          max_cer: asrReport.max_cer,
        }),
      );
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
      const next = await postVoiceCalibration({
        region_code: regionCode,
        samples: buildCalibrationSamples(regionCode),
      });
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
        `${res.written_path}（${res.written_bytes} 字节，${res.sha256.slice(0, 12)}）`,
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
      setEvidenceMode(next.evidence_level);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setGatesRunning(false);
    }
  }

  const renderPage = PAGE_RENDERERS[route.pageId];

  return (
    <TestbenchRootProvider>
      <AppShell
        activePageId={route.pageId}
        appEnv={appEnv}
        regionCode={regionCode}
        evidenceMode={evidenceMode}
        activeRole={activeRole}
        errorBanner={errorBanner}
        onSelectPage={(pageId) => navigate(pageId)}
        onSelectRegion={setRegionCode}
        onSelectEvidenceMode={setEvidenceMode}
        onSelectRole={setActiveRole}
      >
        <ErrorBoundary key={route.pageId}>
          <Suspense fallback={<PageLoadingFallback />}>
            {renderPage({
              appEnv,
              regionCode,
              evidenceMode,
              activeRole,
              runParamId: route.paramId,
              onNavigate: navigate,
              onInspectReportReady: setInspectReport,
              inspectReport,
              inspectRunning,
              onRunInspect: () => void handleRunInspect(),
              asrReport,
              expectedText,
              actualText,
              asrRunning,
              onExpectedChange: setExpectedText,
              onActualChange: setActualText,
              onRunAsr: () => void handleRunAsr(),
              calReport,
              calRunning,
              exporting,
              exportStatus,
              onRunCalibration: () => void handleRunCalibration(),
              onExportLocalYaml: () => void handleExportLocal(),
              gatesReport,
              gatesRunning,
              selectedSuite,
              onSelectSuite: setSelectedSuite,
              onRunGates: () => void handleRunGates(),
            })}
          </Suspense>
        </ErrorBoundary>
      </AppShell>
    </TestbenchRootProvider>
  );
}

export default App;
