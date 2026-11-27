import crypto from "node:crypto";
import {
  AttestationSubjectKindSchema,
  EvidenceModeSchema,
  GateStatusQuerySchema,
  type RegionCode,
  RegionCodeSchema,
  type SignedGateAttestationV1Record,
  TestbenchSuiteNameSchema,
  WaivableGateIdSchema,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  GateAttestationDeniedError,
  GateAttestationVerificationError,
  buildAttestationV1InputFromReport,
  issueGateAttestationV1,
  verifyGateAttestationV1,
} from "../attestation-signer.ts";
import { evaluateReleaseGates } from "../gates/engine.ts";
import { resolveEnabledRegions } from "../gates/region-state.ts";
import {
  type TestbenchRouteDeps,
  assertNoClientSigningKeys,
  collectGateKnownSecrets,
  mapRunnerError,
  parseJsonBody,
  sendErrorJson,
} from "./shared.ts";

const IssueAttestationBodySchema = z
  .object({
    subject: z
      .object({
        kind: AttestationSubjectKindSchema,
        version: z.string().min(1).max(64),
        commit: z.string().regex(/^[0-9a-f]{7,40}$/i),
        build_number: z.string().min(1).max(64).optional(),
      })
      .strict(),
    region_code: RegionCodeSchema,
    suite_name: TestbenchSuiteNameSchema.default("release"),
    suite_run_id: z.string().min(1).max(128).optional(),
    evidence_mode: EvidenceModeSchema.optional(),
    require_pass: z.boolean().default(true),
    ttl_sec: z
      .number()
      .int()
      .min(60)
      .max(30 * 86_400)
      .optional(),
    pre_launch: z.boolean().optional(),
    server_major_change: z.boolean().optional(),
    extra_waivers: z
      .array(
        z
          .object({
            waiver_id: z.string().min(1).max(128),
            gate_id: WaivableGateIdSchema,
            expires_at_epoch_ms: z.number().int().min(0),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

const VerifyAttestationBodySchema = z
  .object({
    jws_compact: z.string().min(10),
    public_key_pem: z.string().min(20),
    require_pass: z.boolean().default(true),
    expected_subject: z
      .object({
        commit: z.string().optional(),
        version: z.string().optional(),
        build_number: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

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
  nowMs: number,
): { readonly reason: string | null; readonly isFail: boolean } {
  if (att === null) {
    return { reason: `Missing attestation for ${region}`, isFail: false };
  }
  if (att.payload.expires_at_epoch_ms <= nowMs) {
    return { reason: `Expired attestation for ${region}`, isFail: false };
  }
  if (att.payload.must_fail_caught_count !== att.payload.must_fail_total_count) {
    return { reason: `Uncaught must-fail canary in ${region}`, isFail: false };
  }
  if (att.payload.result === "pass") {
    return { reason: null, isFail: false };
  }
  return {
    reason: `Attestation result=${att.payload.result} for ${region}`,
    isFail: att.payload.result === "fail",
  };
}

function pickLatestRegionAttestation(
  attestations: readonly SignedGateAttestationV1Record[],
  regionCode: RegionCode,
): SignedGateAttestationV1Record | null {
  const matching = attestations
    .filter((a) => a.payload.region_code === regionCode)
    .sort((a, b) => b.payload.issued_at_epoch_ms - a.payload.issued_at_epoch_ms);
  return matching[0] ?? null;
}

function summarizeGateStatus(
  enabledRegions: readonly RegionCode[],
  attestations: readonly SignedGateAttestationV1Record[],
  nowMs: number,
) {
  const byRegion: Record<RegionCode, SignedGateAttestationV1Record | null> = {
    "CN-Region": pickLatestRegionAttestation(attestations, "CN-Region"),
    "Global-Region": pickLatestRegionAttestation(attestations, "Global-Region"),
  };
  const evals = enabledRegions.map((region) =>
    evaluateRegionAttestation(region, byRegion[region], nowMs),
  );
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

function resolveRequestedEnabledRegions(
  c: Context,
  explicitRegion?: RegionCode,
): readonly RegionCode[] {
  if (explicitRegion !== undefined) {
    return [explicitRegion];
  }
  const rawList = c.req.query("enabled_regions");
  if (rawList) {
    const parsed: RegionCode[] = [];
    for (const tok of rawList.split(",")) {
      const p = RegionCodeSchema.safeParse(tok.trim());
      if (p.success && !parsed.includes(p.data)) {
        parsed.push(p.data);
      }
    }
    if (parsed.length > 0) {
      return parsed;
    }
  }
  return resolveEnabledRegions();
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
  const enabledRegions = resolveRequestedEnabledRegions(c, q.region_code);
  const attestations = await deps.store.attestations.query({
    ...(q.commit ? { commit: q.commit } : {}),
    ...(q.build ? { build: q.build } : {}),
    ...(q.config ? { config: q.config } : {}),
  });
  return c.json(summarizeGateStatus(enabledRegions, attestations, deps.nowMs()), 200);
}

async function resolveSigningKeyForIssue(deps: TestbenchRouteDeps): Promise<string> {
  const configured = deps.options.gateAttestationSigningKeyPem?.trim();
  if (!configured) {
    throw new GateAttestationDeniedError([
      "Server attestation signing key is not configured (fail-closed)",
    ]);
  }
  return configured;
}

async function handleIssueAttestation(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const knownSecrets = collectGateKnownSecrets(parsedBody.data, deps.options);
  try {
    assertNoClientSigningKeys(parsedBody.data);
    const validated = IssueAttestationBodySchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid attestation issue payload";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue, knownSecrets);
    }

    const req = validated.data;
    const signingKeyPem = await resolveSigningKeyForIssue(deps);
    const report = await evaluateReleaseGates({
      regionCode: req.region_code,
      suiteName: req.suite_name,
      configDir: deps.configDir,
      ...(deps.evalsDir !== undefined ? { evalsDir: deps.evalsDir } : {}),
      gitSha: req.subject.commit,
      configVersion: req.subject.version,
      ...(req.evidence_mode !== undefined ? { evidenceModeOverride: req.evidence_mode } : {}),
      store: deps.store,
      preLaunch: req.pre_launch ?? false,
      serverMajorChange: req.server_major_change ?? false,
      nowMs: deps.nowMs,
    });

    const v1Input = buildAttestationV1InputFromReport(report, {
      kind: req.subject.kind,
      version: req.subject.version,
      commit: req.subject.commit,
      ...(req.subject.build_number !== undefined ? { build_number: req.subject.build_number } : {}),
    });
    const combinedWaivers = [...v1Input.waivers, ...(req.extra_waivers ?? [])];
    const record = issueGateAttestationV1({ ...v1Input, waivers: combinedWaivers }, signingKeyPem, {
      ...(deps.options.gateAttestationKeyId !== undefined
        ? { keyId: deps.options.gateAttestationKeyId }
        : {}),
      ...(req.ttl_sec !== undefined ? { ttlSec: req.ttl_sec } : {}),
      nowMs: deps.nowMs(),
      requirePass: req.require_pass,
    });

    await deps.store.attestations.save(record);
    return c.json({ attestation: record, report_sha256: report.reportSha256 }, 201);
  } catch (err) {
    return mapRunnerError(c, err, knownSecrets);
  }
}

function buildExpectedSubjectFilter(
  raw: z.infer<typeof VerifyAttestationBodySchema>["expected_subject"],
) {
  if (raw === undefined) {
    return undefined;
  }
  return {
    ...(raw.commit !== undefined ? { commit: raw.commit } : {}),
    ...(raw.version !== undefined ? { version: raw.version } : {}),
    ...(raw.build_number !== undefined ? { build_number: raw.build_number } : {}),
  };
}

async function handleVerifyAttestation(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const parsedBody = await parseJsonBody(c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const validated = VerifyAttestationBodySchema.safeParse(parsedBody.data);
  if (!validated.success) {
    const issue = validated.error.issues[0]?.message ?? "Invalid verify payload";
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
  }
  const req = validated.data;
  const expectedSubject = buildExpectedSubjectFilter(req.expected_subject);
  try {
    const verified = verifyGateAttestationV1(req.jws_compact, req.public_key_pem, {
      nowMs: deps.nowMs(),
      requirePass: req.require_pass,
      ...(expectedSubject !== undefined ? { expectedSubject } : {}),
    });
    return c.json(
      {
        valid: true,
        payload: verified.payload,
        token_sha256: verified.tokenSha256,
      },
      200,
    );
  } catch (err) {
    if (err instanceof GateAttestationVerificationError) {
      return c.json(
        {
          valid: false,
          error_code: err.code,
          message: err.message,
          trace_id: `trc_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        },
        403,
      );
    }
    return mapRunnerError(c, err);
  }
}

async function handleListAttestations(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const parsed = parseAttestationListFilter(c);
  if (!parsed.ok) {
    return parsed.error;
  }
  const items = await deps.store.attestations.query(parsed.filter);
  return c.json({ items }, 200);
}

async function handleGetAttestationById(c: Context, deps: TestbenchRouteDeps): Promise<Response> {
  const attestationId = c.req.param("attestationId");
  if (!attestationId) {
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Missing attestationId");
  }
  const item = await deps.store.attestations.getById(attestationId);
  if (item === null) {
    return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Attestation not found");
  }
  return c.json({ attestation: item }, 200);
}

export function registerAttestationsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/attestations", (c) => handleListAttestations(c, deps));
  app.get("/api/attestations", (c) => handleListAttestations(c, deps));

  app.get("/api/v1/attestations/:attestationId", (c) => handleGetAttestationById(c, deps));
  app.get("/api/attestations/:attestationId", (c) => handleGetAttestationById(c, deps));

  app.post("/api/v1/attestations/issue", (c) => handleIssueAttestation(c, deps));
  app.post("/api/attestations/issue", (c) => handleIssueAttestation(c, deps));

  app.post("/api/v1/attestations/verify", (c) => handleVerifyAttestation(c, deps));
  app.post("/api/attestations/verify", (c) => handleVerifyAttestation(c, deps));

  app.get("/api/v1/gate-status", (c) => handleGateStatusRequest(c, deps));
  app.get("/api/gate-status", (c) => handleGateStatusRequest(c, deps));
}
