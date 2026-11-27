import { SamplePackGenerateRequestSchema } from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { authorizeTestbenchRequest, recordTestbenchAudit } from "../auth/index.ts";
import { recordQualEfficiencyEvaluation } from "../ops/qual.ts";
import { SamplePackPrecheckError, generateAndSignSamplePack } from "../samples/package.ts";
import { type TestbenchRouteDeps, parseJsonBody, sendErrorJson } from "./shared.ts";

const SamplePackExtendedRequestSchema = SamplePackGenerateRequestSchema.extend({
  source_declaration: z.enum(["owned", "licensed_public", "user_repro", "unlicensed"]).optional(),
  script_text: z.string().min(1).max(20_000).optional(),
  g10_explicit_marked: z.boolean().optional(),
  g10_implicit_marked: z.boolean().optional(),
  integrated_lufs: z.number().finite().optional(),
  true_peak_dbtp: z.number().finite().optional(),
}).strict();

const QualEvaluateRequestSchema = z
  .object({
    fixture_id: z.string().min(1).max(128),
    region_code: z.enum(["CN-Region", "Global-Region"]).optional(),
    key_points_total: z.number().int().min(1),
    key_points_covered: z.number().int().min(0),
    program_duration_sec: z.number().int().min(1),
    baseline_linear_duration_sec: z.number().int().min(1),
  })
  .strict();

function mapSamplePackError(c: Context, err: unknown): Response {
  if (err instanceof SamplePackPrecheckError) {
    return sendErrorJson(c, err.statusCode, err.errorCode, err.message);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", msg);
}

function buildSamplePackInput(req: z.infer<typeof SamplePackExtendedRequestSchema>) {
  return {
    fixture_id: req.fixture_id,
    region_code: req.region_code,
    target_lang: req.target_lang,
    git_sha: req.git_sha,
    config_version: req.config_version,
    actor_id: req.actor_id,
    ...(req.source_declaration !== undefined ? { source_declaration: req.source_declaration } : {}),
    ...(req.script_text !== undefined ? { script_text: req.script_text } : {}),
    ...(req.g10_explicit_marked !== undefined
      ? { g10_explicit_marked: req.g10_explicit_marked }
      : {}),
    ...(req.g10_implicit_marked !== undefined
      ? { g10_implicit_marked: req.g10_implicit_marked }
      : {}),
    ...(req.integrated_lufs !== undefined ? { integrated_lufs: req.integrated_lufs } : {}),
    ...(req.true_peak_dbtp !== undefined ? { true_peak_dbtp: req.true_peak_dbtp } : {}),
  };
}

async function handleSamplePackGeneratePost(
  c: Context,
  deps: TestbenchRouteDeps,
): Promise<Response> {
  const auth = await authorizeTestbenchRequest(c, deps, "sample_pack_generate");
  if (!auth.ok) {
    return auth.response;
  }
  const parsedBody = await parseJsonBody(c);
  if ("error" in parsedBody) {
    return parsedBody.error;
  }
  const validated = SamplePackExtendedRequestSchema.safeParse(parsedBody.data);
  if (!validated.success) {
    const issue = validated.error.issues[0]?.message ?? "Invalid sample pack request";
    return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
  }
  try {
    const record = await generateAndSignSamplePack({
      store: deps.store,
      nowMs: deps.nowMs,
      appEnv: deps.policy.appEnv,
      ...(deps.evalsDir !== undefined ? { evalsDir: deps.evalsDir } : {}),
      ...(deps.options.gateAttestationSigningKeyPem !== undefined
        ? { signingKeyPem: deps.options.gateAttestationSigningKeyPem }
        : {}),
      input: buildSamplePackInput(validated.data),
    });
    await recordTestbenchAudit(deps.store.tb_audit, deps.nowMs, {
      actorId: auth.actor.actorId,
      actorRole: auth.actor.role,
      action: "sample_pack_sign",
      regionCode: record.region_code,
      targetId: record.pack_id,
      reason: "生成并签名样帖包",
      detail: {
        fixture_id: record.fixture_id,
        target_lang: record.target_lang,
        pack_sha256: record.pack_sha256,
      },
    });
    return c.json({ sample_pack: record }, 201);
  } catch (err) {
    return mapSamplePackError(c, err);
  }
}

export function registerSamplesRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/sample-packs", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const items = await deps.store.sample_packs.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.get("/api/v1/sample-packs/:packId", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const pack = await deps.store.sample_packs.getById(c.req.param("packId"));
    if (pack === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Sample pack not found");
    }
    return c.json({ sample_pack: pack }, 200);
  });

  app.get("/api/v1/sample-packs/:packId/download", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const pack = await deps.store.sample_packs.getById(c.req.param("packId"));
    if (pack === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Sample pack not found");
    }
    if (pack.status !== "ready" || pack.signature_jws === null) {
      return sendErrorJson(
        c,
        400,
        "SAMPLE_PACK_PRECHECK_FAILED",
        "Sample pack is not signed and ready for export",
      );
    }
    return c.json(
      {
        pack_id: pack.pack_id,
        fixture_id: pack.fixture_id,
        region_code: pack.region_code,
        target_lang: pack.target_lang,
        git_sha: pack.git_sha,
        config_version: pack.config_version,
        pack_sha256: pack.pack_sha256,
        signature_jws: pack.signature_jws,
        created_at_epoch_ms: pack.created_at_epoch_ms,
      },
      200,
    );
  });

  app.post("/api/v1/sample-packs", (c) => handleSamplePackGeneratePost(c, deps));

  app.get("/api/v1/qual", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "ops_read");
    if (!auth.ok) {
      return auth.response;
    }
    const items = await deps.store.qual_efficiency.list(deps.regionCode);
    return c.json({ items, non_gating: true, reference_target_ratio: 2.5 }, 200);
  });

  app.post("/api/v1/qual", async (c) => {
    const auth = await authorizeTestbenchRequest(c, deps, "qual_write");
    if (!auth.ok) {
      return auth.response;
    }
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const validated = QualEvaluateRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid qual efficiency payload");
    }
    const req = validated.data;
    try {
      const result = await recordQualEfficiencyEvaluation({
        store: deps.store,
        nowMs: deps.nowMs,
        input: {
          fixture_id: req.fixture_id,
          region_code: req.region_code ?? deps.regionCode,
          key_points_total: req.key_points_total,
          key_points_covered: req.key_points_covered,
          program_duration_sec: req.program_duration_sec,
          baseline_linear_duration_sec: req.baseline_linear_duration_sec,
        },
      });
      return c.json(result, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", msg);
    }
  });
}
