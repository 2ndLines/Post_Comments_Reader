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
import { type TimelineBarItem, computeTimelineBars } from "@/lib/testbench-helpers.ts";
import type {
  InspectRunReportDto,
  PipelineStage,
  StageTraceStatus,
} from "@/lib/testbench-types.ts";
import { REGION_LABELS, useT } from "@pcr/ui";

interface JobTimelineProps {
  readonly report: InspectRunReportDto;
  readonly running?: boolean;
  readonly onRunInspect?: () => void;
}

const STAGE_KEY_MAP: Readonly<Record<PipelineStage, keyof typeof COMMON_ZH_CN>> = {
  canonicalize: "stage.canonicalize",
  rerank: "stage.rerank",
  moderation: "stage.moderation",
  director: "stage.director",
  tts_sanitize: "stage.tts_sanitize",
  tts_synthesize: "stage.tts_synthesize",
  audio_postproc: "stage.audio_postproc",
};

const TRACE_STATUS_KEY_MAP: Readonly<Record<StageTraceStatus, keyof typeof COMMON_ZH_CN>> = {
  COMPLETED: "status.completed",
  BLOCKED: "status.blocked",
  SKIPPED: "status.skipped",
  FAILED: "status.failed",
};

const RUN_STATUS_KEY_MAP: Readonly<
  Record<InspectRunReportDto["status"], keyof typeof COMMON_ZH_CN>
> = {
  COMPLETED: "status.completed",
  STOPPED_AT_HOOK: "status.stopped_at_hook",
  BLOCKED: "status.blocked",
  ABORTED: "status.aborted",
};

function stageBadgeVariant(bar: TimelineBarItem): BadgeVariant {
  if (bar.isBlocked) {
    return "destructive";
  }
  if (bar.isStoppedHook) {
    return "warn";
  }
  if (bar.status === "SKIPPED") {
    return "secondary";
  }
  return "ok";
}

function barFillClass(bar: TimelineBarItem): string {
  if (bar.isBlocked) {
    return "bg-bad";
  }
  if (bar.isStoppedHook) {
    return "bg-warn";
  }
  return "bg-signal";
}

function TimelineRow({ bar }: { readonly bar: TimelineBarItem }) {
  const t = useT(COMMON_ZH_CN);
  const stageLabel = t(STAGE_KEY_MAP[bar.stage]);
  const statusLabel = bar.isStoppedHook
    ? t("status.stopped_at_hook")
    : t(TRACE_STATUS_KEY_MAP[bar.status]);

  return (
    <div
      data-stage={bar.stage}
      data-stage-status={bar.status}
      className="grid grid-cols-[140px_minmax(0,1fr)_96px_120px] items-center gap-3 border-b border-rule py-2.5 last:border-b-0"
    >
      <div className="min-w-0">
        <div className="truncate text-xs font-medium text-ink">{stageLabel}</div>
        <div className="measured text-[11px] text-ink-muted">
          +{bar.offsetMs} {t("timeline.unit_ms")}
        </div>
      </div>
      <div className="relative h-6 min-w-0 overflow-hidden rounded-md bg-paper-2">
        <div
          className={`absolute top-1 bottom-1 rounded ${barFillClass(bar)}`}
          style={{
            left: `${bar.leftPercent.toFixed(2)}%`,
            width: `${bar.widthPercent.toFixed(2)}%`,
          }}
        />
      </div>
      <div className="measured text-right text-xs font-medium text-ink">
        {bar.durationMs} {t("timeline.unit_ms")}
      </div>
      <div className="flex justify-end">
        <Badge variant={stageBadgeVariant(bar)}>{statusLabel}</Badge>
      </div>
    </div>
  );
}

export function JobTimeline({ report, running = false, onRunInspect }: JobTimelineProps) {
  const t = useT(COMMON_ZH_CN);
  const geometry = computeTimelineBars(report.stages, report.stopped_at);
  const overallVariant: BadgeVariant =
    report.status === "BLOCKED" || report.status === "ABORTED"
      ? "destructive"
      : report.status === "STOPPED_AT_HOOK"
        ? "warn"
        : "ok";

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{t("timeline.title")}</CardTitle>
          <CardDescription>
            {t("timeline.run_label")} <span className="measured">{report.run_id}</span> ·{" "}
            {t("timeline.task_label")} <span className="measured">{report.ephemeral_task_id}</span>{" "}
            · {REGION_LABELS[report.region_code]}
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="measured">
            {t("timeline.total_label")} {geometry.totalDurationMs} {t("timeline.unit_ms")}
          </Badge>
          <Badge variant={overallVariant}>{t(RUN_STATUS_KEY_MAP[report.status])}</Badge>
          {onRunInspect !== undefined ? (
            <Button size="sm" disabled={running} onClick={onRunInspect}>
              {running ? t("timeline.btn_running") : t("timeline.btn_run")}
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {report.blocked_reason !== null ? (
          <div className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-xs text-bad">
            {t("timeline.blocked_prefix")}
            <span className="font-mono font-medium">{report.blocked_reason}</span>
          </div>
        ) : null}
        <div className="min-w-0 overflow-x-auto">
          <div className="min-w-[540px]">
            {geometry.bars.map((bar) => (
              <TimelineRow key={bar.stage} bar={bar} />
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
