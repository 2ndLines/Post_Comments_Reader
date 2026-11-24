import type { TtsProtocolKind } from "../cloud/multi-vendor-tts";

export interface DiscoveredVoiceOption {
  readonly voice_id: string;
  readonly label: string;
  readonly lang?: string;
}

export interface VoiceDiscoveryInput {
  readonly protocol: TtsProtocolKind;
  readonly region: "CN-Region" | "Global-Region";
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly fetchImpl: typeof fetch;
}

export interface VoiceDiscoveryOutcome {
  readonly ok: boolean;
  readonly supported: boolean;
  readonly latency_ms: number;
  readonly voices: DiscoveredVoiceOption[];
  readonly notice: string;
  readonly error_detail?: string;
}

const PRIVATE_HOST_PATTERNS: readonly RegExp[] = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\./,
  /^\[?::1\]?$/,
  /^\[?fc/i,
  /^\[?fd/i,
  /\.local$/i,
];

function resolveSafeOrigin(rawBaseUrl: string, fallbackOrigin: string): string | null {
  const candidate = (rawBaseUrl.trim() || fallbackOrigin).replace(/^wss:\/\//i, "https://");
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) {
    return null;
  }
  return parsed.origin;
}

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asString(val: unknown): string {
  return typeof val === "string" ? val.trim() : "";
}

function dedupeVoices(items: readonly DiscoveredVoiceOption[]): DiscoveredVoiceOption[] {
  const seen = new Set<string>();
  const out: DiscoveredVoiceOption[] = [];
  for (const item of items) {
    const id = item.voice_id.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    out.push({
      voice_id: id,
      label: item.label.trim() || id,
      ...(item.lang?.trim() ? { lang: item.lang.trim() } : {}),
    });
  }
  return out;
}

function parseElevenLabsVoices(payload: unknown): DiscoveredVoiceOption[] {
  const root = asRecord(payload);
  const rawList = Array.isArray(root.voices) ? root.voices : [];
  const out: DiscoveredVoiceOption[] = [];
  for (const entry of rawList) {
    const rec = asRecord(entry);
    const id = asString(rec.voice_id);
    if (!id) continue;
    const name = asString(rec.name) || id;
    const labels = asRecord(rec.labels);
    const hints = [asString(labels.gender), asString(labels.accent)].filter(Boolean);
    const label = hints.length > 0 ? `${name} (${hints.join(" / ")})` : name;
    const lang = asString(labels.language);
    out.push({ voice_id: id, label, ...(lang ? { lang } : {}) });
  }
  return dedupeVoices(out);
}

async function fetchElevenLabsVoices(
  origin: string,
  apiKey: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; voices: DiscoveredVoiceOption[]; error?: string }> {
  const headers = { "xi-api-key": apiKey, Accept: "application/json" };
  let resp = await fetchImpl(`${origin}/v2/voices?page_size=100`, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (resp.status === 404 || resp.status === 405) {
    resp = await fetchImpl(`${origin}/v1/voices`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
  if (!resp.ok) {
    return { ok: false, voices: [], error: `ElevenLabs HTTP ${resp.status}` };
  }
  const json = (await resp.json()) as unknown;
  return { ok: true, voices: parseElevenLabsVoices(json) };
}

function extractMinimaxVoiceGroup(items: unknown, tag: string): DiscoveredVoiceOption[] {
  if (!Array.isArray(items)) return [];
  const out: DiscoveredVoiceOption[] = [];
  for (const item of items) {
    const rec = asRecord(item);
    const id = asString(rec.voice_id);
    if (!id) continue;
    const name = asString(rec.voice_name) || id;
    const label = tag ? `${name} · ${tag}` : name;
    out.push({ voice_id: id, label });
  }
  return out;
}

async function fetchMinimaxVoices(
  origin: string,
  apiKey: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; voices: DiscoveredVoiceOption[]; error?: string }> {
  const resp = await fetchImpl(`${origin}/v1/get_voice`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ voice_type: "all" }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    return { ok: false, voices: [], error: `MiniMax HTTP ${resp.status}` };
  }
  const root = asRecord((await resp.json()) as unknown);
  const baseResp = asRecord(root.base_resp);
  const statusCode = typeof baseResp.status_code === "number" ? baseResp.status_code : 0;
  if (statusCode !== 0) {
    return {
      ok: false,
      voices: [],
      error: `MiniMax 错误 (${statusCode}): ${asString(baseResp.status_msg) || "查询音色失败"}`,
    };
  }
  const merged = [
    ...extractMinimaxVoiceGroup(root.system_voice, "系统"),
    ...extractMinimaxVoiceGroup(root.voice_cloning, "复刻"),
    ...extractMinimaxVoiceGroup(root.voice_generation, "生成"),
  ];
  return { ok: true, voices: dedupeVoices(merged) };
}

function parseDashscopeCustomVoices(payload: unknown): DiscoveredVoiceOption[] {
  const root = asRecord(payload);
  const output = asRecord(root.output);
  const list = Array.isArray(output.voice_list) ? output.voice_list : [];
  const out: DiscoveredVoiceOption[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const id = asString(rec.voice) || asString(rec.voice_id);
    if (!id) continue;
    const targetModel = asString(rec.target_model);
    const label = targetModel ? `${id} (自定义 · ${targetModel})` : `${id} (自定义音色)`;
    out.push({ voice_id: id, label });
  }
  return dedupeVoices(out);
}

async function fetchDashscopeCustomVoices(
  origin: string,
  apiKey: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; voices: DiscoveredVoiceOption[]; error?: string }> {
  const resp = await fetchImpl(`${origin}/api/v1/services/audio/tts/customization`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "voice-enrollment",
      input: { action: "list_voice", page_index: 0, page_size: 50 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) {
    return { ok: false, voices: [], error: `DashScope HTTP ${resp.status}` };
  }
  const json = (await resp.json()) as unknown;
  const root = asRecord(json);
  const errCode = asString(root.code);
  if (errCode) {
    return {
      ok: false,
      voices: [],
      error: `DashScope (${errCode}): ${asString(root.message) || "查询自定义音色失败"}`,
    };
  }
  return { ok: true, voices: parseDashscopeCustomVoices(json) };
}

function buildUnsupportedProtocolOutcome(protocol: TtsProtocolKind): VoiceDiscoveryOutcome {
  if (protocol === "volcengine_http") {
    return {
      ok: true,
      supported: false,
      latency_ms: 0,
      voices: [],
      notice:
        "火山引擎音色列表需账号级 AK/SK 签名鉴权，暂不支持仅凭语音 Token 拉取，请使用预置或手动追加音色。",
    };
  }
  return {
    ok: true,
    supported: false,
    latency_ms: 0,
    voices: [],
    notice: "该语音协议未提供官方音色列表查询接口，请使用内置预置音色库或手动追加音色 ID。",
  };
}

function getFallbackOriginForProtocol(
  protocol: TtsProtocolKind,
  region: "CN-Region" | "Global-Region",
): string | null {
  if (protocol === "elevenlabs") return "https://api.elevenlabs.io";
  if (protocol === "minimax_t2a") {
    return region === "CN-Region" ? "https://api.minimaxi.com" : "https://api.minimax.io";
  }
  if (protocol === "dashscope_http_tts" || protocol === "dashscope_ws_tts") {
    return "https://dashscope.aliyuncs.com";
  }
  return null;
}

function dispatchProtocolVoiceFetch(
  protocol: TtsProtocolKind,
  origin: string,
  apiKey: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; voices: DiscoveredVoiceOption[]; error?: string }> {
  if (protocol === "elevenlabs") {
    return fetchElevenLabsVoices(origin, apiKey, timeoutMs, fetchImpl);
  }
  if (protocol === "minimax_t2a") {
    return fetchMinimaxVoices(origin, apiKey, timeoutMs, fetchImpl);
  }
  return fetchDashscopeCustomVoices(origin, apiKey, timeoutMs, fetchImpl);
}

function formatSuccessNotice(protocol: TtsProtocolKind, count: number): string {
  if (protocol === "dashscope_http_tts" || protocol === "dashscope_ws_tts") {
    return `已拉取账号下 ${count} 个自定义/复刻音色并合并（千问系统预置音色继续沿用预置库）。`;
  }
  return `已从接口同步 ${count} 个可用音色并持久化至本地模型库。`;
}

export async function discoverProviderVoices(
  input: VoiceDiscoveryInput,
): Promise<VoiceDiscoveryOutcome> {
  const fallbackOrigin = getFallbackOriginForProtocol(input.protocol, input.region);
  if (!fallbackOrigin) {
    return buildUnsupportedProtocolOutcome(input.protocol);
  }
  if (!input.apiKey.trim()) {
    return {
      ok: false,
      supported: true,
      latency_ms: 0,
      voices: [],
      notice: "",
      error_detail: "当前厂商尚未保存 API Key，无法查询远端音色。",
    };
  }
  const origin = resolveSafeOrigin(input.baseUrl, fallbackOrigin);
  if (!origin) {
    return {
      ok: false,
      supported: true,
      latency_ms: 0,
      voices: [],
      notice: "",
      error_detail: "接口地址不合法或指向受限内网地址，已拒绝发起远端查询。",
    };
  }

  const startedAt = Date.now();
  try {
    const res = await dispatchProtocolVoiceFetch(
      input.protocol,
      origin,
      input.apiKey,
      input.timeoutMs,
      input.fetchImpl,
    );
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!res.ok) {
      return {
        ok: false,
        supported: true,
        latency_ms: latencyMs,
        voices: [],
        notice: "",
        error_detail: res.error ?? "拉取音色列表失败",
      };
    }
    return {
      ok: true,
      supported: true,
      latency_ms: latencyMs,
      voices: res.voices,
      notice: formatSuccessNotice(input.protocol, res.voices.length),
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const msg = err instanceof Error ? err.message : "远端请求异常";
    return {
      ok: false,
      supported: true,
      latency_ms: latencyMs,
      voices: [],
      notice: "",
      error_detail: `音色列表拉取异常：${msg}`,
    };
  }
}

export function mergeVoiceLists(
  existing: readonly DiscoveredVoiceOption[],
  incoming: readonly DiscoveredVoiceOption[],
): DiscoveredVoiceOption[] {
  return dedupeVoices([...existing, ...incoming]);
}
