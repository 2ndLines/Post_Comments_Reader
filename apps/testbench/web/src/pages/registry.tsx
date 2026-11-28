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
import { AttestationsPage } from "./AttestationsPage.tsx";
import { AuditPage } from "./AuditPage.tsx";
import { BaselinesPage } from "./BaselinesPage.tsx";
import { CalibrationPage } from "./CalibrationPage.tsx";
import { ClientResultsPage } from "./ClientResultsPage.tsx";
import { ComparePage } from "./ComparePage.tsx";
import { CostPage } from "./CostPage.tsx";
import { FailuresPage } from "./FailuresPage.tsx";
import { FixturesPage } from "./FixturesPage.tsx";
import { GatesPage } from "./GatesPage.tsx";
import { QualPage } from "./QualPage.tsx";
import { ReconciliationPage } from "./ReconciliationPage.tsx";
import { RecordingsPage } from "./RecordingsPage.tsx";
import { ReviewsPage } from "./ReviewsPage.tsx";
import { RunDetailPage } from "./RunDetailPage.tsx";
import { RunHistoryPage } from "./RunHistoryPage.tsx";
import { SamplePacksPage } from "./SamplePacksPage.tsx";
import { SingleRunPage } from "./SingleRunPage.tsx";
import { SuitesPage } from "./SuitesPage.tsx";
import { ThresholdsPage } from "./ThresholdsPage.tsx";
import { VendorsPage } from "./VendorsPage.tsx";
import { WaiversPage } from "./WaiversPage.tsx";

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
