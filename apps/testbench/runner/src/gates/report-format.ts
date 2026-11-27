import crypto from "node:crypto";
import { canonicalizeJson } from "@pcr/config-schema";
import type { EvidenceMode, RegionCode, TestbenchGateResultRecord } from "@pcr/contracts";
import type { V13CanaryCheckResult, V13GateEvaluationResult } from "./types.ts";

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function computeV13ReportSha256(payload: {
  readonly suiteName: string;
  readonly regionCode: RegionCode;
  readonly gitSha: string;
  readonly configVersion: string;
  readonly evidenceMode: EvidenceMode;
  readonly conclusion: "pass" | "fail" | "incomplete";
  readonly gates: readonly V13GateEvaluationResult[];
  readonly canaries: readonly V13CanaryCheckResult[];
}): string {
  const canonical = canonicalizeJson(payload);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function formatV13JunitXml(params: {
  readonly suiteName: string;
  readonly regionCode: RegionCode;
  readonly gates: readonly V13GateEvaluationResult[];
  readonly durationMs: number;
}): string {
  const failures = params.gates.filter((g) => g.conclusion === "fail").length;
  const skipped = params.gates.filter(
    (g) => g.conclusion === "skipped" || g.conclusion === "incomplete",
  ).length;
  const totalSec = (params.durationMs / 1000).toFixed(3);
  const cases = params.gates.map((g) => {
    const name = escapeXml(`[${g.gateId}] ${g.nameZh}`);
    const cls = escapeXml(`pcr.testbench.${params.regionCode}.${params.suiteName}`);
    if (g.conclusion === "fail") {
      return `    <testcase classname="${cls}" name="${name}" time="0.001"><failure message="${escapeXml(g.detail)}"/></testcase>`;
    }
    if (g.conclusion === "incomplete") {
      return `    <testcase classname="${cls}" name="${name}" time="0.001"><error type="INCOMPLETE" message="${escapeXml(g.detail)}"/></testcase>`;
    }
    if (g.conclusion === "skipped") {
      return `    <testcase classname="${cls}" name="${name}" time="0.000"><skipped message="${escapeXml(g.detail)}"/></testcase>`;
    }
    return `    <testcase classname="${cls}" name="${name}" time="0.001"/>`;
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="${escapeXml(`${params.regionCode}:${params.suiteName}`)}" tests="${params.gates.length}" failures="${failures}" errors="${skipped}" time="${totalSec}">`,
    ...cases,
    "</testsuite>",
  ].join("\n");
}

export function formatV13MarkdownSummary(params: {
  readonly suiteRunId: string;
  readonly suiteName: string;
  readonly regionCode: RegionCode;
  readonly conclusion: "pass" | "fail" | "incomplete";
  readonly gitSha: string;
  readonly configVersion: string;
  readonly reportSha256: string;
  readonly gates: readonly V13GateEvaluationResult[];
  readonly blockedReasons: readonly string[];
}): string {
  const labelMap: Record<string, string> = {
    pass: "通过",
    fail: "不通过",
    incomplete: "未完成",
    waived: "已豁免",
    skipped: "已跳过",
  };
  const rows = params.gates.map(
    (g) =>
      `| ${g.gateId} ${g.nameZh} | ${labelMap[g.conclusion] ?? g.conclusion} | ${g.metricName}=${g.metricValue} | ${g.thresholdValue} | ${g.detail} |`,
  );
  const lines = [
    `# 门禁报告 (${params.regionCode} / ${params.suiteName})`,
    "",
    `- **结论**: ${labelMap[params.conclusion] ?? params.conclusion} (\`${params.conclusion}\`)`,
    `- **运行编号**: \`${params.suiteRunId}\``,
    `- **代码版本**: \`${params.gitSha}\``,
    `- **配置版本**: \`${params.configVersion}\``,
    `- **摘要哈希**: \`${params.reportSha256}\``,
    "",
    "| 门禁 | 结论 | 指标 | 阈值 | 说明 |",
    "| :--- | :--- | :--- | :--- | :--- |",
    ...rows,
  ];
  if (params.blockedReasons.length > 0) {
    lines.push("", "## 阻断原因", ...params.blockedReasons.map((r) => `- ${r}`));
  }
  return `${lines.join("\n")}\n`;
}

export function toGateResultRecords(params: {
  readonly suiteRunId: string;
  readonly regionCode: RegionCode;
  readonly evidenceMode: EvidenceMode;
  readonly gates: readonly V13GateEvaluationResult[];
  readonly evaluatedAtEpochMs: number;
}): TestbenchGateResultRecord[] {
  const retentionMs = 365 * 24 * 60 * 60 * 1000;
  return params.gates.map((g, idx) => ({
    gate_result_id: `gr_${params.suiteRunId}_${g.gateId}_${idx}`,
    suite_run_id: params.suiteRunId,
    gate_id: g.gateId,
    region_code: params.regionCode,
    metric_name: g.metricName,
    metric_value: g.metricValue,
    threshold_value: g.thresholdValue,
    conclusion: g.conclusion,
    passed: g.conclusion === "pass" || g.conclusion === "waived" || g.conclusion === "skipped",
    evidence_mode: params.evidenceMode,
    detail: g.detail.slice(0, 500),
    failed_fixture_ids: [...g.failedFixtureIds],
    evaluated_at_epoch_ms: params.evaluatedAtEpochMs,
    retention_expires_at_epoch_ms: params.evaluatedAtEpochMs + retentionMs,
  }));
}
