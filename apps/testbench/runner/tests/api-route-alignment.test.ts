import fs from "node:fs";
import path from "node:path";
import { type ApiRouteSpec, TESTBENCH_API_ROUTES } from "@pcr/contracts";
import type { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createTestbenchRunnerApp } from "../src/main.ts";
import { createInMemoryTestbenchStore } from "../src/store/memory.ts";

function collectRegisteredRoutes(app: Hono): string[] {
  const keys = new Set<string>();
  for (const route of app.routes) {
    if (route.method === "ALL") {
      continue;
    }
    keys.add(`${route.method.toUpperCase()} ${route.path}`);
  }
  return [...keys].sort();
}

function toExpectedRoutes(routes: readonly ApiRouteSpec[]): string[] {
  const keys = new Set<string>(["GET /healthz"]);
  for (const route of routes) {
    keys.add(`${route.method.toUpperCase()} ${route.path}`);
  }
  return [...keys].sort();
}

function collectWebSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      out.push(...collectWebSourceFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

function compileRouteMatcher(routePath: string): RegExp {
  const pattern = routePath
    .split("/")
    .map((segment) => (segment.startsWith(":") ? "[^/]+" : escapeRegex(segment)))
    .join("/");
  return new RegExp(`^${pattern}$`);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractTestbenchLiterals(source: string): string[] {
  const results: string[] = [];
  const pattern = /["'`]((?:\/api|\/local)\/[^"'`]+)["'`]/g;
  for (const match of source.matchAll(pattern)) {
    const raw = match[1];
    if (!raw) continue;
    const withoutQuery = (raw.split("?")[0] ?? raw).replace(/\$\{qs[^}]*\}$/, "");
    const normalized = withoutQuery.replace(/\$\{[^}]+\}/g, "param");
    results.push(normalized);
  }
  return results;
}

describe("Testbench Contract-Runner-Web Route Alignment", () => {
  it("aligns runner app.routes 100% with TESTBENCH_API_ROUTES and GET /healthz", () => {
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "Global-Region",
      store: createInMemoryTestbenchStore(),
    });
    const actual = collectRegisteredRoutes(app);
    const expected = toExpectedRoutes(TESTBENCH_API_ROUTES);
    expect(actual).toEqual(expected);
  });

  it("ensures every /api/ and /local/ path called by apps/testbench/web/src exists in TESTBENCH_API_ROUTES", () => {
    const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..", "..");
    const webSrcDir = path.join(repoRoot, "apps", "testbench", "web", "src");
    const matchers = TESTBENCH_API_ROUTES.map((route) => compileRouteMatcher(route.path));
    const missing: string[] = [];

    for (const file of collectWebSourceFiles(webSrcDir)) {
      const content = fs.readFileSync(file, "utf8");
      for (const literal of extractTestbenchLiterals(content)) {
        if (!matchers.some((matcher) => matcher.test(literal))) {
          missing.push(`${path.relative(repoRoot, file)} -> ${literal}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });
});
