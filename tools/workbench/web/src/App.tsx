import { AppShell } from "@/components/shell/app-shell";
import { WorkbenchProvider, useWorkbench } from "@/context/workbench-context";
import { MotionConfig, motion } from "motion/react";
import { Suspense, lazy } from "react";

const DashboardView = lazy(() =>
  import("@/components/dashboard/dashboard-view").then((m) => ({ default: m.DashboardView })),
);
const TestReportsView = lazy(() =>
  import("@/components/reports/test-reports-view").then((m) => ({ default: m.TestReportsView })),
);
const QualityLabView = lazy(() =>
  import("@/components/quality/quality-lab-view").then((m) => ({ default: m.QualityLabView })),
);
const ConcurrencyRedlinesView = lazy(() =>
  import("@/components/testing/concurrency-redlines-view").then((m) => ({
    default: m.ConcurrencyRedlinesView,
  })),
);
const AccountsIosView = lazy(() =>
  import("@/components/accounts/accounts-ios-view").then((m) => ({ default: m.AccountsIosView })),
);
const InfraConfigView = lazy(() =>
  import("@/components/infra/infra-config-view").then((m) => ({ default: m.InfraConfigView })),
);

function WorkbenchWorkspaceRouter() {
  const { activeNav } = useWorkbench();

  return (
    <AppShell>
      <Suspense
        fallback={
          <div className="apple-card-surface space-y-3 p-6">
            <div className="h-5 w-48 rounded-md bg-paper-2" />
            <div className="h-3.5 w-80 rounded-md bg-paper-2" />
            <div className="h-28 w-full rounded-lg bg-paper-2" />
          </div>
        }
      >
        <motion.div
          key={activeNav}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", bounce: 0, duration: 0.28 }}
        >
          {activeNav === "dashboard" && <DashboardView />}
          {activeNav === "reports" && <TestReportsView />}
          {activeNav === "quality" && <QualityLabView />}
          {activeNav === "concurrency" && <ConcurrencyRedlinesView />}
          {activeNav === "accounts" && <AccountsIosView />}
          {activeNav === "infra" && <InfraConfigView />}
        </motion.div>
      </Suspense>
    </AppShell>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <WorkbenchProvider>
        <WorkbenchWorkspaceRouter />
      </WorkbenchProvider>
    </MotionConfig>
  );
}

export default App;
