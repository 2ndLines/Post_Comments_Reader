import crypto from "node:crypto";
import {
  type BudgetOverrideRecord,
  BudgetOverrideRequestSchema,
  ReconciliationSubmitRequestSchema,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { authorizeTestbenchRequest, recordTestbenchAudit } from "../auth/index.ts";
import { MAX_BUDGET_OVERRIDE_TTL_HOURS } from "../budget-guard.ts";
import { buildCostBreakdownReport } from "../ops/cost-report.ts";
import { runMonthlyReconciliation } from "../ops/reconciliation.ts";
import { parseJsonBody, sendErrorJson, type TestbenchRouteDeps } from "./shared.ts";

const ReconciliationExtendedRequestSchema = ReconciliationSubmitRequestSchema.extend({
  modeled_cost_micros: z.number().int().min(0).optional(),
  testbench_ttfa_p95_ms: z.number().int().min(0).optional(),
}).strict();

function projectOverrideStatus(
  record: BudgetOverrideRecord,
  nowEpochMs: number,
): BudgetOverrideRecord {
  if (record.status === "active" && nowEpochMs >= record.expires_at_epoch_ms) {
    return { ...record, status: "expired" };
  }
  return record;
}

function validateBudgetOverrideCaps(
  c: Context,
  req: {
    readonly run_max_micros: number;
    readonly suite_max_micros: number;
    readonly day_max_micros: number;
    readonly ttl_hours: number;
  },
): Response | null {
  if (req.run_max_micros > req.suite_max_micros || req.suite_max_micros > req.day_max_micros) {
    return sendErrorJson(
      c,
      400,
      "INVALID_PAYLOAD",
      "Budget caps must satisfy run_max_micros <= suite_max_micros <= day_max_micros",
    );
  }
  if (req.ttl_hours < 1 || req.ttl_hours > MAX_BUDGET_OVERRIDE_TTL_HOURS) {
    return sendErrorJson(
      c,
      400,
      "INVALID_PAYLOAD",
      `Budget override ttl_hours must be <= ${MAX_BUDGET_OVERRIDE_TTL_HOURS}`,
    );
  }
  return null;
}

async function handleBudgetOverridePost(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const auth = await authorizeTestbenchRequest(c, deps, "budget_override");
  if (!auth.ok) {
    return auth.response;
  }
  const parsedBody = await parseJsonBody(c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const validated = BudgetOverrideRequestSchema.safeParse(parsedBody.data);
  if (!validated.success) {
    const issue = validated.error.issues[0]?.message ?? "Invalid budget override payload";
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
  }
  const req = validated.data;
  const capError = validateBudgetOverrideCaps(c, req);
  if (capError !== null) {
    return capError;
  }

  const nowEpochMs = deps.nowMs();
  const overrideId = `bov_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  deps.options.budgetGuard?.applyTemporaryOverride({
    overrideId,
    runCapMicros: req.run_max_micros,
    suiteCapMicros: req.suite_max_micros,
    dayCapMicros: req.day_max_micros,
    ttlHours: req.ttl_hours,
    reason: req.reason,
    approvedBy: req.approved_by,
    requestedBy: req.requested_by,
    nowEpochMs,
  });

  const override = await deps.store.budget_overrides.create({
    override_id: overrideId,
    region_code: req.region_code,
    run_max_micros: req.run_max_micros,
    suite_max_micros: req.suite_max_micros,
    day_max_micros: req.day_max_micros,
    currency: req.currency,
    status: "active",
    reason: req.reason,
    requested_by: req.requested_by,
    approved_by: req.approved_by,
    created_at_epoch_ms: nowEpochMs,
    expires_at_epoch_ms: nowEpochMs + req.ttl_hours * 3600 * 1000,
  });

  await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
    actorId: auth.actor.actorId,
    actorRole: auth.actor.role,
    action: "budget_override",
    regionCode: override.region_code,
    targetId: override.override_id,
    reason: req.reason,
    detail: {
      run_max_micros: override.run_max_micros,
      suite_max_micros: override.suite_max_micros,
      day_max_micros: override.day_max_micros,
      ttl_hours: req.ttl_hours,
    },
  });
  return c.json({ override }, 201);
}

export function registerCostRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/budget/ledger", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const items = await deps.store.budget_ledger.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.get("/api/v1/budget/overrides", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const nowEpochMs = deps.nowMs();
    const rawItems = await deps.store.budget_overrides.list(deps.regionCode);
    const items = rawItems.map((item) => projectOverrideStatus(item, nowEpochMs));
    const effectiveCaps = deps.options.budgetGuard?.caps ?? null;
    return c.json({ items, effective_caps: effectiveCaps }, 200);
  });

  app.post("/api/v1/budget/overrides", (c) => handleBudgetOverridePost(c, deps));

  app.get("/api/v1/cost/breakdown", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const report = await buildCostBreakdownReport({
      store: deps.store,
      regionCode: deps.regionCode,
      configDir: deps.configDir,
    });
    return c.json(report, 200);
  });

  app.get("/api/v1/reconciliation", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const items = await deps.store.reconciliations.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.post("/api/v1/reconciliation", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "reconciliation_import");
    if (!auth.ok) {
      return auth.response;
    }
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const validated = ReconciliationExtendedRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid reconciliation payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
    }
    const req = validated.data;
    const report = await runMonthlyReconciliation({
      store: deps.store,
      nowMs: deps.nowMs,
      regionCode: req.region_code,
      periodMonth: req.period_month,
      actualVendorBillMicros: req.actual_vendor_bill_micros,
      prodTtfaP95Ms: req.prod_ttfa_p95_ms,
      ...(req.modeled_cost_micros !== undefined
        ? { modeledCostMicros: req.modeled_cost_micros }
        : {}),
      ...(req.testbench_ttfa_p95_ms !== undefined
        ? { testbenchTtfaP95Ms: req.testbench_ttfa_p95_ms }
        : {}),
    });

    await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
      actorId: auth.actor.actorId,
      actorRole: auth.actor.role,
      action: "reconciliation_import",
      regionCode: report.region_code,
      targetId: report.recon_id,
      reason: `月度线上对账 ${report.period_month}`,
      detail: {
        cost_delta_ratio: report.cost_delta_ratio,
        latency_delta_ratio: report.latency_delta_ratio,
        drift_alert_triggered: report.drift_alert_triggered,
      },
    });
    return c.json({ reconciliation: report }, 201);
  });
}
