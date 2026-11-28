import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestbenchRunnerApp } from "../src/main.ts";
import { createInMemoryTestbenchStore } from "../src/store/memory.ts";

const tempDirs: string[] = [];

function createTempSecretsPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr-tb-secrets-"));
  tempDirs.push(dir);
  return path.join(dir, ".workbench.secrets.json");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Testbench Vendor Config, Local Secrets, and Connectivity Probe", () => {
  it("returns read-only vendor catalog in both local and staging without secrets", async () => {
    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "CN-Region",
      store: createInMemoryTestbenchStore(),
    });

    const cnRes = await app.request("/api/v1/vendors/catalog?region=CN-Region");
    expect(cnRes.status).toBe(200);
    const cnBody = (await cnRes.json()) as {
      region_code: string;
      can_edit_local: boolean;
      config: { llm_vendors: Array<{ provider_id: string; endpoint?: string }> };
    };
    expect(cnBody.region_code).toBe("CN-Region");
    expect(cnBody.can_edit_local).toBe(false);
    expect(cnBody.config.llm_vendors.some((v) => v.provider_id === "deepseek")).toBe(true);
    expect(cnBody.config.llm_vendors[0]?.endpoint).toMatch(/^https:\/\//);

    const intlRes = await app.request("/api/v1/vendors/catalog?region=Global-Region");
    expect(intlRes.status).toBe(200);
    const intlBody = (await intlRes.json()) as { region_code: string };
    expect(intlBody.region_code).toBe("Global-Region");
  });

  it("blocks /local/vendors, /local/vendors/secrets, and /local/vendor-probe in staging", async () => {
    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "Global-Region",
      store: createInMemoryTestbenchStore(),
    });

    const getRes = await app.request("/local/vendors");
    expect(getRes.status).toBe(403);
    expect(((await getRes.json()) as { error_code: string }).error_code).toBe(
      "STAGING_READONLY_POLICY",
    );

    const putRes = await app.request("/local/vendors/secrets", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { OPENAI_API_KEY: "sk-test-12345678" } }),
    });
    expect(putRes.status).toBe(403);

    const probeRes = await app.request("/local/vendor-probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        capability: "llm",
        provider_id: "openai",
        model_id: "gpt-4o-mini",
        protocol: "openai_compatible",
        endpoint: "https://api.openai.com/v1",
        mode: "mock",
      }),
    });
    expect(probeRes.status).toBe(403);
  });

  it("stores local secrets with 0600 mode, returns only masked tail, and runs mock probe", async () => {
    const secretsPath = createTempSecretsPath();
    const rawSecret = "sk-live-supersecret-9876";
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "CN-Region",
      store: createInMemoryTestbenchStore(),
      vendorSecretsPath: secretsPath,
    });

    const beforeProbe = await app.request("/local/vendor-probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        capability: "llm",
        provider_id: "deepseek",
        model_id: "deepseek-chat",
        protocol: "openai_compatible",
        endpoint: "https://api.deepseek.com/v1",
        api_key_env_var: "DEEPSEEK_API_KEY",
        mode: "mock",
      }),
    });
    expect(beforeProbe.status).toBe(200);
    const beforeJson = (await beforeProbe.json()) as { ok: boolean; error_code: string | null };
    expect(beforeJson.ok).toBe(false);
    expect(beforeJson.error_code).toBe("MISSING_API_KEY");

    const putRes = await app.request("/local/vendors/secrets", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { DEEPSEEK_API_KEY: rawSecret } }),
    });
    expect(putRes.status).toBe(200);
    const putText = await putRes.text();
    expect(putText).not.toContain(rawSecret);
    expect(putText).toContain("****9876");
    expect(fs.statSync(secretsPath).mode & 0o777).toBe(0o600);

    const afterProbe = await app.request("/local/vendor-probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        capability: "llm",
        provider_id: "deepseek",
        model_id: "deepseek-chat",
        protocol: "openai_compatible",
        endpoint: "https://api.deepseek.com/v1",
        api_key_env_var: "DEEPSEEK_API_KEY",
        mode: "mock",
      }),
    });
    expect(afterProbe.status).toBe(200);
    const afterJson = (await afterProbe.json()) as { ok: boolean; secret_source: string };
    expect(afterJson.ok).toBe(true);
    expect(afterJson.secret_source).toBe("local_file");

    const clearRes = await app.request("/local/vendors/secrets", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ updates: { DEEPSEEK_API_KEY: null } }),
    });
    expect(clearRes.status).toBe(200);
    const clearedJson = (await clearRes.json()) as {
      secrets: Array<{ env_var: string; configured: boolean }>;
    };
    const deepseekStatus = clearedJson.secrets.find((s) => s.env_var === "DEEPSEEK_API_KEY");
    expect(deepseekStatus?.configured).toBe(false);
  });

  it("blocks SSRF private/local/insecure URLs and DNS rebinding to private IPs", async () => {
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "Global-Region",
      store: createInMemoryTestbenchStore(),
      vendorSecretsPath: createTempSecretsPath(),
      vendorProbeResolveHost: async () => ["192.168.1.10"],
    });

    const blockedUrls = [
      "http://api.openai.com/v1",
      "https://127.0.0.1/v1",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/v1",
      "https://localhost/v1",
      "https://user:pass@api.openai.com/v1",
    ];

    for (const endpoint of blockedUrls) {
      const res = await app.request("/local/vendor-probe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          capability: "llm",
          provider_id: "test",
          model_id: "m1",
          protocol: "openai_compatible",
          endpoint,
          api_key: "sk-inline-12345678",
          mode: "mock",
        }),
      });
      expect(res.status).toBe(400);
    }

    const dnsRebindRes = await app.request("/local/vendor-probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        capability: "llm",
        provider_id: "openai",
        model_id: "gpt-4o-mini",
        protocol: "openai_compatible",
        endpoint: "https://rebind.example.com/v1",
        api_key: "sk-inline-12345678",
        mode: "live",
      }),
    });
    expect(dnsRebindRes.status).toBe(400);
    expect(((await dnsRebindRes.json()) as { error_code: string }).error_code).toBe(
      "SSRF_DNS_PRIVATE_IP_BLOCKED",
    );
  });

  it("executes live probe with injected fetch and scrubs secret from upstream errors", async () => {
    let clock = 1_700_000_000_000;
    const inlineSecret = "sk-live-secret-should-never-echo";
    const app = createTestbenchRunnerApp({
      appEnv: "local",
      regionCode: "Global-Region",
      store: createInMemoryTestbenchStore(),
      vendorSecretsPath: createTempSecretsPath(),
      nowMs: () => {
        clock += 25;
        return clock;
      },
      vendorProbeResolveHost: async () => ["93.184.216.34"],
      vendorProbeFetch: async (url) => {
        const target = String(url);
        if (target.includes("fail-net")) {
          throw new Error(`socket hang up for key ${inlineSecret}`);
        }
        if (target.includes("unauthorized")) {
          return new Response("unauthorized", { status: 401 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    const okRes = await app.request("/local/vendor-probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        capability: "llm",
        provider_id: "anthropic",
        model_id: "claude-3-5-haiku-latest",
        protocol: "anthropic",
        endpoint: "https://api.anthropic.com",
        api_key: inlineSecret,
        mode: "live",
      }),
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { ok: boolean; http_status: number; latency_ms: number };
    expect(okJson.ok).toBe(true);
    expect(okJson.http_status).toBe(200);
    expect(okJson.latency_ms).toBeGreaterThan(0);

    const authFailRes = await app.request("/local/vendor-probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        capability: "llm",
        provider_id: "openai",
        model_id: "gpt-4o-mini",
        protocol: "openai_compatible",
        endpoint: "https://unauthorized.example.com/v1",
        api_key: inlineSecret,
        mode: "live",
      }),
    });
    const authFailJson = (await authFailRes.json()) as { ok: boolean; error_code: string };
    expect(authFailJson.ok).toBe(false);
    expect(authFailJson.error_code).toBe("VENDOR_AUTH_FAILED");

    const netErrRes = await app.request("/local/vendor-probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        capability: "llm",
        provider_id: "openai",
        model_id: "gpt-4o-mini",
        protocol: "openai_compatible",
        endpoint: "https://fail-net.example.com/v1",
        api_key: inlineSecret,
        mode: "live",
      }),
    });
    const netErrText = await netErrRes.text();
    expect(netErrText).not.toContain(inlineSecret);
    expect(netErrText).toContain("VENDOR_NETWORK_ERROR");
  });
});
