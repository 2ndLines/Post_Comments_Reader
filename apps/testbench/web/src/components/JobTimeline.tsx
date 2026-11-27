import { Badge, type BadgeVariant } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { type TimelineBarItem, computeTimelineBars } from "@/lib/testbench-helpers.ts";
import type { InspectRunReportDto } from "@/lib/testbench-types.ts";

interface JobTimelineProps {
  readonly report: InspectRunReportDto;
  readonly running?: boolean;
  readonly onRunInspect?: () => void;
}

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
  return (
    <div
      data-stage={bar.stage}
      data-stage-status={bar.status}
      className="grid grid-cols-[140px_minmax(0,1fr)_96px_100px] items-center gap-3 border-b border-rule py-2.5 last:border-b-0"
    >
      <div className="min-w-0">
        <div className="truncate font-mono text-xs font-medium text-ink">{bar.stage}</div>
        <div className="measured text-[11px] text-ink-muted">+{bar.offsetMs} ms</div>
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
      <div className="measured text-right text-xs font-medium text-ink">{bar.durationMs} ms</div>
      <div className="flex justify-end">
        <Badge variant={stageBadgeVariant(bar)}>{bar.isStoppedHook ? "STOPPED" : bar.status}</Badge>
      </div>
    </div>
  );
}

export function JobTimeline({ report, running = false, onRunInspect }: JobTimelineProps) {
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
          <CardTitle>Pipeline Stage Latency Timeline</CardTitle>
          <CardDescription>
            Run <span className="measured">{report.run_id}</span> · Task{" "}
            <span className="measured">{report.ephemeral_task_id}</span> · {report.region_code}
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="measured">
            Total {geometry.totalDurationMs} ms
          </Badge>
          <Badge variant={overallVariant}>{report.status}</Badge>
          {onRunInspect !== undefined ? (
            <Button size="sm" disabled={running} onClick={onRunInspect}>
              {running ? "Running Trace..." : "Run Inspect Trace"}
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {report.blocked_reason !== null ? (
          <div className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-xs text-bad">
            Blocked reason: <span className="font-mono font-medium">{report.blocked_reason}</span>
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
