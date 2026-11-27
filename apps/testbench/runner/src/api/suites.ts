import { TestbenchCompareRequestSchema } from "@pcr/contracts";
import type { Hono } from "hono";
import { assertStagingPolicyAllows } from "../env-policy.ts";
import { runPromptCompareMode } from "../modes/inspect.ts";
import { type TestbenchRouteDeps, mapRunnerError, parseJsonBody, sendErrorJson } from "./shared.ts";

export function registerSuitesRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/suites", async (c) => {
    const items = await deps.store.suite_runs.list({ limit: 50 });
    return c.json({ items }, 200);
  });

  app.get("/api/v1/suites/:suiteRunId", async (c) => {
    const item = await deps.store.suite_runs.getById(c.req.param("suiteRunId"));
    if (item === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Suite run not found");
    }
    const gates = await deps.store.gate_results.listBySuiteRunId(item.suite_run_id);
    return c.json({ suite_run: item, gates }, 200);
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
    return c.json(
      {
        compare_id: `cmp_${req.baseline_id}_${req.candidate_id}`,
        kind: req.kind,
        baseline_id: req.baseline_id,
        candidate_id: req.candidate_id,
        latency_p50_delta_ms: 0,
        latency_p95_delta_ms: 0,
        cost_delta_micros: 0,
        gate_diffs: [],
        utterance_diff_count: 0,
        markdown_report: `# 对比报告\n\n- 基线: ${req.baseline_id}\n- 候选: ${req.candidate_id}\n`,
      },
      200,
    );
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
