import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveOpsRoutesEnabledFromEnv } from "../src/adapters/local/ops-routes";
import { createBffApp } from "../src/index";

describe("Production /v2/ops/* Route Isolation", () => {
  it("resolves env toggle with production fail-closed and non-production override support", () => {
    expect(resolveOpsRoutesEnabledFromEnv({})).toBe(true);
    expect(resolveOpsRoutesEnabledFromEnv({ NODE_ENV: "production" })).toBe(false);
    expect(resolveOpsRoutesEnabledFromEnv({ PCR_ENABLE_OPS_ROUTES: "0" })).toBe(false);
    expect(resolveOpsRoutesEnabledFromEnv({ PCR_ENABLE_OPS_ROUTES: "false" })).toBe(false);
    expect(
      resolveOpsRoutesEnabledFromEnv({ NODE_ENV: "production", PCR_ENABLE_OPS_ROUTES: "1" }),
    ).toBe(false);
  });

  it("physically omits /v2/ops/* routes while preserving client auth and bootstrap endpoints", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr-ops-isolation-"));
    try {
      const app = createBffApp({
        deployRegion: "Global-Region",
        dataDir: tempDir,
        orchestratorUrl: "http://127.0.0.1:9",
        enableOpsRoutes: false,
      });

      const healthRes = await app.request("/healthz");
      expect(healthRes.status).toBe(200);

      const bootstrapRes = await app.request("/v2/bootstrap/auth-config");
      expect(bootstrapRes.status).toBe(200);
      const bootstrapBody = (await bootstrapRes.json()) as { region_code: string };
      expect(bootstrapBody.region_code).toBe("Global-Region");

      const sendCodeRes = await app.request("/v2/auth/email-code/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "prod-check@example.com" }),
      });
      expect(sendCodeRes.status).toBe(200);

      const blockedOpsPaths = [
        "/v2/ops/users",
        "/v2/ops/reports/dashboard",
        "/v2/ops/cache/public",
        "/v2/ops/verification/providers",
        "/v2/ops/orchestrator/healthz",
      ];
      for (const opsPath of blockedOpsPaths) {
        const res = await app.request(opsPath);
        expect(res.status).toBe(404);
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
