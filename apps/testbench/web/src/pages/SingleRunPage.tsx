import { JobTimeline } from "@/components/JobTimeline.tsx";
import { SINGLE_RUN_ZH_CN } from "@/i18n/zh-CN/single-run.ts";
import type { InspectRunReportDto } from "@/lib/testbench-types.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export interface SingleRunPageProps {
  readonly report: InspectRunReportDto;
  readonly running: boolean;
  readonly onRunInspect: () => void;
}

export function SingleRunPage({ report, running, onRunInspect }: SingleRunPageProps) {
  const t = useT(SINGLE_RUN_ZH_CN);
  return (
    <div className="space-y-4">
      <StubPageLayout
        pageId="single-run"
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        badgeText={t("page.mode_inspect")}
      />
      <JobTimeline report={report} running={running} onRunInspect={onRunInspect} />
    </div>
  );
}
