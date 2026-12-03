import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanTsxFilesForAsciiViolations, validateLocaleDictionary } from "@pcr/ui";
import { render, waitFor } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, TestbenchRootProvider } from "../src/App.tsx";
import { AsrDiffView } from "../src/components/AsrDiffView.tsx";
import { EvidenceBadge } from "../src/components/EvidenceBadge.tsx";
import { GatesReportView } from "../src/components/GatesReportView.tsx";
import { JobTimeline } from "../src/components/JobTimeline.tsx";
import { VoiceCalibrationView } from "../src/components/VoiceCalibrationView.tsx";
import { ALL_TESTBENCH_ZH_CN_DICTIONARIES } from "../src/i18n/zh-CN/index.ts";
import { buildHashHref, parseHashRoute, TESTBENCH_ROUTE_TABLE } from "../src/lib/router.ts";
import {
  SAMPLE_ASR_REPORT,
  SAMPLE_CALIBRATION_REPORT,
  SAMPLE_GATES_REPORT,
  SAMPLE_INSPECT_REPORT,
} from "../src/lib/sample-data.ts";
import {
  computeTimelineBars,
  formatCerPercent,
  formatMicrosRatio,
  getEvidenceBadgeMeta,
  summarizeAsrDiffHunks,
} from "../src/lib/testbench-helpers.ts";
import type { EvidenceLevel } from "../src/lib/testbench-types.ts";

const WEB_SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

const BANNED_UI_WORDS: readonly string[] = [
  "\u70b9\u8d5e\u6570",
  "\u6536\u85cf\u6570",
  "\u6d4f\u89c8\u91cf",
  "\u4e00\u697c",
  "\u4e8c\u697c",
  "\u5c42\u4e3b",
  "\u63a8\u8350\u5e7f\u573a",
  "\u53d1\u73b0\u70ed\u699c",
];

function collectTsxFiles(dir: string): { readonly filePath: string; readonly content: string }[] {
  const results: { readonly filePath: string; readonly content: string }[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (entry.name.endsWith(".tsx")) {
      results.push({
        filePath: path.relative(WEB_SRC_DIR, full),
        content: fs.readFileSync(full, "utf8"),
      });
    }
  }
  return results;
}

function renderWrappedHtml(element: ReactElement): string {
  const { container, unmount } = render(createElement(TestbenchRootProvider, null, element));
  const html = container.innerHTML;
  unmount();
  return html;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Testbench Web helper geometry, formatting, and badge semantics", () => {
  it("maps all 4 evidence levels (MOCK, REPLAY, LIVE, DEVICE) with monotonic trust ranks and Chinese labels", () => {
    const levels: readonly EvidenceLevel[] = ["MOCK", "REPLAY", "LIVE", "DEVICE"];
    const metas = levels.map((lvl) => getEvidenceBadgeMeta(lvl));
    expect(metas.map((m) => m.level)).toEqual(levels);
    expect(metas.map((m) => m.rank)).toEqual([1, 2, 3, 4]);
    expect(metas.map((m) => m.label)).toEqual(["模拟", "回放", "真实厂商", "真机"]);

    for (const meta of metas) {
      const html = renderWrappedHtml(createElement(EvidenceBadge, { level: meta.level }));
      expect(html).toContain(meta.label);
      expect(html).toContain(`data-evidence-level="${meta.level}"`);
    }
  });

  it("computes cumulative Gantt offsets, proportional widths, and BLOCKED/STOPPED markers", () => {
    const geometry = computeTimelineBars(
      [
        {
          stage: "canonicalize",
          status: "COMPLETED",
          duration_ms: 20,
          input_summary: {},
          output_summary: {},
          metrics: {},
          blocked_reason: null,
        },
        {
          stage: "rerank",
          status: "COMPLETED",
          duration_ms: 80,
          input_summary: {},
          output_summary: {},
          metrics: {},
          blocked_reason: null,
        },
        {
          stage: "moderation",
          status: "BLOCKED",
          duration_ms: 100,
          input_summary: {},
          output_summary: {},
          metrics: {},
          blocked_reason: "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
        },
      ],
      "moderation",
    );

    expect(geometry.totalDurationMs).toBe(200);
    expect(geometry.bars).toHaveLength(3);
    expect(geometry.bars[0]?.offsetMs).toBe(0);
    expect(geometry.bars[0]?.leftPercent).toBeCloseTo(0, 4);
    expect(geometry.bars[0]?.widthPercent).toBeCloseTo(10, 4);

    expect(geometry.bars[1]?.offsetMs).toBe(20);
    expect(geometry.bars[1]?.leftPercent).toBeCloseTo(10, 4);
    expect(geometry.bars[1]?.widthPercent).toBeCloseTo(40, 4);

    expect(geometry.bars[2]?.offsetMs).toBe(100);
    expect(geometry.bars[2]?.leftPercent).toBeCloseTo(50, 4);
    expect(geometry.bars[2]?.widthPercent).toBeCloseTo(50, 4);
    expect(geometry.bars[2]?.isBlocked).toBe(true);
    expect(geometry.bars[2]?.isStoppedHook).toBe(true);
  });

  it("summarizes ASR diff hunks and formats CER percentages and USD-converted budgets accurately", () => {
    const summary = summarizeAsrDiffHunks([
      { op: "equal", expected: "滤芯半年", actual: "滤芯半年" },
      { op: "substitute", expected: "无", actual: "不" },
      { op: "equal", expected: "渗漏", actual: "渗漏" },
      { op: "insert", expected: "", actual: "了" },
      { op: "delete", expected: "啊", actual: "" },
    ]);
    expect(summary.equalChars).toBe(6);
    expect(summary.substituteChars).toBe(1);
    expect(summary.insertChars).toBe(1);
    expect(summary.deleteChars).toBe(1);
    expect(formatCerPercent(0.0425)).toBe("4.25%");

    const ratio = formatMicrosRatio(250_000, 1_000_000);
    expect(ratio.percent).toBe(25);
    expect(ratio.usedLabel).toBe("$0.2500 美元");
    expect(ratio.capLabel).toBe("$1.0000 美元");
  });
});

