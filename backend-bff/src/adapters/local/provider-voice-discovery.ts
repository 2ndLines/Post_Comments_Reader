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
  readonly modelId?: string;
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

const QWEN_AUDIO_TTS_DOC_URL =
  "https://platform.qianwenai.com/docs/developer-guides/speech/voice-list/qwen-audio-tts";
const QWEN_TTS_DOC_URL =
  "https://platform.qianwenai.com/docs/developer-guides/speech/voice-list/qwen-tts";

const STATIC_SYSTEM_VOICES_BY_PROTOCOL: Readonly<
  Partial<Record<TtsProtocolKind, readonly DiscoveredVoiceOption[]>>
> = {
  openai_speech: [
    { voice_id: "alloy", label: "alloy (Balanced)", lang: "en-US" },
    { voice_id: "ash", label: "ash (Clear)", lang: "en-US" },
    { voice_id: "ballad", label: "ballad (Warm)", lang: "en-US" },
    { voice_id: "coral", label: "coral (Friendly)", lang: "en-US" },
    { voice_id: "echo", label: "echo (Steady)", lang: "en-US" },
    { voice_id: "fable", label: "fable (Expressive)", lang: "en-US" },
    { voice_id: "nova", label: "nova (Bright)", lang: "en-US" },
    { voice_id: "onyx", label: "onyx (Deep)", lang: "en-US" },
    { voice_id: "sage", label: "sage (Calm)", lang: "en-US" },
    { voice_id: "shimmer", label: "shimmer (Soft)", lang: "en-US" },
    { voice_id: "verse", label: "verse (Versatile)", lang: "en-US" },
  ],
  gemini_tts: [
    { voice_id: "Zephyr", label: "Zephyr (Bright)", lang: "en-US" },
    { voice_id: "Puck", label: "Puck (Upbeat)", lang: "en-US" },
    { voice_id: "Charon", label: "Charon (Informative)", lang: "en-US" },
    { voice_id: "Kore", label: "Kore (Firm)", lang: "en-US" },
    { voice_id: "Fenrir", label: "Fenrir (Excitable)", lang: "en-US" },
    { voice_id: "Leda", label: "Leda (Youthful)", lang: "en-US" },
    { voice_id: "Orus", label: "Orus (Firm)", lang: "en-US" },
    { voice_id: "Aoede", label: "Aoede (Breezy)", lang: "en-US" },
    { voice_id: "Callirrhoe", label: "Callirrhoe (Easy-going)", lang: "en-US" },
    { voice_id: "Autonoe", label: "Autonoe (Bright)", lang: "en-US" },
    { voice_id: "Enceladus", label: "Enceladus (Breathy)", lang: "en-US" },
    { voice_id: "Iapetus", label: "Iapetus (Clear)", lang: "en-US" },
    { voice_id: "Umbriel", label: "Umbriel (Easy-going)", lang: "en-US" },
    { voice_id: "Algieba", label: "Algieba (Smooth)", lang: "en-US" },
    { voice_id: "Despina", label: "Despina (Smooth)", lang: "en-US" },
    { voice_id: "Erinome", label: "Erinome (Clear)", lang: "en-US" },
    { voice_id: "Sulafat", label: "Sulafat (Warm)", lang: "en-US" },
  ],
  deepseek_tts: [
    { voice_id: "stella", label: "stella (女声 · 默认)", lang: "zh-CN" },
    { voice_id: "tide", label: "tide (男声 · 沉稳)", lang: "zh-CN" },
  ],
  volcengine_http: [
    { voice_id: "BV001_streaming", label: "通用女声 (BV001)", lang: "zh-CN" },
    { voice_id: "BV002_streaming", label: "通用男声 (BV002)", lang: "zh-CN" },
    { voice_id: "BV700_streaming", label: "灿灿播客腔 (BV700)", lang: "zh-CN" },
    { voice_id: "BV102_streaming", label: "儒雅青年 (BV102)", lang: "zh-CN" },
  ],
};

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

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\u200b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTableCells(rowHtml: string): string[] {
  const cells: string[] = [];
  const regex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
  let match = regex.exec(rowHtml);
  while (match !== null) {
    cells.push(stripHtmlTags(match[1] ?? ""));
    match = regex.exec(rowHtml);
  }
  return cells;
}

