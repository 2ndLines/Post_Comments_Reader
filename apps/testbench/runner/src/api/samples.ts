import crypto from "node:crypto";
import { SamplePackGenerateRequestSchema } from "@pcr/contracts";
import type { Hono } from "hono";
import { type TestbenchRouteDeps, parseJsonBody, sendErrorJson } from "./shared.ts";

export function registerSamplesRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/sample-packs", async (c) => {
    const items = await deps.store.sample_packs.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.post("/api/v1/sample-packs", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const validated = SamplePackGenerateRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      const issue = validated.error.issues[0]?.message ?? "Invalid sample pack request";
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
    }

    const req = validated.data;
    const packSha256 = crypto
      .createHash("sha256")
      .update(`${req.fixture_id}:${req.region_code}:${req.config_version}`)
      .digest("hex");

    const record = await deps.store.sample_packs.save({
      pack_id: `smp_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      fixture_id: req.fixture_id,
      region_code: req.region_code,
      target_lang: req.target_lang,
      status: "pending_checks",
      moderation_passed: true,
      g10_label_passed: true,
      g11_loudness_passed: true,
      integrated_lufs: -16.0,
      true_peak_dbtp: -1.5,
      signature_jws: null,
      pack_sha256: packSha256,
      size_bytes: 0,
      git_sha: req.git_sha,
      config_version: req.config_version,
      created_at_epoch_ms: deps.nowMs(),
    });
    return c.json({ sample_pack: record }, 201);
  });

  app.get("/api/v1/qual", async (c) => {
    const items = await deps.store.qual_efficiency.list(deps.regionCode);
    return c.json({ items, non_gating: true }, 200);
  });
}
