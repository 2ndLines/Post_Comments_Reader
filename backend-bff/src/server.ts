import crypto from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PRIVATE_URL_SIGNING_SECRET,
  DEFAULT_REGION_AUTH_SECRETS,
  DEFAULT_REGION_HMAC_SECRETS,
  resolveOidcAuthRuntimeConfig,
  resolveStoreKitBillingConfig,
} from "./adapters/local";
import { resolveOpsRoutesEnabledFromEnv } from "./adapters/local/ops-routes";
import type { RegionCode } from "./domain/contracts";
import { type BffAppConfig, type BffRuntime, createBffRuntime } from "./index";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BFF_DATA_DIR = path.resolve(THIS_DIR, "../.runtime-data");
const MIN_PRODUCTION_SECRET_CHARS = 16;

export interface ValidatedServerConfig {
  readonly isProduction: boolean;
  readonly deployRegion: RegionCode;
  readonly dynamicRegionRouting: boolean;
  readonly enableOpsRoutes: boolean;
  readonly enforceOidcSignature: boolean;
  readonly enforceStoreKitJwsSignature: boolean;
  readonly exposeDevVerificationCode: boolean;
  readonly authSecrets: Record<RegionCode, string>;
  readonly hmacSecrets: Record<RegionCode, string>;
  readonly privateUrlSigningSecret: string;
}

export interface BffServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly dataDir?: string;
  readonly orchestratorUrl?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly appConfigOverrides?: Omit<
    BffAppConfig,
    "dataDir" | "orchestratorUrl" | "dynamicRegionRouting" | "useRequestOriginForStreamUrls"
  >;
}

export interface RunningBffServer {
  readonly server: http.Server;
  readonly runtime: BffRuntime;
  readonly host: string;
  readonly dataDir: string;
  readonly orchestratorUrl: string;
  readonly listen: () => Promise<number>;
  readonly getBoundPort: () => number;
  readonly close: () => Promise<void>;
}

function copyNodeHeadersToWeb(req: http.IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, rawVal] of Object.entries(req.headers)) {
    if (rawVal === undefined) {
      continue;
    }
    if (Array.isArray(rawVal)) {
      headers.set(key, rawVal.join(", "));
    } else {
      headers.set(key, rawVal);
    }
  }
  return headers;
}

function hasIncomingBody(req: http.IncomingMessage, method: string): boolean {
  if (method === "GET" || method === "HEAD") {
    return false;
  }
  if (req.headers["transfer-encoding"]) {
    return true;
  }
  const contentLenBytes = Number.parseInt(String(req.headers["content-length"] ?? "0"), 10);
  return Number.isFinite(contentLenBytes) && contentLenBytes > 0;
}

function createIncomingWebBodyStream(req: http.IncomingMessage): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      req.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      });
      req.on("end", () => {
        controller.close();
      });
      req.on("error", (err) => {
        controller.error(err);
      });
    },
  });
}

function buildWebRequestFromNode(
  req: http.IncomingMessage,
  fallbackAuthority: string,
  signal: AbortSignal,
): Request {
  const method = (req.method ?? "GET").toUpperCase();
  const authority = req.headers.host || fallbackAuthority;
  const fullUrl = `http://${authority}${req.url ?? "/"}`;
  const headers = copyNodeHeadersToWeb(req);

  if (!hasIncomingBody(req, method)) {
    return new Request(fullUrl, { method, headers, signal });
  }

  const webBody = createIncomingWebBodyStream(req);
  const initWithDuplex: RequestInit & { duplex: "half" } = {
    method,
    headers,
    body: webBody,
    signal,
    duplex: "half",
  };
  return new Request(fullUrl, initWithDuplex);
}

function writeResponseHeadersToNode(webRes: Response, res: http.ServerResponse): boolean {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const contentType = webRes.headers.get("content-type") ?? "";
  const isSse = contentType.includes("text/event-stream");
  if (isSse) {
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
  }
  return isSse;
}

