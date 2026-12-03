import { REGION_LABELS, useT } from "@pcr/ui";
import { useEffect, useState } from "react";
import { AsrDiffView } from "@/components/AsrDiffView.tsx";
import { AudioSegmentStrip } from "@/components/AudioSegmentStrip.tsx";
import { CostMeter } from "@/components/CostMeter.tsx";
import { JobTimeline } from "@/components/JobTimeline.tsx";
import { ScriptTable } from "@/components/ScriptTable.tsx";
import { StepInspector } from "@/components/StepInspector.tsx";
import { TransitionProvenance } from "@/components/TransitionProvenance.tsx";
import { TranslationCheckCard } from "@/components/TranslationCheckCard.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { VoiceAdjacencyStrip } from "@/components/VoiceAdjacencyStrip.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { RUN_DETAIL_ZH_CN } from "@/i18n/zh-CN/run-detail.ts";
import { getRunDetail, type RunDetailDto, rerunSingleRun } from "@/lib/api/run.ts";
import { SAMPLE_ASR_REPORT, SAMPLE_RUN_DETAIL } from "@/lib/sample-data.ts";
import type {
  AsrBackcheckReportDto,
  InspectRunReportDto,
  RegionCode,
  TestbenchRole,
} from "@/lib/testbench-types.ts";

export interface RunDetailPageProps {
  readonly runParamId: string | null;
  readonly regionCode?: RegionCode;
  readonly activeRole?: TestbenchRole;
  readonly inspectReport?: InspectRunReportDto;
  readonly inspectRunning?: boolean;
  readonly onRunInspect?: () => void;
  readonly asrReport?: AsrBackcheckReportDto;
  readonly expectedText?: string;
  readonly actualText?: string;
  readonly asrRunning?: boolean;
  readonly onExpectedChange?: (value: string) => void;
  readonly onActualChange?: (value: string) => void;
  readonly onRunAsr?: () => void;
  readonly onNavigateRunDetail?: (runId: string) => void;
}

const RUN_KIND_LABEL_MAP: Readonly<Record<string, keyof typeof COMMON_ZH_CN>> = {
  inspect: "mode.inspect",
  e2e: "mode.e2e",
  suite: "mode.suite",
  account_scenario: "mode.account_scenario",
  deletion: "mode.deletion",
};

const RUN_DETAIL_STATUS_MAP: Readonly<Record<string, keyof typeof COMMON_ZH_CN>> = {
  queued: "status.queued",
  running: "status.running",
  completed: "status.completed",
  stopped_at_step: "status.stopped_at_step",
  blocked: "status.blocked",
  failed: "status.failed",
  aborted: "status.aborted",
  budget_exceeded: "status.budget_exceeded",
};

export function RunDetailPage({
  runParamId,
  regionCode = "CN-Region",
  activeRole = "tb-dev",
  inspectReport,
  inspectRunning = false,
  onRunInspect,
  asrReport = SAMPLE_ASR_REPORT,
  expectedText = SAMPLE_ASR_REPORT.normalized_expected,
  actualText = SAMPLE_ASR_REPORT.normalized_actual,
  asrRunning = false,
  onExpectedChange = () => undefined,
  onActualChange = () => undefined,
  onRunAsr = () => undefined,
  onNavigateRunDetail,
}: RunDetailPageProps) {
  const t = useT(RUN_DETAIL_ZH_CN);
  const tCommon = useT(COMMON_ZH_CN);
  const [detail, setDetail] = useState<RunDetailDto>(SAMPLE_RUN_DETAIL);
  const [rerunning, setRerunning] = useState(false);

  useEffect(() => {
    if (!runParamId) {
      return;
    }
    let mounted = true;
    getRunDetail(runParamId)
      .then((fetched) => {
        if (mounted && fetched) {
          setDetail(fetched);
        }
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [runParamId]);

  const effectiveInspectReport =
    inspectReport && (!runParamId || inspectReport.run_id === runParamId)
      ? inspectReport
      : detail.inspect_report;

  async function handleRerun(): Promise<void> {
    setRerunning(true);
    try {
      const next = await rerunSingleRun(detail.run_id);
      if (onNavigateRunDetail) {
        onNavigateRunDetail(next.run_id);
      }
    } catch {
      if (onRunInspect) {
        onRunInspect();
      }
    } finally {
      setRerunning(false);
    }
  }

  return (
    <section data-stub-page="run-detail" className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("page.title")}</CardTitle>
            <CardDescription>{t("page.subtitle")}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="font-mono">
              {runParamId ?? detail.run_id}
            </Badge>
            <Badge variant="secondary">{REGION_LABELS[regionCode]}</Badge>
            <Button
              size="sm"
              disabled={rerunning || activeRole === "tb-viewer"}
              onClick={() => void handleRerun()}
            >
              {rerunning ? t("page.btn_rerunning") : t("page.btn_rerun")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-rule bg-paper p-2.5">
            <div className="text-[11px] text-ink-muted">{t("page.meta_mode")}</div>
            <div className="mt-0.5 font-medium text-ink">
              {tCommon(RUN_KIND_LABEL_MAP[detail.run_kind] ?? "mode.inspect")}
            </div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-2.5">
            <div className="text-[11px] text-ink-muted">{t("page.meta_code")}</div>
            <div className="mt-0.5 font-mono font-medium text-ink">{detail.git_sha}</div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-2.5">
            <div className="text-[11px] text-ink-muted">{t("page.meta_config")}</div>
            <div className="mt-0.5 font-mono font-medium text-ink">{detail.config_version}</div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-2.5">
            <div className="text-[11px] text-ink-muted">{t("page.meta_status")}</div>
            <div className="mt-0.5 font-medium text-ink">
              {tCommon(RUN_DETAIL_STATUS_MAP[detail.status] ?? "status.completed")}
            </div>
          </div>
        </CardContent>
      </Card>

      <CostMeter spentMicros={detail.cost_micros} budgetMicros={detail.budget_cap_micros} />

      <JobTimeline
        report={effectiveInspectReport}
        vendorSpans={detail.vendor_spans}
        ttfaMs={detail.ttfa_ms}
        running={inspectRunning}
        onRunInspect={onRunInspect}
      />

      <StepInspector
        steps={detail.steps}
        rerunning={rerunning || activeRole === "tb-viewer"}
        onRerun={() => void handleRerun()}
      />

      <ScriptTable units={detail.script_units} />

      <TranslationCheckCard checks={detail.translation_checks} />

      <TransitionProvenance transitions={detail.transitions} sourceUnits={detail.source_units} />

      <VoiceAdjacencyStrip sequence={detail.voice_sequence} />

      <AudioSegmentStrip
        segments={detail.audio_segments}
        explicitDisclosure={detail.explicit_disclosure}
        cerCeiling={asrReport.max_cer}
      />

      <AsrDiffView
        result={asrReport}
        expectedText={expectedText}
        actualText={actualText}
        maxCer={asrReport.max_cer}
        running={asrRunning}
        segments={detail.audio_segments}
        onExpectedChange={onExpectedChange}
        onActualChange={onActualChange}
        onRunBackcheck={onRunAsr}
      />
    </section>
  );
}
