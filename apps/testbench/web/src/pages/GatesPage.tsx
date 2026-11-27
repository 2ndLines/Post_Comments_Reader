import { GatesReportView } from "@/components/GatesReportView.tsx";
import { GatesTrendPanel } from "@/components/ops/GatesTrendPanel.tsx";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import { mapOpsErrorToZh } from "@/components/ops/ops-formatters.ts";
import { GATES_ZH_CN } from "@/i18n/zh-CN/gates.ts";
import {
  type GatesDashboardResponse,
  fetchGatesDashboard,
  queryGateStatus,
  runGatesSuite,
} from "@/lib/api/ops.ts";
import { SAMPLE_GATES_REPORT } from "@/lib/sample-data.ts";
import type { GateSuiteName, GatesReportDto } from "@/lib/testbench-types.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";
import { useT } from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface GatesPageProps {
  readonly report?: GatesReportDto;
  readonly running?: boolean;
  readonly selectedSuite?: GateSuiteName;
  readonly onSelectSuite?: (suite: GateSuiteName) => void;
  readonly onRunGates?: () => void;
}

export function GatesPage({
  report,
  running,
  selectedSuite,
  onSelectSuite,
  onRunGates,
}: GatesPageProps = {}) {
  const t = useT(GATES_ZH_CN);
  const session = useOpsSession();

  const [localReport, setLocalReport] = useState<GatesReportDto>(report ?? SAMPLE_GATES_REPORT);
  const [localSuite, setLocalSuite] = useState<GateSuiteName>(selectedSuite ?? "smoke");
  const [localRunning, setLocalRunning] = useState(false);
  const [dashboard, setDashboard] = useState<GatesDashboardResponse | null>(null);
  const [enabledRegions, setEnabledRegions] = useState<readonly ("CN-Region" | "Global-Region")[]>([
    "CN-Region",
    "Global-Region",
  ]);
  const [loadingDash, setLoadingDash] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveReport = report ?? localReport;
  const effectiveSuite = selectedSuite ?? localSuite;
  const effectiveRunning = running ?? localRunning;

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadDashboard = useCallback(async () => {
    setLoadingDash(true);
    setErrorMsg(null);
    try {
      const [dashRes, statusRes] = await Promise.all([
        fetchGatesDashboard(ctx),
        queryGateStatus({}, ctx).catch(() => null),
      ]);
      setDashboard(dashRes);
      if (dashRes.enabled_regions && dashRes.enabled_regions.length > 0) {
        setEnabledRegions(dashRes.enabled_regions);
      } else if (statusRes?.enabled_regions) {
        setEnabledRegions(statusRes.enabled_regions);
      }
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoadingDash(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  async function handleRunLocalGates() {
    if (onRunGates) {
      onRunGates();
      return;
    }
    setLocalRunning(true);
    setErrorMsg(null);
    try {
      const next = await runGatesSuite({ region: session.regionCode, suite: effectiveSuite }, ctx);
      setLocalReport(next);
      await loadDashboard();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLocalRunning(false);
    }
  }

  return (
    <section data-stub-page="gates" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        refreshLabel={t("btn.refresh_dashboard")}
        refreshing={loadingDash}
        onRefresh={() => void loadDashboard()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />

      <GatesReportView
        report={effectiveReport}
        running={effectiveRunning}
        selectedSuite={effectiveSuite}
        onSelectSuite={(suite) => {
          if (onSelectSuite) {
            onSelectSuite(suite);
          } else {
            setLocalSuite(suite);
          }
        }}
        onRunGates={() => void handleRunLocalGates()}
      />

      <GatesTrendPanel
        enabledRegions={enabledRegions}
        latestReleaseByRegion={dashboard?.latest_release_by_region ?? {}}
        trend30d={dashboard?.trend_30d ?? []}
        gateRecords={dashboard?.gates ?? []}
      />
    </section>
  );
}
