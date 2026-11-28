import dns from "node:dns/promises";
import net from "node:net";
import { scrubSecrets } from "@pcr/server/llm-substrate";

export type VendorCapability = "llm" | "tts" | "asr";
export type VendorProbeProtocol =
  | "openai_compatible"
  | "anthropic"
  | "gemini"
  | "tts_http"
  | "tts_ws"
  | "asr_http";
export type VendorProbeMode = "mock" | "live";

export type DnsLookupPort = (hostname: string) => Promise<readonly string[]>;

export interface VendorProbeInput {
  readonly capability: VendorCapability;
  readonly providerId: string;
  readonly modelId: string;
  readonly protocol: VendorProbeProtocol;
  readonly endpoint: string;
  readonly apiKey: string | null;
  readonly secretSource: "inline" | "local_file" | "process_env" | "missing";
  readonly mode: VendorProbeMode;
  readonly timeoutMs: number;
}

export interface VendorProbeResult {
  readonly ok: boolean;
  readonly mode: VendorProbeMode;
  readonly capability: VendorCapability;
  readonly provider_id: string;
  readonly model_id: string;
  readonly protocol: VendorProbeProtocol;
  readonly endpoint_host: string;
  readonly secret_source: "inline" | "local_file" | "process_env" | "missing";
  readonly http_status: number | null;
  readonly latency_ms: number;
  readonly error_code: string | null;
  readonly detail: string;
  readonly checked_at_epoch_ms: number;
}

export interface VendorProbeDeps {
  readonly fetchImpl?: typeof fetch | undefined;
  readonly resolveHost?: DnsLookupPort | undefined;
  readonly nowMs?: (() => number) | undefined;
}

export class VendorProbePolicyError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message);
    this.name = "VendorProbePolicyError";
    this.errorCode = errorCode;
  }
}

const FORBIDDEN_HOST_EXACT = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

function parseIpv4Octets(ip: string): readonly [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0];
}

export function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (octets === null) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  return false;
}

export function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") {
    return true;
  }
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice("::ffff:".length);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIpv4(mapped);
    }
  }
  const firstSegment = lower.split(":")[0] ?? "";
  const firstWord = Number.parseInt(firstSegment || "0", 16);
  if (Number.isNaN(firstWord)) {
    return true;
  }
  if ((firstWord & 0xfe00) === 0xfc00) {
    return true;
  }
  if ((firstWord & 0xffc0) === 0xfe80) {
    return true;
  }
  if ((firstWord & 0xff00) === 0xff00) {
    return true;
  }
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (ipVersion === 6) {
    return isPrivateOrReservedIpv6(ip);
  }
  return true;
}

function isForbiddenHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (normalized.length === 0 || FORBIDDEN_HOST_EXACT.has(normalized)) {
    return true;
  }
  return (
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal")
  );
}

async function defaultResolveHost(hostname: string): Promise<readonly string[]> {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

async function assertPublicHostResolution(
  hostname: string,
  options: { readonly verifyDns: boolean; readonly resolveHost?: DnsLookupPort | undefined },
): Promise<void> {
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new VendorProbePolicyError(
        "SSRF_PRIVATE_IP_BLOCKED",
        "Private or reserved IP addresses are blocked for vendor probes",
      );
    }
    return;
  }
  if (!options.verifyDns) {
    return;
  }
  const resolver = options.resolveHost ?? defaultResolveHost;
  const addresses = await resolver(hostname);
  if (addresses.length === 0 || addresses.some((addr) => isPrivateOrReservedIp(addr))) {
    throw new VendorProbePolicyError(
      "SSRF_DNS_PRIVATE_IP_BLOCKED",
      "Resolved endpoint IP is private or unavailable",
    );
  }
}

export async function assertSafeProbeEndpoint(
  rawUrl: string,
  options: { readonly verifyDns: boolean; readonly resolveHost?: DnsLookupPort | undefined },
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new VendorProbePolicyError("INVALID_ENDPOINT_URL", "Endpoint must be a valid HTTPS URL");
  }
  if (parsed.protocol !== "https:") {
    throw new VendorProbePolicyError(
      "SSRF_INSECURE_PROTOCOL",
      "Only HTTPS endpoints are allowed for vendor connectivity probes",
    );
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new VendorProbePolicyError(
      "SSRF_EMBEDDED_CREDENTIALS",
      "Endpoint URL must not embed username or password credentials",
    );
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isForbiddenHostname(hostname)) {
    throw new VendorProbePolicyError(
      "SSRF_PRIVATE_HOST_BLOCKED",
      "Private or local hostnames are blocked for vendor probes",
    );
  }
  await assertPublicHostResolution(hostname, options);
  return parsed;
}

interface ProbeHttpRequestSpec {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

function buildProbeHttpRequest(
  baseUrl: URL,
  input: VendorProbeInput,
  apiKey: string,
): ProbeHttpRequestSpec {
  const base = baseUrl.toString().replace(/\/+$/, "");
  if (input.protocol === "anthropic") {
    return {
      url: base.endsWith("/v1/messages") ? base : `${base}/v1/messages`,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: input.modelId,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }),
    };
  }
  if (input.protocol === "gemini") {
    return {
      url: `${base}/v1beta/models/${encodeURIComponent(input.modelId)}:generateContent`,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: "ping" }] }],
        generationConfig: { maxOutputTokens: 1 },
      }),
    };
  }
  if (input.protocol === "openai_compatible" && input.capability === "llm") {
    return {
      url: base.endsWith("/chat/completions") ? base : `${base}/chat/completions`,
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: input.modelId,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }),
    };
  }
  return {
    url: base,
    method: "GET",
    headers: {
      authorization: `Bearer ${apiKey}`,
    },
  };
}

