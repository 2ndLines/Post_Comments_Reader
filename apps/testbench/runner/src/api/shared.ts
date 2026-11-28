import crypto from "node:crypto";
import type { RegionCode } from "@pcr/contracts";
import { scrubSecrets } from "@pcr/server/llm-substrate";
import type { TestbenchPipelinePort } from "@pcr/server/ops-ports";
import { PipelinePolicyError } from "@pcr/server/pipeline";
import type { Context, Hono } from "hono";
import type { AsrTranscriberPort } from "../analyzers/asr-backcheck.ts";
import { AsrBackcheckValidationError } from "../analyzers/asr-backcheck.ts";
import { GateAttestationDeniedError } from "../attestation-signer.ts";
import { BudgetExceededError, type BudgetGuard } from "../budget-guard.ts";
import {
  ConfigExportValidationError,
  StagingReadonlyPolicyError,
  type TestbenchEnvPolicy,
} from "../env-policy.ts";
import type { TargetFetchLike } from "../modes/e2e-client.ts";
import { InspectValidationError } from "../modes/inspect.ts";
import { ArtifactStorageError, type LocalArtifactStore } from "../store/artifacts.ts";
import type { TestbenchStoreMode } from "../store/index.ts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export interface TestbenchRunnerRuntimeOptions {
  readonly appEnv?: string;
  readonly regionCode?: RegionCode;
  readonly enabledRegions?: readonly RegionCode[];
  readonly configDir?: string;
  readonly evalsDir?: string;
  readonly inspectPort?: TestbenchPipelinePort;
  readonly promptComparePort?: TestbenchPipelinePort;
  readonly e2eTargetFetch?: TargetFetchLike;
  readonly e2eBaseUrl?: string;
  readonly defaultE2eBearerToken?: string;
  readonly budgetGuard?: BudgetGuard;
  readonly asrTranscriber?: AsrTranscriberPort;
  readonly gateAttestationSigningKeyPem?: string;
  readonly gateAttestationKeyId?: string;
  readonly store?: TestbenchStorePorts;
  readonly storeMode?: TestbenchStoreMode;
  readonly failClosedOnMissingDatabase?: boolean;
  readonly artifactStore?: LocalArtifactStore;
  readonly nowMs?: () => number;
  readonly vendorSecretsPath?: string;
  readonly vendorProbeFetch?: typeof fetch;
  readonly vendorProbeResolveHost?: (hostname: string) => Promise<readonly string[]>;
}

export interface TestbenchRouteDeps {
  readonly policy: TestbenchEnvPolicy;
  readonly regionCode: RegionCode;
  readonly enabledRegions: readonly RegionCode[];
  readonly configDir: string;
  readonly evalsDir?: string;
  readonly inspectPort: TestbenchPipelinePort;
  readonly promptComparePort: TestbenchPipelinePort;
  readonly options: TestbenchRunnerRuntimeOptions;
  readonly store: TestbenchStorePorts;
  readonly storeMode: TestbenchStoreMode;
  readonly artifactStore: LocalArtifactStore;
  readonly nowMs: () => number;
}

const FORBIDDEN_CLIENT_SIGNING_KEY_FIELDS: readonly string[] = [
  "signing_key_pem",
  "signingKeyPem",
  "private_key_pem",
  "privateKeyPem",
];

export function formatTraceId(): string {
  return `trc_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export function sendErrorJson(
  c: Context,
  status: 400 | 403 | 404 | 429 | 500,
  errorCode: string,
  message: string,
  knownSecrets: readonly string[] = [],
): Response {
  return c.json(
    {
      error_code: errorCode,
      message: scrubSecrets(message, knownSecrets),
      trace_id: formatTraceId(),
    },
    status,
  );
}

export function mapRunnerError(
  c: Context,
  err: unknown,
  knownSecrets: readonly string[] = [],
): Response {
  if (err instanceof BudgetExceededError) {
    return sendErrorJson(c, 429, err.errorCode, err.message, knownSecrets);
  }
  if (err instanceof ArtifactStorageError) {
    return sendErrorJson(c, err.statusCode, err.errorCode, err.message, knownSecrets);
  }
  if (err instanceof StagingReadonlyPolicyError || err instanceof GateAttestationDeniedError) {
    return sendErrorJson(c, 403, err.errorCode, err.message, knownSecrets);
  }
  if (
    err instanceof InspectValidationError ||
    err instanceof ConfigExportValidationError ||
    err instanceof AsrBackcheckValidationError
  ) {
    return sendErrorJson(c, 400, err.errorCode, err.message, knownSecrets);
  }
  if (err instanceof PipelinePolicyError) {
    return sendErrorJson(c, 403, err.errorCode, err.message, knownSecrets);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return sendErrorJson(c, 500, "RUNNER_EXECUTION_ERROR", msg, knownSecrets);
}

export async function parseJsonBody(
  c: Context,
): Promise<{ readonly data: unknown } | { readonly error: Response }> {
  try {
    const raw = await c.req.text();
    return { data: raw.trim().length > 0 ? JSON.parse(raw) : {} };
  } catch {
    return { error: sendErrorJson(c, 400, "INVALID_PAYLOAD", "Malformed JSON request body") };
  }
}

export function assertNoClientCallerSource(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return;
  }
  const rec = raw as Record<string, unknown>;
  if ("caller_source" in rec || "callerSource" in rec) {
    throw new InspectValidationError(
      "caller_source is server-hardcoded and cannot be provided in request payload",
    );
  }
}

export function assertNoClientSigningKeys(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return;
  }
  const rec = raw as Record<string, unknown>;
  for (const field of FORBIDDEN_CLIENT_SIGNING_KEY_FIELDS) {
    if (field in rec && rec[field] !== undefined) {
      throw new InspectValidationError(
        "Private signing keys are server-managed and prohibited in HTTP request payloads",
      );
    }
  }
}

export function collectPayloadStringSecrets(raw: unknown, keys: readonly string[]): string[] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return [];
  }
  const rec = raw as Record<string, unknown>;
  return keys.flatMap((k) => (typeof rec[k] === "string" && rec[k].length > 0 ? [rec[k]] : []));
}

export function collectGateKnownSecrets(
  rawBody: unknown,
  options: TestbenchRunnerRuntimeOptions,
): string[] {
  const secrets = collectPayloadStringSecrets(rawBody, FORBIDDEN_CLIENT_SIGNING_KEY_FIELDS);
  if (
    options.gateAttestationSigningKeyPem !== undefined &&
    options.gateAttestationSigningKeyPem.length > 0
  ) {
    secrets.push(options.gateAttestationSigningKeyPem);
  }
  return secrets;
}

export function registerDomainRoutes(
  app: Hono,
  deps: TestbenchRouteDeps,
  registrars: readonly ((targetApp: Hono, targetDeps: TestbenchRouteDeps) => void)[],
): void {
  for (const register of registrars) {
    register(app, deps);
  }
}
