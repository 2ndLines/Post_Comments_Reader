import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { loadEvalAssets, resolveDefaultEvalsDir } from "../analyzers/promptfoo-bridge.ts";
import { loadAllFixturesForRegion } from "../gates/fixture-loader.ts";
import { type TestbenchRouteDeps, sendErrorJson } from "./shared.ts";

function resolveQueryRegion(c: Context, fallback: RegionCode): RegionCode | null {
  const raw = c.req.query("region_code") ?? c.req.query("region");
  if (raw === undefined) {
    return fallback;
  }
  if (raw === "cn" || raw === "CN-Region") {
    return "CN-Region";
  }
  if (raw === "intl" || raw === "Global-Region") {
    return "Global-Region";
  }
  const parsed = RegionCodeSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function handleListFixtures(c: Context, deps: TestbenchRouteDeps): Response {
  const regionCode = resolveQueryRegion(c, deps.regionCode);
  if (regionCode === null) {
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid region_code");
  }
  const evalsDir = deps.evalsDir ?? resolveDefaultEvalsDir();
  const categoryFilter = c.req.query("category");
  const tagFilter = c.req.query("tag");

  const loaded = loadAllFixturesForRegion({
    evalsDir,
    regionCode,
    nowEpochMs: deps.nowMs(),
  });
  const items = loaded
    .map((item) => item.summary)
    .filter((summary) => {
      if (categoryFilter && summary.category !== categoryFilter) {
        return false;
      }
      if (tagFilter && !summary.tags.includes(tagFilter)) {
        return false;
      }
      return true;
    });

  return c.json({ items, total: items.length, region_code: regionCode, read_only: true }, 200);
}

function handleGetFixtureById(c: Context, deps: TestbenchRouteDeps): Response {
  const regionCode = resolveQueryRegion(c, deps.regionCode);
  if (regionCode === null) {
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid region_code");
  }
  const fixtureId = c.req.param("fixtureId");
  const evalsDir = deps.evalsDir ?? resolveDefaultEvalsDir();
  const loaded = loadAllFixturesForRegion({
    evalsDir,
    regionCode,
    nowEpochMs: deps.nowMs(),
  });
  const matched = loaded.find((item) => item.summary.fixture_id === fixtureId);
  if (matched !== undefined) {
    return c.json({ fixture: matched.raw, summary: matched.summary, read_only: true }, 200);
  }

  const assets = loadEvalAssets(evalsDir);
  const canary = assets.mustFailFixtures.find((f) => f.fixture_id === fixtureId);
  if (canary !== undefined) {
    return c.json({ fixture: canary, read_only: true }, 200);
  }

  return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Fixture not found");
}

export function registerFixturesRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/fixtures", (c) => handleListFixtures(c, deps));
  app.get("/api/fixtures", (c) => handleListFixtures(c, deps));

  app.get("/api/v1/fixtures/:fixtureId", (c) => handleGetFixtureById(c, deps));
  app.get("/api/fixtures/:fixtureId", (c) => handleGetFixtureById(c, deps));
}
