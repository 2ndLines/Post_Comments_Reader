import fs from "node:fs";
import path from "node:path";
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

function collectFilesByExt(
  dir: string,
  exts: readonly string[],
  skipDirs: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue;
      out.push(...collectFilesByExt(full, exts, skipDirs));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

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

  it("bans hardcoded /v[0-9]+/ route string literals in iOS source and tests", () => {
    const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
    const iosDir = path.join(repoRoot, "ios");
    const excluded = new Set([
      path.join(iosDir, "SharedKit", "Protocols", "GeneratedConvergedContracts.swift"),
      path.join(iosDir, "SharedKit", "Protocols", "GeneratedConvergedApiRoutes.swift"),
    ]);
    const violations: string[] = [];
    const literalPattern = /["']\/?v\d+\//;
    for (const file of collectFilesByExt(iosDir, [".swift"], new Set(["DerivedData", ".build"]))) {
      if (excluded.has(file)) continue;
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (literalPattern.test(line)) {
          violations.push(`${path.relative(repoRoot, file)}:${index + 1}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it("bans hardcoded /v3/admin route string literals in apps/admin-web/src", () => {
    const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..");
    const adminSrcDir = path.join(repoRoot, "apps", "admin-web", "src");
    const violations: string[] = [];
    const literalPattern = /["'`]\/v\d+\/admin/;
    for (const file of collectFilesByExt(
      adminSrcDir,
      [".ts", ".tsx"],
      new Set(["node_modules", "dist"]),
    )) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (literalPattern.test(line)) {
          violations.push(`${path.relative(repoRoot, file)}:${index + 1}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
