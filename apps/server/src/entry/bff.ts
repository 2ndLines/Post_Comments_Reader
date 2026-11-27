import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import { Hono } from "hono";

export interface ConvergedBffOptions {
  readonly regionCode?: RegionCode;
  readonly serviceVersion?: string;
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

/**
 * Pure production BFF Hono application factory.
 * Physically registers ZERO /v2/ops/* debug routes regardless of NODE_ENV or env flags.
 */
export function createConvergedBffApp(options: ConvergedBffOptions = {}): Hono {
  const regionCode = resolveRegionCode(options.regionCode);
  const version = options.serviceVersion ?? "1.0.0";
  const app = new Hono();

  app.get("/healthz", (c) =>
    c.json({
      status: "ok",
      service: "pcr-server-bff",
      region_code: regionCode,
      version,
    }),
  );

  app.get("/readyz", (c) =>
    c.json({
      status: "ready",
      service: "pcr-server-bff",
      region_code: regionCode,
      version,
    }),
  );

  return app;
}

export interface StartServerOptions extends ConvergedBffOptions {
  readonly host?: string;
  readonly port?: number;
}

export function startConvergedBffServer(
  options: StartServerOptions = {},
): ReturnType<typeof serve> {
  const app = createConvergedBffApp(options);
  const hostname = options.host ?? process.env.PCR_BFF_HOST ?? "127.0.0.1";
  const port = options.port ?? Number.parseInt(process.env.PCR_BFF_PORT ?? "8787", 10);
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
  startConvergedBffServer();
}
