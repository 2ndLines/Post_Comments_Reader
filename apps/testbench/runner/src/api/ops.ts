import crypto from "node:crypto";
import {
  FailureClaimRequestSchema,
  FailureCloseRequestSchema,
  FailureTriageRequestSchema,
  ReviewScoreSubmitRequestSchema,
  ReviewTaskCreateRequestSchema,
  WaiverCreateRequestSchema,
  WaiverDecisionRequestSchema,
} from "@pcr/contracts";
import type { Hono } from "hono";
import { type TestbenchRouteDeps, parseJsonBody, sendErrorJson } from "./shared.ts";

const AUDIT_RETENTION_HOURS = 8760;

async function recordAudit(
  deps: TestbenchRouteDeps,
  action:
    | "failure_claim"
    | "failure_triage"
    | "failure_close"
    | "waiver_request"
    | "waiver_decision"
    | "review_task_create"
    | "review_score_submit",
  actorId: string,
  targetId: string,
  reason: string,
): Promise<void> {
  const now = deps.nowMs();
  await deps.store.tb_audit.append({
    audit_id: `tba_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
    actor_id: actorId,
    actor_role: action === "waiver_decision" ? "tb-approver" : "tb-dev",
    action,
    region_code: deps.regionCode,
    target_id: targetId,
    reason,
    detail_redacted: {},
    retention_hours: AUDIT_RETENTION_HOURS,
    created_at_epoch_ms: now,
    retention_expires_at_epoch_ms: now + AUDIT_RETENTION_HOURS * 3600 * 1000,
  });
}

function registerFailureRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/failures", async (c) => {
    const items = await deps.store.failures.list({ regionCode: deps.regionCode });
    return c.json({ items }, 200);
  });

  app.post("/api/v1/failures/:failureId/claim", async (c) => {
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = FailureClaimRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid failure claim payload");
    }
    const updated = await deps.store.failures.update(c.req.param("failureId"), {
      status: "claimed",
      assignee_actor_id: validated.data.actor_id,
    });
    if (updated === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Failure record not found");
    }
    await recordAudit(
      deps,
      "failure_claim",
      validated.data.actor_id,
      updated.failure_id,
      "认领失败记录",
    );
    return c.json({ failure: updated }, 200);
  });

  app.post("/api/v1/failures/:failureId/triage", async (c) => {
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = FailureTriageRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid failure triage payload");
    }
    const updated = await deps.store.failures.update(c.req.param("failureId"), {
      status: "triaged",
      category: validated.data.category,
      triaged_at_epoch_ms: deps.nowMs(),
    });
    if (updated === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Failure record not found");
    }
    await recordAudit(
      deps,
      "failure_triage",
      validated.data.actor_id,
      updated.failure_id,
      validated.data.note,
    );
    return c.json({ failure: updated }, 200);
  });

  app.post("/api/v1/failures/:failureId/close", async (c) => {
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = FailureCloseRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid failure close payload");
    }
    const updated = await deps.store.failures.update(c.req.param("failureId"), {
      status: "closed",
      fix_commit_sha: validated.data.fix_commit_sha,
      retest_run_id: validated.data.retest_run_id,
      closed_at_epoch_ms: deps.nowMs(),
    });
    if (updated === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Failure record not found");
    }
    await recordAudit(
      deps,
      "failure_close",
      validated.data.actor_id,
      updated.failure_id,
      "关闭失败记录",
    );
    return c.json({ failure: updated }, 200);
  });
}

function registerWaiverRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/waivers", async (c) => {
    const items = await deps.store.waivers.list({ regionCode: deps.regionCode });
    return c.json({ items }, 200);
  });

  app.post("/api/v1/waivers", async (c) => {
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = WaiverCreateRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid waiver request payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
    }
    const req = validated.data;
    const now = deps.nowMs();
    const waiver = await deps.store.waivers.create({
      waiver_id: `wv_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      gate_id: req.gate_id,
      subject_version: req.subject_version,
      region_code: req.region_code,
      status: "pending",
      reason: req.reason,
      impact_assessment: req.impact_assessment,
      remediation_plan: req.remediation_plan,
      requested_by: req.requested_by,
      approved_by: null,
      retest_run_id: null,
      retest_passed: null,
      created_at_epoch_ms: now,
      expires_at_epoch_ms: now + req.ttl_hours * 3600 * 1000,
    });
    await recordAudit(deps, "waiver_request", req.requested_by, waiver.waiver_id, req.reason);
    return c.json({ waiver }, 201);
  });

  app.post("/api/v1/waivers/:waiverId/decision", async (c) => {
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = WaiverDecisionRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid waiver decision payload");
    }
    const status = validated.data.decision === "approve" ? "approved" : "rejected";
    const updated = await deps.store.waivers.update(c.req.param("waiverId"), {
      status,
      approved_by: validated.data.approver_id,
    });
    if (updated === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Waiver not found");
    }
    await recordAudit(
      deps,
      "waiver_decision",
      validated.data.approver_id,
      updated.waiver_id,
      validated.data.comment,
    );
    return c.json({ waiver: updated }, 200);
  });
}

function registerReviewAndOpsReadRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/baselines", async (c) => {
    const items = await deps.store.baselines.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.get("/api/v1/recordings", async (c) => {
    const items = await deps.store.recordings.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.get("/api/v1/reviews", async (c) => {
    const items = await deps.store.review_tasks.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.post("/api/v1/reviews", async (c) => {
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = ReviewTaskCreateRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid review task payload");
    }
    const req = validated.data;
    const task = await deps.store.review_tasks.create({
      task_id: `rev_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      kind: req.kind,
      region_code: req.region_code,
      fixture_ids: req.fixture_ids,
      required_reviewers_count: req.required_reviewers_count,
      assigned_reviewers: [],
      blind_pair_seed: crypto.randomBytes(6).toString("hex"),
      status: "open",
      created_by: req.created_by,
      created_at_epoch_ms: deps.nowMs(),
      deadline_epoch_ms: req.deadline_epoch_ms,
    });
    await recordAudit(deps, "review_task_create", req.created_by, task.task_id, "创建盲评任务");
    return c.json({ task }, 201);
  });

  app.post("/api/v1/reviews/:taskId/scores", async (c) => {
    const parsed = await parseJsonBody(c);
    if ("error" in parsed) {
      return parsed.error;
    }
    const validated = ReviewScoreSubmitRequestSchema.safeParse(parsed.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid review score payload");
    }
    const taskId = c.req.param("taskId");
    const task = await deps.store.review_tasks.getById(taskId);
    if (task === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Review task not found");
    }
    const req = validated.data;
    const score = await deps.store.review_scores.append({
      score_id: `rsc_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      task_id: taskId,
      fixture_id: req.fixture_id,
      reviewer_id: req.reviewer_id,
      blind_slot: req.blind_slot,
      score: req.score,
      rubric_version: req.rubric_version,
      submitted_at_epoch_ms: deps.nowMs(),
    });
    return c.json({ score }, 201);
  });

  app.get("/api/v1/audit", async (c) => {
    const items = await deps.store.tb_audit.list({ regionCode: deps.regionCode, limit: 200 });
    return c.json({ items }, 200);
  });
}

export function registerOpsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  registerFailureRoutes(app, deps);
  registerWaiverRoutes(app, deps);
  registerReviewAndOpsReadRoutes(app, deps);
}
