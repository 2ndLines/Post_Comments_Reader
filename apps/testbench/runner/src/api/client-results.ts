import crypto from "node:crypto";
import { ClientResultsImportRequestSchema } from "@pcr/contracts";
import type { Hono } from "hono";
import { type TestbenchRouteDeps, parseJsonBody, sendErrorJson } from "./shared.ts";

const CLIENT_FRESH_TTL_HOURS = 168;
const CLIENT_FRESH_TTL_MS = CLIENT_FRESH_TTL_HOURS * 60 * 60 * 1000;

export function registerClientResultsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/client-results", async (c) => {
    const items = await deps.store.client_results.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.post("/api/v1/client-results", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const validated = ClientResultsImportRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid client-results payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
    }

    const req = validated.data;
    const now = deps.nowMs();
    const record = await deps.store.client_results.append({
      import_id: `cres_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      source: req.source,
      region_code: req.region_code,
      app_build_number: req.app_build_number,
      client_bundle_version: req.client_bundle_version,
      git_sha: req.git_sha,
      executed_at_epoch_ms: req.executed_at_epoch_ms,
      freshness_ttl_hours: CLIENT_FRESH_TTL_HOURS,
      expires_at_epoch_ms: req.executed_at_epoch_ms + CLIENT_FRESH_TTL_MS,
      imported_at_epoch_ms: now,
      gate_results: req.gate_results,
    });
    return c.json({ client_result: record }, 201);
  });
}
