import {
  ADMIN_API_ROUTES,
  type ApiRouteSpec,
  CLIENT_API_ROUTES,
  PROBE_ROUTES,
  WEBHOOK_API_ROUTES,
} from "@pcr/contracts";
import type { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createAdminApiApp } from "../src/entry/admin-api.ts";
import { createConvergedBffApp, createLocalDevBffOptions } from "../src/entry/bff.ts";

function collectRegisteredRouteKeys(app: Hono): string[] {
  const keys = new Set<string>();
  for (const route of app.routes) {
    if (route.method === "ALL") {
      continue;
    }
    keys.add(`${route.method.toUpperCase()} ${route.path}`);
  }
  return [...keys].sort();
}

function toSortedRouteKeys(routes: readonly ApiRouteSpec[]): string[] {
  return [...new Set(routes.map((route) => `${route.method.toUpperCase()} ${route.path}`))].sort();
}

describe("Contract-to-Server API Route Alignment", () => {
  it("aligns local-dev BFF app.routes 100% with CLIENT_API_ROUTES, WEBHOOK_API_ROUTES, and PROBE_ROUTES", () => {
    const app = createConvergedBffApp(
      createLocalDevBffOptions({
        regionCode: "Global-Region",
        enableDebugPasswordLogin: true,
        seedDevAccounts: false,
      }),
    );
    const actual = collectRegisteredRouteKeys(app);
    const expected = toSortedRouteKeys([
      ...PROBE_ROUTES,
      ...CLIENT_API_ROUTES,
      ...WEBHOOK_API_ROUTES,
    ]);
    expect(actual).toEqual(expected);
  });

  it("omits debugOnly routes when enableDebugPasswordLogin is false", () => {
    const app = createConvergedBffApp(
      createLocalDevBffOptions({
        regionCode: "CN-Region",
        enableDebugPasswordLogin: false,
        seedDevAccounts: false,
      }),
    );
    const actual = collectRegisteredRouteKeys(app);
    const clientRoutes: readonly ApiRouteSpec[] = CLIENT_API_ROUTES;
    const expected = toSortedRouteKeys([
      ...PROBE_ROUTES,
      ...clientRoutes.filter((route) => route.debugOnly !== true),
      ...WEBHOOK_API_ROUTES,
    ]);
    expect(actual).toEqual(expected);
    expect(actual).not.toContain("POST /v3/auth/login");
  });

  it("aligns Admin API app.routes 100% with ADMIN_API_ROUTES and PROBE_ROUTES", () => {
    const app = createAdminApiApp({ regionCode: "Global-Region" });
    const actual = collectRegisteredRouteKeys(app);
    const expected = toSortedRouteKeys([...PROBE_ROUTES, ...ADMIN_API_ROUTES]);
    expect(actual).toEqual(expected);
  });
});