function parseQwenAudioTtsRow(cells: readonly string[]): DiscoveredVoiceOption | null {
  const joined = cells.slice(0, 2).join(" ");
  const idMatch = /voice\s*参数\s*[:：]\s*([A-Za-z0-9_.-]+)/i.exec(joined);
  const voiceId = idMatch?.[1]?.trim() ?? "";
  if (!voiceId) {
    return null;
  }
  const nameMatch = /名称\s*[:：]\s*([^\s:：]+?)(?=\s+voice|\s+特质|$)/i.exec(joined);
  const name = nameMatch?.[1]?.trim() || voiceId;
  const genderCell = cells.length >= 2 && /^(男|女)$/.test(cells[1] ?? "") ? cells[1] : "";
  const genderInline = /性别\s*[:：]\s*(男|女)/.exec(joined)?.[1] ?? "";
  const gender = genderCell || genderInline;
  const label = gender ? `${name} (${gender})` : name;
  return { voice_id: voiceId, label, lang: "zh-CN" };
}

export function parseQwenAudioTtsDocHtml(html: string, modelId: string): DiscoveredVoiceOption[] {
  const normalizedTarget = modelId.trim().toLowerCase();
  const sections = html.split(/(<h3[^>]*>[\s\S]*?<\/h3>)/i);
  const collected: DiscoveredVoiceOption[] = [];
  for (let i = 1; i < sections.length; i += 2) {
    const heading = stripHtmlTags(sections[i] ?? "").toLowerCase();
    const body = sections[i + 1] ?? "";
    const matchesTarget =
      !normalizedTarget ||
      heading === normalizedTarget ||
      normalizedTarget.startsWith(heading) ||
      heading.startsWith(normalizedTarget);
    if (!matchesTarget) {
      continue;
    }
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch = rowRegex.exec(body);
    while (rowMatch !== null) {
      const parsed = parseQwenAudioTtsRow(extractTableCells(rowMatch[1] ?? ""));
      if (parsed) {
        collected.push(parsed);
      }
      rowMatch = rowRegex.exec(body);
    }
  }
  return dedupeVoices(collected);
}

function matchesQwen3ModelColumn(modelCell: string, targetModel: string): boolean {
  if (!targetModel) {
    return true;
  }
  const cellLower = modelCell.toLowerCase();
  const targetLower = targetModel.trim().toLowerCase();
  if (targetLower.includes("realtime")) {
    return cellLower.includes("realtime");
  }
  if (cellLower.includes("realtime")) {
    return false;
  }
  return cellLower.includes(targetLower) || cellLower.includes("qwen3-tts-flash");
}

export function parseQwen3TtsDocHtml(html: string, modelId: string): DiscoveredVoiceOption[] {
  const collected: DiscoveredVoiceOption[] = [];
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch = rowRegex.exec(html);
  while (rowMatch !== null) {
    const cells = extractTableCells(rowMatch[1] ?? "");
    const voiceId = cells[0]?.trim() ?? "";
    const desc = cells[1] ?? "";
    const modelCol = cells[3] ?? "";
    if (
      cells.length >= 4 &&
      /^[A-Za-z][A-Za-z0-9 _-]{1,40}$/.test(voiceId) &&
      matchesQwen3ModelColumn(modelCol, modelId)
    ) {
      const cleanDesc = desc.replace(/^描述\s*[:：]\s*/, "").slice(0, 36);
      const label = cleanDesc ? `${voiceId} (${cleanDesc})` : voiceId;
      collected.push({ voice_id: voiceId, label, lang: "zh-CN" });
    }
    rowMatch = rowRegex.exec(html);
  }
  return dedupeVoices(collected);
}

