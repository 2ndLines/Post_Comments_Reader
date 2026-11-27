import crypto from "node:crypto";
import { BudgetOverrideRequestSchema, ReconciliationSubmitRequestSchema } from "@pcr/contracts";
import type { Hono } from "hono";
import { type TestbenchRouteDeps, parseJsonBody, sendErrorJson } from "./shared.ts";

export function registerCostRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/budget/ledger", async (c) => {
    const items = await deps.store.budget_ledger.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.get("/api/v1/budget/overrides", async (c) => {
    const items = await deps.store.budget_overrides.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.post("/api/v1/budget/overrides", async (c) => {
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
    const now = deps.nowMs();
    const override = await deps.store.budget_overrides.create({
      override_id: `bov_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      region_code: req.region_code,
      run_max_micros: req.run_max_micros,
      suite_max_micros: req.suite_max_micros,
      day_max_micros: req.day_max_micros,
      currency: req.currency,
      status: "active",
      reason: req.reason,
      requested_by: req.requested_by,
      approved_by: req.approved_by,
      created_at_epoch_ms: now,
      expires_at_epoch_ms: now + req.ttl_hours * 3600 * 1000,
    });
    return c.json({ override }, 201);
  });

  app.get("/api/v1/cost/breakdown", async (c) => {
    const entries = await deps.store.budget_ledger.list(deps.regionCode);
    let totalCostMicros = 0;
    let totalDebitMc = 0;
    for (const entry of entries) {
      totalCostMicros += entry.cost_micros;
      totalDebitMc += entry.debit_mc;
    }
    return c.json(
      {
        region_code: deps.regionCode,
        pricing_config_version: "price-2026-11",
        currency: deps.regionCode === "CN-Region" ? "CNY" : "USD",
        total_cost_micros: totalCostMicros,
        cost_per_audio_min_micros: 0,
        cost_per_post_micros: 0,
        avg_debit_mc_per_post: 0,
        cost_to_debit_ratio: totalDebitMc > 0 ? totalCostMicros / totalDebitMc : 0,
        buckets: [],
      },
      200,
    );
  });

  app.get("/api/v1/reconciliation", async (c) => {
    const items = await deps.store.reconciliations.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.post("/api/v1/reconciliation", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const validated = ReconciliationSubmitRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid reconciliation payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
    }
    const req = validated.data;
    const report = await deps.store.reconciliations.append({
      recon_id: `rec_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      region_code: req.region_code,
      period_month: req.period_month,
      modeled_cost_micros: req.actual_vendor_bill_micros,
      actual_vendor_bill_micros: req.actual_vendor_bill_micros,
      cost_delta_ratio: 0,
      testbench_ttfa_p95_ms: req.prod_ttfa_p95_ms,
      prod_ttfa_p95_ms: req.prod_ttfa_p95_ms,
      latency_delta_ratio: 0,
      drift_alert_triggered: false,
      recompute_suggested: false,
      created_at_epoch_ms: deps.nowMs(),
    });
    return c.json({ reconciliation: report }, 201);
  });
}
