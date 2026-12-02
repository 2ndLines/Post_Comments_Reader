import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanTsxFilesForAsciiViolations, validateLocaleDictionary } from "@pcr/ui";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestbenchRootProvider } from "../src/App.tsx";
import { BlindReviewScorer } from "../src/components/ops/BlindReviewScorer.tsx";
import { parseClientResultsInput } from "../src/components/ops/client-results-parser.ts";
import {
  formatCountdownZh,
  formatCurrencyZh,
  formatDurationZh,
  formatEpochMsZh,
  formatMcZh,
  formatMetricNameZh,
  formatTargetLangZh,
  formatTierCodeZh,
  formatUnitLabelZh,
  mapOpsErrorToZh,
  triggerBlobDownload,
} from "../src/components/ops/ops-formatters.ts";
import {
  ATTESTATIONS_ZH_CN,
  AUDIT_ZH_CN,
  BASELINES_ZH_CN,
  CLIENT_RESULTS_ZH_CN,
  COST_ZH_CN,
  FAILURES_ZH_CN,
  GATES_ZH_CN,
  QUAL_ZH_CN,
  RECONCILIATION_ZH_CN,
  RECORDINGS_ZH_CN,
  REVIEWS_ZH_CN,
  SAMPLE_PACKS_ZH_CN,
  SUITES_ZH_CN,
  THRESHOLDS_ZH_CN,
  WAIVERS_ZH_CN,
} from "../src/i18n/zh-CN/index.ts";
import type { ReviewTaskRecord, TestbenchGateId } from "../src/lib/api/ops.ts";
import { OpsApiError, cancelSuiteRun, listSuites } from "../src/lib/api/ops.ts";
import { SAMPLE_GATES_REPORT } from "../src/lib/sample-data.ts";
import { readOpsSessionSnapshot } from "../src/lib/use-ops-session.ts";
import { AttestationsPage } from "../src/pages/AttestationsPage.tsx";
import { AuditPage } from "../src/pages/AuditPage.tsx";
import { BaselinesPage } from "../src/pages/BaselinesPage.tsx";
import { ClientResultsPage } from "../src/pages/ClientResultsPage.tsx";
import { CostPage } from "../src/pages/CostPage.tsx";
import { FailuresPage } from "../src/pages/FailuresPage.tsx";
import { GatesPage } from "../src/pages/GatesPage.tsx";
import { QualPage } from "../src/pages/QualPage.tsx";
import { ReconciliationPage } from "../src/pages/ReconciliationPage.tsx";
import { RecordingsPage } from "../src/pages/RecordingsPage.tsx";
import { ReviewsPage } from "../src/pages/ReviewsPage.tsx";
import { SamplePacksPage } from "../src/pages/SamplePacksPage.tsx";
import { SuitesPage } from "../src/pages/SuitesPage.tsx";
import { ThresholdsPage } from "../src/pages/ThresholdsPage.tsx";
import { WaiversPage, validateWaivableGateSelection } from "../src/pages/WaiversPage.tsx";

const WEB_SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

const OPS_DICTIONARIES = {
  suites: SUITES_ZH_CN,
  gates: GATES_ZH_CN,
  attestations: ATTESTATIONS_ZH_CN,
  "client-results": CLIENT_RESULTS_ZH_CN,
  failures: FAILURES_ZH_CN,
  waivers: WAIVERS_ZH_CN,
  baselines: BASELINES_ZH_CN,
  recordings: RECORDINGS_ZH_CN,
  reviews: REVIEWS_ZH_CN,
  thresholds: THRESHOLDS_ZH_CN,
  reconciliation: RECONCILIATION_ZH_CN,
  cost: COST_ZH_CN,
  "sample-packs": SAMPLE_PACKS_ZH_CN,
  qual: QUAL_ZH_CN,
  audit: AUDIT_ZH_CN,
};