async function pipeWebBodyStreamToNode(
  bodyStream: ReadableStream<Uint8Array>,
  res: http.ServerResponse,
): Promise<void> {
  const reader = bodyStream.getReader();
  try {
    while (!res.destroyed && !res.writableEnded) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        if (!res.write(buf)) {
          await once(res, "drain");
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function dispatchWebResponseToNode(
  webRes: Response,
  res: http.ServerResponse,
): Promise<void> {
  writeResponseHeadersToNode(webRes, res);
  if (!webRes.body) {
    res.end();
    return;
  }
  await pipeWebBodyStreamToNode(webRes.body, res);
  if (!res.writableEnded) {
    res.end();
  }
}

function isAllowedLocalOrigin(origin: string | undefined): origin is string {
  if (!origin) {
    return false;
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === "chrome-extension:" || parsed.protocol === "edge-extension:") {
      return true;
    }
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

function applyLocalCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const origin = req.headers.origin;
  if (isAllowedLocalOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Trace-ID, X-Region-Code, X-Timestamp, X-Nonce, X-Device-Attest, X-Payload-HMAC",
    );
    res.setHeader("Access-Control-Expose-Headers", "X-Audio-SHA256, X-Cache-Domain");
  }
  if ((req.method ?? "").toUpperCase() === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

function isTruthyEnvFlag(raw: string | undefined): boolean {
  const normalized = raw?.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

function isFalsyEnvFlag(raw: string | undefined): boolean {
  const normalized = raw?.trim().toLowerCase();
  return normalized === "0" || normalized === "false";
}

function resolveDeployRegionFromEnv(env: NodeJS.ProcessEnv, isProduction: boolean): RegionCode {
  const raw = env.PCR_DEPLOY_REGION?.trim();
  if (!raw) {
    return "Global-Region";
  }
  if (raw === "CN-Region" || raw === "Global-Region") {
    return raw;
  }
  if (isProduction) {
    throw new Error(
      `PRODUCTION_CONFIG_ERROR: Invalid PCR_DEPLOY_REGION "${raw}" (expected CN-Region or Global-Region).`,
    );
  }
  return "Global-Region";
}

function assertProductionSafeToggles(env: NodeJS.ProcessEnv): void {
  if (isTruthyEnvFlag(env.PCR_ENABLE_OPS_ROUTES)) {
    throw new Error(
      "PRODUCTION_CONFIG_ERROR: PCR_ENABLE_OPS_ROUTES must not be enabled when NODE_ENV=production.",
    );
  }
  if (isFalsyEnvFlag(env.PCR_OIDC_JWKS_VERIFY)) {
    throw new Error(
      "PRODUCTION_CONFIG_ERROR: PCR_OIDC_JWKS_VERIFY cannot be disabled when NODE_ENV=production.",
    );
  }
  if (isTruthyEnvFlag(env.PCR_DEV_EXPOSE_EMAIL_CODE)) {
    throw new Error(
      "PRODUCTION_CONFIG_ERROR: PCR_DEV_EXPOSE_EMAIL_CODE must not be enabled when NODE_ENV=production.",
    );
  }
  if (isFalsyEnvFlag(env.PCR_STOREKIT_JWS_VERIFY)) {
    throw new Error(
      "PRODUCTION_CONFIG_ERROR: PCR_STOREKIT_JWS_VERIFY cannot be disabled when NODE_ENV=production.",
    );
  }
}

function assertValidProductionSecret(
  envVarName: string,
  rawSecret: string | undefined,
  forbiddenDefaults: readonly string[],
): string {
  const trimmed = rawSecret?.trim() ?? "";
  if (trimmed.length < MIN_PRODUCTION_SECRET_CHARS) {
    throw new Error(
      `PRODUCTION_CONFIG_ERROR: Missing or too-short required secret ${envVarName} (min ${MIN_PRODUCTION_SECRET_CHARS} chars).`,
    );
  }
  if (forbiddenDefaults.includes(trimmed)) {
    throw new Error(
      `PRODUCTION_CONFIG_ERROR: ${envVarName} must not use a development default secret in production.`,
    );
  }
  return trimmed;
}

function resolveRegionSecretValue(params: {
  readonly env: NodeJS.ProcessEnv;
  readonly region: RegionCode;
  readonly activeRegion: RegionCode;
  readonly prefix: "PCR_AUTH_SECRET" | "PCR_HMAC_SECRET";
}): string | undefined {
  const scopedKey =
    params.region === "CN-Region" ? `${params.prefix}_CN` : `${params.prefix}_GLOBAL`;
  const scopedVal = params.env[scopedKey]?.trim();
  if (scopedVal) {
    return scopedVal;
  }
  if (params.region === params.activeRegion) {
    return params.env[params.prefix]?.trim();
  }
  return undefined;
}

function resolveProductionRegionalSecretMap(params: {
  readonly env: NodeJS.ProcessEnv;
  readonly activeRegion: RegionCode;
  readonly prefix: "PCR_AUTH_SECRET" | "PCR_HMAC_SECRET";
  readonly forbiddenDefaults: readonly string[];
}): Record<RegionCode, string> {
  const resolveFor = (region: RegionCode): string => {
    const raw = resolveRegionSecretValue({
      env: params.env,
      region,
      activeRegion: params.activeRegion,
      prefix: params.prefix,
    });
    const envName = region === "CN-Region" ? `${params.prefix}_CN` : `${params.prefix}_GLOBAL`;
    if (region === params.activeRegion) {
      return assertValidProductionSecret(envName, raw, params.forbiddenDefaults);
    }
    if (raw) {
      return assertValidProductionSecret(envName, raw, params.forbiddenDefaults);
    }
    return crypto.randomBytes(32).toString("hex");
  };
  return {
    "CN-Region": resolveFor("CN-Region"),
    "Global-Region": resolveFor("Global-Region"),
  };
}

function resolveDevRegionalSecretMap(params: {
  readonly env: NodeJS.ProcessEnv;
  readonly activeRegion: RegionCode;
  readonly prefix: "PCR_AUTH_SECRET" | "PCR_HMAC_SECRET";
  readonly defaults: Record<RegionCode, string>;
}): Record<RegionCode, string> {
  const cnVal = resolveRegionSecretValue({
    env: params.env,
    region: "CN-Region",
    activeRegion: params.activeRegion,
    prefix: params.prefix,
  });
  const globalVal = resolveRegionSecretValue({
    env: params.env,
    region: "Global-Region",
    activeRegion: params.activeRegion,
    prefix: params.prefix,
  });
  return {
    "CN-Region": cnVal || params.defaults["CN-Region"],
    "Global-Region": globalVal || params.defaults["Global-Region"],
  };
}

export function validateProductionStartupEnv(
  env: NodeJS.ProcessEnv = process.env,
): ValidatedServerConfig {
  const isProduction = (env.NODE_ENV?.trim().toLowerCase() ?? "") === "production";
  const deployRegion = resolveDeployRegionFromEnv(env, isProduction);
  const authDefaults = Object.values(DEFAULT_REGION_AUTH_SECRETS);
  const hmacDefaults = Object.values(DEFAULT_REGION_HMAC_SECRETS);

  if (isProduction) {
    assertProductionSafeToggles(env);
    const authSecrets = resolveProductionRegionalSecretMap({
      env,
      activeRegion: deployRegion,
      prefix: "PCR_AUTH_SECRET",
      forbiddenDefaults: authDefaults,
    });
    const hmacSecrets = resolveProductionRegionalSecretMap({
      env,
      activeRegion: deployRegion,
      prefix: "PCR_HMAC_SECRET",
      forbiddenDefaults: hmacDefaults,
    });
    const privateUrlSigningSecret = assertValidProductionSecret(
      "PCR_PRIVATE_URL_SIGNING_SECRET",
      env.PCR_PRIVATE_URL_SIGNING_SECRET ?? env.PCR_PRIVATE_CACHE_SECRET,
      [DEFAULT_PRIVATE_URL_SIGNING_SECRET],
    );
    return {
      isProduction: true,
      deployRegion,
      dynamicRegionRouting: false,
      enableOpsRoutes: false,
      enforceOidcSignature: true,
      enforceStoreKitJwsSignature: true,
      exposeDevVerificationCode: false,
      authSecrets,
      hmacSecrets,
      privateUrlSigningSecret,
    };
  }

  const oidcCfg = resolveOidcAuthRuntimeConfig(undefined, env);
  const storeKitCfg = resolveStoreKitBillingConfig(undefined, env);
  return {
    isProduction: false,
    deployRegion,
    dynamicRegionRouting: true,
    enableOpsRoutes: resolveOpsRoutesEnabledFromEnv(env),
    enforceOidcSignature: oidcCfg.enforceOidcSignature,
    enforceStoreKitJwsSignature: storeKitCfg.enforceJwsSignature,
    exposeDevVerificationCode: !isFalsyEnvFlag(env.PCR_DEV_EXPOSE_EMAIL_CODE),
    authSecrets: resolveDevRegionalSecretMap({
      env,
      activeRegion: deployRegion,
      prefix: "PCR_AUTH_SECRET",
      defaults: DEFAULT_REGION_AUTH_SECRETS,
    }),
    hmacSecrets: resolveDevRegionalSecretMap({
      env,
      activeRegion: deployRegion,
      prefix: "PCR_HMAC_SECRET",
      defaults: DEFAULT_REGION_HMAC_SECRETS,
    }),
    privateUrlSigningSecret:
      env.PCR_PRIVATE_URL_SIGNING_SECRET?.trim() || DEFAULT_PRIVATE_URL_SIGNING_SECRET,
  };
}

function resolveLockedProductionToggles(
  validated: ValidatedServerConfig,
  overrides: BffServerOptions["appConfigOverrides"],
): Pick<
  BffAppConfig,
  | "strictProductionFallback"
  | "exposeDevVerificationCode"
  | "enableOpsRoutes"
  | "oidcAuthConfig"
  | "storeKitBillingConfig"
> {
  if (validated.isProduction) {
    return {
      strictProductionFallback: true,
      exposeDevVerificationCode: false,
      enableOpsRoutes: false,
      oidcAuthConfig: {
        ...overrides?.oidcAuthConfig,
        enforceOidcSignature: true,
      },
      storeKitBillingConfig: {
        ...overrides?.storeKitBillingConfig,
        enforceJwsSignature: true,
      },
    };
  }
  return {
    strictProductionFallback: overrides?.strictProductionFallback ?? false,
    exposeDevVerificationCode:
      overrides?.exposeDevVerificationCode ?? validated.exposeDevVerificationCode,
    enableOpsRoutes: overrides?.enableOpsRoutes ?? validated.enableOpsRoutes,
    oidcAuthConfig: {
      ...overrides?.oidcAuthConfig,
      enforceOidcSignature:
        overrides?.oidcAuthConfig?.enforceOidcSignature ?? validated.enforceOidcSignature,
    },
    storeKitBillingConfig: {
      ...overrides?.storeKitBillingConfig,
      enforceJwsSignature:
        overrides?.storeKitBillingConfig?.enforceJwsSignature ??
        validated.enforceStoreKitJwsSignature,
    },
  };
}

function buildRuntimeConfigForServer(params: {
  readonly validated: ValidatedServerConfig;
  readonly options: BffServerOptions;
  readonly dataDir: string;
  readonly orchestratorUrl: string;
}): BffAppConfig {
  const { validated, options } = params;
  const overrides = options.appConfigOverrides;
  const lockedToggles = resolveLockedProductionToggles(validated, overrides);
  return {
    deployRegion: validated.deployRegion,
    authSecrets: validated.authSecrets,
    hmacSecrets: validated.hmacSecrets,
    privateUrlSigningSecret: validated.privateUrlSigningSecret,
    ...overrides,
    ...lockedToggles,
    dynamicRegionRouting: validated.dynamicRegionRouting,
    useRequestOriginForStreamUrls: true,
    dataDir: params.dataDir,
    orchestratorUrl: params.orchestratorUrl,
  };
}

export function createBffServer(options: BffServerOptions = {}): RunningBffServer {
  const env = options.env ?? process.env;
  const validated = validateProductionStartupEnv(env);
  const host = options.host ?? env.PCR_BFF_HOST ?? "127.0.0.1";
  const configuredPort = options.port ?? Number.parseInt(env.PCR_BFF_PORT ?? "8787", 10);
  const listenPort = Number.isFinite(configuredPort) && configuredPort >= 0 ? configuredPort : 8787;
  const dataDir = options.dataDir ?? env.PCR_BFF_DATA_DIR ?? DEFAULT_BFF_DATA_DIR;
  const orchestratorUrl =
    options.orchestratorUrl ?? env.PCR_ORCHESTRATOR_URL ?? "http://127.0.0.1:8788";

  const runtime = createBffRuntime(
    buildRuntimeConfigForServer({
      validated,
      options,
      dataDir,
      orchestratorUrl,
    }),
  );

  let boundPort = listenPort;

  const server = http.createServer(async (req, res) => {
    if (applyLocalCorsHeaders(req, res)) {
      return;
    }
    const abortController = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) {
        abortController.abort();
      }
    });

    try {
      const webReq = buildWebRequestFromNode(req, `${host}:${boundPort}`, abortController.signal);
      const webRes = await runtime.app.fetch(webReq);
      await dispatchWebResponseToNode(webRes, res);
    } catch {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            error_code: "INTERNAL_GATEWAY_ERROR",
            message: "Unexpected gateway transport error.",
            trace_id: "trc_gateway_err",
          }),
        );
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return {
    server,
    runtime,
    host,
    dataDir,
    orchestratorUrl,
    listen: () =>
      new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(listenPort, host, () => {
          server.removeListener("error", reject);
          const addr = server.address() as AddressInfo | null;
          boundPort = addr?.port ?? listenPort;
          resolve(boundPort);
        });
      }),
    getBoundPort: () => boundPort,
    close: async () => {
      await runtime.flushBackgroundTasks();
      await new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
      });
    },
  };
}

export async function startBffServerFromEnv(): Promise<RunningBffServer> {
  const instance = createBffServer();
  const actualPort = await instance.listen();
  console.log(
    `[@pcr/backend-bff] Dual-Region Gateway listening on http://${instance.host}:${actualPort} (dataDir=${instance.dataDir}, orchestrator=${instance.orchestratorUrl})`,
  );

  const shutdown = () => {
    void instance.close().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return instance;
}
