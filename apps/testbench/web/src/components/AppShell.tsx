import { EvidenceBadge } from "@/components/EvidenceBadge.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { buildHashHref } from "@/lib/router.ts";
import type {
  EvidenceLevel,
  RegionCode,
  TestbenchAppEnv,
  TestbenchPageId,
  TestbenchRole,
} from "@/lib/testbench-types.ts";
import {
  Badge,
  LanguageSwitcher,
  RegionBadge,
  TESTBENCH_ENV_LABELS,
  TESTBENCH_ROLE_LABELS,
  useT,
} from "@pcr/ui";

export interface NavGroupItem {
  readonly id: TestbenchPageId;
  readonly labelKey: keyof typeof COMMON_ZH_CN;
}

export interface NavGroup {
  readonly groupKey: keyof typeof COMMON_ZH_CN;
  readonly items: readonly NavGroupItem[];
}

const NAV_GROUPS: readonly NavGroup[] = [
  {
    groupKey: "shell.group.debug",
    items: [
      { id: "single-run", labelKey: "nav.single-run" },
      { id: "run-detail", labelKey: "nav.run-detail" },
      { id: "run-history", labelKey: "nav.run-history" },
      { id: "suites", labelKey: "nav.suites" },
      { id: "compare", labelKey: "nav.compare" },
      { id: "fixtures", labelKey: "nav.fixtures" },
      { id: "calibration", labelKey: "nav.calibration" },
      { id: "vendors", labelKey: "nav.vendors" },
    ],
  },
  {
    groupKey: "shell.group.gates",
    items: [
      { id: "gates", labelKey: "nav.gates" },
      { id: "attestations", labelKey: "nav.attestations" },
      { id: "client-results", labelKey: "nav.client-results" },
      { id: "failures", labelKey: "nav.failures" },
      { id: "waivers", labelKey: "nav.waivers" },
    ],
  },
  {
    groupKey: "shell.group.ops",
    items: [
      { id: "baselines", labelKey: "nav.baselines" },
      { id: "recordings", labelKey: "nav.recordings" },
      { id: "reviews", labelKey: "nav.reviews" },
      { id: "thresholds", labelKey: "nav.thresholds" },
      { id: "reconciliation", labelKey: "nav.reconciliation" },
    ],
  },
  {
    groupKey: "shell.group.cost",
    items: [
      { id: "cost", labelKey: "nav.cost" },
      { id: "sample-packs", labelKey: "nav.sample-packs" },
      { id: "qual", labelKey: "nav.qual" },
      { id: "audit", labelKey: "nav.audit" },
    ],
  },
];

const ALL_TB_ROLES: readonly TestbenchRole[] = [
  "tb-viewer",
  "tb-dev",
  "tb-reviewer",
  "tb-approver",
];

export interface AppShellProps {
  readonly activePageId: TestbenchPageId;
  readonly appEnv: TestbenchAppEnv;
  readonly regionCode: RegionCode;
  readonly evidenceMode: EvidenceLevel;
  readonly activeRole: TestbenchRole;
  readonly errorBanner: string | null;
  readonly onSelectPage: (pageId: TestbenchPageId) => void;
  readonly onSelectRegion: (region: RegionCode) => void;
  readonly onSelectEvidenceMode: (mode: EvidenceLevel) => void;
  readonly onSelectRole: (role: TestbenchRole) => void;
  readonly children: React.ReactNode;
}

