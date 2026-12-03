import { useT } from "@pcr/ui";
import { useEffect, useState } from "react";
import { RunCompareTable } from "@/components/RunCompareTable.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMPARE_ZH_CN } from "@/i18n/zh-CN/compare.ts";
import {
  type BaselineRecord,
  compareRunsOrSuites,
  listActiveBaselines,
  type TestbenchCompareResult,
} from "@/lib/api/run.ts";
import { SAMPLE_BASELINES, SAMPLE_COMPARE_RESULT, SAMPLE_RUN_HISTORY } from "@/lib/sample-data.ts";
import { buildMarkdownCompareReport, triggerBlobTextDownload } from "@/lib/testbench-helpers.ts";
import type { RegionCode } from "@/lib/testbench-types.ts";

export interface ComparePageProps {
  readonly regionCode?: RegionCode;
}

export function ComparePage({ regionCode = "CN-Region" }: ComparePageProps) {
  const t = useT(COMPARE_ZH_CN);
  const [baselines, setBaselines] = useState<readonly BaselineRecord[]>(SAMPLE_BASELINES);
  const activeBaseline =
    baselines.find((b) => b.region_code === regionCode && b.active) ?? baselines[0];

  const [kind, setKind] = useState<"run" | "suite">("run");
  const [baselineId, setBaselineId] = useState<string>(
    activeBaseline?.baseline_id ?? "base_cn_prod_20261126",
  );
  const [candidateId, setCandidateId] = useState<string>(
    SAMPLE_RUN_HISTORY[0]?.run_id ?? "ins_preview_001",
  );
  const [result, setResult] = useState<TestbenchCompareResult>(SAMPLE_COMPARE_RESULT);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let mounted = true;
    listActiveBaselines(regionCode)
      .then((items) => {
        if (!mounted || items.length === 0) {
          return;
        }
        setBaselines(items);
        const active = items.find((b) => b.active) ?? items[0];
        if (active) {
          setBaselineId(active.baseline_id);
        }
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [regionCode]);

  async function handleRunCompare(): Promise<void> {
    setLoading(true);
    try {
      const next = await compareRunsOrSuites({ kind, baselineId, candidateId });
      setResult(next);
    } catch {
      setResult({
        ...SAMPLE_COMPARE_RESULT,
        kind,
        baseline_id: baselineId,
        candidate_id: candidateId,
      });
    } finally {
      setLoading(false);
    }
  }

  function handleExportMarkdown(): void {
    const markdown = buildMarkdownCompareReport(result);
    triggerBlobTextDownload(
      `compare-${result.baseline_id}-vs-${result.candidate_id}.md`,
      markdown,
      "text/markdown;charset=utf-8",
    );
  }

  return (
    <section data-stub-page="compare" className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("page.title")}</CardTitle>
            <CardDescription>{t("page.subtitle")}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activeBaseline ? (
              <Badge variant="cool" className="font-mono">
                {t("page.active_baseline_badge")}: {activeBaseline.config_version}
              </Badge>
            ) : null}
            <Button size="sm" variant="outline" onClick={handleExportMarkdown}>
              {t("page.export_markdown")}
            </Button>
            <Button size="sm" disabled={loading} onClick={() => void handleRunCompare()}>
              {loading ? t("page.btn_comparing") : t("page.btn_compare")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("page.kind_label")}
            <select
              aria-label={t("page.kind_label")}
              value={kind}
              onChange={(e) => setKind(e.target.value as "run" | "suite")}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="run">{t("page.kind_run")}</option>
              <option value="suite">{t("page.kind_suite")}</option>
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("page.baseline_label")}
            <input
              type="text"
              aria-label={t("page.baseline_label")}
              value={baselineId}
              onChange={(e) => setBaselineId(e.target.value)}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("page.candidate_label")}
            <input
              type="text"
              aria-label={t("page.candidate_label")}
              value={candidateId}
              onChange={(e) => setCandidateId(e.target.value)}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
            />
          </label>
        </CardContent>
      </Card>

      <RunCompareTable result={result} />
    </section>
  );
}
