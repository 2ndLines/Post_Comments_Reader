import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  CreditRatesConfigSchema,
  OpsConfigSchema,
  QuotasConfigSchema,
  RuntimeConfigSchema,
  VendorPricingConfigSchema,
  VoicesConfigSchema,
} from "@pcr/config-schema";
import { dump as dumpYaml, load as parseYaml } from "js-yaml";
import { z } from "zod";

export type TestbenchAppEnv = "local" | "staging";

export type ExportableConfigDomain =
  | "credit_rates"
  | "vendor_pricing"
  | "voices"
  | "quotas"
  | "ops"
  | "runtime";

export interface TestbenchCapabilities {
  readonly inspect: boolean;
  readonly e2e: boolean;
  readonly prompt_override: boolean;
  readonly prompt_compare: boolean;
  readonly draft_vendor_probe: boolean;
  readonly export_to_config: boolean;
}

export interface TestbenchEnvPolicy {
  readonly appEnv: TestbenchAppEnv;
  readonly capabilities: TestbenchCapabilities;
}

export class TestbenchProductionForbiddenError extends Error {
  readonly errorCode = "TESTBENCH_PRODUCTION_FORBIDDEN" as const;

  constructor(
    message = "TESTBENCH_PRODUCTION_FORBIDDEN: testbench runner cannot start in production",
  ) {
    super(message);
    this.name = "TestbenchProductionForbiddenError";
  }
}

export class StagingReadonlyPolicyError extends Error {
  readonly statusCode = 403;
  readonly errorCode = "STAGING_READONLY_POLICY" as const;

  constructor(
    message = "STAGING_READONLY_POLICY: mutation or unversioned override forbidden in staging",
  ) {
    super(message);
    this.name = "StagingReadonlyPolicyError";
  }
}

export class ConfigExportValidationError extends Error {
  readonly statusCode = 400;
  readonly errorCode = "INVALID_PAYLOAD" as const;

  constructor(message: string) {
    super(message);
    this.name = "ConfigExportValidationError";
  }
}

export interface ExportConfigYamlInput {
  readonly configDir: string;
  readonly domain: ExportableConfigDomain;
  readonly relativePath: string;
  readonly yamlContent: string;
}

export interface ExportConfigYamlResult {
  readonly written_path: string;
  readonly domain: ExportableConfigDomain;
  readonly sha256: string;
  readonly written_bytes: number;
}

const STAGING_FORBIDDEN_NORMALIZED_KEYS: ReadonlySet<string> = new Set([
  "promptoverrides",
  "promptoverride",
  "baselinepromptoverride",
  "candidatepromptoverride",
  "draftvendoroverride",
  "tempapikey",
  "configoverrideref",
  "systemprompt",
  "selectorsystemprompt",
  "translatorsystemprompt",
  "adhocsystemprompt",
  "adhoctempkey",
  "adhoctempprompt",
  "baseurl",
]);

function normalizeEnvToken(value: string | undefined): string {
  return value === undefined ? "" : value.trim().toLowerCase();
}

function normalizeStagingRoutePath(routePath: string): string {
  return routePath.trim().replace(/\/+/g, "/").toLowerCase();
}

function normalizeStagingKey(key: string): string {
  return key.trim().toLowerCase().replace(/[_-]/g, "");
}

const CONFIG_SCHEMA_BY_DOMAIN: Readonly<Record<ExportableConfigDomain, z.ZodType<unknown>>> = {
  credit_rates: CreditRatesConfigSchema,
  vendor_pricing: VendorPricingConfigSchema,
  voices: VoicesConfigSchema,
  quotas: QuotasConfigSchema,
  ops: OpsConfigSchema,
  runtime: RuntimeConfigSchema,
};

export const ExportableConfigDomainSchema = z.enum([
  "credit_rates",
  "vendor_pricing",
  "voices",
  "quotas",
  "ops",
  "runtime",
]);

