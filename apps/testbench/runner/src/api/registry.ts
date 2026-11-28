import type { Context, Hono } from "hono";
import { assertStagingPolicyAllows } from "../env-policy.ts";
import { resolveArtifactContentType } from "../store/artifacts.ts";
import { registerAttestationsRoutes } from "./attestations.ts";
import { registerCalibrationRoutes } from "./calibration.ts";
import { registerClientResultsRoutes } from "./client-results.ts";
import { registerCostRoutes } from "./cost.ts";
import { registerFixturesRoutes } from "./fixtures.ts";
import { registerGatesRoutes } from "./gates.ts";
import { registerOpsRoutes } from "./ops.ts";
import { registerRunsRoutes } from "./runs.ts";
import { registerSamplesRoutes } from "./samples.ts";
import {
  type TestbenchRouteDeps,
  mapRunnerError,
  registerDomainRoutes,
  sendErrorJson,
} from "./shared.ts";
import { registerSuitesRoutes } from "./suites.ts";
import { registerVendorsRoutes } from "./vendors.ts";

export type { TestbenchRouteDeps, TestbenchRunnerRuntimeOptions } from "./shared.ts";

async function serveVerifiedArtifactObject(
  c: Context,
  deps: TestbenchRouteDeps,
  params: {
    readonly objectKey: string;
    readonly kind: "audio" | "report" | "log" | "sample_pack" | "diff";
  },
): Promise<Response> {
  const bytes = await deps.artifactStore.getObject(params.objectKey);
  if (bytes === null) {
    return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Artifact object bytes not found");
  }
  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Content-Type": resolveArtifactContentType(params.kind, params.objectKey),
      "Cache-Control": "no-store",
    },
  });
}

function registerArtifactDownloadRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/runs/:id/artifacts/:key", async (c) => {
    const runId = c.req.param("id");
    const artifactKey = c.req.param("key");
    const artifact = await deps.store.run_artifacts.getByRunAndKey(runId, artifactKey);
    if (artifact === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Run artifact not found");
    }
    const token = c.req.query("token");
    if (token !== undefined) {
      const verified = deps.artifactStore.verifySignedDownloadToken(token, { runId, artifactKey });
      if (!verified.valid) {
        return sendErrorJson(c, 403, verified.errorCode, verified.reason);
      }
      return serveVerifiedArtifactObject(c, deps, {
        objectKey: verified.objectKey,
        kind: artifact.kind,
      });
    }
    if (c.req.query("download") === "1") {
      return sendErrorJson(c, 403, "ARTIFACT_TOKEN_REQUIRED", "Signed artifact token is required");
    }
    const signed = deps.artifactStore.createSignedDownloadUrl({
      routePath: `/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactKey)}`,
      runId,
      artifactKey,
      objectKey: artifact.object_key,
      ttlSec: artifact.signed_url_ttl_sec,
    });
    return c.json(
      {
        artifact,
        signed_url: signed.url,
        expires_at_epoch_ms: signed.expiresAtEpochMs,
      },
      200,
    );
  });

  app.get("/api/artifacts/:key", async (c) => {
    const artifactKey = c.req.param("key");
    const token = c.req.query("token");
    if (!token) {
      return sendErrorJson(c, 403, "ARTIFACT_TOKEN_REQUIRED", "Signed artifact token is required");
    }
    const verified = deps.artifactStore.verifySignedDownloadToken(token, { artifactKey });
    if (!verified.valid) {
      return sendErrorJson(c, 403, verified.errorCode, verified.reason);
    }
    const record =
      verified.runId !== undefined
        ? await deps.store.run_artifacts.getByRunAndKey(verified.runId, artifactKey)
        : null;
    return serveVerifiedArtifactObject(c, deps, {
      objectKey: verified.objectKey,
      kind: record?.kind ?? "audio",
    });
  });
}

export function registerTestbenchRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.onError((err, c) => mapRunnerError(c, err));

  app.use("*", (c, next) => {
    if (deps.policy.appEnv !== "local") {
      assertStagingPolicyAllows(deps.policy, c.req.path);
    }
    return next();
  });

  app.get("/healthz", (c) =>
    c.json({
      status: "ok",
      service: "pcr-testbench-runner",
      app_env: deps.policy.appEnv,
      region_code: deps.regionCode,
      store: deps.storeMode,
      enabled_regions: deps.enabledRegions,
      capabilities: deps.policy.capabilities,
    }),
  );

  app.all("/local/*", (c, next) => {
    if (deps.policy.appEnv !== "local") {
      return sendErrorJson(
        c,
        403,
        "STAGING_READONLY_POLICY",
        `STAGING_READONLY_POLICY: route ${c.req.path} is strictly disabled in staging`,
      );
    }
    return next();
  });

  registerArtifactDownloadRoutes(app, deps);

  registerDomainRoutes(app, deps, [
    registerRunsRoutes,
    registerSuitesRoutes,
    registerFixturesRoutes,
    registerGatesRoutes,
    registerAttestationsRoutes,
    registerClientResultsRoutes,
    registerOpsRoutes,
    registerSamplesRoutes,
    registerCostRoutes,
    registerCalibrationRoutes,
    registerVendorsRoutes,
  ]);
}