export function AppShell({
  activePageId,
  appEnv,
  regionCode,
  evidenceMode,
  activeRole,
  errorBanner,
  onSelectPage,
  onSelectRegion,
  onSelectEvidenceMode,
  onSelectRole,
  children,
}: AppShellProps) {
  const t = useT(COMMON_ZH_CN);

  return (
    <div
      id="pcr-tb-shell"
      data-tb-region={regionCode}
      data-tb-role={activeRole}
      data-tb-env={appEnv}
      data-tb-evidence={evidenceMode}
      className="min-h-screen bg-paper text-ink"
    >
      <header className="tb-toolbar sticky top-0 z-20">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 lg:px-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-heading text-base font-semibold tracking-tight text-ink">
              {t("shell.title")}
            </h1>
            <RegionBadge regionCode={regionCode} localizedOnly />
            <Badge variant={appEnv === "local" ? "ok" : "warn"} data-app-env={appEnv}>
              {TESTBENCH_ENV_LABELS[appEnv]}
            </Badge>
            <EvidenceBadge level={evidenceMode} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t("shell.region_select_label")}
              value={regionCode}
              onChange={(e) => onSelectRegion(e.target.value as RegionCode)}
              className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs text-ink"
            >
              <option value="CN-Region">{t("region.CN-Region")}</option>
              <option value="Global-Region">{t("region.Global-Region")}</option>
            </select>

            <select
              aria-label={t("shell.evidence_select_label")}
              value={evidenceMode}
              onChange={(e) => onSelectEvidenceMode(e.target.value as EvidenceLevel)}
              className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs text-ink"
            >
              <option value="MOCK">{t("evidence.MOCK")}</option>
              <option value="REPLAY">{t("evidence.REPLAY")}</option>
              <option value="LIVE">{t("evidence.LIVE")}</option>
              <option value="DEVICE">{t("evidence.DEVICE")}</option>
            </select>

            <fieldset
              data-slot="testbench-role-switcher"
              aria-label={t("shell.role_switcher_label")}
              className="m-0 inline-flex items-center gap-1 rounded-lg border border-rule-2 bg-paper-2 p-0.5"
            >
              {ALL_TB_ROLES.map((role) => {
                const isActive = role === activeRole;
                return (
                  <button
                    key={role}
                    type="button"
                    data-tb-role={role}
                    aria-pressed={isActive}
                    onClick={() => onSelectRole(role)}
                    className={`h-7 rounded-md px-2 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      isActive
                        ? "bg-primary text-primary-foreground"
                        : "text-ink-2 hover:bg-surface hover:text-ink"
                    }`}
                  >
                    {TESTBENCH_ROLE_LABELS[role]}
                  </button>
                );
              })}
            </fieldset>

            <LanguageSwitcher />
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1440px] grid-cols-1 gap-5 px-4 py-5 lg:grid-cols-[240px_minmax(0,1fr)] lg:px-6">
        <aside className="min-w-0 lg:sticky lg:top-16 lg:h-[calc(100svh-5rem)] lg:overflow-y-auto">
          <nav
            aria-label={t("shell.nav_label")}
            className="space-y-4 rounded-[var(--radius-card)] border border-rule bg-surface p-3"
          >
            {NAV_GROUPS.map((group) => (
              <div key={group.groupKey} className="space-y-1">
                <div className="px-2 text-[11px] font-semibold text-ink-muted">
                  {t(group.groupKey)}
                </div>
                <div className="flex flex-row gap-1 overflow-x-auto lg:flex-col">
                  {group.items.map((item) => {
                    const isCurrent = item.id === activePageId;
                    return (
                      <a
                        key={item.id}
                        href={buildHashHref(item.id)}
                        data-page-id={item.id}
                        aria-current={isCurrent ? "page" : undefined}
                        onClick={(event) => {
                          event.preventDefault();
                          onSelectPage(item.id);
                        }}
                        className={`flex shrink-0 items-center rounded-[8px] px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                          isCurrent
                            ? "bg-primary text-primary-foreground"
                            : "text-ink-2 hover:bg-paper-2 hover:text-ink"
                        }`}
                      >
                        {t(item.labelKey)}
                      </a>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 space-y-4">
          {errorBanner !== null ? (
            <div className="rounded-lg border border-bad/25 bg-bad-soft px-4 py-2.5 text-xs text-bad">
              {errorBanner}
            </div>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}
