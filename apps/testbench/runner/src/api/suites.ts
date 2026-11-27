import {
  EvidenceModeSchema,
  type RegionCode,
  RegionCodeSchema,
  TestbenchBudgetLimitsSchema,
  TestbenchCompareRequestSchema,
  type TestbenchGateDiffItem,
  TestbenchSuiteNameSchema,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { assertStagingPolicyAllows } from "../env-policy.ts";
import { runPromptCompareMode } from "../modes/inspect.ts";
import {
  cancelSuiteExecution,
  runSuiteExecution,
  startSuiteExecutionAsync,
} from "../modes/suite.ts";
import { type TestbenchRouteDeps, mapRunnerError, parseJsonBody, sendErrorJson } from "./shared.ts";

const SuiteRunBodySchema = z
  .object({
    region_code: RegionCodeSchema.optional(),
    region: z.enum(["cn", "intl"]).optional(),
    evidence_mode: EvidenceModeSchema.optional(),
    git_sha: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/i)
      .optional(),
    config_version: z.string().min(1).max(64).optional(),
    budget_limits: TestbenchBudgetLimitsSchema.optional(),
    async: z.boolean().default(false),
    step_delay_ms: z.number().int().min(0).max(5_000).optional(),
  })
  .strict();

function resolveSuiteRegion(
  req: z.infer<typeof SuiteRunBodySchema>,
  defaultRegion: RegionCode,
): RegionCode {
  if (req.region_code !== undefined) {
    return req.region_code;
  }
  if (req.region === "cn") {
    return "CN-Region";
  }
  if (req.region === "intl") {
    return "Global-Region";
  }
  return defaultRegion;
}

function buildCompareMarkdown(params: {
  readonly kind: string;
  readonly baselineId: string;
  readonly candidateId: string;
  readonly latencyP50DeltaMs: number;
  readonly latencyP95DeltaMs: number;
  readonly costDeltaMicros: number;
  readonly utteranceDiffCount: number;
  readonly gateDiffs: readonly TestbenchGateDiffItem[];
}): string {
  const gateRows =
    params.gateDiffs.length > 0
      ? params.gateDiffs
          .map(
            (g) =>
              `| ${g.gate_id} | ${g.baseline_conclusion} (${g.baseline_metric_value}) | ${g.candidate_conclusion} (${g.candidate_metric_value}) |`,
          )
          .join("\n")
      : "| - | 无门禁差异 | 无门禁差异 |";

  return [
    "# 测试台架对比报告",
    "",
    `- 对比类型: ${params.kind}`,
    `- 基线 ID: ${params.baselineId}`,
    `- 候选 ID: ${params.candidateId}`,
    `- 延迟 P50 变化: ${params.latencyP50DeltaMs} ms`,
    `- 延迟 P95 变化: ${params.latencyP95DeltaMs} ms`,
    `- 成本变化: ${params.costDeltaMicros} micros`,
    `- 台词输出差异条目数: ${params.utteranceDiffCount}`,
    "",
    "## 门禁差异",
    "",
    "| 门禁 | 基线 | 候选 |",
    "| --- | --- | --- |",
    gateRows,
    "",
  ].join("\n");
}

async function compareSuites(deps: TestbenchRouteDeps, baselineId: string, candidateId: string) {
  const baseSuite = await deps.store.suite_runs.getById(baselineId);
  const candSuite = await deps.store.suite_runs.getById(candidateId);
  const baseGates = baseSuite ? await deps.store.gate_results.listBySuiteRunId(baselineId) : [];
  const candGates = candSuite ? await deps.store.gate_results.listBySuiteRunId(candidateId) : [];
  const gateDiffs: TestbenchGateDiffItem[] = candGates.map((cg) => {
    const bg = baseGates.find((item) => item.metric_name === cg.metric_name);
    return {
      gate_id: cg.gate_id,
      baseline_conclusion: bg?.conclusion ?? "incomplete",
      candidate_conclusion: cg.conclusion,
      baseline_metric_value: bg?.metric_value ?? 0,
      candidate_metric_value: cg.metric_value,
    };
  });
  const latencyDelta = (candSuite?.duration_ms ?? 0) - (baseSuite?.duration_ms ?? 0);
  const costDelta = (candSuite?.cost_micros ?? 0) - (baseSuite?.cost_micros ?? 0);
  return {
    compare_id: `cmp_${baselineId}_${candidateId}`,
    kind: "suite" as const,
    baseline_id: baselineId,
    candidate_id: candidateId,
    latency_p50_delta_ms: latencyDelta,
    latency_p95_delta_ms: latencyDelta,
    cost_delta_micros: costDelta,
    gate_diffs: gateDiffs,
    utterance_diff_count: 0,
    markdown_report: buildCompareMarkdown({
      kind: "suite",
      baselineId,
      candidateId,
      latencyP50DeltaMs: latencyDelta,
      latencyP95DeltaMs: latencyDelta,
      costDeltaMicros: costDelta,
      utteranceDiffCount: 0,
      gateDiffs,
    }),
  };
}

