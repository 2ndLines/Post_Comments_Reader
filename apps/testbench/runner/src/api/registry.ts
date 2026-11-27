import type { Hono } from "hono";
import { assertStagingPolicyAllows } from "../env-policy.ts";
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

export type { TestbenchRouteDeps, TestbenchRunnerRuntimeOptions } from "./shared.ts";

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
  ]);
}
