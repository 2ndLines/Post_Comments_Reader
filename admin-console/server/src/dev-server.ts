import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import {
  RuntimeDataTelemetryAdapter,
  loadLiveInitialRateCards,
  loadLiveInitialRuntimeParams,
} from "./adapters/local/runtime-data-telemetry-adapter.ts";
import { SqliteGovernanceStore } from "./adapters/local/sqlite-governance-store.ts";
import { createAdminApp } from "./app.ts";
import { RegionCodeSchema, RuntimeParamsSchema } from "./domain/contracts.ts";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, "../../..");

const parsedRegion = RegionCodeSchema.safeParse(process.env.ADMIN_REGION ?? "Global-Region");
const serverRegion = parsedRegion.success ? parsedRegion.data : "Global-Region";

const parsedPort = Number.parseInt(process.env.ADMIN_PORT ?? process.env.PORT ?? "8791", 10);
const listenPort = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 8791;

const dataMode = process.env.ADMIN_DATA_MODE === "demo" ? "demo" : "live";
const bffOrigin = process.env.BFF_ORIGIN ?? "http://127.0.0.1:8787";

const jwtSigningSecret = (() => {
  const configured = process.env.ADMIN_JWT_SECRET?.trim();
  if (configured !== undefined && configured.length >= 32) {
    return configured;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("ADMIN_JWT_SECRET (>= 32 chars) is mandatory when NODE_ENV=production");
  }
  return crypto.randomBytes(32).toString("hex");
})();

const app = (() => {
  if (dataMode === "demo") {
    return createAdminApp({
      config: { serverRegion },
      bffOrigin,
      jwtSigningSecret,
    });
  }

  const bffDataDir =
    process.env.BFF_DATA_DIR ?? path.resolve(REPO_ROOT, "backend-bff/.runtime-data");
  const orchestratorDataDir =
    process.env.ORCHESTRATOR_DATA_DIR ??
    path.resolve(REPO_ROOT, "backend-orchestrator/.runtime-data");
  const regionSlug = serverRegion === "CN-Region" ? "cn_region" : "global_region";
  const dbPath =
    process.env.ADMIN_DB_PATH ??
    path.resolve(
      REPO_ROOT,
      "admin-console/server/.runtime-data",
      `admin_governance_${regionSlug}.sqlite`,
    );

  const defaultParams = RuntimeParamsSchema.parse(
    JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "contracts/runtime_params.default.json"), "utf8"),
    ),
  );
  const initialRuntimeParams = loadLiveInitialRuntimeParams(bffDataDir, defaultParams);
  const initialRateCards = loadLiveInitialRateCards(bffDataDir, orchestratorDataDir);

  const store = new SqliteGovernanceStore({
    dbPath,
    seedDemoData: false,
    initialRuntimeParams,
    initialRateCards,
  });
  const telemetry = new RuntimeDataTelemetryAdapter({
    bffDataDir,
    orchestratorDataDir,
    getDailyFupLimit: (region) =>
      store.getActiveRuntimeParamsView(region).activeParams.commercial.r_daily_fup,
  });

  console.log(
    `[@pcr/admin-server] Live mode: sqlite=${dbPath}, bffDataDir=${bffDataDir}, orchestratorDataDir=${orchestratorDataDir}`,
  );

  return createAdminApp({
    config: { serverRegion },
    store,
    telemetry,
    liveDataProvider: telemetry,
    bffOrigin,
    jwtSigningSecret,
  });
})();

serve(
  {
    fetch: app.fetch,
    hostname: "127.0.0.1",
    port: listenPort,
  },
  (info) => {
    console.log(
      `[@pcr/admin-server] Isolated Regional Governance Gateway listening on http://127.0.0.1:${info.port} (region=${serverRegion}, mode=${dataMode}, bffOrigin=${bffOrigin}, auth=HS256-JWT+CSRF)`,
    );
  },
);