function buildCapabilities(appEnv: TestbenchAppEnv): TestbenchCapabilities {
  const isLocal = appEnv === "local";
  return {
    inspect: true,
    e2e: true,
    prompt_override: isLocal,
    prompt_compare: isLocal,
    draft_vendor_probe: isLocal,
    export_to_config: isLocal,
  };
}

export function resolveTestbenchEnvPolicy(explicitAppEnv?: string): TestbenchEnvPolicy {
  const rawEnv = explicitAppEnv !== undefined ? explicitAppEnv : process.env.APP_ENV;
  const normalized = normalizeEnvToken(rawEnv);
  if (normalized !== "local" && normalized !== "staging") {
    const detail =
      normalized === ""
        ? "APP_ENV must be explicitly set to local or staging"
        : `unsupported APP_ENV "${normalized}"`;
    throw new TestbenchProductionForbiddenError(`TESTBENCH_PRODUCTION_FORBIDDEN: ${detail}`);
  }
  if (normalized === "local" && normalizeEnvToken(process.env.NODE_ENV) === "production") {
    throw new TestbenchProductionForbiddenError(
      "TESTBENCH_PRODUCTION_FORBIDDEN: APP_ENV=local is forbidden when NODE_ENV=production",
    );
  }
  return {
    appEnv: normalized,
    capabilities: buildCapabilities(normalized),
  };
}

function findForbiddenStagingKeyInRecord(record: Record<string, unknown>): string | null {
  for (const [key, entryVal] of Object.entries(record)) {
    const normalizedKey = normalizeStagingKey(key);
    if (
      STAGING_FORBIDDEN_NORMALIZED_KEYS.has(normalizedKey) &&
      entryVal !== undefined &&
      entryVal !== null
    ) {
      return key;
    }
    const nestedHit = findForbiddenStagingKey(entryVal);
    if (nestedHit !== null) {
      return nestedHit;
    }
  }
  return null;
}

function findForbiddenStagingKey(value: unknown): string | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenStagingKey(item);
      if (hit !== null) {
        return hit;
      }
    }
    return null;
  }
  return findForbiddenStagingKeyInRecord(value as Record<string, unknown>);
}

export function assertStagingPolicyAllows(
  policy: TestbenchEnvPolicy,
  routePath: string,
  payload?: unknown,
): void {
  if (policy.appEnv === "local") {
    return;
  }
  const normalizedRoute = normalizeStagingRoutePath(routePath);
  if (normalizedRoute === "/local" || normalizedRoute.startsWith("/local/")) {
    throw new StagingReadonlyPolicyError(
      `STAGING_READONLY_POLICY: route ${normalizedRoute} is strictly disabled in staging`,
    );
  }
  const forbiddenKey = findForbiddenStagingKey(payload);
  if (forbiddenKey !== null) {
    throw new StagingReadonlyPolicyError(
      `STAGING_READONLY_POLICY: field "${forbiddenKey}" is forbidden in staging`,
    );
  }
}

function assertValidRelativeYamlPath(relativePath: string): void {
  const trimmed = relativePath.trim();
  if (!trimmed || trimmed.includes("\0") || path.isAbsolute(trimmed)) {
    throw new ConfigExportValidationError("Config export path must be a non-empty relative path");
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.some((seg) => seg === "..")) {
    throw new ConfigExportValidationError("Config export path traversal (..) is prohibited");
  }
  if (!trimmed.endsWith(".yaml") && !trimmed.endsWith(".yml")) {
    throw new ConfigExportValidationError("Config export target must have .yaml or .yml extension");
  }
}

function statPathIfExists(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return null;
    }
    throw new ConfigExportValidationError("Unable to inspect target config path");
  }
}

function assertSingleComponentStatSafe(stat: fs.Stats, isLast: boolean): void {
  if (stat.isSymbolicLink()) {
    throw new ConfigExportValidationError(
      "Config export path must not traverse or target a symbolic link",
    );
  }
  if (isLast && stat.isDirectory()) {
    throw new ConfigExportValidationError("Config export target path cannot be a directory");
  }
  if (!isLast && !stat.isDirectory()) {
    throw new ConfigExportValidationError("Config export parent path component is not a directory");
  }
}

