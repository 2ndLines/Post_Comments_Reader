import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import { resolveDefaultConfigDir } from "@pcr/server";
import { createTestbenchPipelinePort } from "@pcr/server/ops-ports";
import { Hono } from "hono";
import { registerTestbenchRoutes, type TestbenchRunnerRuntimeOptions } from "./api/registry.ts";
import { resolveTestbenchEnvPolicy } from "./env-policy.ts";
import { createLocalArtifactStore } from "./store/artifacts.ts";
import {
  createTestbenchStoreFromEnv,
  readEnabledRegionsFromEnv,
  type TestbenchStoreMode,
} from "./store/index.ts";
import { createInMemoryTestbenchStore } from "./store/memory.ts";
import type { TestbenchStorePorts } from "./store/ports.ts";
import { startRetentionCleanupScheduler } from "./store/retention.ts";

export type TestbenchRunnerOptions = TestbenchRunnerRuntimeOptions;

export interface StartTestbenchRunnerOptions extends TestbenchRunnerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly retentionIntervalMs?: number;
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

function inferStoreMode(
  store: TestbenchStorePorts,
  explicitMode: TestbenchStoreMode | undefined,
): TestbenchStoreMode {
  if (explicitMode !== undefined) {
    return explicitMode;
  }
  if ("storeMode" in store && store.storeMode === "pg") {
    return "pg";
  }
  return "memory";
}

function resolveAppStore(
  options: TestbenchRunnerOptions,
  appEnv: "local" | "staging",
  nowMs: () => number,
): { readonly store: TestbenchStorePorts; readonly storeMode: TestbenchStoreMode } {
  if (options.store !== undefined) {
    return {
      store: options.store,
      storeMode: inferStoreMode(options.store, options.storeMode),
    };
  }
  const hasDbUrl = Boolean(process.env.PCR_TESTBENCH_DATABASE_URL?.trim());
  if (options.failClosedOnMissingDatabase === true || hasDbUrl) {
    const resolved = createTestbenchStoreFromEnv({ appEnv, nowMs });
    return { store: resolved.store, storeMode: resolved.storeMode };
  }
  return {
    store: createInMemoryTestbenchStore({ nowMs }),
    storeMode: options.storeMode ?? "memory",
  };
}

export function createTestbenchRunnerApp(options: TestbenchRunnerOptions = {}): Hono {
  // Fail-Closed startup check: immediately throws TESTBENCH_PRODUCTION_FORBIDDEN in production.
  const policy = resolveTestbenchEnvPolicy(options.appEnv);
  const regionCode = resolveRegionCode(options.regionCode);
  const enabledRegions = options.enabledRegions ?? readEnabledRegionsFromEnv();
  const configDir = options.configDir ?? resolveDefaultConfigDir();
  const nowMs = options.nowMs ?? Date.now;
  const { store, storeMode } = resolveAppStore(options, policy.appEnv, nowMs);
  const artifactStore = options.artifactStore ?? createLocalArtifactStore({ nowMs });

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
    enabledRegions,
    configDir,
    ...(options.evalsDir !== undefined ? { evalsDir: options.evalsDir } : {}),
    inspectPort,
    promptComparePort,
    options,
    store,
    storeMode,
    artifactStore,
    nowMs,
  });

  return app;
}

function resolveServerStoreContext(options: StartTestbenchRunnerOptions, nowMs: () => number) {
  if (options.store !== undefined) {
    return {
      store: options.store,
      storeMode: inferStoreMode(options.store, options.storeMode),
      closeStore: async () => {},
    };
  }
  const resolved = createTestbenchStoreFromEnv({
    ...(options.appEnv !== undefined ? { appEnv: options.appEnv } : {}),
    nowMs,
  });
  return {
    store: resolved.store,
    storeMode: options.storeMode ?? resolved.storeMode,
    closeStore: () => resolved.close(),
  };
}

export function startTestbenchRunnerServer(
  options: StartTestbenchRunnerOptions = {},
): ReturnType<typeof serve> {
  const nowMs = options.nowMs ?? Date.now;
  const storeContext = resolveServerStoreContext(options, nowMs);
  const artifactStore = options.artifactStore ?? createLocalArtifactStore({ nowMs });

  const app = createTestbenchRunnerApp({
    ...options,
    store: storeContext.store,
    storeMode: storeContext.storeMode,
    artifactStore,
    nowMs,
  });

  const scheduler = startRetentionCleanupScheduler({
    store: storeContext.store,
    artifactStore,
    nowMs,
    ...(options.retentionIntervalMs !== undefined
      ? { intervalMs: options.retentionIntervalMs }
      : {}),
  });

  const hostname = options.host ?? process.env.PCR_TESTBENCH_HOST ?? "127.0.0.1";
  const port = options.port ?? Number.parseInt(process.env.PCR_TESTBENCH_PORT ?? "8790", 10);
  const server = serve({ fetch: app.fetch, hostname, port });
  server.once("close", () => {
    scheduler.stop();
    void storeContext.closeStore();
  });
  return server;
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