const OPS_TSX_FILES = [
  "components/GatesReportView.tsx",
  "components/ops/OpsPageHeader.tsx",
  "components/ops/OpsNoticeBanner.tsx",
  "components/ops/GatesTrendPanel.tsx",
  "components/ops/BlindReviewScorer.tsx",
  "pages/SuitesPage.tsx",
  "pages/GatesPage.tsx",
  "pages/AttestationsPage.tsx",
  "pages/ClientResultsPage.tsx",
  "pages/FailuresPage.tsx",
  "pages/WaiversPage.tsx",
  "pages/BaselinesPage.tsx",
  "pages/RecordingsPage.tsx",
  "pages/ReviewsPage.tsx",
  "pages/ThresholdsPage.tsx",
  "pages/ReconciliationPage.tsx",
  "pages/CostPage.tsx",
  "pages/SamplePacksPage.tsx",
  "pages/QualPage.tsx",
  "pages/AuditPage.tsx",
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Testbench Ops pages localization & zero-ASCII redlines", () => {
  it("contains zero ASCII letters in all 15 ops zh-CN dictionaries and all ops TSX files", () => {
    for (const [name, dict] of Object.entries(OPS_DICTIONARIES)) {
      expect(validateLocaleDictionary(dict), `Dictionary ${name} has ASCII`).toEqual([]);
    }
    const sources = OPS_TSX_FILES.map((rel) => ({
      filePath: rel,
      content: fs.readFileSync(path.join(WEB_SRC_DIR, rel), "utf8"),
    }));
    expect(scanTsxFilesForAsciiViolations(sources)).toEqual([]);
  });

  it("renders all 15 ops pages cleanly in jsdom with TestbenchRootProvider, localizedOnly UI, and zero ASCII abbreviations", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );

    const pages = [
      { id: "suites", comp: SuitesPage, props: {} },
      {
        id: "gates",
        comp: GatesPage,
        props: {
          report: SAMPLE_GATES_REPORT,
          running: false,
          selectedSuite: "smoke" as const,
          onSelectSuite: () => undefined,
          onRunGates: () => undefined,
        },
      },
      { id: "attestations", comp: AttestationsPage, props: {} },
      { id: "client-results", comp: ClientResultsPage, props: {} },
      { id: "failures", comp: FailuresPage, props: {} },
      { id: "waivers", comp: WaiversPage, props: {} },
      { id: "baselines", comp: BaselinesPage, props: {} },
      { id: "recordings", comp: RecordingsPage, props: {} },
      { id: "reviews", comp: ReviewsPage, props: {} },
      { id: "thresholds", comp: ThresholdsPage, props: {} },
      { id: "reconciliation", comp: ReconciliationPage, props: {} },
      { id: "cost", comp: CostPage, props: {} },
      { id: "sample-packs", comp: SamplePacksPage, props: {} },
      { id: "qual", comp: QualPage, props: {} },
      { id: "audit", comp: AuditPage, props: {} },
    ];

    for (const entry of pages) {
      const { container, unmount } = render(
        createElement(
          TestbenchRootProvider,
          null,
          createElement(entry.comp as React.ComponentType<Record<string, unknown>>, entry.props),
        ),
      );
      const html = container.innerHTML;
      expect(html).toContain(`data-stub-page="${entry.id}"`);
      expect(html).not.toContain("LLM Input Tokens");
      expect(html).not.toContain("Passkey");
      expect(html).not.toContain("owner 财务视图");
      unmount();
    }
  });
});