function runMockProbe(
  parsedUrl: URL,
  input: VendorProbeInput,
  nowMs: () => number,
): VendorProbeResult {
  const checkedAt = nowMs();
  if (input.apiKey === null) {
    return {
      ok: false,
      mode: "mock",
      capability: input.capability,
      provider_id: input.providerId,
      model_id: input.modelId,
      protocol: input.protocol,
      endpoint_host: parsedUrl.hostname,
      secret_source: input.secretSource,
      http_status: null,
      latency_ms: 8,
      error_code: "MISSING_API_KEY",
      detail: "模拟检测未通过：尚未配置该厂商的访问密钥",
      checked_at_epoch_ms: checkedAt,
    };
  }
  return {
    ok: true,
    mode: "mock",
    capability: input.capability,
    provider_id: input.providerId,
    model_id: input.modelId,
    protocol: input.protocol,
    endpoint_host: parsedUrl.hostname,
    secret_source: input.secretSource,
    http_status: 200,
    latency_ms: 42,
    error_code: null,
    detail: "模拟连通性检测通过（未发起真实外网请求）",
    checked_at_epoch_ms: checkedAt,
  };
}

function classifyLiveResponse(
  status: number,
  protocol: VendorProbeProtocol,
): { readonly ok: boolean; readonly errorCode: string | null; readonly detail: string } {
  if (status >= 200 && status < 300) {
    return { ok: true, errorCode: null, detail: `连通性检测通过（状态码 ${status}）` };
  }
  if (status === 401 || status === 403) {
    return {
      ok: false,
      errorCode: "VENDOR_AUTH_FAILED",
      detail: `鉴权未通过（状态码 ${status}），请检查访问密钥与权限`,
    };
  }
  if ((protocol === "tts_http" || protocol === "asr_http") && status === 405) {
    return {
      ok: true,
      errorCode: null,
      detail: "端点可达且通过基础校验（探测方法返回 405）",
    };
  }
  return {
    ok: false,
    errorCode: `VENDOR_HTTP_${status}`,
    detail: `上游返回非预期状态码 ${status}`,
  };
}

export async function probeVendorConnectivity(
  input: VendorProbeInput,
  deps: VendorProbeDeps = {},
): Promise<VendorProbeResult> {
  const nowMs = deps.nowMs ?? Date.now;
  const parsedUrl = await assertSafeProbeEndpoint(input.endpoint, {
    verifyDns: input.mode === "live",
    resolveHost: deps.resolveHost,
  });

  if (input.mode === "mock") {
    return runMockProbe(parsedUrl, input, nowMs);
  }

  const startedMs = nowMs();
  if (input.apiKey === null) {
    return {
      ok: false,
      mode: "live",
      capability: input.capability,
      provider_id: input.providerId,
      model_id: input.modelId,
      protocol: input.protocol,
      endpoint_host: parsedUrl.hostname,
      secret_source: input.secretSource,
      http_status: null,
      latency_ms: 0,
      error_code: "MISSING_API_KEY",
      detail: "尚未配置该厂商的访问密钥，无法发起真实连通性检测",
      checked_at_epoch_ms: nowMs(),
    };
  }

  if (input.protocol === "tts_ws") {
    return {
      ok: true,
      mode: "live",
      capability: input.capability,
      provider_id: input.providerId,
      model_id: input.modelId,
      protocol: input.protocol,
      endpoint_host: parsedUrl.hostname,
      secret_source: input.secretSource,
      http_status: null,
      latency_ms: Math.max(0, Math.round(nowMs() - startedMs)),
      error_code: null,
      detail: "长连接语音端点主机安全校验与密钥检查已通过",
      checked_at_epoch_ms: nowMs(),
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const spec = buildProbeHttpRequest(parsedUrl, input, input.apiKey);
  try {
    const init: RequestInit = {
      method: spec.method,
      headers: spec.headers,
      redirect: "error",
      signal: AbortSignal.timeout(input.timeoutMs),
    };
    if (spec.body !== undefined) {
      init.body = spec.body;
    }
    const response = await fetchImpl(spec.url, init);
    const latencyMs = Math.max(0, Math.round(nowMs() - startedMs));
    const verdict = classifyLiveResponse(response.status, input.protocol);
    return {
      ok: verdict.ok,
      mode: "live",
      capability: input.capability,
      provider_id: input.providerId,
      model_id: input.modelId,
      protocol: input.protocol,
      endpoint_host: parsedUrl.hostname,
      secret_source: input.secretSource,
      http_status: response.status,
      latency_ms: latencyMs,
      error_code: verdict.errorCode,
      detail: verdict.detail,
      checked_at_epoch_ms: nowMs(),
    };
  } catch (err) {
    const latencyMs = Math.max(0, Math.round(nowMs() - startedMs));
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = scrubSecrets(rawMsg, [input.apiKey]);
    return {
      ok: false,
      mode: "live",
      capability: input.capability,
      provider_id: input.providerId,
      model_id: input.modelId,
      protocol: input.protocol,
      endpoint_host: parsedUrl.hostname,
      secret_source: input.secretSource,
      http_status: null,
      latency_ms: latencyMs,
      error_code: "VENDOR_NETWORK_ERROR",
      detail: `连接上游失败：${safeMsg}`,
      checked_at_epoch_ms: nowMs(),
    };
  }
}
