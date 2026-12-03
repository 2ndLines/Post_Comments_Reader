import { useT } from "@pcr/ui";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import type { AudioSegmentItemDto } from "@/lib/api/run.ts";
import { formatCerPercent, summarizeAsrDiffHunks } from "@/lib/testbench-helpers.ts";
import type { AsrBackcheckReportDto, AsrDiffHunkDto } from "@/lib/testbench-types.ts";

interface AsrDiffViewProps {
  readonly result: AsrBackcheckReportDto;
  readonly expectedText: string;
  readonly actualText: string;
  readonly maxCer: number;
  readonly running: boolean;
  readonly segments?: readonly AudioSegmentItemDto[];
  readonly onExpectedChange: (value: string) => void;
  readonly onActualChange: (value: string) => void;
  readonly onRunBackcheck: () => void;
}

function HunkChip({ hunk }: { readonly hunk: AsrDiffHunkDto }) {
  if (hunk.op === "equal") {
    return (
      <span data-diff-op="equal" className="text-ink">
        {hunk.expected}
      </span>
    );
  }
  if (hunk.op === "insert") {
    return (
      <span
        data-diff-op="insert"
        className="mx-0.5 rounded bg-cool-soft px-1 text-cool underline decoration-dotted"
      >
        +{hunk.actual}
      </span>
    );
  }
  if (hunk.op === "delete") {
    return (
      <span data-diff-op="delete" className="mx-0.5 rounded bg-bad-soft px-1 text-bad line-through">
        -{hunk.expected}
      </span>
    );
  }
  return (
    <span data-diff-op="substitute" className="mx-0.5 rounded bg-warn-soft px-1 text-warn">
      {hunk.expected}→{hunk.actual}
    </span>
  );
}

export function AsrDiffView({
  result,
  expectedText,
  actualText,
  maxCer,
  running,
  segments = [],
  onExpectedChange,
  onActualChange,
  onRunBackcheck,
}: AsrDiffViewProps) {
  const t = useT(COMMON_ZH_CN);
  const summary = summarizeAsrDiffHunks(result.diff_hunks);

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{t("asr.title")}</CardTitle>
          <CardDescription>
            {t("asr.engine")} <span className="font-mono">{result.engine_id}</span> ·{" "}
            {t("asr.latency")}{" "}
            <span className="measured">
              {result.transcription_latency_ms} {t("timeline.unit_ms")}
            </span>{" "}
            · {t("asr.ceiling")} <span className="measured">{formatCerPercent(maxCer)}</span>
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={result.passed ? "ok" : "destructive"} className="measured">
            {t("asr.cer_label")} {formatCerPercent(result.cer)}（
            {result.passed ? t("status.pass") : t("status.fail")}）
          </Badge>
          <Button size="sm" disabled={running} onClick={onRunBackcheck}>
            {running ? t("asr.btn_running") : t("asr.btn_run")}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {segments.length > 0 ? (
          <div className="space-y-2">
            <div className="text-xs font-medium text-ink-2">{t("asr.slice_list_title")}</div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              {segments.map((seg) => {
                const exceeded = seg.cer > maxCer;
                return (
                  <div
                    key={seg.segment_id}
                    data-cer-exceeded={exceeded ? "true" : "false"}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                      exceeded ? "border-bad/40 bg-bad-soft/40" : "border-rule bg-paper"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="measured font-medium text-ink">#{seg.seq}</span>{" "}
                      <span className="text-ink-2">{seg.tts_text.slice(0, 28)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={exceeded ? "destructive" : "ok"} className="measured">
                        {formatCerPercent(seg.cer)} ·{" "}
                        {exceeded ? t("asr.slice_exceeded") : t("asr.slice_ok")}
                      </Badge>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          onExpectedChange(seg.tts_text);
                          onActualChange(seg.asr_text);
                        }}
                      >
                        {t("asr.slice_load_action")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-ink-2">
            {t("asr.expected_label")}
            <textarea
              rows={3}
              value={expectedText}
              onChange={(e) => onExpectedChange(e.target.value)}
              className="w-full rounded-lg border border-rule-2 bg-paper px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-ink-2">
            {t("asr.actual_label")}
            <textarea
              rows={3}
              value={actualText}
              onChange={(e) => onActualChange(e.target.value)}
              className="w-full rounded-lg border border-rule-2 bg-paper px-3 py-2 text-xs text-ink"
            />
          </label>
        </div>

        <div className="rounded-lg border border-rule bg-paper p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
            <span className="measured">
              {t("asr.edits")}：{result.edit_distance}
            </span>
            <span className="measured">
              {t("asr.expected_chars")}：{result.expected_chars}
            </span>
            <span className="measured">
              {t("asr.equal")}：{summary.equalChars}
            </span>
            <span className="measured text-warn">
              {t("asr.substituted")}：{summary.substituteChars}
            </span>
            <span className="measured text-cool">
              {t("asr.inserted")}：{summary.insertChars}
            </span>
            <span className="measured text-bad">
              {t("asr.deleted")}：{summary.deleteChars}
            </span>
          </div>
          <div className="font-mono text-sm leading-7 break-all">
            {result.diff_hunks.map((hunk, idx) => (
              <HunkChip key={`${hunk.op}-${idx}`} hunk={hunk} />
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
