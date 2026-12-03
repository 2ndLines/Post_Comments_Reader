import { lazy } from "react";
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

const AttestationsPage = lazy(() =>
  import("./AttestationsPage.tsx").then((m) => ({ default: m.AttestationsPage })),
);
const AuditPage = lazy(() => import("./AuditPage.tsx").then((m) => ({ default: m.AuditPage })));
const BaselinesPage = lazy(() =>
  import("./BaselinesPage.tsx").then((m) => ({ default: m.BaselinesPage })),
);
const CalibrationPage = lazy(() =>
  import("./CalibrationPage.tsx").then((m) => ({ default: m.CalibrationPage })),
);
const ClientResultsPage = lazy(() =>
  import("./ClientResultsPage.tsx").then((m) => ({ default: m.ClientResultsPage })),
);
const ComparePage = lazy(() =>
  import("./ComparePage.tsx").then((m) => ({ default: m.ComparePage })),
);
const CostPage = lazy(() => import("./CostPage.tsx").then((m) => ({ default: m.CostPage })));
const FailuresPage = lazy(() =>
  import("./FailuresPage.tsx").then((m) => ({ default: m.FailuresPage })),
);
const FixturesPage = lazy(() =>
  import("./FixturesPage.tsx").then((m) => ({ default: m.FixturesPage })),
);
const GatesPage = lazy(() => import("./GatesPage.tsx").then((m) => ({ default: m.GatesPage })));
const QualPage = lazy(() => import("./QualPage.tsx").then((m) => ({ default: m.QualPage })));
const ReconciliationPage = lazy(() =>
  import("./ReconciliationPage.tsx").then((m) => ({ default: m.ReconciliationPage })),
);
const RecordingsPage = lazy(() =>
  import("./RecordingsPage.tsx").then((m) => ({ default: m.RecordingsPage })),
);
const ReviewsPage = lazy(() =>
  import("./ReviewsPage.tsx").then((m) => ({ default: m.ReviewsPage })),
);
const RunDetailPage = lazy(() =>
  import("./RunDetailPage.tsx").then((m) => ({ default: m.RunDetailPage })),
);
const RunHistoryPage = lazy(() =>
  import("./RunHistoryPage.tsx").then((m) => ({ default: m.RunHistoryPage })),
);
const SamplePacksPage = lazy(() =>
  import("./SamplePacksPage.tsx").then((m) => ({ default: m.SamplePacksPage })),
);
const SingleRunPage = lazy(() =>
  import("./SingleRunPage.tsx").then((m) => ({ default: m.SingleRunPage })),
);
const SuitesPage = lazy(() => import("./SuitesPage.tsx").then((m) => ({ default: m.SuitesPage })));
const ThresholdsPage = lazy(() =>
  import("./ThresholdsPage.tsx").then((m) => ({ default: m.ThresholdsPage })),
);
const VendorsPage = lazy(() =>
  import("./VendorsPage.tsx").then((m) => ({ default: m.VendorsPage })),
);
const WaiversPage = lazy(() =>
  import("./WaiversPage.tsx").then((m) => ({ default: m.WaiversPage })),
);

export interface PageRenderContext {
  readonly appEnv: TestbenchAppEnv;
  readonly regionCode: RegionCode;
  readonly evidenceMode: EvidenceLevel;
  readonly activeRole: TestbenchRole;
  readonly runParamId: string | null;
  readonly onNavigate: (pageId: TestbenchPageId, paramId?: string | null) => void;
  readonly onInspectReportReady: (report: InspectRunReportDto) => void;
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
  readonly calReport: VoiceCalibrationReportDto;
  readonly calRunning: boolean;
  readonly exporting: boolean;
  readonly exportStatus: string | null;
  readonly onRunCalibration: () => void;
  readonly onExportLocalYaml: () => void;
  readonly gatesReport: GatesReportDto;
  readonly gatesRunning: boolean;
  readonly selectedSuite: GateSuiteName;
  readonly onSelectSuite: (suite: GateSuiteName) => void;
  readonly onRunGates: () => void;
}

export const PAGE_RENDERERS: Readonly<
  Record<TestbenchPageId, (ctx: PageRenderContext) => React.ReactNode>
> = {
  "single-run": (ctx) => (
    <SingleRunPage
      appEnv={ctx.appEnv}
      regionCode={ctx.regionCode}
      evidenceMode={ctx.evidenceMode}
      activeRole={ctx.activeRole}
      onInspectReportReady={ctx.onInspectReportReady}
      onNavigateRunDetail={(runId) => ctx.onNavigate("run-detail", runId)}
    />
  ),
  "run-detail": (ctx) => (
    <RunDetailPage
      runParamId={ctx.runParamId}
      regionCode={ctx.regionCode}
      activeRole={ctx.activeRole}
      inspectReport={ctx.inspectReport}
      inspectRunning={ctx.inspectRunning}
      onRunInspect={ctx.onRunInspect}
      asrReport={ctx.asrReport}
      expectedText={ctx.expectedText}
      actualText={ctx.actualText}
      asrRunning={ctx.asrRunning}
      onExpectedChange={ctx.onExpectedChange}
      onActualChange={ctx.onActualChange}
      onRunAsr={ctx.onRunAsr}
      onNavigateRunDetail={(runId) => ctx.onNavigate("run-detail", runId)}
    />
  ),
  "run-history": (ctx) => (
    <RunHistoryPage
      regionCode={ctx.regionCode}
      onOpenRun={(runId) => ctx.onNavigate("run-detail", runId)}
    />
  ),
  suites: () => <SuitesPage />,
  compare: (ctx) => <ComparePage regionCode={ctx.regionCode} />,
  fixtures: (ctx) => <FixturesPage regionCode={ctx.regionCode} />,
  calibration: (ctx) => (
    <CalibrationPage
      appEnv={ctx.appEnv}
      report={ctx.calReport}
      running={ctx.calRunning}
      exporting={ctx.exporting}
      exportStatus={ctx.exportStatus}
      onRunCalibration={ctx.onRunCalibration}
      onExportLocalYaml={ctx.onExportLocalYaml}
    />
  ),
  vendors: (ctx) => <VendorsPage appEnv={ctx.appEnv} regionCode={ctx.regionCode} />,
  gates: (ctx) => (
    <GatesPage
      report={ctx.gatesReport}
      running={ctx.gatesRunning}
      selectedSuite={ctx.selectedSuite}
      onSelectSuite={ctx.onSelectSuite}
      onRunGates={ctx.onRunGates}
    />
  ),
  attestations: () => <AttestationsPage />,
  "client-results": () => <ClientResultsPage />,
  failures: () => <FailuresPage />,
  waivers: () => <WaiversPage />,
  baselines: () => <BaselinesPage />,
  recordings: () => <RecordingsPage />,
  reviews: () => <ReviewsPage />,
  thresholds: () => <ThresholdsPage />,
  reconciliation: () => <ReconciliationPage />,
  cost: () => <CostPage />,
  "sample-packs": () => <SamplePacksPage />,
  qual: () => <QualPage />,
  audit: () => <AuditPage />,
};
