import type {
  AsrBackcheckReportDto,
  GateSuiteName,
  GatesReportDto,
  InspectRunReportDto,
  TestbenchAppEnv,
  TestbenchPageId,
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
import { WaiversPage } from "./WaiversPage.tsx";

export interface PageRenderContext {
  readonly appEnv: TestbenchAppEnv;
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
      report={ctx.inspectReport}
      running={ctx.inspectRunning}
      onRunInspect={ctx.onRunInspect}
    />
  ),
  "run-detail": (ctx) => (
    <RunDetailPage
      runParamId={ctx.runParamId}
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
    />
  ),
  "run-history": () => <RunHistoryPage />,
  suites: () => <SuitesPage />,
  compare: () => <ComparePage />,
  fixtures: () => <FixturesPage />,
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
