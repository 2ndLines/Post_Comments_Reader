import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { ApiKeyEnvVarSchema } from "@pcr/config-schema";
import { z } from "zod";

export interface LocalSecretStatusItem {
  readonly env_var: string;
  readonly configured: boolean;
  readonly source: "local_file" | "process_env" | "missing";
  readonly masked_tail: string | null;
}

const SecretsFileSchema = z
  .object({
    version: z.literal(1),
    secrets: z.record(z.string(), z.string()),
  })
  .strict();

export function resolveDefaultSecretsPath(configDir: string): string {
  return path.resolve(configDir, "..", ".workbench.secrets.json");
}

export function maskSecretValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 8) {
    return "****";
  }
  return `****${trimmed.slice(-4)}`;
}

export async function readLocalVendorSecrets(
  filePath: string,
): Promise<Readonly<Record<string, string>>> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = await fsp.readFile(filePath, "utf8");
  const parsedJson: unknown = JSON.parse(raw);
  const validated = SecretsFileSchema.safeParse(parsedJson);
  if (!validated.success) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(validated.data.secrets)) {
    if (ApiKeyEnvVarSchema.safeParse(key).success && val.trim().length > 0) {
      out[key] = val.trim();
    }
  }
  return out;
}

export async function upsertLocalVendorSecrets(
  filePath: string,
  updates: Readonly<Record<string, string | null>>,
): Promise<Readonly<Record<string, string>>> {
  const current = { ...(await readLocalVendorSecrets(filePath)) };
  for (const [key, val] of Object.entries(updates)) {
    if (!ApiKeyEnvVarSchema.safeParse(key).success) {
      throw new Error(`Invalid secret environment variable name: ${key}`);
    }
    if (val === null || val.trim().length === 0) {
      delete current[key];
    } else {
      current[key] = val.trim();
    }
  }

  const parentDir = path.dirname(filePath);
  await fsp.mkdir(parentDir, { recursive: true });
  const payload = JSON.stringify({ version: 1, secrets: current }, null, 2);
  const tmpPath = path.join(
    parentDir,
    `.workbench.secrets.tmp.${process.pid}.${crypto.randomUUID()}`,
  );
  try {
    await fsp.writeFile(tmpPath, `${payload}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fsp.rename(tmpPath, filePath);
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
  return current;
}

export async function summarizeLocalVendorSecrets(
  filePath: string,
  envVars: readonly string[],
  envSource: Readonly<Record<string, string | undefined>> = process.env,
): Promise<readonly LocalSecretStatusItem[]> {
  const fileSecrets = await readLocalVendorSecrets(filePath);
  const uniqueVars = [...new Set([...envVars, ...Object.keys(fileSecrets)])].sort();
  return uniqueVars.map((envVar) => {
    const fromFile = fileSecrets[envVar];
    if (fromFile !== undefined && fromFile.length > 0) {
      return {
        env_var: envVar,
        configured: true,
        source: "local_file" as const,
        masked_tail: maskSecretValue(fromFile),
      };
    }
    const fromEnv = envSource[envVar]?.trim();
    if (fromEnv !== undefined && fromEnv.length > 0) {
      return {
        env_var: envVar,
        configured: true,
        source: "process_env" as const,
        masked_tail: maskSecretValue(fromEnv),
      };
    }
    return {
      env_var: envVar,
      configured: false,
      source: "missing" as const,
      masked_tail: null,
    };
  });
}

export async function resolveVendorSecretValue(input: {
  readonly envVar?: string | undefined;
  readonly inlineApiKey?: string | undefined;
  readonly secretsFilePath: string;
  readonly envSource?: Readonly<Record<string, string | undefined>> | undefined;
}): Promise<{
  readonly value: string | null;
  readonly source: "inline" | "local_file" | "process_env" | "missing";
}> {
  const inlineTrimmed = input.inlineApiKey?.trim();
  if (inlineTrimmed !== undefined && inlineTrimmed.length > 0) {
    return { value: inlineTrimmed, source: "inline" };
  }
  if (!input.envVar) {
    return { value: null, source: "missing" };
  }
  const fileSecrets = await readLocalVendorSecrets(input.secretsFilePath);
  const fromFile = fileSecrets[input.envVar];
  if (fromFile !== undefined && fromFile.length > 0) {
    return { value: fromFile, source: "local_file" };
  }
  const envMap = input.envSource ?? process.env;
  const fromEnv = envMap[input.envVar]?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return { value: fromEnv, source: "process_env" };
  }
  return { value: null, source: "missing" };
}
