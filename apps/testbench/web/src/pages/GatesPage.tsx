import { GatesReportView } from "@/components/GatesReportView.tsx";
import { GATES_ZH_CN } from "@/i18n/zh-CN/gates.ts";
import type { GateSuiteName, GatesReportDto } from "@/lib/testbench-types.ts";
import { StubPageLayout } from "@/pages/StubPageLayout.tsx";
import { useT } from "@pcr/ui";

export interface GatesPageProps {
  readonly report: GatesReportDto;
  readonly running: boolean;
  readonly selectedSuite: GateSuiteName;
  readonly onSelectSuite: (suite: GateSuiteName) => void;
  readonly onRunGates: () => void;
}

export function GatesPage({
  report,
  running,
  selectedSuite,
  onSelectSuite,
  onRunGates,
}: GatesPageProps) {
  const t = useT(GATES_ZH_CN);
  return (
    <div className="space-y-4">
      <StubPageLayout pageId="gates" title={t("page.title")} subtitle={t("page.subtitle")} />
      <GatesReportView
        report={report}
        running={running}
        selectedSuite={selectedSuite}
        onSelectSuite={onSelectSuite}
        onRunGates={onRunGates}
      />
    </div>
  );
}
