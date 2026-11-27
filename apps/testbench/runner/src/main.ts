import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import { resolveDefaultConfigDir } from "@pcr/server";
import { createTestbenchPipelinePort } from "@pcr/server/ops-ports";
import { Hono } from "hono";
import { type TestbenchRunnerRuntimeOptions, registerTestbenchRoutes } from "./api/registry.ts";
import { resolveTestbenchEnvPolicy } from "./env-policy.ts";
import { createInMemoryTestbenchStore } from "./store/memory.ts";

export type TestbenchRunnerOptions = TestbenchRunnerRuntimeOptions;

export interface StartTestbenchRunnerOptions extends TestbenchRunnerOptions {
  readonly host?: string;
  readonly port?: number;
}

function resolveRegionCode(explicitRegion: RegionCode | undefined): RegionCode {
  if (explicitRegion !== undefined) {
    return explicitRegion;
  }
  const envRegion = process.env.PCR_DEPLOY_REGION?.trim();
  if (!envRegion) {
    return "Global-Region";
  }
  return RegionCodeSchema.parse(envRegion);
}

export function createTestbenchRunnerApp(options: TestbenchRunnerOptions = {}): Hono {
  // Fail-Closed startup check: immediately throws TESTBENCH_PRODUCTION_FORBIDDEN in production.
  const policy = resolveTestbenchEnvPolicy(options.appEnv);
  const regionCode = resolveRegionCode(options.regionCode);
  const configDir = options.configDir ?? resolveDefaultConfigDir();
  const nowMs = options.nowMs ?? Date.now;
  const store = options.store ?? createInMemoryTestbenchStore({ nowMs });

  const inspectPort =
    options.inspectPort ??
    createTestbenchPipelinePort({
      callerSource: "workbench_inspect",
      allowPromptOverride: policy.capabilities.prompt_override,
    });
  const promptComparePort =
    options.promptComparePort ??
    createTestbenchPipelinePort({
      callerSource: "workbench_prompt_compare",
      allowPromptOverride: policy.capabilities.prompt_compare,
    });

  const app = new Hono();
  registerTestbenchRoutes(app, {
    policy,
    regionCode,
    configDir,
    ...(options.evalsDir !== undefined ? { evalsDir: options.evalsDir } : {}),
    inspectPort,
    promptComparePort,
    options,
    store,
    nowMs,
  });

  return app;
}

export function startTestbenchRunnerServer(
  options: StartTestbenchRunnerOptions = {},
): ReturnType<typeof serve> {
  const app = createTestbenchRunnerApp(options);
  const hostname = options.host ?? process.env.PCR_TESTBENCH_HOST ?? "127.0.0.1";
  const port = options.port ?? Number.parseInt(process.env.PCR_TESTBENCH_PORT ?? "8790", 10);
  return serve({ fetch: app.fetch, hostname, port });
}

function isDirectEntrypoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  return path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectEntrypoint()) {
  startTestbenchRunnerServer();
}
