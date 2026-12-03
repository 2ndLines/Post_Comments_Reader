import fs from "node:fs";
import path from "node:path";
import {
  ApiKeyEnvVarSchema,
  type VendorPricingConfig,
  VendorPricingConfigSchema,
} from "@pcr/config-schema";
import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { load as parseYaml } from "js-yaml";
import { z } from "zod";
import { assertStagingPolicyAllows } from "../env-policy.ts";
import { probeVendorConnectivity, VendorProbePolicyError } from "../local/vendor-probe.ts";
import {
  resolveDefaultSecretsPath,
  resolveVendorSecretValue,
  summarizeLocalVendorSecrets,
  upsertLocalVendorSecrets,
} from "../local/vendor-secrets.ts";
import { mapRunnerError, parseJsonBody, sendErrorJson, type TestbenchRouteDeps } from "./shared.ts";

const UpdateVendorSecretsBodySchema = z
  .object({
    updates: z.record(ApiKeyEnvVarSchema, z.string().max(1024).nullable()),
  })
  .strict();

const VendorProbeBodySchema = z
  .object({
    region_code: RegionCodeSchema.optional(),
    capability: z.enum(["llm", "tts", "asr"]),
    provider_id: z.string().min(1).max(64),
    model_id: z.string().min(1).max(128),
    protocol: z.enum([
      "openai_compatible",
      "anthropic",
      "gemini",
      "tts_http",
      "tts_ws",
      "asr_http",
    ]),
    endpoint: z.string().min(1).max(512),
    api_key_env_var: ApiKeyEnvVarSchema.optional(),
    api_key: z.string().max(1024).optional(),
    mode: z.enum(["mock", "live"]).default("mock"),
    timeout_ms: z.number().int().min(500).max(30_000).default(8_000),
  })
  .strict();

function resolveVendorPricingRelativePath(regionCode: RegionCode): string {
  return regionCode === "CN-Region" ? "vendors/pricing/cn.yaml" : "vendors/pricing/intl.yaml";
}

function resolveRegionFromQuery(c: Context, fallbackRegion: RegionCode): RegionCode {
  const raw = c.req.query("region");
  if (!raw) {
    return fallbackRegion;
  }
  const parsed = RegionCodeSchema.safeParse(raw);
  return parsed.success ? parsed.data : fallbackRegion;
}