describe("Testbench Web converged views rendering, 21-page hash routing & localization redlines", () => {
  it("renders JobTimeline, AsrDiffView, VoiceCalibrationView, GatesReportView, and App cleanly", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );

    const timelineHtml = renderWrappedHtml(
      createElement(JobTimeline, { report: SAMPLE_INSPECT_REPORT }),
    );
    expect(timelineHtml).toContain("清洗与摘要");
    expect(timelineHtml).toContain("音频后处理");
    expect(timelineHtml).toContain("毫秒");

    const asrHtml = renderWrappedHtml(
      createElement(AsrDiffView, {
        result: SAMPLE_ASR_REPORT,
        expectedText: SAMPLE_ASR_REPORT.normalized_expected,
        actualText: SAMPLE_ASR_REPORT.normalized_actual,
        maxCer: SAMPLE_ASR_REPORT.max_cer,
        running: false,
        onExpectedChange: () => undefined,
        onActualChange: () => undefined,
        onRunBackcheck: () => undefined,
      }),
    );
    expect(asrHtml).toContain("字错率");
    expect(asrHtml).toContain('data-diff-op="substitute"');
    expect(asrHtml).toContain('data-diff-op="insert"');

    const calLocalHtml = renderWrappedHtml(
      createElement(VoiceCalibrationView, {
        appEnv: "local",
        report: { ...SAMPLE_CALIBRATION_REPORT, can_export_local: true },
        running: false,
        exporting: false,
        exportStatus: null,
        onRunCalibration: () => undefined,
        onExportLocalYaml: () => undefined,
      }),
    );
    expect(calLocalHtml).toContain("longxiaochun_v2");
    expect(calLocalHtml).toContain("voices/cn.yaml");
    expect(calLocalHtml).not.toContain('data-export-disabled="true"');

    const calStagingHtml = renderWrappedHtml(
      createElement(VoiceCalibrationView, {
        appEnv: "staging",
        report: SAMPLE_CALIBRATION_REPORT,
        running: false,
        exporting: false,
        exportStatus: null,
        onRunCalibration: () => undefined,
        onExportLocalYaml: () => undefined,
      }),
    );
    expect(calStagingHtml).toContain("预发门禁");
    expect(calStagingHtml).toContain('data-export-disabled="true"');

    const gatesHtml = renderWrappedHtml(
      createElement(GatesReportView, {
        report: SAMPLE_GATES_REPORT,
        running: false,
        selectedSuite: "smoke",
        onSelectSuite: () => undefined,
        onRunGates: () => undefined,
      }),
    );
    expect(gatesHtml).toContain("4 / 4");
    expect(gatesHtml).toContain("100%");
    expect(gatesHtml).toContain("已签发签名证明");
    expect(gatesHtml).toContain("美元");

    // Fail-Closed initial state before /healthz resolves must be staging
    const { container: appContainer, unmount: unmountApp } = render(createElement(App));
    const appHtml = appContainer.innerHTML;
    unmountApp();
    expect(appHtml).toContain('data-app-env="staging"');
    expect(appHtml).toContain("简体中文");
    expect(appHtml).toContain("中国大陆区");
    expect(SAMPLE_CALIBRATION_REPORT.can_export_local).toBe(false);

    const combined = [timelineHtml, asrHtml, calLocalHtml, calStagingHtml, gatesHtml, appHtml].join(
      "\n",
    );
    for (const banned of BANNED_UI_WORDS) {
      expect(combined).not.toContain(banned);
    }
  });

  it("supports hash routing and renders all v1.3 pages including vendors cleanly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );

    expect(TESTBENCH_ROUTE_TABLE).toHaveLength(22);
    expect(parseHashRoute("#/runs/run_abc123")).toEqual({
      pageId: "run-detail",
      paramId: "run_abc123",
    });
    expect(buildHashHref("run-detail", "run_abc123")).toBe("#/runs/run_abc123");

    for (const entry of TESTBENCH_ROUTE_TABLE) {
      expect(parseHashRoute(`#${entry.hashPath}`).pageId).toBe(entry.pageId);
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      const { container, unmount } = render(createElement(App, { initialPageId: entry.pageId }));
      await waitFor(() => {
        expect(container.querySelector(`[data-stub-page="${entry.pageId}"]`)).not.toBeNull();
      });
      const html = container.innerHTML;
      expect(html).toContain('data-slot="language-switcher"');
      expect(html).toContain('data-slot="testbench-role-switcher"');
      unmount();
    }
  });

  it("enforces zero ASCII letters in all zh-CN dictionaries and all TSX JSX text/accessibility literals", () => {
    for (const [dictName, dict] of Object.entries(ALL_TESTBENCH_ZH_CN_DICTIONARIES)) {
      const dictViolations = validateLocaleDictionary(dict);
      expect(dictViolations, `Dictionary "${dictName}" contains ASCII letters`).toEqual([]);
    }

    const tsxFiles = collectTsxFiles(WEB_SRC_DIR);
    expect(tsxFiles.length).toBeGreaterThan(20);
    const tsxViolations = scanTsxFilesForAsciiViolations(tsxFiles);
    expect(tsxViolations).toEqual([]);
  });
});