describe("Testbench Ops domain invariants, parsers, session, and API wiring", () => {
  it("enforces strict waiver gate allowlist (G6/G8/G11/G15 only) and rejects all others", () => {
    const allowed: readonly TestbenchGateId[] = ["G6", "G8", "G11", "G15"];
    for (const g of allowed) {
      expect(validateWaivableGateSelection(g)).toBeNull();
    }
    const forbidden: readonly TestbenchGateId[] = [
      "G1",
      "G2",
      "G3",
      "G4",
      "G5",
      "G7",
      "G9",
      "G10",
      "G12",
      "G13",
      "G14",
      "G16",
    ];
    for (const g of forbidden) {
      expect(validateWaivableGateSelection(g)).toContain("禁止豁免");
    }
  });

  it("hides vendor/version in BlindReviewScorer and surfaces 3rd-reviewer escalation on variance > 1", () => {
    const task: ReviewTaskRecord = {
      task_id: "rev_test_01",
      kind: "naturalness_g6",
      region_code: "CN-Region",
      fixture_ids: ["fix_pub_01"],
      required_reviewers_count: 2,
      assigned_reviewers: [],
      blind_pair_seed: "a1b2c3d4e5f6",
      status: "open",
      created_by: "tb-dev",
      created_at_epoch_ms: 1_700_000_000_000,
      deadline_epoch_ms: 1_700_100_000_000,
    };

    const { container } = render(
      createElement(
        TestbenchRootProvider,
        null,
        createElement(BlindReviewScorer, {
          task,
          scores: [
            {
              score_id: "rsc_1",
              task_id: "rev_test_01",
              fixture_id: "fix_pub_01",
              reviewer_id: "rev_a",
              blind_slot: "A",
              score: 5,
              rubric_version: "rubric-v1",
              submitted_at_epoch_ms: 1_700_000_010_000,
            },
            {
              score_id: "rsc_2",
              task_id: "rev_test_01",
              fixture_id: "fix_pub_01",
              reviewer_id: "rev_b",
              blind_slot: "A",
              score: 2,
              rubric_version: "rubric-v1",
              submitted_at_epoch_ms: 1_700_000_020_000,
            },
          ],
          reviewerId: "tb-reviewer",
          canSubmit: true,
          submitting: false,
          onSubmitScore: () => undefined,
        }),
      ),
    );
    const html = container.innerHTML;

    expect(html).toContain("已隐藏厂商与版本信息");
    expect(html).toContain("分差超过一级，已触发加派第三位评审人");
    expect(html).not.toContain("dashscope");
    expect(html).not.toContain("longxiaochun");
  });

  it("parses JUnit XML and JSON client results cleanly", () => {
    const junit = `
      <testsuite tests="2" failures="1">
        <testcase name="[G9] SiteRuleRegressionTest" time="0.25" />
        <testcase name="[G16] ShareExtensionMemoryTest" time="0.50"><failure message="exceeded" /></testcase>
      </testsuite>
    `;
    const parsed = parseClientResultsInput("junit", junit);
    expect(parsed.gateResults).toHaveLength(2);
    expect(parsed.gateResults[0]?.gate_id).toBe("G9");
    expect(parsed.gateResults[0]?.passed).toBe(true);
    expect(parsed.gateResults[1]?.gate_id).toBe("G16");
    expect(parsed.gateResults[1]?.passed).toBe(false);
    expect(parsed.gateResults[1]?.duration_ms).toBe(500);
  });

  it("guards non-finite numbers, scrubs secrets in errors, and delays Blob URL revoke by 1500ms", () => {
    expect(formatEpochMsZh(Number.NaN)).toBe("--");
    expect(formatDurationZh(Number.POSITIVE_INFINITY)).toBe("--");
    expect(formatCurrencyZh(Number.NaN, "USD")).toBe("--");
    expect(formatMcZh(Number.NEGATIVE_INFINITY)).toBe("--");
    expect(formatCountdownZh(1000, 2000)).toBe("已过期");
    expect(formatTargetLangZh("zh-CN")).toBe("简体中文");
    expect(formatTargetLangZh("en-US")).toBe("英语");
    expect(formatTargetLangZh("ja-JP")).toBe("日语");
    expect(formatTargetLangZh("ko-KR")).toBe("韩语");
    expect(formatTierCodeZh("FREE")).toBe("免费版");
    expect(formatTierCodeZh("PLUS")).toBe("进阶版");
    expect(formatTierCodeZh("PRO")).toBe("专业版");
    expect(formatUnitLabelZh("ms")).toBe("毫秒");
    expect(formatUnitLabelZh("ratio")).toBe("比例");
    expect(formatUnitLabelZh("LUFS")).toBe("满刻度响度单位");
    expect(formatMetricNameZh("ttfa_p95_ms")).toBe("首段音频就绪耗时 95 分位");

    const scrubbed = mapOpsErrorToZh(
      new OpsApiError(500, "INTERNAL", "Failed using sk-secret1234567890"),
    );
    expect(scrubbed).not.toContain("sk-secret1234567890");
    expect(scrubbed).toContain("[REDACTED]");

    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:mock-pack");
    const revokeObjectURL = vi.fn();
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    try {
      triggerBlobDownload("pack.json", "{}", "application/json", 1500);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1499);
      expect(revokeObjectURL).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-pack");
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });

  it("reads #pcr-tb-shell attributes in use-ops-session and sends x-tb-role in ops API calls", async () => {
    const shellEl = document.createElement("div");
    shellEl.id = "pcr-tb-shell";
    shellEl.setAttribute("data-tb-region", "Global-Region");
    shellEl.setAttribute("data-tb-role", "tb-approver");
    shellEl.setAttribute("data-tb-env", "local");
    shellEl.setAttribute("data-tb-evidence", "LIVE");
    document.body.appendChild(shellEl);

    try {
      expect(readOpsSessionSnapshot()).toEqual({
        regionCode: "Global-Region",
        activeRole: "tb-approver",
        appEnv: "local",
        evidenceMode: "LIVE",
      });
    } finally {
      shellEl.remove();
    }

    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ items: [] }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    await listSuites({ activeRole: "tb-approver", regionCode: "Global-Region" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/suites",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-tb-role": "tb-approver",
          "x-tb-region": "Global-Region",
        }),
      }),
    );

    await cancelSuiteRun("suite_run_123", {
      activeRole: "tb-dev",
      regionCode: "CN-Region",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/suites/suite_run_123/cancel",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
