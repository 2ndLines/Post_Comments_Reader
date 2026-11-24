import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type BffAppConfig, type BffRuntime, createBffRuntime } from "./index";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BFF_DATA_DIR = path.resolve(THIS_DIR, "../.runtime-data");

export interface BffServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly dataDir?: string;
  readonly orchestratorUrl?: string;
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

export function createBffServer(options: BffServerOptions = {}): RunningBffServer {
  const host = options.host ?? process.env.PCR_BFF_HOST ?? "127.0.0.1";
  const configuredPort = options.port ?? Number.parseInt(process.env.PCR_BFF_PORT ?? "8787", 10);
  const listenPort = Number.isFinite(configuredPort) && configuredPort >= 0 ? configuredPort : 8787;
  const dataDir = options.dataDir ?? process.env.PCR_BFF_DATA_DIR ?? DEFAULT_BFF_DATA_DIR;
  const orchestratorUrl =
    options.orchestratorUrl ?? process.env.PCR_ORCHESTRATOR_URL ?? "http://127.0.0.1:8788";
  const envRegionRaw = process.env.PCR_DEPLOY_REGION?.trim();
  const envDeployRegion =
    envRegionRaw === "CN-Region" || envRegionRaw === "Global-Region" ? envRegionRaw : undefined;

  const runtime = createBffRuntime({
    ...(envDeployRegion ? { deployRegion: envDeployRegion } : {}),
    ...options.appConfigOverrides,
    dynamicRegionRouting: true,
    useRequestOriginForStreamUrls: true,
    dataDir,
    orchestratorUrl,
  });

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