function assertPathComponentsSafe(canonicalRoot: string, normalizedRel: string): void {
  const segments = normalizedRel.split(path.sep).filter((seg) => seg.length > 0);
  let cursor = canonicalRoot;
  for (let idx = 0; idx < segments.length; idx += 1) {
    const segment = segments[idx];
    if (segment === undefined) {
      continue;
    }
    cursor = path.join(cursor, segment);
    const stat = statPathIfExists(cursor);
    if (stat === null) {
      break;
    }
    assertSingleComponentStatSafe(stat, idx === segments.length - 1);
  }
}

function assertParentWithinRoot(canonicalRoot: string, parentDir: string): void {
  const realParent = fs.realpathSync(parentDir);
  const rootPrefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : `${canonicalRoot}${path.sep}`;
  if (realParent !== canonicalRoot && !realParent.startsWith(rootPrefix)) {
    throw new ConfigExportValidationError(
      "Target config parent directory escapes configured configDir",
    );
  }
}

function resolveContainedConfigPath(
  configDir: string,
  relativePath: string,
): {
  readonly canonicalRoot: string;
  readonly canonicalTarget: string;
  readonly normalizedRel: string;
} {
  assertValidRelativeYamlPath(relativePath);
  if (!fs.existsSync(configDir)) {
    throw new ConfigExportValidationError("Configured configDir does not exist");
  }
  const canonicalRoot = fs.realpathSync(configDir);
  const candidateAbs = path.resolve(canonicalRoot, relativePath.trim());
  const relFromRoot = path.relative(canonicalRoot, candidateAbs);
  if (!relFromRoot || relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
    throw new ConfigExportValidationError("Target config path escapes configured configDir");
  }
  assertPathComponentsSafe(canonicalRoot, relFromRoot);
  return { canonicalRoot, canonicalTarget: candidateAbs, normalizedRel: relFromRoot };
}

function parseAndValidateConfigYaml(domain: ExportableConfigDomain, yamlContent: string): string {
  let parsed: unknown;
  try {
    parsed = parseYaml(yamlContent);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid YAML syntax";
    throw new ConfigExportValidationError(`YAML parse error: ${msg}`);
  }
  const schema = CONFIG_SCHEMA_BY_DOMAIN[domain];
  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    const firstIssue = validated.error.issues[0]?.message ?? "Config schema mismatch";
    throw new ConfigExportValidationError(`Config validation failed for ${domain}: ${firstIssue}`);
  }
  return dumpYaml(validated.data, { lineWidth: 100, noRefs: true });
}

export async function exportConfigYamlToLocalDir(
  policy: TestbenchEnvPolicy,
  input: ExportConfigYamlInput,
): Promise<ExportConfigYamlResult> {
  assertStagingPolicyAllows(policy, "/local/export-to-config");
  const { canonicalRoot, canonicalTarget, normalizedRel } = resolveContainedConfigPath(
    input.configDir,
    input.relativePath,
  );
  const normalizedYaml = parseAndValidateConfigYaml(input.domain, input.yamlContent);
  const bytes = Buffer.from(normalizedYaml, "utf8");
  const parentDir = path.dirname(canonicalTarget);
  await fsp.mkdir(parentDir, { recursive: true });
  assertParentWithinRoot(canonicalRoot, parentDir);
  assertPathComponentsSafe(canonicalRoot, normalizedRel);

  const tmpFilePath = path.join(
    parentDir,
    `.${path.basename(canonicalTarget)}.tmp.${process.pid}.${crypto.randomUUID()}`,
  );
  try {
    await fsp.writeFile(tmpFilePath, bytes, { encoding: "utf8", mode: 0o644, flag: "wx" });
    assertPathComponentsSafe(canonicalRoot, normalizedRel);
    await fsp.rename(tmpFilePath, canonicalTarget);
  } catch (err) {
    await fsp.rm(tmpFilePath, { force: true }).catch(() => undefined);
    throw err;
  }

  return {
    written_path: normalizedRel,
    domain: input.domain,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    written_bytes: bytes.byteLength,
  };
}
