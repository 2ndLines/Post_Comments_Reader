import type { ClientGateTagResult, TestbenchGateId } from "@/lib/api/ops.ts";

const CLIENT_GATE_SET: ReadonlySet<string> = new Set(["G4", "G7", "G9", "G11", "G12", "G16"]);

export const CLIENT_REQUIRED_GATES: readonly TestbenchGateId[] = [
  "G4",
  "G7",
  "G9",
  "G11",
  "G12",
  "G16",
];

function extractGateIdFromCaseName(name: string): TestbenchGateId {
  const match = /\[(G(?:4|7|9|11|12|16))\]/.exec(name);
  const candidate = match?.[1];
  if (candidate && CLIENT_GATE_SET.has(candidate)) {
    return candidate as TestbenchGateId;
  }
  return "G9";
}

function readFiniteNumber(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

function normalizeJsonGateItem(item: unknown): ClientGateTagResult {
  const rec = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
  const rawGate = typeof rec.gate_id === "string" ? rec.gate_id : "G9";
  const gateId = (CLIENT_GATE_SET.has(rawGate) ? rawGate : "G9") as TestbenchGateId;
  const durationMs = Math.max(0, Math.trunc(readFiniteNumber(rec.duration_ms, 120)));

  return {
    gate_id: gateId,
    test_case_name: typeof rec.test_case_name === "string" ? rec.test_case_name : "client_check",
    passed: Boolean(rec.passed),
    metric_value: readFiniteNumber(rec.metric_value, 1),
    threshold_value: readFiniteNumber(rec.threshold_value, 1),
    duration_ms: durationMs,
    detail: typeof rec.detail === "string" ? rec.detail : "端侧导入验证项",
  };
}

function extractGateArray(parsed: unknown): readonly unknown[] | null {
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (typeof parsed === "object" && parsed !== null && "gate_results" in parsed) {
    const candidate = (parsed as { gate_results?: unknown }).gate_results;
    return Array.isArray(candidate) ? candidate : null;
  }
  return null;
}

function parseJsonGateResults(rawText: string): readonly ClientGateTagResult[] {
  const list = extractGateArray(JSON.parse(rawText) as unknown);
  if (list === null || list.length === 0) {
    throw new Error("结构化客户端结果不能为空数组");
  }
  return list.map(normalizeJsonGateItem);
}

function parseJunitTestcaseMatch(match: RegExpExecArray): ClientGateTagResult {
  const attrs = match[1] ?? match[2] ?? "";
  const body = match[3] ?? "";
  const nameMatch = /\bname="([^"]+)"/.exec(attrs);
  const timeMatch = /\btime="([0-9.]+)"/.exec(attrs);
  const caseName = nameMatch?.[1] ?? "xcuitest_case";
  const sec = timeMatch?.[1] ? Number.parseFloat(timeMatch[1]) : 0.1;
  const failed = /<failure\b|<error\b/i.test(body);
  const durationMs = Number.isFinite(sec) ? Math.max(0, Math.round(sec * 1000)) : 100;

  return {
    gate_id: extractGateIdFromCaseName(caseName),
    test_case_name: caseName,
    passed: !failed,
    metric_value: failed ? 0 : 1,
    threshold_value: 1,
    duration_ms: durationMs,
    detail: failed ? "测试报告记录失败断言" : "测试报告通过",
  };
}

function parseJunitGateResults(rawXml: string): readonly ClientGateTagResult[] {
  const tagRe = /<testcase\b([^>]*?)\/>|<testcase\b([^>]*[^/])>([\s\S]*?)<\/testcase>/gi;
  const results: ClientGateTagResult[] = [];
  for (let match = tagRe.exec(rawXml); match !== null; match = tagRe.exec(rawXml)) {
    results.push(parseJunitTestcaseMatch(match));
  }
  if (results.length === 0) {
    throw new Error("未在测试报告文本中识别到用例节点");
  }
  return results;
}

export function parseClientResultsInput(
  format: "json" | "junit",
  rawText: string,
): { readonly gateResults: readonly ClientGateTagResult[]; readonly junitXml?: string } {
  const trimmed = rawText.trim();
  if (format === "junit") {
    return {
      gateResults: parseJunitGateResults(trimmed),
      junitXml: trimmed,
    };
  }
  return {
    gateResults: parseJsonGateResults(trimmed),
  };
}
