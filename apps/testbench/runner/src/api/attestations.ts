import {
  GateStatusQuerySchema,
  type RegionCode,
  RegionCodeSchema,
  type SignedGateAttestationV1Record,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { type TestbenchRouteDeps, sendErrorJson } from "./shared.ts";

function extractOptionalStringQueries(c: Context): {
  readonly commit?: string;
  readonly build?: string;
  readonly config?: string;
} {
  const commit = c.req.query("commit");
  const build = c.req.query("build");
  const config = c.req.query("config");
  return {
    ...(commit ? { commit } : {}),
    ...(build ? { build } : {}),
    ...(config ? { config } : {}),
  };
}

function parseAttestationListFilter(c: Context) {
  const rawRegion = c.req.query("region_code");
  if (rawRegion === undefined) {
    return { ok: true as const, filter: extractOptionalStringQueries(c) };
  }
  const parsed = RegionCodeSchema.safeParse(rawRegion);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid region_code"),
    };
  }
  return {
    ok: true as const,
    filter: { ...extractOptionalStringQueries(c), regionCode: parsed.data },
  };
}

function evaluateRegionAttestation(
  region: RegionCode,
  att: SignedGateAttestationV1Record | null,
): { readonly reason: string | null; readonly isFail: boolean } {
  if (att === null) {
    return { reason: `Missing attestation for ${region}`, isFail: false };
  }
  if (att.payload.result === "pass") {
    return { reason: null, isFail: false };
  }
  return {
    reason: `Attestation result=${att.payload.result} for ${region}`,
    isFail: att.payload.result === "fail",
  };
}

function summarizeGateStatus(
  enabledRegions: readonly RegionCode[],
  attestations: readonly SignedGateAttestationV1Record[],
  nowMs: number,
) {
  const byRegion: Record<RegionCode, SignedGateAttestationV1Record | null> = {
    "CN-Region": attestations.find((a) => a.payload.region_code === "CN-Region") ?? null,
    "Global-Region": attestations.find((a) => a.payload.region_code === "Global-Region") ?? null,
  };
  const evals = enabledRegions.map((region) => evaluateRegionAttestation(region, byRegion[region]));
  const blockedReasons = evals.flatMap((e) => (e.reason !== null ? [e.reason] : []));
  const hasFail = evals.some((e) => e.isFail);
  const overallConclusion = blockedReasons.length === 0 ? "pass" : hasFail ? "fail" : "incomplete";
  return {
    overall_conclusion: overallConclusion,
    release_allowed: overallConclusion === "pass",
    enabled_regions: enabledRegions,
    attestations_by_region: byRegion,
    blocked_reasons: blockedReasons,
    checked_at_epoch_ms: nowMs,
  };
}

async function handleGateStatusRequest(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const rawRegion = c.req.query("region_code");
  const queryParsed = GateStatusQuerySchema.safeParse({
    ...extractOptionalStringQueries(c),
    ...(rawRegion ? { region_code: rawRegion } : {}),
  });
  if (!queryParsed.success) {
    const issue = queryParsed.error.issues[0]?.message ?? "Invalid gate-status query";
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
  }
  const q = queryParsed.data;
  const enabledRegions: readonly RegionCode[] = q.region_code
    ? [q.region_code]
    : ["CN-Region", "Global-Region"];
  const attestations = await deps.store.attestations.query({
    ...(q.commit ? { commit: q.commit } : {}),
    ...(q.build ? { build: q.build } : {}),
    ...(q.config ? { config: q.config } : {}),
  });
  return c.json(summarizeGateStatus(enabledRegions, attestations, deps.nowMs()), 200);
}

export function registerAttestationsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/attestations", async (c) => {
    const parsed = parseAttestationListFilter(c);
    if (!parsed.ok) {
      return parsed.error;
    }
    const items = await deps.store.attestations.query(parsed.filter);
    return c.json({ items }, 200);
  });

  app.get("/api/v1/attestations/:attestationId", async (c) => {
    const item = await deps.store.attestations.getById(c.req.param("attestationId"));
    if (item === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Attestation not found");
    }
    return c.json({ attestation: item }, 200);
  });

  app.get("/api/v1/gate-status", (c) => handleGateStatusRequest(c, deps));
}
