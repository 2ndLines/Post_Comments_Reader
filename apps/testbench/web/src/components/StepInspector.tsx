import { JsonViewer, useT } from "@pcr/ui";
import { Badge, type BadgeVariant } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { RUN_DETAIL_ZH_CN } from "@/i18n/zh-CN/run-detail.ts";
import type { RunStepDetailDto } from "@/lib/api/run.ts";
import { formatMicrosAsUsdZh } from "@/lib/testbench-helpers.ts";

export interface StepInspectorProps {
  readonly steps: readonly RunStepDetailDto[];
  readonly rerunning?: boolean;
  readonly onRerun?: () => void;
}

const STEP_STAGE_LABELS: Readonly<Record<string, keyof typeof COMMON_ZH_CN>> = {
  canonicalize: "stage.canonicalize",
  clean: "stage.clean",
  language_route: "stage.language_route",
  rerank: "stage.rerank",
  translate: "stage.translate",
  script: "stage.script",
  moderation: "stage.moderation",
  director: "stage.director",
  tts_sanitize: "stage.tts_sanitize",
  voice_assign: "stage.voice_assign",
  tts_synthesize: "stage.tts_synthesize",
  tts_synth: "stage.tts_synth",
  audio_postproc: "stage.audio_postproc",
};

const STEP_STATUS_LABELS: Readonly<Record<string, keyof typeof COMMON_ZH_CN>> = {
  completed: "status.completed",
  COMPLETED: "status.completed",
  blocked: "status.blocked",
  BLOCKED: "status.blocked",
  failed: "status.failed",
  FAILED: "status.failed",
  stopped_at_step: "status.stopped_at_step",
  STOPPED_AT_HOOK: "status.stopped_at_hook",
  skipped: "status.skipped",
  SKIPPED: "status.skipped",
  aborted: "status.aborted",
  ABORTED: "status.aborted",
  queued: "status.queued",
  running: "status.running",
  budget_exceeded: "status.budget_exceeded",
};

function stepStatusBadge(status: string): BadgeVariant {
  if (status === "blocked" || status === "failed" || status === "BLOCKED" || status === "FAILED") {
    return "destructive";
  }
  if (status === "stopped_at_step" || status === "STOPPED_AT_HOOK") {
    return "warn";
  }
  return "ok";
}

function StepRow({ step }: { readonly step: RunStepDetailDto }) {
  const tCommon = useT(COMMON_ZH_CN);
  const tDetail = useT(RUN_DETAIL_ZH_CN);
  const labelKey = STEP_STAGE_LABELS[step.step_name];
  const stepTitle = labelKey ? tCommon(labelKey) : step.step_name;
  const statusKey = STEP_STATUS_LABELS[step.status] ?? "status.completed";
  const statusLabel = tCommon(statusKey);
  const vendorLabel =
    step.provider_id && step.model_id
      ? `${step.provider_id} / ${step.model_id}`
      : (step.provider_id ?? tDetail("steps.no_vendor"));

  return (
    <div
      data-step-name={step.step_name}
      className="space-y-3 rounded-lg border border-rule bg-paper p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="measured rounded bg-paper-2 px-1.5 py-0.5 text-[11px] font-semibold text-ink">
            {step.seq}
          </span>
          <span className="text-xs font-semibold text-ink">{stepTitle}</span>
          <Badge variant={stepStatusBadge(step.status)}>{statusLabel}</Badge>
        </div>
        <div className="measured flex flex-wrap items-center gap-3 text-[11px] text-ink-2">
          <span>
            {tDetail("steps.vendor")}: <span className="font-mono">{vendorLabel}</span>
          </span>
          <span>
            {tDetail("steps.duration")}: {step.duration_ms} {tCommon("term.ms")}
          </span>
          <span>{formatMicrosAsUsdZh(step.cost_micros)}</span>
        </div>
      </div>

      {step.error_code || step.error_message ? (
        <div className="rounded-md border border-bad/30 bg-bad-soft px-3 py-1.5 font-mono text-xs text-bad">
          {step.error_code ?? ""} {step.error_message ?? ""}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <JsonViewer title={tDetail("steps.input_title")} data={step.input_summary} />
        <JsonViewer title={tDetail("steps.output_title")} data={step.output_summary} />
      </div>
    </div>
  );
}

export function StepInspector({ steps, rerunning = false, onRerun }: StepInspectorProps) {
  const tDetail = useT(RUN_DETAIL_ZH_CN);
  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{tDetail("page.section_steps")}</CardTitle>
          <CardDescription>{tDetail("page.subtitle")}</CardDescription>
        </div>
        {onRerun ? (
          <Button size="sm" variant="outline" disabled={rerunning} onClick={onRerun}>
            {rerunning ? tDetail("page.btn_rerunning") : tDetail("page.btn_rerun")}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-3">
        {steps.map((step) => (
          <StepRow key={step.step_id} step={step} />
        ))}
      </CardContent>
    </Card>
  );
}