function readScriptSummaries(detailMeta: Readonly<Record<string, unknown>> | undefined): string[] {
  const detail = detailMeta?.detail as Record<string, unknown> | undefined;
  const rows =
    (detail?.script_table as Array<{ readonly tts_text_summary?: string }> | undefined) ?? [];
  return rows.map((r) => r.tts_text_summary ?? "");
}

function countScriptSummaryDiffs(baseRows: readonly string[], candRows: readonly string[]): number {
  const maxLen = Math.max(baseRows.length, candRows.length);
  let diffs = 0;
  for (let i = 0; i < maxLen; i += 1) {
    if (candRows[i] !== baseRows[i]) {
      diffs += 1;
    }
  }
  return diffs;
}

async function compareRuns(deps: TestbenchRouteDeps, baselineId: string, candidateId: string) {
  const isDefaultBaseline = baselineId === "baseline";
  const candRun = await deps.store.runs.getById(candidateId);
  const baseRun = isDefaultBaseline ? null : await deps.store.runs.getById(baselineId);
  const activeBaseline = isDefaultBaseline
    ? await deps.store.baselines.getActiveByRegion(deps.regionCode)
    : null;
  const candDetail = await deps.store.run_artifacts.getByRunAndKey(candidateId, "run_detail.json");
  const baseDetail = isDefaultBaseline
    ? null
    : await deps.store.run_artifacts.getByRunAndKey(baselineId, "run_detail.json");
  const utteranceDiffCount = countScriptSummaryDiffs(
    readScriptSummaries(baseDetail?.meta),
    readScriptSummaries(candDetail?.meta),
  );
  const baseLatency = baseRun?.duration_ms ?? activeBaseline?.ttfa_p95_ms ?? 0;
  const latencyDelta = (candRun?.duration_ms ?? 0) - baseLatency;
  const costDelta = (candRun?.cost_micros ?? 0) - (baseRun?.cost_micros ?? 0);
  const resolvedBaseId = activeBaseline ? activeBaseline.baseline_id : baselineId;
  return {
    compare_id: `cmp_${baselineId}_${candidateId}`,
    kind: "run" as const,
    baseline_id: resolvedBaseId,
    candidate_id: candidateId,
    latency_p50_delta_ms: latencyDelta,
    latency_p95_delta_ms: latencyDelta,
    cost_delta_micros: costDelta,
    gate_diffs: [] as TestbenchGateDiffItem[],
    utterance_diff_count: utteranceDiffCount,
    markdown_report: buildCompareMarkdown({
      kind: "run",
      baselineId: resolvedBaseId,
      candidateId,
      latencyP50DeltaMs: latencyDelta,
      latencyP95DeltaMs: latencyDelta,
      costDeltaMicros: costDelta,
      utteranceDiffCount,
      gateDiffs: [],
    }),
  };
}

function computeCompareResult(params: {
  readonly deps: TestbenchRouteDeps;
  readonly kind: "run" | "suite";
  readonly baselineId: string;
  readonly candidateId: string;
}) {
  return params.kind === "suite"
    ? compareSuites(params.deps, params.baselineId, params.candidateId)
    : compareRuns(params.deps, params.baselineId, params.candidateId);
}

function buildSuiteExecInput(
  suiteName: z.infer<typeof TestbenchSuiteNameSchema>,
  req: z.infer<typeof SuiteRunBodySchema>,
  deps: TestbenchRouteDeps,
) {
  const regionCode = resolveSuiteRegion(req, deps.regionCode);
  return {
    suiteName,
    regionCode,
    policy: deps.policy,
    store: deps.store,
    configDir: deps.configDir,
    ...(deps.evalsDir !== undefined ? { evalsDir: deps.evalsDir } : {}),
    ...(req.evidence_mode !== undefined ? { evidenceMode: req.evidence_mode } : {}),
    ...(req.git_sha !== undefined ? { gitSha: req.git_sha } : {}),
    ...(req.config_version !== undefined ? { configVersion: req.config_version } : {}),
    ...(req.budget_limits !== undefined ? { budgetLimits: req.budget_limits } : {}),
    ...(deps.options.budgetGuard !== undefined ? { budgetGuard: deps.options.budgetGuard } : {}),
    pipelinePort: deps.inspectPort,
    ...(deps.options.asrTranscriber !== undefined
      ? { asrTranscriber: deps.options.asrTranscriber }
      : {}),
    nowMs: deps.nowMs,
    ...(req.step_delay_ms !== undefined ? { stepDelayMs: req.step_delay_ms } : {}),
  };
}

