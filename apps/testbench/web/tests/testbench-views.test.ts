import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { AsrDiffView } from "../src/components/AsrDiffView.tsx";
import { EvidenceBadge } from "../src/components/EvidenceBadge.tsx";
import { GatesReportView } from "../src/components/GatesReportView.tsx";
import { JobTimeline } from "../src/components/JobTimeline.tsx";
import { VoiceCalibrationView } from "../src/components/VoiceCalibrationView.tsx";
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

describe("Testbench Web helper geometry, formatting, and badge semantics", () => {
  it("maps all 4 evidence levels (MOCK, REPLAY, LIVE, DEVICE) with monotonic trust ranks", () => {
    const levels: readonly EvidenceLevel[] = ["MOCK", "REPLAY", "LIVE", "DEVICE"];
    const metas = levels.map((lvl) => getEvidenceBadgeMeta(lvl));
    expect(metas.map((m) => m.level)).toEqual(levels);
    expect(metas.map((m) => m.rank)).toEqual([1, 2, 3, 4]);

    for (const lvl of levels) {
      const html = renderToStaticMarkup(createElement(EvidenceBadge, { level: lvl }));
      expect(html).toContain(lvl);
      expect(html).toContain(`data-evidence-level="${lvl}"`);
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

  it("summarizes ASR diff hunks and formats CER percentages and *_micros budgets accurately", () => {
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
    expect(ratio.usedLabel).toBe("250,000 micros");
    expect(ratio.capLabel).toBe("1,000,000 micros");
  });
});

describe("Testbench Web converged views rendering & zero-vanity-metric redline", () => {
  it("renders JobTimeline, AsrDiffView, VoiceCalibrationView, GatesReportView, and App cleanly", () => {
    const timelineHtml = renderToStaticMarkup(
      createElement(JobTimeline, { report: SAMPLE_INSPECT_REPORT }),
    );
    expect(timelineHtml).toContain("canonicalize");
    expect(timelineHtml).toContain("audio_postproc");
    expect(timelineHtml).toContain("ms");

    const asrHtml = renderToStaticMarkup(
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
    expect(asrHtml).toContain("CER");
    expect(asrHtml).toContain('data-diff-op="substitute"');
    expect(asrHtml).toContain('data-diff-op="insert"');

    const calLocalHtml = renderToStaticMarkup(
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

    const calStagingHtml = renderToStaticMarkup(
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
    expect(calStagingHtml).toContain("STAGING");
    expect(calStagingHtml).toContain('data-export-disabled="true"');

    const gatesHtml = renderToStaticMarkup(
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
    expect(gatesHtml).toContain("EdDSA");
    expect(gatesHtml).toContain("micros");

    // Fail-Closed initial state before /healthz resolves must be staging
    const appHtml = renderToStaticMarkup(createElement(App));
    expect(appHtml).toContain('data-app-env="staging"');
    expect(SAMPLE_CALIBRATION_REPORT.can_export_local).toBe(false);
    const combined = [timelineHtml, asrHtml, calLocalHtml, calStagingHtml, gatesHtml, appHtml].join(
      "\n",
    );
    for (const banned of BANNED_UI_WORDS) {
      expect(combined).not.toContain(banned);
    }
  });
});
