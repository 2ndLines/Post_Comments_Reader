import { Hono } from "hono";
import { OrchestrateRequestSchema, checkDensityTierEntitlement } from "./domain/contracts";

export function createBffApp(deployRegion: "CN-Region" | "Global-Region" = "Global-Region") {
  const app = new Hono();

  app.get("/healthz", (c) => c.json({ status: "ok", region: deployRegion }));

  app.get("/v2/onboarding/samples", (c) =>
    c.json({
      samples: [
        {
          post_id: "sample_bifl_espresso_01",
          title: "商用半自动咖啡机七年维护实测复盘",
          manifest_url: "https://global-edge.reader.internal/pub-samples/espresso_v26.json",
        },
      ],
    }),
  );

  app.post("/v2/streams/orchestrate", async (c) => {
    const traceId = c.req.header("X-Trace-ID") ?? "missing_trace";
    const reqRegion = c.req.header("X-Region-Code");
    if (reqRegion !== deployRegion) {
      return c.json(
        {
          error_code: "HOME_REGION_MISMATCH",
          message: "Account home_region must route to its bound regional gateway.",
          trace_id: traceId,
        },
        403,
      );
    }

    const rawBody: unknown = await c.req.json().catch(() => null);
    const parsed = OrchestrateRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error_code: "INVALID_CONTRACT_PAYLOAD",
          message: "Request payload failed strict contract validation.",
          trace_id: traceId,
        },
        400,
      );
    }

    const mockTier = (c.req.header("X-Mock-Tier") ?? "FREE") as "FREE" | "PLUS" | "PRO";
    const tierCheck = checkDensityTierEntitlement(
      mockTier,
      parsed.data.director_prefs.density_tier,
    );
    if (!tierCheck.ok) {
      return c.json(
        {
          error_code: tierCheck.error,
          message: "DEEP density requires PRO subscription.",
          trace_id: traceId,
        },
        403,
      );
    }

    return c.text(
      `data: ${JSON.stringify({ event: "session_meta", ephemeral_task_id: "tsk_stage_a_stub" })}\n\n`,
      200,
      { "Content-Type": "text/event-stream; charset=utf-8" },
    );
  });

  return app;
}

export default createBffApp();