async function fetchQwenSystemVoicesFromDocs(
  modelId: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<DiscoveredVoiceOption[]> {
  const lower = modelId.trim().toLowerCase();
  const isAudioSeries = lower.startsWith("qwen-audio");
  const docUrl = isAudioSeries ? QWEN_AUDIO_TTS_DOC_URL : QWEN_TTS_DOC_URL;
  try {
    const resp = await fetchImpl(docUrl, {
      method: "GET",
      headers: { Accept: "text/html", "User-Agent": "PostCommentsReader/1.0" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      return [];
    }
    const html = await resp.text();
    return isAudioSeries
      ? parseQwenAudioTtsDocHtml(html, lower)
      : parseQwen3TtsDocHtml(html, lower);
  } catch {
    return [];
  }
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
  try {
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
  } catch (err) {
    const msg = err instanceof Error ? err.message : "自定义音色查询失败";
    return { ok: false, voices: [], error: msg };
  }
}

async function discoverDashscopeAllVoices(
  origin: string,
  input: VoiceDiscoveryInput,
): Promise<{ ok: boolean; voices: DiscoveredVoiceOption[]; notice: string; error?: string }> {
  const modelId = input.modelId?.trim() ?? "";
  const [systemVoices, customRes] = await Promise.all([
    fetchQwenSystemVoicesFromDocs(modelId, input.timeoutMs, input.fetchImpl),
    fetchDashscopeCustomVoices(origin, input.apiKey, input.timeoutMs, input.fetchImpl),
  ]);
  const combined = dedupeVoices([...systemVoices, ...customRes.voices]);
  if (combined.length === 0 && !customRes.ok) {
    return {
      ok: false,
      voices: [],
      notice: "",
      error: customRes.error ?? "拉取千问音色列表失败",
    };
  }
  const customNote = customRes.ok
    ? `及 ${customRes.voices.length} 个账号自定义音色`
    : "（账号自定义音色暂未返回）";
  return {
    ok: true,
    voices: combined,
    notice: `已同步 ${systemVoices.length} 个官方系统音色${customNote}，共 ${combined.length} 个音色并持久化。`,
  };
}

function buildStaticCatalogOutcome(protocol: TtsProtocolKind): VoiceDiscoveryOutcome {
  const voices = [...(STATIC_SYSTEM_VOICES_BY_PROTOCOL[protocol] ?? [])];
  const note =
    protocol === "volcengine_http"
      ? `已加载 ${voices.length} 个系统预置音色（火山引擎远端音色接口需账号级 AK/SK 签名，暂不支持仅凭 Token 拉取）。`
      : `已加载 ${voices.length} 个官方系统预置音色（该协议未提供远端查询 API，已同步全量预置清单）。`;
  return {
    ok: true,
    supported: true,
    latency_ms: 0,
    voices,
    notice: note,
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
    return "https://maas.qianwenaiapi.com";
  }
  return null;
}

async function runRemoteVoiceDiscovery(
  origin: string,
  input: VoiceDiscoveryInput,
): Promise<Omit<VoiceDiscoveryOutcome, "latency_ms">> {
  if (input.protocol === "dashscope_http_tts" || input.protocol === "dashscope_ws_tts") {
    const ds = await discoverDashscopeAllVoices(origin, input);
    return {
      ok: ds.ok,
      supported: true,
      voices: ds.voices,
      notice: ds.notice,
      ...(ds.error ? { error_detail: ds.error } : {}),
    };
  }
  const res =
    input.protocol === "elevenlabs"
      ? await fetchElevenLabsVoices(origin, input.apiKey, input.timeoutMs, input.fetchImpl)
      : await fetchMinimaxVoices(origin, input.apiKey, input.timeoutMs, input.fetchImpl);
  if (!res.ok) {
    return {
      ok: false,
      supported: true,
      voices: [],
      notice: "",
      error_detail: res.error ?? "拉取音色列表失败",
    };
  }
  return {
    ok: true,
    supported: true,
    voices: res.voices,
    notice: `已从接口同步 ${res.voices.length} 个系统及自定义音色并持久化至本地模型库。`,
  };
}

export async function discoverProviderVoices(
  input: VoiceDiscoveryInput,
): Promise<VoiceDiscoveryOutcome> {
  const fallbackOrigin = getFallbackOriginForProtocol(input.protocol, input.region);
  if (!fallbackOrigin) {
    return buildStaticCatalogOutcome(input.protocol);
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
    const outcome = await runRemoteVoiceDiscovery(origin, input);
    return { ...outcome, latency_ms: Math.max(1, Date.now() - startedAt) };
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
