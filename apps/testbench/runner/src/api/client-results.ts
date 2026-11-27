import crypto from "node:crypto";
import {
  ClientGateTagResultSchema,
  ClientResultSourceSchema,
  ClientResultsImportRequestSchema,
  RegionCodeSchema,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { parseJunitClientResultsXml } from "../gates/freshness.ts";
import { type TestbenchRouteDeps, parseJsonBody, sendErrorJson } from "./shared.ts";

const CLIENT_FRESH_TTL_HOURS = 168;
const CLIENT_FRESH_TTL_MS = CLIENT_FRESH_TTL_HOURS * 60 * 60 * 1000;

const FlexibleClientResultsJsonSchema = z
  .object({
    source: ClientResultSourceSchema.default("xcode_cloud"),
    region_code: RegionCodeSchema,
    app_build_number: z.string().min(1).max(64),
    client_bundle_version: z.string().min(1).max(64),
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    executed_at_epoch_ms: z.number().int().min(0),
    junit_xml: z.string().max(1_000_000).optional(),
    gate_results: z.array(ClientGateTagResultSchema).min(1).optional(),
  })
  .strict();

function resolveXmlHeaderOrQuery(c: Context, key: string, headerName: string): string | undefined {
  return c.req.query(key) ?? c.req.header(headerName);
}

async function parseRawXmlImportRequest(c: Context, deps: TestbenchRouteDeps) {
  const xml = await c.req.text();
  const regionRaw = resolveXmlHeaderOrQuery(c, "region_code", "x-pcr-region") ?? deps.regionCode;
  const sourceRaw = resolveXmlHeaderOrQuery(c, "source", "x-pcr-source") ?? "xcode_cloud";
  const build = resolveXmlHeaderOrQuery(c, "app_build_number", "x-pcr-build") ?? "";
  const version = resolveXmlHeaderOrQuery(c, "client_bundle_version", "x-pcr-version") ?? "";
  const gitSha = resolveXmlHeaderOrQuery(c, "git_sha", "x-pcr-commit") ?? "";
  const execRaw = resolveXmlHeaderOrQuery(c, "executed_at_epoch_ms", "x-pcr-executed-at-ms");
  const executedAt = execRaw !== undefined ? Number(execRaw) : deps.nowMs();

  const gateResults = parseJunitClientResultsXml(xml);
  return ClientResultsImportRequestSchema.safeParse({
    source: sourceRaw,
    region_code: regionRaw,
    app_build_number: build,
    client_bundle_version: version,
    git_sha: gitSha,
    executed_at_epoch_ms: executedAt,
    junit_xml: xml,
    gate_results: gateResults,
  });
}

async function handleXmlClientResults(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  try {
    const parsed = await parseRawXmlImportRequest(c, deps);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]?.message ?? "Invalid XML client-results metadata";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
    }
    return await storeImportedResult(c, deps, parsed.data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", msg);
  }
}

function resolveGateResultsFromJsonReq(
  req: z.infer<typeof FlexibleClientResultsJsonSchema>,
): z.infer<typeof ClientResultsImportRequestSchema>["gate_results"] | string {
  if (req.gate_results !== undefined && req.gate_results.length > 0) {
    return req.gate_results;
  }
  if (req.junit_xml !== undefined) {
    try {
      return parseJunitClientResultsXml(req.junit_xml);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }
  return "Either gate_results or junit_xml with [G1]-[G16] tags is required";
}

async function handleJsonClientResults(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const flex = FlexibleClientResultsJsonSchema.safeParse(parsedBody.data);
  if (!flex.success) {
    const issue = flex.error.issues[0]?.message ?? "Invalid client-results payload";
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
  }
  const resolved = resolveGateResultsFromJsonReq(flex.data);
  if (typeof resolved === "string") {
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", resolved);
  }
  return await storeImportedResult(c, deps, {
    ...flex.data,
    gate_results: resolved,
  });
}

async function handleImportClientResults(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const contentType = (c.req.header("content-type") ?? "").toLowerCase();
  if (contentType.includes("xml")) {
    return handleXmlClientResults(c, deps);
  }
  return handleJsonClientResults(c, deps);
}

async function storeImportedResult(
  c: Context,
  deps: TestbenchRouteDeps,
  req: z.infer<typeof ClientResultsImportRequestSchema>,
): Promise<Response> {
  if (!Number.isSafeInteger(req.executed_at_epoch_ms) || req.executed_at_epoch_ms < 0) {
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid executed_at_epoch_ms");
  }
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
}

async function handleListClientResults(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const rawRegion = c.req.query("region_code");
  let regionCode = deps.regionCode;
  if (rawRegion !== undefined) {
    const parsed = RegionCodeSchema.safeParse(rawRegion);
    if (!parsed.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid region_code");
    }
    regionCode = parsed.data;
  }
  const items = await deps.store.client_results.list(regionCode);
  return c.json({ items }, 200);
}

export function registerClientResultsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/client-results", (c) => handleListClientResults(c, deps));
  app.get("/api/client-results", (c) => handleListClientResults(c, deps));

  app.post("/api/v1/client-results", (c) => handleImportClientResults(c, deps));
  app.post("/api/client-results", (c) => handleImportClientResults(c, deps));
}
