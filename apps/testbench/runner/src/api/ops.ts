import {
  FailureClaimRequestSchema,
  FailureCloseRequestSchema,
  FailureTriageRequestSchema,
  RegionCodeSchema,
  ReviewScoreSubmitRequestSchema,
  ReviewTaskCreateRequestSchema,
  ReviewTaskKindSchema,
  TestbenchGateIdSchema,
  TestbenchGateResultRecordSchema,
  TestbenchSuiteNameSchema,
  WaiverDecisionRequestSchema,
} from "@pcr/contracts";
import { scrubSecrets } from "@pcr/server/llm-substrate";
import type { Context, Hono, Next } from "hono";
import { z } from "zod";
import { authorizeTestbenchRequest, recordTestbenchAudit } from "../auth/index.ts";
import { RerecordMissingKeysError, runMonthlyRerecordJob } from "../jobs/rerecord.ts";
import { evaluateNightlyRegression, switchActiveBaseline } from "../ops/baselines.ts";
import {
  claimFailureRecord,
  closeFailureRecord,
  FailureWorkflowError,
  ingestSuiteFailures,
  listOverdueTriageReminders,
  triageFailureRecord,
} from "../ops/failures.ts";
import {
  computeReviewReadiness,
  createReviewTask,
  FIXED_FIVE_POINT_RUBRIC,
  ReviewWorkflowError,
  submitBlindReviewScore,
  toBlindReviewTaskView,
} from "../ops/reviews.ts";
import { runThresholdCalibration, ThresholdWorkflowError } from "../ops/thresholds.ts";
import {
  createControlledWaiver,
  decideControlledWaiver,
  evaluateReleaseWaivers,
  recordWaiverRetest,
  resolveWaiverEffectiveView,
  WaiverPolicyError,
} from "../ops/waivers.ts";
import { formatTraceId, parseJsonBody, sendErrorJson, type TestbenchRouteDeps } from "./shared.ts";

const FailureIngestRequestSchema = z
  .object({
    suite_run_id: z.string().min(1).max(128),
    suite_name: TestbenchSuiteNameSchema,
    region_code: RegionCodeSchema,
    subject_version: z.string().min(1).max(64),
    gate_results: z.array(TestbenchGateResultRecordSchema).min(1),
  })
  .strict();

const WaiverRetestRequestSchema = z
  .object({
    retest_run_id: z.string().min(1).max(128),
    retest_passed: z.boolean(),
    actor_id: z.string().min(1).max(128).optional(),
  })
  .strict();

const BaselineSwitchRequestSchema = z
  .object({
    region_code: RegionCodeSchema.optional(),
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    config_version: z.string().min(1).max(64),
    ttfa_p95_ms: z.number().int().min(0),
    cost_per_min_micros: z.number().int().min(0),
  })
  .strict();

