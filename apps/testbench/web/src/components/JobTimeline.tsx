import { REGION_LABELS, useT } from "@pcr/ui";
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
import type { TimelineVendorSpanDto } from "@/lib/api/run.ts";
import {
  computeTimelineBars,
  formatMicrosAsUsdZh,
  type TimelineBarItem,
  TTFA_TARGET_MARKERS_MS,
} from "@/lib/testbench-helpers.ts";
import type {
  InspectRunReportDto,
  PipelineStage,
  StageTraceStatus,
} from "@/lib/testbench-types.ts";

interface JobTimelineProps {
  readonly report: InspectRunReportDto;
  readonly vendorSpans?: readonly TimelineVendorSpanDto[];
  readonly ttfaMs?: number;
  readonly running?: boolean;
  readonly onRunInspect?: (() => void) | undefined;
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

const TASK_KIND_KEY_MAP: Readonly<Record<string, keyof typeof COMMON_ZH_CN>> = {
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

function vendorEventBadge(
  kind: TimelineVendorSpanDto["event_kind"],
  t: (key: keyof typeof COMMON_ZH_CN) => string,
): { readonly label: string; readonly variant: BadgeVariant } | null {
  if (kind === "failover") {
    return { label: t("timeline.event_failover"), variant: "warn" };
  }
  if (kind === "retry") {
    return { label: t("timeline.event_retry"), variant: "cool" };
  }
  if (kind === "circuit_open") {
    return { label: t("timeline.event_circuit"), variant: "destructive" };
  }
  return null;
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

function VendorSpansSection({ spans }: { readonly spans: readonly TimelineVendorSpanDto[] }) {
  const t = useT(COMMON_ZH_CN);
  if (spans.length === 0) {
    return <p className="text-xs text-ink-muted">{t("timeline.vendor_none")}</p>;
  }
  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-ink-2">{t("timeline.vendor_spans_title")}</div>
      <div className="space-y-1.5">
        {spans.map((span) => {
          const eventMeta = vendorEventBadge(span.event_kind, t);
          return (
            <div
              key={span.span_id}
              data-vendor-event={span.event_kind}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rule bg-paper px-3 py-2 text-xs"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-mono font-medium text-ink">
                  {span.vendor_id}/{span.model_id}
                </span>
                <span className="text-[11px] text-ink-muted">
                  {t(TASK_KIND_KEY_MAP[span.task_kind] ?? "stage.tts_synth")}
                </span>
                {eventMeta ? <Badge variant={eventMeta.variant}>{eventMeta.label}</Badge> : null}
                <span className="text-ink-2">{span.detail}</span>
              </div>
              <div className="measured flex items-center gap-3 text-[11px] text-ink-muted">
                <span>
                  +{span.offset_ms} / {span.duration_ms} {t("timeline.unit_ms")}
                </span>
                <span>{formatMicrosAsUsdZh(span.cost_micros)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function JobTimeline({
  report,
  vendorSpans = [],
  ttfaMs,
  running = false,
  onRunInspect,
}: JobTimelineProps) {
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
          {ttfaMs !== undefined ? (
            <Badge
              variant={ttfaMs <= TTFA_TARGET_MARKERS_MS.sameLangMs ? "ok" : "warn"}
              className="measured"
            >
              {t("term.ttfa")} {ttfaMs} {t("timeline.unit_ms")}
            </Badge>
          ) : null}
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
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rule bg-paper-2 px-3 py-2 text-[11px] text-ink-2">
          <span className="font-medium text-ink">{t("timeline.ttfa_markers")}</span>
          <Badge variant="cool">{t("timeline.marker_cached")}</Badge>
          <Badge variant="ok">{t("timeline.marker_same_lang")}</Badge>
          <Badge variant="warn">{t("timeline.marker_cross_lang")}</Badge>
        </div>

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

        <VendorSpansSection spans={vendorSpans} />
      </CardContent>
    </Card>
  );
}