async function handleSuiteLaunch(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const suiteParsed = TestbenchSuiteNameSchema.safeParse(c.req.param("name"));
  if (!suiteParsed.success) {
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid suite name");
  }
  const parsedBody = await parseJsonBody(c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const validated = SuiteRunBodySchema.safeParse(parsedBody.data);
  if (!validated.success) {
    const issue = validated.error.issues[0]?.message ?? "Invalid suite run payload";
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
  }
  const req = validated.data;
  const execInput = buildSuiteExecInput(suiteParsed.data, req, deps);

  if (req.async) {
    const started = startSuiteExecutionAsync(execInput);
    return c.json(
      {
        suite_run_id: started.suiteRunId,
        suite_name: suiteParsed.data,
        region_code: execInput.regionCode,
        status: "running",
        conclusion: "未完成",
      },
      202,
    );
  }

  const res = await runSuiteExecution(execInput);
  return c.json(
    {
      suite_run: res.suiteRun,
      gates: res.gates,
      conclusion: res.conclusion,
      releasable: res.releasable,
      recording_freshness_status: res.recordingFreshnessStatus,
      budget_exceeded: res.budgetExceeded,
    },
    200,
  );
}

export function registerSuitesRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/suites", async (c) => {
    const items = await deps.store.suite_runs.list({ limit: 50 });
    return c.json({ items, available_suites: ["smoke", "pr", "release", "nightly"] }, 200);
  });

  app.get("/api/v1/suites", async (c) => {
    const items = await deps.store.suite_runs.list({ limit: 50 });
    return c.json({ items }, 200);
  });

  app.get("/api/suites/:runId", async (c) => {
    const item = await deps.store.suite_runs.getById(c.req.param("runId"));
    if (item === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Suite run not found");
    }
    const gates = await deps.store.gate_results.listBySuiteRunId(item.suite_run_id);
    const conclusion =
      item.status === "aborted" || item.status === "budget_exceeded" || item.status === "incomplete"
        ? "未完成"
        : item.failed_count === 0 && item.status === "completed"
          ? "通过"
          : "不通过";
    return c.json({ suite_run: item, gates, conclusion, releasable: conclusion === "通过" }, 200);
  });

  app.get("/api/v1/suites/:suiteRunId", async (c) => {
    const item = await deps.store.suite_runs.getById(c.req.param("suiteRunId"));
    if (item === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Suite run not found");
    }
    const gates = await deps.store.gate_results.listBySuiteRunId(item.suite_run_id);
    return c.json({ suite_run: item, gates }, 200);
  });

  app.post("/api/suites/:name/run", (c) => handleSuiteLaunch(c, deps));

  app.post("/api/suites/:runId/cancel", async (c) => {
    const res = await cancelSuiteExecution(c.req.param("runId"), deps.store, deps.nowMs);
    if (res.suiteRun === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Suite run not found");
    }
    return c.json(
      {
        cancelled: res.cancelled,
        suite_run: res.suiteRun,
        conclusion: "未完成",
        releasable: false,
      },
      200,
    );
  });

  app.get("/api/compare", async (c) => {
    const baselineId = c.req.query("a")?.trim() || "baseline";
    const candidateId = c.req.query("b")?.trim();
    if (!candidateId) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Query parameter b is required");
    }
    const format = c.req.query("format")?.trim().toLowerCase() ?? "json";
    const kind =
      candidateId.startsWith("suite_") || baselineId.startsWith("suite_") ? "suite" : "run";
    const result = await computeCompareResult({ deps, kind, baselineId, candidateId });
    if (format === "markdown" || format === "md") {
      return new Response(result.markdown_report, {
        status: 200,
        headers: { "content-type": "text/markdown; charset=utf-8" },
      });
    }
    return c.json(result, 200);
  });

  app.post("/api/v1/compare", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const validated = TestbenchCompareRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid compare request payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
    }
    const req = validated.data;
    const result = await computeCompareResult({
      deps,
      kind: req.kind,
      baselineId: req.baseline_id,
      candidateId: req.candidate_id,
    });
    return c.json(result, 200);
  });

  app.post("/local/prompt-compare", async (c) => {
    try {
      assertStagingPolicyAllows(deps.policy, "/local/prompt-compare");
      const parsedBody = await parseJsonBody(c);
      if ("error" in parsedBody) {
        return parsedBody.error;
      }
      const report = await runPromptCompareMode({
        policy: deps.policy,
        defaultRegionCode: deps.regionCode,
        rawPayload: parsedBody.data,
        port: deps.promptComparePort,
      });
      return c.json(report, 200);
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });
}