const RegressionCheckRequestSchema = z
  .object({
    region_code: RegionCodeSchema.optional(),
    suite_run_id: z.string().min(1).max(128),
    current_ttfa_p95_ms: z.number().int().min(0),
    current_cost_per_min_micros: z.number().int().min(0),
    gate_metrics: z
      .array(
        z
          .object({
            gate_id: TestbenchGateIdSchema,
            metric_name: z.string().min(1).max(128),
            direction: z.enum(["lower_is_better", "higher_is_better"]),
            baseline_value: z.number().finite(),
            current_value: z.number().finite(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

const ThresholdCalibrateRequestSchema = z
  .object({
    threshold_id: z.string().min(1).max(128).optional(),
    gate_id: TestbenchGateIdSchema,
    region_code: RegionCodeSchema.optional(),
    metric_name: z.string().min(1).max(128),
    unit_label: z.string().min(1).max(32),
    samples: z.array(z.number().finite()).min(1).max(10_000),
    calibration_report_ref: z.string().min(1).max(256),
    suggest_percentile: z.enum(["p95", "p99"]).default("p95"),
  })
  .strict();

const TRIAGE_CATEGORY_ALIASES: Readonly<Record<string, string>> = {
  sample_issue: "fixture_issue",
  vendor_fault: "vendor_outage",
  gate_broken: "gate_invalid",
};

function normalizeTriagePayload(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return raw;
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.category === "string" && rec.category in TRIAGE_CATEGORY_ALIASES) {
    return { ...rec, category: TRIAGE_CATEGORY_ALIASES[rec.category] };
  }
  return raw;
}

function mapWorkflowError(c: Context, err: unknown): Response | null {
  if (
    err instanceof FailureWorkflowError ||
    err instanceof WaiverPolicyError ||
    err instanceof ReviewWorkflowError ||
    err instanceof ThresholdWorkflowError
  ) {
    if (err.statusCode === 409) {
      return c.json(
        {
          error_code: err.errorCode,
          message: scrubSecrets(err.message),
          trace_id: formatTraceId(),
        },
        409,
      );
    }
    return sendErrorJson(c, err.statusCode, err.errorCode, err.message);
  }
  return null;
}

function registerFailureRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/failures", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const rawGate = c.req.query("gate_id");
    const gateParsed = rawGate ? TestbenchGateIdSchema.safeParse(rawGate) : null;
    if (gateParsed && !gateParsed.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid gate_id filter");
    }
    const items = await deps.store.failures.list({
      regionCode: deps.regionCode,
      ...(gateParsed?.success ? { gateId: gateParsed.data } : {}),
    });
    return c.json({ items }, 200);
  });

  app.get("/api/v1/failures/overdue", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const reminders = await listOverdueTriageReminders({
      store: deps.store,
      nowMs: deps.nowMs,
      regionCode: deps.regionCode,
    });
    return c.json({ items: reminders }, 200);
  });

  app.post("/api/v1/failures/ingest", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "failure_claim");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = FailureIngestRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid failure ingest payload");
    }
    const req = validated.data;
    const result = await ingestSuiteFailures({
      store: deps.store,
      nowMs: deps.nowMs,
      suiteRunId: req.suite_run_id,
      suiteName: req.suite_name,
      regionCode: req.region_code,
      subjectVersion: req.subject_version,
      gateResults: req.gate_results,
    });
    return c.json(result, 201);
  });

  app.post("/api/v1/failures/:failureId/claim", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "failure_claim");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = FailureClaimRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid failure claim payload");
    }
    try {
      const failure = await claimFailureRecord({
        store: deps.store,
        failureId: c.req.param("failureId"),
        actorId: validated.data.actor_id,
      });
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "failure_claim",
        regionCode: failure.region_code,
        targetId: failure.failure_id,
        reason: "认领失败记录",
        detail: { gate_id: failure.gate_id, assignee_actor_id: validated.data.actor_id },
      });
      return c.json({ failure }, 200);
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });

  app.post("/api/v1/failures/:failureId/triage", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "failure_triage");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = FailureTriageRequestSchema.safeParse(normalizeTriagePayload(parsed.data));
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid failure triage payload");
    }
    try {
      const result = await triageFailureRecord({
        store: deps.store,
        nowMs: deps.nowMs,
        failureId: c.req.param("failureId"),
        actorId: validated.data.actor_id,
        category: validated.data.category,
      });
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "failure_triage",
        regionCode: result.failure.region_code,
        targetId: result.failure.failure_id,
        reason: validated.data.note,
        detail: {
          category: validated.data.category,
          consecutive_vendor_failures: result.failure.consecutive_vendor_failures,
          suggest_runtime_flag_check: result.failure.suggest_runtime_flag_check,
        },
      });
      return c.json(result, 200);
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });

  app.post("/api/v1/failures/:failureId/close", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "failure_close_standard");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = FailureCloseRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid failure close payload");
    }
    try {
      const actorRole = auth.actor.role === "tb-approver" ? "tb-approver" : "tb-dev";
      const failure = await closeFailureRecord({
        store: deps.store,
        nowMs: deps.nowMs,
        failureId: c.req.param("failureId"),
        actorRole,
        fixCommitSha: validated.data.fix_commit_sha,
        retestRunId: validated.data.retest_run_id,
      });
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "failure_close",
        regionCode: failure.region_code,
        targetId: failure.failure_id,
        reason: "关闭失败记录",
        detail: {
          fix_commit_sha: validated.data.fix_commit_sha,
          retest_run_id: validated.data.retest_run_id,
          category: failure.category,
        },
      });
      return c.json({ failure }, 200);
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });
}

function registerWaiverRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/waivers", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const nowEpochMs = deps.nowMs();
    const rawItems = await deps.store.waivers.list({ regionCode: deps.regionCode });
    const items = rawItems.map((item) => resolveWaiverEffectiveView(item, nowEpochMs));
    const subjectVersion = c.req.query("subject_version")?.trim();
    const releaseStatus = await evaluateReleaseWaivers({
      store: deps.store,
      nowMs: deps.nowMs,
      regionCode: deps.regionCode,
      ...(subjectVersion ? { subjectVersion } : {}),
    });
    return c.json({ items, release_status: releaseStatus }, 200);
  });

  app.post("/api/v1/waivers", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "waiver_request");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    try {
      const waiver = await createControlledWaiver({
        store: deps.store,
        nowMs: deps.nowMs,
        rawPayload: parsed.data,
        actorId: auth.actor.actorId,
      });
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "waiver_request",
        regionCode: waiver.region_code,
        targetId: waiver.waiver_id,
        reason: waiver.reason,
        detail: { gate_id: waiver.gate_id, subject_version: waiver.subject_version },
      });
      return c.json({ waiver }, 201);
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });

  app.post("/api/v1/waivers/:waiverId/decision", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "waiver_decision");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = WaiverDecisionRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid waiver decision payload");
    }
    try {
      const waiver = await decideControlledWaiver({
        store: deps.store,
        nowMs: deps.nowMs,
        waiverId: c.req.param("waiverId"),
        decision: validated.data.decision,
        approverId: validated.data.approver_id,
      });
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "waiver_decision",
        regionCode: waiver.region_code,
        targetId: waiver.waiver_id,
        reason: validated.data.comment,
        detail: { decision: validated.data.decision, gate_id: waiver.gate_id },
      });
      return c.json({ waiver }, 200);
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });

  app.post("/api/v1/waivers/:waiverId/retest", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "waiver_request");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = WaiverRetestRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid waiver retest payload");
    }
    try {
      const waiver = await recordWaiverRetest({
        store: deps.store,
        waiverId: c.req.param("waiverId"),
        retestRunId: validated.data.retest_run_id,
        retestPassed: validated.data.retest_passed,
      });
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "waiver_decision",
        regionCode: waiver.region_code,
        targetId: waiver.waiver_id,
        reason: validated.data.retest_passed ? "豁免到期前复测通过" : "豁免复测未通过",
        detail: {
          retest_run_id: validated.data.retest_run_id,
          retest_passed: validated.data.retest_passed,
        },
      });
      return c.json({ waiver }, 200);
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });
}

function registerBaselineAndRecordingRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/baselines", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const items = await deps.store.baselines.list(deps.regionCode);
    const activeBaseline = await deps.store.baselines.getActiveByRegion(deps.regionCode);
    return c.json({ items, active_baseline: activeBaseline }, 200);
  });

  app.post("/api/v1/baselines", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "baseline_write");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = BaselineSwitchRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid baseline payload");
    }
    const req = validated.data;
    const baseline = await switchActiveBaseline({
      store: deps.store,
      nowMs: deps.nowMs,
      regionCode: req.region_code ?? deps.regionCode,
      gitSha: req.git_sha,
      configVersion: req.config_version,
      ttfaP95Ms: req.ttfa_p95_ms,
      costPerMinMicros: req.cost_per_min_micros,
    });
    return c.json({ baseline }, 201);
  });

  app.post("/api/v1/baselines/regression-check", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "baseline_write");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = RegressionCheckRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid regression check payload");
    }
    const req = validated.data;
    const evaluation = await evaluateNightlyRegression({
      store: deps.store,
      nowMs: deps.nowMs,
      input: {
        region_code: req.region_code ?? deps.regionCode,
        suite_run_id: req.suite_run_id,
        current_ttfa_p95_ms: req.current_ttfa_p95_ms,
        current_cost_per_min_micros: req.current_cost_per_min_micros,
        ...(req.gate_metrics ? { gate_metrics: req.gate_metrics } : {}),
      },
    });
    return c.json(evaluation, 200);
  });

  app.get("/api/v1/recordings", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const items = await deps.store.recordings.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.post("/api/v1/recordings/rerecord", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "recording_write");
    if (!auth.ok) {
      return auth.response;
    }
    try {
      const report = await runMonthlyRerecordJob({
        store: deps.store,
        regionCode: deps.regionCode,
        fixtureIds: [],
        vendorId: "manual_trigger",
        nowMs: deps.nowMs,
      });
      return c.json(
        {
          rerecorded_count: report.updatedRecordings.length,
          diff_summary: report.diffs.map((d) => d.summary).join("\n"),
          diff_patch: "",
          diff_sha256: "",
          recorded_at_epoch_ms: report.executedAtEpochMs,
        },
        200,
      );
    } catch (err) {
      if (err instanceof RerecordMissingKeysError) {
        return sendErrorJson(c, err.statusCode, err.errorCode, err.message);
      }
      throw err;
    }
  });
}

function registerReviewAndThresholdRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/reviews", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const rawKind = c.req.query("kind");
    const kindParsed = rawKind ? ReviewTaskKindSchema.safeParse(rawKind) : null;
    if (kindParsed && !kindParsed.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid review kind");
    }
    const targetKind = kindParsed?.success ? kindParsed.data : "naturalness_g6";
    const tasks = await deps.store.review_tasks.list(deps.regionCode);
    const items = tasks.map(toBlindReviewTaskView);
    const readiness = await computeReviewReadiness({
      store: deps.store,
      regionCode: deps.regionCode,
      kind: targetKind,
    });
    return c.json({ items, readiness, rubric: FIXED_FIVE_POINT_RUBRIC }, 200);
  });

  app.get("/api/v1/reviews/:taskId", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const task = await deps.store.review_tasks.getById(c.req.param("taskId"));
    if (task === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Review task not found");
    }
    const scores = await deps.store.review_scores.listByTaskId(task.task_id);
    const readiness = await computeReviewReadiness({
      store: deps.store,
      regionCode: task.region_code,
      kind: task.kind,
    });
    return c.json({ task: toBlindReviewTaskView(task), scores, readiness }, 200);
  });

  app.post("/api/v1/reviews", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "review_task_create");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = ReviewTaskCreateRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid review task payload");
    }
    const req = validated.data;
    try {
      const task = await createReviewTask({
        store: deps.store,
        nowMs: deps.nowMs,
        kind: req.kind,
        regionCode: req.region_code,
        fixtureIds: req.fixture_ids,
        requiredReviewersCount: req.required_reviewers_count,
        deadlineEpochMs: req.deadline_epoch_ms,
        createdBy: req.created_by,
      });
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "review_task_create",
        regionCode: task.region_code,
        targetId: task.task_id,
        reason: "创建盲评任务",
        detail: { kind: task.kind, fixture_count: task.fixture_ids.length },
      });
      return c.json({ task: toBlindReviewTaskView(task) }, 201);
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });

  app.post("/api/v1/reviews/:taskId/scores", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "review_score_submit");
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = ReviewScoreSubmitRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid review score payload");
    }
    const req = validated.data;
    try {
      const result = await submitBlindReviewScore({
        store: deps.store,
        nowMs: deps.nowMs,
        taskId: c.req.param("taskId"),
        fixtureId: req.fixture_id,
        reviewerId: req.reviewer_id,
        blindSlot: req.blind_slot,
        score: req.score,
        rubricVersion: req.rubric_version,
      });
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "review_score_submit",
        regionCode: result.task.region_code,
        targetId: result.task.task_id,
        reason: req.note ?? "提交盲评打分",
        detail: {
          fixture_id: req.fixture_id,
          blind_slot: req.blind_slot,
          score: req.score,
          tiebreaker_dispatched: result.tiebreaker_dispatched,
        },
      });
      return c.json(
        {
          score: result.score,
          task: toBlindReviewTaskView(result.task),
          tiebreaker_dispatched: result.tiebreaker_dispatched,
        },
        201,
      );
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });

  function resolveThresholdOperation(
    method: string,
    reqPath: string,
  ): "threshold_approve" | "threshold_calibrate" | "ops_read" {
    if (method === "POST" && reqPath.endsWith("/approve")) {
      return "threshold_approve";
    }
    if (method === "POST" && reqPath.endsWith("/calibrate")) {
      return "threshold_calibrate";
    }
    return "ops_read";
  }

  async function thresholdGuardMiddleware(c: Context, next: Next): Promise<Response | undefined> {
    const op = resolveThresholdOperation(c.req.method, c.req.path);
    const auth = await authorizeTestbenchRequest(c, deps, op);
    if (!auth.ok) {
      return auth.response;
    }
    await next();
    if (op === "threshold_approve" && c.res.status === 200) {
      const match = /^\/api\/v1\/thresholds\/([^/]+)\/approve$/.exec(c.req.path);
      const thresholdId = match?.[1] ?? "unknown_threshold";
      await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
        actorId: auth.actor.actorId,
        actorRole: auth.actor.role,
        action: "threshold_approve",
        regionCode: deps.regionCode,
        targetId: thresholdId,
        reason: "审批阈值变更",
        detail: { threshold_id: thresholdId },
      });
    }
    return undefined;
  }

  app.use("/api/v1/thresholds", thresholdGuardMiddleware);
  app.use("/api/v1/thresholds/*", thresholdGuardMiddleware);

  app.post("/api/v1/thresholds/calibrate", async (c) => {
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = ThresholdCalibrateRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid threshold calibration payload");
    }
    const req = validated.data;
    try {
      const result = await runThresholdCalibration({
        store: deps.store,
        nowMs: deps.nowMs,
        ...(req.threshold_id !== undefined ? { thresholdId: req.threshold_id } : {}),
        gateId: req.gate_id,
        regionCode: req.region_code ?? deps.regionCode,
        metricName: req.metric_name,
        unitLabel: req.unit_label,
        samples: req.samples,
        calibrationReportRef: req.calibration_report_ref,
        suggestPercentile: req.suggest_percentile,
      });
      return c.json(result, 201);
    } catch (err) {
      return mapWorkflowError(c, err) ?? sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", "Failed");
    }
  });

  app.get("/api/v1/audit", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const rawLimit = c.req.query("limit");
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 200;
    const limit =
      Number.isSafeInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 1000) : 200;
    const actionFilter = c.req.query("action")?.trim() || undefined;
    const actorFilter = c.req.query("actor_id")?.trim() || undefined;
    const allItems = await deps.store.tb_audit.list({ regionCode: deps.regionCode, limit: 1000 });
    const filtered = allItems
      .filter((item) => (actionFilter ? item.action === actionFilter : true))
      .filter((item) => (actorFilter ? item.actor_id === actorFilter : true))
      .slice(0, limit);
    return c.json({ items: filtered }, 200);
  });
}

export function registerOpsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  registerFailureRoutes(app, deps);
  registerWaiverRoutes(app, deps);
  registerBaselineAndRecordingRoutes(app, deps);
  registerReviewAndThresholdRoutes(app, deps);
}