function loadVendorPricingConfig(
  configDir: string,
  regionCode: RegionCode,
): {
  readonly relativePath: string;
  readonly config: VendorPricingConfig;
} {
  const relativePath = resolveVendorPricingRelativePath(regionCode);
  const fullPath = path.join(configDir, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Vendor pricing config file not found: ${relativePath}`);
  }
  const rawYaml = fs.readFileSync(fullPath, "utf8");
  const parsed = parseYaml(rawYaml);
  const validated = VendorPricingConfigSchema.safeParse(parsed);
  if (!validated.success) {
    const issue = validated.error.issues[0]?.message ?? "Invalid vendor pricing config";
    throw new Error(`Vendor pricing config invalid (${relativePath}): ${issue}`);
  }
  return { relativePath, config: validated.data };
}

function collectEnvVarsFromConfig(config: VendorPricingConfig): readonly string[] {
  const vars = new Set<string>();
  for (const item of config.llm_vendors) {
    if (item.api_key_env_var) vars.add(item.api_key_env_var);
  }
  for (const item of config.tts_vendors) {
    if (item.api_key_env_var) vars.add(item.api_key_env_var);
  }
  for (const item of config.asr_vendors ?? []) {
    if (item.api_key_env_var) vars.add(item.api_key_env_var);
  }
  return [...vars].sort();
}

function resolveSecretsPath(deps: TestbenchRouteDeps): string {
  return deps.options.vendorSecretsPath ?? resolveDefaultSecretsPath(deps.configDir);
}

function mapVendorProbeError(c: Context, err: unknown, inlineSecret?: string): Response {
  const knownSecrets = inlineSecret ? [inlineSecret] : [];
  if (err instanceof VendorProbePolicyError) {
    return sendErrorJson(c, 400, err.errorCode, err.message, knownSecrets);
  }
  return mapRunnerError(c, err, knownSecrets);
}

async function executeVendorProbe(
  c: Context,
  deps: TestbenchRouteDeps,
  req: z.infer<typeof VendorProbeBodySchema>,
): Promise<Response> {
  const resolvedSecret = await resolveVendorSecretValue({
    envVar: req.api_key_env_var,
    inlineApiKey: req.api_key,
    secretsFilePath: resolveSecretsPath(deps),
  });
  const result = await probeVendorConnectivity(
    {
      capability: req.capability,
      providerId: req.provider_id,
      modelId: req.model_id,
      protocol: req.protocol,
      endpoint: req.endpoint,
      apiKey: resolvedSecret.value,
      secretSource: resolvedSecret.source,
      mode: req.mode,
      timeoutMs: req.timeout_ms,
    },
    {
      fetchImpl: deps.options.vendorProbeFetch,
      resolveHost: deps.options.vendorProbeResolveHost,
      nowMs: deps.nowMs,
    },
  );
  return c.json(result, 200);
}

export function registerVendorsRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  app.get("/api/v1/vendors/catalog", (c) => {
    try {
      const regionCode = resolveRegionFromQuery(c, deps.regionCode);
      const { relativePath, config } = loadVendorPricingConfig(deps.configDir, regionCode);
      return c.json(
        {
          region_code: regionCode,
          relative_path: relativePath,
          can_edit_local: deps.policy.appEnv === "local",
          config,
        },
        200,
      );
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });

  app.get("/local/vendors", async (c) => {
    try {
      assertStagingPolicyAllows(deps.policy, "/local/vendors");
      const regionCode = resolveRegionFromQuery(c, deps.regionCode);
      const { relativePath, config } = loadVendorPricingConfig(deps.configDir, regionCode);
      const secretsPath = resolveSecretsPath(deps);
      const secrets = await summarizeLocalVendorSecrets(
        secretsPath,
        collectEnvVarsFromConfig(config),
      );
      return c.json(
        {
          region_code: regionCode,
          relative_path: relativePath,
          secrets_file_name: path.basename(secretsPath),
          config,
          secrets,
        },
        200,
      );
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });

  app.put("/local/vendors/secrets", async (c) => {
    try {
      assertStagingPolicyAllows(deps.policy, "/local/vendors/secrets");
      const parsedBody = await parseJsonBody(c);
      if ("error" in parsedBody) {
        return parsedBody.error;
      }
      const validated = UpdateVendorSecretsBodySchema.safeParse(parsedBody.data);
      if (!validated.success) {
        const issue = validated.error.issues[0]?.message ?? "Invalid vendor secrets payload";
        return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
      }
      const secretsPath = resolveSecretsPath(deps);
      await upsertLocalVendorSecrets(secretsPath, validated.data.updates);
      const envVars = Object.keys(validated.data.updates);
      const secrets = await summarizeLocalVendorSecrets(secretsPath, envVars);
      return c.json(
        {
          updated: true,
          secrets_file_name: path.basename(secretsPath),
          secrets,
        },
        200,
      );
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });

  app.post("/local/vendor-probe", async (c) => {
    let inlineSecret: string | undefined;
    try {
      assertStagingPolicyAllows(deps.policy, "/local/vendor-probe");
      const parsedBody = await parseJsonBody(c);
      if ("error" in parsedBody) {
        return parsedBody.error;
      }
      const validated = VendorProbeBodySchema.safeParse(parsedBody.data);
      if (!validated.success) {
        const issue = validated.error.issues[0]?.message ?? "Invalid vendor probe payload";
        return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
      }
      inlineSecret = validated.data.api_key;
      return await executeVendorProbe(c, deps, validated.data);
    } catch (err) {
      return mapVendorProbeError(c, err, inlineSecret);
    }
  });
}
