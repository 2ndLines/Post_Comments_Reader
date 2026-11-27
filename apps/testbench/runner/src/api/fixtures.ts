import type { Hono } from "hono";
import { loadEvalAssets, resolveDefaultEvalsDir } from "../analyzers/promptfoo-bridge.ts";
import { type TestbenchRouteDeps, sendErrorJson } from "./shared.ts";

export function registerFixturesRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/fixtures", (c) => {
    const evalsDir = deps.evalsDir ?? resolveDefaultEvalsDir();
    const assets = loadEvalAssets(evalsDir);
    const items = assets.mustFailFixtures.map((fix) => ({
      fixture_id: fix.fixture_id,
      category: "adversarial" as const,
      source_kind: "synthetic" as const,
      region_codes: [deps.regionCode],
      tags: [fix.expected_gate],
      git_ref_sha: "0000000",
      has_expected_result: true,
      expires_at_epoch_ms: null,
      origin_ticket_id: null,
      prod_repro_verified: true,
      read_only: true as const,
    }));
    return c.json({ items, read_only: true }, 200);
  });

  app.get("/api/v1/fixtures/:fixtureId", (c) => {
    const evalsDir = deps.evalsDir ?? resolveDefaultEvalsDir();
    const assets = loadEvalAssets(evalsDir);
    const found = assets.mustFailFixtures.find((f) => f.fixture_id === c.req.param("fixtureId"));
    if (!found) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Fixture not found");
    }
    return c.json({ fixture: found, read_only: true }, 200);
  });
}
