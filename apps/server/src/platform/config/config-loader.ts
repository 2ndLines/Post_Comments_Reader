import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ConfigBundlePayload,
  ConfigBundlePayloadSchema,
  type CreditRatesConfig,
  CreditRatesConfigSchema,
  type OpsConfig,
  OpsConfigSchema,
  type QuotasConfig,
  QuotasConfigSchema,
  type RuntimeConfig,
  RuntimeConfigSchema,
  type VendorPricingConfig,
  VendorPricingConfigSchema,
  type VoicesConfig,
  VoicesConfigSchema,
} from "@pcr/config-schema";
import type { RegionCode } from "@pcr/contracts";
import { load as parseYaml } from "js-yaml";
import type { z } from "zod";

export interface LoadedRegionConfigSet {
  readonly regionCode: RegionCode;
  readonly creditRates: CreditRatesConfig;
  readonly vendorPricing: VendorPricingConfig;
  readonly voices: VoicesConfig;
  readonly quotas: QuotasConfig;
  readonly runtime: RuntimeConfig;
  readonly ops: OpsConfig;
}

export interface AllVersionedConfigs {
  readonly cn: LoadedRegionConfigSet;
  readonly intl: LoadedRegionConfigSet;
}

export interface AssembleRegionBundleInput {
  readonly regionCode: RegionCode;
  readonly configVersion: string;
  readonly gitSha: string;
  readonly createdAtEpochMs: number;
  readonly configDir?: string;
}

function regionFileStem(regionCode: RegionCode): "cn" | "intl" {
  return regionCode === "CN-Region" ? "cn" : "intl";
}

export function resolveDefaultConfigDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../config");
}

export function loadYamlConfigFile<T>(filePath: string, schema: z.ZodType<T>): T {
  const rawYaml = fs.readFileSync(filePath, "utf8");
  const parsed: unknown = parseYaml(rawYaml);
  return schema.parse(parsed);
}

function assertExpectedRegion(domain: string, actual: RegionCode, expected: RegionCode): void {
  if (actual !== expected) {
    throw new Error(
      `CONFIG_REGION_MISMATCH: ${domain} declared region_code=${actual}, expected ${expected}`,
    );
  }
}

export function loadRegionConfigSet(
  regionCode: RegionCode,
  configDir = resolveDefaultConfigDir(),
): LoadedRegionConfigSet {
  const stem = regionFileStem(regionCode);

  const creditRates = loadYamlConfigFile(
    path.join(configDir, "credit-rates", `${stem}.yaml`),
    CreditRatesConfigSchema,
  );
  assertExpectedRegion("credit_rates", creditRates.region_code, regionCode);

  const vendorPricing = loadYamlConfigFile(
    path.join(configDir, "vendors", "pricing", `${stem}.yaml`),
    VendorPricingConfigSchema,
  );
  assertExpectedRegion("vendor_pricing", vendorPricing.region_code, regionCode);

  const voices = loadYamlConfigFile(
    path.join(configDir, "voices", `${stem}.yaml`),
    VoicesConfigSchema,
  );
  assertExpectedRegion("voices", voices.region_code, regionCode);

  const baseQuotas = loadYamlConfigFile(path.join(configDir, "quotas.yaml"), QuotasConfigSchema);
  const quotas = QuotasConfigSchema.parse({ ...baseQuotas, region_code: regionCode });

  const baseRuntime = loadYamlConfigFile(path.join(configDir, "runtime.yaml"), RuntimeConfigSchema);
  const runtime = RuntimeConfigSchema.parse({ ...baseRuntime, region_code: regionCode });

  const baseOps = loadYamlConfigFile(path.join(configDir, "ops.yaml"), OpsConfigSchema);
  const ops = OpsConfigSchema.parse({ ...baseOps, region_code: regionCode });

  return {
    regionCode,
    creditRates,
    vendorPricing,
    voices,
    quotas,
    runtime,
    ops,
  };
}

export function loadAllVersionedConfigs(
  configDir = resolveDefaultConfigDir(),
): AllVersionedConfigs {
  return {
    cn: loadRegionConfigSet("CN-Region", configDir),
    intl: loadRegionConfigSet("Global-Region", configDir),
  };
}

export function assembleRegionConfigBundle(input: AssembleRegionBundleInput): ConfigBundlePayload {
  const loaded = loadRegionConfigSet(input.regionCode, input.configDir);
  return ConfigBundlePayloadSchema.parse({
    bundle_version: "1",
    config_version: input.configVersion,
    region_code: input.regionCode,
    git_sha: input.gitSha,
    created_at_epoch_ms: input.createdAtEpochMs,
    credit_rates: loaded.creditRates,
    vendor_pricing: loaded.vendorPricing,
    voices: loaded.voices,
    quotas: loaded.quotas,
    ops: loaded.ops,
    runtime: loaded.runtime,
  });
}
