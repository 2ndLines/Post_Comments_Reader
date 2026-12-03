import { GATE_FULL_NAMES, useT } from "@pcr/ui";
import { Badge } from "@/components/ui/badge.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { COMPARE_ZH_CN } from "@/i18n/zh-CN/compare.ts";
import type { TestbenchCompareResult } from "@/lib/api/run.ts";
import { formatMicrosAsUsdZh } from "@/lib/testbench-helpers.ts";

export interface RunCompareTableProps {
  readonly result: TestbenchCompareResult;
}

const GATE_CONCLUSION_KEY_MAP: Readonly<Record<string, keyof typeof COMMON_ZH_CN>> = {
  pass: "status.pass",
  fail: "status.fail",
  incomplete: "status.incomplete",
  waived: "status.waived",
  skipped: "status.skipped",
};

function signedMsLabel(deltaMs: number, unitLabel: string): string {
  if (!Number.isFinite(deltaMs)) {
    return "--";
  }
  const prefix = deltaMs > 0 ? "+" : "";
  return `${prefix}${Math.trunc(deltaMs)} ${unitLabel}`;
}

export function RunCompareTable({ result }: RunCompareTableProps) {
  const tCmp = useT(COMPARE_ZH_CN);
  const tCommon = useT(COMMON_ZH_CN);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{tCmp("page.title")}</CardTitle>
        <Badge variant="outline" className="font-mono">
          {result.baseline_id} / {result.candidate_id}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-rule bg-paper p-3">
            <div className="text-[11px] text-ink-muted">{tCmp("page.metric_p50_delta")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">
              {signedMsLabel(result.latency_p50_delta_ms, tCommon("term.ms"))}
            </div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-3">
            <div className="text-[11px] text-ink-muted">{tCmp("page.metric_p95_delta")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">
              {signedMsLabel(result.latency_p95_delta_ms, tCommon("term.ms"))}
            </div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-3">
            <div className="text-[11px] text-ink-muted">{tCmp("page.metric_cost_delta")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">
              {formatMicrosAsUsdZh(result.cost_delta_micros)}
            </div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-3">
            <div className="text-[11px] text-ink-muted">{tCmp("page.metric_utterance_diff")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">
              {result.utterance_diff_count}
            </div>
          </div>
        </div>

        <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
          {result.gate_diffs.length === 0 ? (
            <div className="px-3 py-4 text-xs text-ink-muted">{tCmp("page.empty_gate_diffs")}</div>
          ) : (
            <table className="w-full min-w-[540px] border-collapse text-left text-xs">
              <thead className="bg-paper-2 text-[11px] text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{tCmp("page.col_gate")}</th>
                  <th className="px-3 py-2 font-medium">{tCmp("page.col_baseline")}</th>
                  <th className="px-3 py-2 font-medium">{tCmp("page.col_candidate")}</th>
                  <th className="px-3 py-2 text-right font-medium">{tCmp("page.col_delta")}</th>
                </tr>
              </thead>
              <tbody>
                {result.gate_diffs.map((diff) => {
                  const delta = diff.candidate_metric_value - diff.baseline_metric_value;
                  return (
                    <tr key={diff.gate_id} className="border-b border-rule last:border-b-0">
                      <td className="px-3 py-2 font-medium text-ink">
                        {GATE_FULL_NAMES[diff.gate_id]}
                      </td>
                      <td className="measured px-3 py-2 text-ink-2">
                        {tCommon(
                          GATE_CONCLUSION_KEY_MAP[diff.baseline_conclusion] ?? "status.none",
                        )}{" "}
                        ({diff.baseline_metric_value})
                      </td>
                      <td className="measured px-3 py-2 text-ink-2">
                        {tCommon(
                          GATE_CONCLUSION_KEY_MAP[diff.candidate_conclusion] ?? "status.none",
                        )}{" "}
                        ({diff.candidate_metric_value})
                      </td>
                      <td className="measured px-3 py-2 text-right">
                        <Badge variant={delta <= 0 ? "ok" : "warn"}>
                          {delta > 0 ? `+${delta.toFixed(3)}` : delta.toFixed(3)}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
