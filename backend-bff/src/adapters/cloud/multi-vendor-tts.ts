import { synthesizeDeterministicPcmWav, synthesizeSilentPcmWav } from "../../domain/audio-format";
import type { RegionCode, SubscriptionTier } from "../../domain/contracts";
import { bytesToHex, hexToBytes, sha256BytesSync } from "../../domain/sha256";
import {
  type TtsBillingConfig,
  type VendorRegionScope,
  computeTtsSliceCost,
  vendorRegionMatches,
} from "../../domain/tts-pricing";
import { sanitizeTtsInputText } from "../../domain/tts-sanitizer";
import { type HedgedTtsConfig, HedgedTtsGateway } from "../../pipeline/hedged-tts";
import type { ObservabilityPort, TtsProviderPort, TtsSynthesisChunk } from "../../ports";

export type TtsProtocolKind =
  | "openai_speech"
  | "elevenlabs"
  | "volcengine_http"
  | "minimax_t2a"
  | "deepseek_tts"
  | "gemini_tts"
  | "dashscope_ws_tts"
  | "dashscope_http_tts";

export interface TtsWebSocketLike {
  binaryType: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (ev: { readonly data: unknown }) => void): void;
  addEventListener(type: "error", listener: (ev: unknown) => void): void;
  addEventListener(
    type: "close",
    listener: (ev: { readonly code?: number; readonly reason?: string }) => void,
  ): void;
}

export type TtsWebSocketFactory = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => TtsWebSocketLike;

export interface CloudTtsVendorConfig {
  readonly id: string;
  readonly displayName: string;
  readonly region: VendorRegionScope;
  readonly protocol: TtsProtocolKind;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly appId?: string;
  readonly groupId?: string;
  readonly modelId: string;
  readonly enabled: boolean;
  readonly priority: number;
  readonly voiceMap: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly supportedLanguages?: readonly string[];
  readonly billing?: TtsBillingConfig;
}

export interface RedactedTtsVendorStatus {
  readonly id: string;
  readonly displayName: string;
  readonly region: VendorRegionScope;
  readonly protocol: TtsProtocolKind;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly enabled: boolean;
  readonly priority: number;
  readonly hasApiKey: boolean;
  readonly maskedKeyPreview: string;
  readonly hasAppId: boolean;
  readonly hasGroupId: boolean;
  readonly voiceSlots: readonly string[];
}

export interface TtsRouteCandidateAudit {
  readonly id: string;
  readonly region: VendorRegionScope;
  readonly eligible: boolean;
  readonly reason: string;
}

export interface TtsRouteExplanation {
  readonly selectedProviderId: string;
  readonly secondaryProviderId: string;
  readonly routeReason: string;
  readonly strictRegion: RegionCode;
  readonly candidatesConsidered: readonly TtsRouteCandidateAudit[];
}

export interface TtsRouteSelectionInput {
  readonly deployRegion: RegionCode;
  readonly tier: SubscriptionTier;
  readonly targetLang: string;
  readonly usdToCnyRate?: number;
  readonly overrideOsProvider?: TtsProviderPort;
  readonly fallbackProvider: TtsProviderPort;
}

export interface ResolvedTtsRoute {
  readonly primary: TtsProviderPort;
  readonly secondary: TtsProviderPort;
  readonly explanation: TtsRouteExplanation;
}

interface ProtocolHttpSpec {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly responseMode:
    | "binary"
    | "volcengine_json"
    | "minimax_json"
    | "gemini_interactions_json"
    | "dashscope_http_json";
}

const DEFAULT_VOICE_BY_PROTOCOL: Readonly<Record<TtsProtocolKind, string>> = {
  openai_speech: "alloy",
  elevenlabs: "21m00Tcm4TlvDq8ikWAM",
  volcengine_http: "BV001_streaming",
  minimax_t2a: "male-qn-qingse",
  deepseek_tts: "stella",
  gemini_tts: "Kore",
  dashscope_ws_tts: "longanhuan_v3.1",
  dashscope_http_tts: "Cherry",
};

const DEFAULT_TIMEOUT_MS = 12_000;
const MIN_DURATION_MS = 800;
const MAX_DURATION_MS = 45_000;

export function maskSecretPreview(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed.length <= 4) {
    return "****";
  }
  return `***${trimmed.slice(-4)}`;
}

export function redactTtsVendorConfig(config: CloudTtsVendorConfig): RedactedTtsVendorStatus {
  return {
    id: config.id,
    displayName: config.displayName,
    region: config.region,
    protocol: config.protocol,
    baseUrl: config.baseUrl,
    modelId: config.modelId,
    enabled: config.enabled,
    priority: config.priority,
    hasApiKey: config.apiKey.trim().length > 0,
    maskedKeyPreview: maskSecretPreview(config.apiKey),
    hasAppId: Boolean(config.appId?.trim()),
    hasGroupId: Boolean(config.groupId?.trim()),
    voiceSlots: Object.keys(config.voiceMap).sort(),
  };
}

export function resolveVendorVoiceId(
  voiceMap: Readonly<Record<string, string>>,
  voiceSlot: string,
  targetLang: string,
  protocol: TtsProtocolKind,
): string {
  const langScoped = voiceMap[`${targetLang}:${voiceSlot}`];
  if (langScoped && langScoped.trim().length > 0) {
    return langScoped.trim();
  }
  const slotScoped = voiceMap[voiceSlot];
  if (slotScoped && slotScoped.trim().length > 0) {
    return slotScoped.trim();
  }
  const fallbackDefault = voiceMap.default;
  if (fallbackDefault && fallbackDefault.trim().length > 0) {
    return fallbackDefault.trim();
  }
  return DEFAULT_VOICE_BY_PROTOCOL[protocol];
}

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

function stripUrlSuffix(baseUrl: string, suffixes: readonly string[]): string {
  for (const suffix of suffixes) {
    if (baseUrl.endsWith(suffix)) {
      return baseUrl.slice(0, -suffix.length);
    }
  }
  return baseUrl;
}

function mapTargetLangToDashscopeLanguageType(targetLang: string): string {
  const lower = targetLang.trim().toLowerCase();
  if (lower.startsWith("zh")) return "Chinese";
  if (lower.startsWith("en")) return "English";
  if (lower.startsWith("ja")) return "Japanese";
  if (lower.startsWith("ko")) return "Korean";
  if (lower.startsWith("es")) return "Spanish";
  if (lower.startsWith("fr")) return "French";
  if (lower.startsWith("de")) return "German";
  if (lower.startsWith("pt")) return "Portuguese";
  if (lower.startsWith("it")) return "Italian";
  if (lower.startsWith("ru")) return "Russian";
  return "Auto";
}

function mapTargetLangToLanguageHint(targetLang: string): string | null {
  const lower = targetLang.trim().toLowerCase();
  if (lower.startsWith("zh")) return "zh";
  if (lower.startsWith("en")) return "en";
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("ko")) return "ko";
  if (lower.startsWith("es")) return "es";
  if (lower.startsWith("fr")) return "fr";
  if (lower.startsWith("de")) return "de";
  if (lower.startsWith("pt")) return "pt";
  if (lower.startsWith("it")) return "it";
  if (lower.startsWith("ru")) return "ru";
  return null;
}

function isSpeechSynthesizerModel(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  return lower.startsWith("qwen-audio") || lower.startsWith("cosyvoice");
}

function resolveDashscopeHttpEndpoint(
  rawBaseUrl: string,
  modelId: string,
): { readonly url: string; readonly mode: "speech_synthesizer" | "multimodal_generation" } {
  const normalized = normalizeBaseUrl(rawBaseUrl);
  if (normalized.endsWith("/services/audio/tts/SpeechSynthesizer")) {
    return { url: normalized, mode: "speech_synthesizer" };
  }
  if (normalized.endsWith("/services/aigc/multimodal-generation/generation")) {
    return { url: normalized, mode: "multimodal_generation" };
  }
  const root = stripUrlSuffix(normalized, ["/compatible-mode/v1", "/api/v1", "/v1"]);
  if (isSpeechSynthesizerModel(modelId)) {
    return {
      url: `${root}/api/v1/services/audio/tts/SpeechSynthesizer`,
      mode: "speech_synthesizer",
    };
  }
  return {
    url: `${root}/api/v1/services/aigc/multimodal-generation/generation`,
    mode: "multimodal_generation",
  };
}

function buildDashscopeHttpSpec(
  config: CloudTtsVendorConfig,
  voiceId: string,
  text: string,
  targetLang: string,
): ProtocolHttpSpec {
  const resolved = resolveDashscopeHttpEndpoint(config.baseUrl, config.modelId);
  const headers = {
    Authorization: `Bearer ${config.apiKey.trim()}`,
    "Content-Type": "application/json",
  };
  if (resolved.mode === "speech_synthesizer") {
    const input: Record<string, unknown> = {
      text,
      voice: voiceId,
      format: "mp3",
      sample_rate: 24_000,
      enable_markdown_filter: true,
    };
    if (config.modelId.trim().toLowerCase().includes("qwen-audio-3.1-tts-flash")) {
      const hint = mapTargetLangToLanguageHint(targetLang);
      if (hint) {
        input.language_hints = [hint];
      }
    }
    return {
      url: resolved.url,
      headers,
      body: JSON.stringify({ model: config.modelId, input }),
      responseMode: "dashscope_http_json",
    };
  }
  return {
    url: resolved.url,
    headers,
    body: JSON.stringify({
      model: config.modelId,
      input: {
        text,
        voice: voiceId,
        language_type: mapTargetLangToDashscopeLanguageType(targetLang),
      },
    }),
    responseMode: "dashscope_http_json",
  };
}

function buildProtocolHttpSpec(
  config: CloudTtsVendorConfig,
  voiceId: string,
  text: string,
  ephemeralTaskId: string,
  targetLang: string,
): ProtocolHttpSpec {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const apiKey = config.apiKey.trim();

  if (config.protocol === "openai_speech") {
    return {
      url: `${baseUrl}/audio/speech`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.modelId,
        input: text,
        voice: voiceId,
        response_format: "mp3",
      }),
      responseMode: "binary",
    };
  }

  if (config.protocol === "elevenlabs") {
    return {
      url: `${baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: config.modelId,
      }),
      responseMode: "binary",
    };
  }

  if (config.protocol === "volcengine_http") {
    return {
      url: `${baseUrl}/api/v1/tts`,
      headers: {
        Authorization: `Bearer;${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        app: {
          appid: config.appId?.trim() || "default_app",
          token: "access_token",
          cluster: "volcano_tts",
        },
        user: {
          uid: ephemeralTaskId,
        },
        audio: {
          voice_type: voiceId,
          encoding: "mp3",
          speed_ratio: 1.0,
        },
        request: {
          reqid: ephemeralTaskId,
          text,
          operation: "query",
        },
      }),
      responseMode: "volcengine_json",
    };
  }

  if (config.protocol === "deepseek_tts") {
    const rootUrl = stripUrlSuffix(baseUrl, ["/v1/tools/tts", "/v1"]);
    return {
      url: `${rootUrl}/v1/tools/tts`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text,
        voice_id: voiceId,
        format: "wav",
        filter_markdown: true,
      }),
      responseMode: "binary",
    };
  }

  if (config.protocol === "gemini_tts") {
    const rootUrl = stripUrlSuffix(baseUrl, [
      "/v1beta/interactions",
      "/v1/interactions",
      "/v1beta",
      "/v1",
    ]);
    return {
      url: `${rootUrl}/v1beta/interactions`,
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.modelId.replace(/^models\//, ""),
        store: false,
        input: [{ type: "user_input", content: [{ type: "text", text }] }],
        response_format: { type: "audio" },
        generation_config: { speech_config: [{ voice: voiceId }] },
      }),
      responseMode: "gemini_interactions_json",
    };
  }

  if (config.protocol === "dashscope_http_tts") {
    return buildDashscopeHttpSpec(config, voiceId, text, targetLang);
  }

  const groupSuffix = config.groupId?.trim()
    ? `?GroupId=${encodeURIComponent(config.groupId.trim())}`
    : "";
  return {
    url: `${baseUrl}/v1/t2a_v2${groupSuffix}`,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.modelId,
      text,
      stream: false,
      voice_setting: {
        voice_id: voiceId,
        speed: 1.0,
        vol: 1.0,
        pitch: 0,
      },
      audio_setting: {
        sample_rate: 24000,
        bitrate: 128000,
        format: "mp3",
        channel: 1,
      },
    }),
    responseMode: "minimax_json",
  };
}

function decodeBase64ToBytes(encoded: string): Uint8Array {
  const normalized = encoded.replace(/\s+/g, "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function hasKnownAudioContainerHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  const b0 = bytes[0] ?? 0;
  const b1 = bytes[1] ?? 0;
  const b2 = bytes[2] ?? 0;
  const b3 = bytes[3] ?? 0;
  const isRiff = b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46;
  const isId3 = b0 === 0x49 && b1 === 0x44 && b2 === 0x33;
  const isMp3Sync = b0 === 0xff && (b1 & 0xe0) === 0xe0;
  const isOgg = b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53;
  const isFlac = b0 === 0x66 && b1 === 0x4c && b2 === 0x61 && b3 === 0x43;
  return isRiff || isId3 || isMp3Sync || isOgg || isFlac;
}

function wrapPcm16MonoAsWav(pcmBytes: Uint8Array, sampleRateHz: number): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRateHz * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const wav = new Uint8Array(44 + pcmBytes.byteLength);
  const view = new DataView(wav.buffer);
  wav.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  wav.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRateHz, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  wav.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, pcmBytes.byteLength, true);
  wav.set(pcmBytes, 44);
  return wav;
}

function decodeDashscopeInlineAudio(rawBase64: string): Uint8Array {
  const decoded = decodeBase64ToBytes(rawBase64);
  return hasKnownAudioContainerHeader(decoded) ? decoded : wrapPcm16MonoAsWav(decoded, 24_000);
}

async function downloadDashscopeAudioUrl(
  audioUrl: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  providerId: string,
): Promise<Uint8Array> {
  const downloadResp = await fetchImpl(audioUrl, { method: "GET", signal });
  if (!downloadResp.ok) {
    throw new Error(`${providerId}: failed to download audio (${downloadResp.status})`);
  }
  return new Uint8Array(await downloadResp.arrayBuffer());
}

async function extractDashscopeHttpAudioBytes(
  payload: unknown,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  providerId: string,
): Promise<Uint8Array> {
  if (typeof payload !== "object" || payload === null) {
    throw new Error(`${providerId}: malformed dashscope response payload`);
  }
  const outer = payload as {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly output?: {
      readonly audio?: { readonly data?: unknown; readonly url?: unknown };
    };
  };
  if (typeof outer.code === "string" && outer.code.trim().length > 0) {
    const msg = typeof outer.message === "string" ? outer.message.slice(0, 140) : "error";
    throw new Error(`${providerId}: dashscope ${outer.code} (${msg})`);
  }
  const audioUrl =
    typeof outer.output?.audio?.url === "string" ? outer.output.audio.url.trim() : "";
  if (/^https?:\/\//i.test(audioUrl)) {
    return downloadDashscopeAudioUrl(audioUrl, fetchImpl, signal, providerId);
  }
  const audioData =
    typeof outer.output?.audio?.data === "string" ? outer.output.audio.data.trim() : "";
  if (audioData.length > 0) {
    return decodeDashscopeInlineAudio(audioData);
  }
  throw new Error(`${providerId}: dashscope response missing output.audio data or url`);
}

function extractVolcengineAudioBytes(payload: unknown, providerId: string): Uint8Array {
  if (typeof payload !== "object" || payload === null) {
    throw new Error(`${providerId}: malformed volcengine response payload`);
  }
  const record = payload as { readonly code?: unknown; readonly data?: unknown };
  if (typeof record.code === "number" && record.code !== 3000) {
    throw new Error(`${providerId}: volcengine returned status code ${record.code}`);
  }
  if (typeof record.data !== "string" || record.data.trim().length === 0) {
    throw new Error(`${providerId}: volcengine response missing audio data`);
  }
  return decodeBase64ToBytes(record.data);
}

function extractMinimaxAudioBytes(payload: unknown, providerId: string): Uint8Array {
  if (typeof payload !== "object" || payload === null) {
    throw new Error(`${providerId}: malformed minimax response payload`);
  }
  const outer = payload as {
    readonly base_resp?: { readonly status_code?: unknown };
    readonly data?: { readonly audio?: unknown };
  };
  const statusCode = outer.base_resp?.status_code;
  if (typeof statusCode === "number" && statusCode !== 0) {
    throw new Error(`${providerId}: minimax returned status_code ${statusCode}`);
  }
  const audioField = outer.data?.audio;
  if (typeof audioField !== "string" || audioField.trim().length === 0) {
    throw new Error(`${providerId}: minimax response missing data.audio`);
  }
  const asHex = hexToBytes(audioField.trim());
  if (asHex && asHex.byteLength > 0) {
    return asHex;
  }
  return decodeBase64ToBytes(audioField);
}

function readAudioBlockBase64(block: unknown): string | null {
  if (typeof block !== "object" || block === null) {
    return null;
  }
  const blockRec = block as { readonly type?: unknown; readonly data?: unknown };
  if (blockRec.type !== "audio" || typeof blockRec.data !== "string") {
    return null;
  }
  return blockRec.data.trim().length > 0 ? blockRec.data : null;
}

function extractStepAudioBase64(step: unknown): string | null {
  if (typeof step !== "object" || step === null) {
    return null;
  }
  const stepRec = step as { readonly type?: unknown; readonly content?: unknown };
  if (stepRec.type !== "model_output" || !Array.isArray(stepRec.content)) {
    return null;
  }
  let latest: string | null = null;
  for (const block of stepRec.content) {
    const b64 = readAudioBlockBase64(block);
    if (b64 !== null) {
      latest = b64;
    }
  }
  return latest;
}

function extractGeminiInteractionsAudioBytes(payload: unknown, providerId: string): Uint8Array {
  if (typeof payload !== "object" || payload === null) {
    throw new Error(`${providerId}: malformed gemini interactions response payload`);
  }
  const steps = (payload as { readonly steps?: unknown }).steps;
  if (!Array.isArray(steps)) {
    throw new Error(`${providerId}: gemini interactions response missing steps array`);
  }

  let latestAudioB64 = "";
  for (const step of steps) {
    const b64 = extractStepAudioBase64(step);
    if (b64 !== null) {
      latestAudioB64 = b64;
    }
  }

  if (latestAudioB64.length === 0) {
    throw new Error(`${providerId}: gemini interactions response missing audio block`);
  }
  return decodeBase64ToBytes(latestAudioB64);
}

function readAsciiTag(bytes: Uint8Array, offsetBytes: number): string {
  return String.fromCharCode(
    bytes[offsetBytes] ?? 0,
    bytes[offsetBytes + 1] ?? 0,
    bytes[offsetBytes + 2] ?? 0,
    bytes[offsetBytes + 3] ?? 0,
  );
}

function isRiffWaveHeader(audioBytes: Uint8Array): boolean {
  return (
    audioBytes.byteLength >= 44 &&
    readAsciiTag(audioBytes, 0) === "RIFF" &&
    readAsciiTag(audioBytes, 8) === "WAVE"
  );
}

function resolveWavDataBytes(chunkBytes: number, remainingBytes: number): number {
  return chunkBytes === 0 || chunkBytes === 0xffffffff || chunkBytes > remainingBytes
    ? remainingBytes
    : chunkBytes;
}

function patchWavDataChunkBytes(view: DataView, totalBytes: number): boolean {
  let offsetBytes = 12;
  while (offsetBytes + 8 <= totalBytes) {
    const tag = readAsciiTag(new Uint8Array(view.buffer, view.byteOffset, totalBytes), offsetBytes);
    const chunkBytes = view.getUint32(offsetBytes + 4, true);
    const remainingBytes = Math.max(0, totalBytes - (offsetBytes + 8));
    if (tag === "data") {
      if (chunkBytes === 0 || chunkBytes === 0xffffffff || chunkBytes > remainingBytes) {
        view.setUint32(offsetBytes + 4, remainingBytes, true);
        return true;
      }
      return false;
    }
    if (chunkBytes > remainingBytes) {
      return false;
    }
    offsetBytes += 8 + chunkBytes + (chunkBytes % 2);
  }
  return false;
}

function normalizeStreamingWavHeader(audioBytes: Uint8Array): Uint8Array {
  if (!isRiffWaveHeader(audioBytes)) {
    return audioBytes;
  }
  const patchedBytes = new Uint8Array(audioBytes);
  const view = new DataView(patchedBytes.buffer, patchedBytes.byteOffset, patchedBytes.byteLength);
  let mutated = false;
  const riffBytes = view.getUint32(4, true);
  const expectedRiffBytes = patchedBytes.byteLength - 8;
  if (riffBytes === 0 || riffBytes === 0xffffffff || riffBytes > expectedRiffBytes) {
    view.setUint32(4, expectedRiffBytes, true);
    mutated = true;
  }
  if (patchWavDataChunkBytes(view, patchedBytes.byteLength)) {
    mutated = true;
  }
  return mutated ? patchedBytes : audioBytes;
}

function parseWavDurationMs(audioBytes: Uint8Array): number | null {
  if (!isRiffWaveHeader(audioBytes)) {
    return null;
  }

  const view = new DataView(audioBytes.buffer, audioBytes.byteOffset, audioBytes.byteLength);
  let offsetBytes = 12;
  let byteRate = 0;
  let dataBytes = 0;

  while (offsetBytes + 8 <= audioBytes.byteLength) {
    const tag = readAsciiTag(audioBytes, offsetBytes);
    const chunkBytes = view.getUint32(offsetBytes + 4, true);
    const remainingBytes = Math.max(0, audioBytes.byteLength - (offsetBytes + 8));
    if (tag === "fmt " && offsetBytes + 20 <= audioBytes.byteLength) {
      byteRate = view.getUint32(offsetBytes + 16, true);
    } else if (tag === "data") {
      dataBytes = resolveWavDataBytes(chunkBytes, remainingBytes);
      break;
    }
    if (chunkBytes > remainingBytes) {
      break;
    }
    offsetBytes += 8 + chunkBytes + (chunkBytes % 2);
  }

  if (byteRate <= 0 || dataBytes <= 0) {
    return null;
  }
  return Math.max(100, Math.round((dataBytes / byteRate) * 1000));
}

function estimateAudioDurationMs(audioBytes: Uint8Array, text: string): number {
  const wavMs = parseWavDurationMs(audioBytes);
  if (wavMs !== null) {
    return wavMs;
  }
  return Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, text.length * 135));
}

function mergeAbortSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`TTS request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason ?? new Error("TTS request aborted"));
  };
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

function createDefaultTtsWebSocket(
  url: string,
  headers: Readonly<Record<string, string>>,
): TtsWebSocketLike {
  const WsCtor = globalThis.WebSocket as new (
    wsUrl: string,
    options?: { readonly headers?: Readonly<Record<string, string>> },
  ) => TtsWebSocketLike;
  return new WsCtor(url, { headers });
}

function resolveDashscopeWsUrl(rawBaseUrl: string): string {
  const normalized = normalizeBaseUrl(rawBaseUrl);
  let wsBase = normalized;
  if (wsBase.startsWith("https://")) {
    wsBase = `wss://${wsBase.slice("https://".length)}`;
  } else if (wsBase.startsWith("http://")) {
    wsBase = `ws://${wsBase.slice("http://".length)}`;
  }
  if (wsBase.endsWith("/api-ws/v1/inference")) {
    return wsBase;
  }
  const root = stripUrlSuffix(wsBase, ["/compatible-mode/v1", "/api/v1", "/v1"]);
  return `${root}/api-ws/v1/inference`;
}

function buildDashscopeTaskId(ephemeralTaskId: string, text: string): string {
  const seed = `${ephemeralTaskId}:${Date.now()}:${text.length}`;
  return bytesToHex(sha256BytesSync(new TextEncoder().encode(seed))).slice(0, 32);
}

function concatUint8Arrays(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function decodeSyncWsBinaryChunk(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function createDashscopeRunTaskPayload(taskId: string, modelId: string, voiceId: string): string {
  return JSON.stringify({
    header: { action: "run-task", task_id: taskId, streaming: "duplex" },
    payload: {
      task_group: "audio",
      task: "tts",
      function: "SpeechSynthesizer",
      model: modelId,
      parameters: {
        text_type: "PlainText",
        voice: voiceId,
        format: "mp3",
        sample_rate: 22050,
        volume: 50,
        rate: 1.0,
        pitch: 1.0,
      },
      input: {},
    },
  });
}

interface DashscopeWsEventHeader {
  readonly event?: string;
  readonly error_code?: string;
  readonly error_message?: string;
}

function parseDashscopeEventHeader(rawText: string): DashscopeWsEventHeader | null {
  try {
    const parsed = JSON.parse(rawText) as { readonly header?: DashscopeWsEventHeader };
    return parsed?.header ?? null;
  } catch {
    return null;
  }
}

function dispatchDashscopeTextEvent(params: {
  readonly rawText: string;
  readonly ws: TtsWebSocketLike;
  readonly taskId: string;
  readonly text: string;
  readonly vendorId: string;
  readonly chunks: readonly Uint8Array[];
  readonly alreadyStarted: boolean;
  readonly onMarkStarted: () => void;
  readonly onFinish: (outcome: { ok: true; data: Uint8Array } | { ok: false; err: Error }) => void;
}): void {
  const hdr = parseDashscopeEventHeader(params.rawText);
  if (!hdr?.event) return;
  if (hdr.event === "task-started" && !params.alreadyStarted) {
    params.onMarkStarted();
    params.ws.send(
      JSON.stringify({
        header: { action: "continue-task", task_id: params.taskId, streaming: "duplex" },
        payload: { input: { text: params.text } },
      }),
    );
    params.ws.send(
      JSON.stringify({
        header: { action: "finish-task", task_id: params.taskId, streaming: "duplex" },
        payload: { input: {} },
      }),
    );
    return;
  }
  if (hdr.event === "task-finished") {
    params.onFinish({ ok: true, data: concatUint8Arrays(params.chunks) });
    return;
  }
  if (hdr.event === "task-failed") {
    const code = hdr.error_code ?? "DASHSCOPE_TASK_FAILED";
    const detail = (hdr.error_message ?? "DashScope TTS synthesis failed").slice(0, 140);
    params.onFinish({ ok: false, err: new Error(`${params.vendorId}: ${code} (${detail})`) });
  }
}

async function synthesizeDashscopeWsAudio(params: {
  readonly config: CloudTtsVendorConfig;
  readonly voiceId: string;
  readonly text: string;
  readonly ephemeralTaskId: string;
  readonly signal: AbortSignal;
  readonly wsFactory: TtsWebSocketFactory;
}): Promise<Uint8Array> {
  const { config, voiceId, text, ephemeralTaskId, signal, wsFactory } = params;
  const wsUrl = resolveDashscopeWsUrl(config.baseUrl);
  const taskId = buildDashscopeTaskId(ephemeralTaskId, text);
  const ws = wsFactory(wsUrl, { Authorization: `bearer ${config.apiKey.trim()}` });
  ws.binaryType = "arraybuffer";

  const chunks: Uint8Array[] = [];
  let settled = false;
  let taskStartedSent = false;

  return new Promise<Uint8Array>((resolve, reject) => {
    const finish = (outcome: { ok: true; data: Uint8Array } | { ok: false; err: Error }) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      try {
        ws.close(1000, "done");
      } catch {
        // Ignore close errors on already-closed sockets.
      }
      if (outcome.ok) {
        resolve(outcome.data);
      } else {
        reject(outcome.err);
      }
    };

    const onAbort = () => {
      const reason = signal.reason instanceof Error ? signal.reason : new Error("TTS aborted");
      finish({ ok: false, err: reason });
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    ws.addEventListener("open", () => {
      ws.send(createDashscopeRunTaskPayload(taskId, config.modelId, voiceId));
    });

    ws.addEventListener("message", (ev) => {
      if (typeof ev.data !== "string") {
        const bin = decodeSyncWsBinaryChunk(ev.data);
        if (bin && bin.byteLength > 0) {
          chunks.push(bin);
        }
        return;
      }
      dispatchDashscopeTextEvent({
        rawText: ev.data,
        ws,
        taskId,
        text,
        vendorId: config.id,
        chunks,
        alreadyStarted: taskStartedSent,
        onMarkStarted: () => {
          taskStartedSent = true;
        },
        onFinish: finish,
      });
    });

    ws.addEventListener("error", () => {
      finish({ ok: false, err: new Error(`${config.id}: WebSocket connection failed (${wsUrl})`) });
    });

    ws.addEventListener("close", (ev) => {
      if (settled) return;
      if (chunks.length > 0 && ev.code === 1000) {
        finish({ ok: true, data: concatUint8Arrays(chunks) });
      } else {
        finish({
          ok: false,
          err: new Error(`${config.id}: WebSocket closed unexpectedly (code=${ev.code ?? 0})`),
        });
      }
    });
  });
}

async function extractUpstreamHttpErrorDetail(response: Response): Promise<string> {
  try {
    const text = (await response.text()).trim();
    if (!text) return "";
    try {
      const parsed = JSON.parse(text) as {
        readonly code?: unknown;
        readonly message?: unknown;
        readonly error?: { readonly code?: unknown; readonly message?: unknown };
      };
      const code =
        typeof parsed.code === "string"
          ? parsed.code
          : typeof parsed.error?.code === "string"
            ? parsed.error.code
            : "";
      const msg =
        typeof parsed.message === "string"
          ? parsed.message
          : typeof parsed.error?.message === "string"
            ? parsed.error.message
            : "";
      const combined = [code, msg].filter(Boolean).join(": ").replace(/\s+/g, " ").trim();
      return combined.slice(0, 160);
    } catch {
      return text.replace(/\s+/g, " ").slice(0, 120);
    }
  } catch {
    return "";
  }
}

/**
 * Worker-compatible HTTP neural TTS adapter backed strictly by Web-standard fetch + AbortSignal.
 */
export class HttpNeuralTtsAdapter implements TtsProviderPort {
  public readonly providerName: string;
  private readonly config: CloudTtsVendorConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly wsFactory: TtsWebSocketFactory;

  constructor(
    config: CloudTtsVendorConfig,
    fetchImpl: typeof fetch = fetch,
    wsFactory: TtsWebSocketFactory = createDefaultTtsWebSocket,
  ) {
    this.config = config;
    this.providerName = config.id;
    this.fetchImpl = fetchImpl;
    this.wsFactory = wsFactory;
  }

  public resolveVoiceId(params: {
    readonly targetLang: string;
    readonly voiceSlot: string;
  }): string {
    return resolveVendorVoiceId(
      this.config.voiceMap,
      params.voiceSlot,
      params.targetLang,
      this.config.protocol,
    );
  }

  public async synthesizeUtterance(params: {
    readonly ephemeralTaskId: string;
    readonly text: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
    readonly explicitVoiceId?: string;
    readonly signal?: AbortSignal;
  }): Promise<TtsSynthesisChunk> {
    if (params.signal?.aborted) {
      throw new Error(`${this.providerName}: TTS request aborted before dispatch`);
    }
    if (this.config.apiKey.trim().length === 0) {
      throw new Error(`${this.providerName}: missing API key for neural TTS vendor`);
    }

    const sanitizedText = sanitizeTtsInputText(params.text);
    if (sanitizedText.length === 0) {
      const silentWav = synthesizeSilentPcmWav({
        durationMs: 300,
      });
      return {
        audioBytes: silentWav,
        durationMs: 300,
        audioSha256: bytesToHex(sha256BytesSync(silentWav)),
      };
    }
    const explicitVoice = params.explicitVoiceId?.trim() ?? "";
    const voiceId =
      explicitVoice.length > 0
        ? explicitVoice
        : resolveVendorVoiceId(
            this.config.voiceMap,
            params.voiceSlot,
            params.targetLang,
            this.config.protocol,
          );
    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const { signal, cleanup } = mergeAbortSignals(params.signal, timeoutMs);

    try {
      const rawAudioBytes =
        this.config.protocol === "dashscope_ws_tts"
          ? await synthesizeDashscopeWsAudio({
              config: this.config,
              voiceId,
              text: sanitizedText,
              ephemeralTaskId: params.ephemeralTaskId,
              signal,
              wsFactory: this.wsFactory,
            })
          : await this.dispatchHttpProtocol(
              voiceId,
              sanitizedText,
              params.ephemeralTaskId,
              params.targetLang,
              signal,
            );
      const audioBytes = normalizeStreamingWavHeader(rawAudioBytes);
      if (audioBytes.byteLength === 0) {
        throw new Error(`${this.providerName}: upstream returned empty audio payload`);
      }

      return {
        audioBytes,
        durationMs: estimateAudioDurationMs(audioBytes, sanitizedText),
        audioSha256: bytesToHex(sha256BytesSync(audioBytes)),
      };
    } finally {
      cleanup();
    }
  }

  private async dispatchHttpProtocol(
    voiceId: string,
    sanitizedText: string,
    ephemeralTaskId: string,
    targetLang: string,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const spec = buildProtocolHttpSpec(
      this.config,
      voiceId,
      sanitizedText,
      ephemeralTaskId,
      targetLang,
    );
    const response = await this.fetchImpl(spec.url, {
      method: "POST",
      headers: spec.headers,
      body: spec.body,
      signal,
    });
    if (!response.ok) {
      const detail = await extractUpstreamHttpErrorDetail(response);
      const suffix = detail ? ` (${detail})` : "";
      throw new Error(
        `${this.providerName}: upstream HTTP ${response.status} from ${spec.url}${suffix}`,
      );
    }
    return this.parseResponseAudioBytes(response, spec.responseMode, signal);
  }

  private async parseResponseAudioBytes(
    response: Response,
    mode: ProtocolHttpSpec["responseMode"],
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    if (mode === "binary") {
      return new Uint8Array(await response.arrayBuffer());
    }
    const parsed: unknown = await response.json();
    if (mode === "volcengine_json") {
      return extractVolcengineAudioBytes(parsed, this.providerName);
    }
    if (mode === "gemini_interactions_json") {
      return extractGeminiInteractionsAudioBytes(parsed, this.providerName);
    }
    if (mode === "dashscope_http_json") {
      return extractDashscopeHttpAudioBytes(parsed, this.fetchImpl, signal, this.providerName);
    }
    return extractMinimaxAudioBytes(parsed, this.providerName);
  }
}

const DEFAULT_USD_TO_CNY_RATE = 7.2;

export function normalizeLanguageFamily(rawLang: string): string {
  const lower = rawLang.trim().toLowerCase().replace(/_/g, "-");
  if (!lower) {
    return "";
  }
  if (lower === "yue" || lower.startsWith("yue-") || lower === "zh-hk") {
    return "yue";
  }
  if (lower === "zh" || lower.startsWith("zh-")) {
    return "zh";
  }
  const base = lower.split("-")[0] ?? lower;
  return base;
}

export function vendorSupportsTargetLanguage(
  supportedLanguages: readonly string[] | undefined,
  targetLang: string,
): boolean {
  if (!supportedLanguages || supportedLanguages.length === 0) {
    return true;
  }
  const targetFamily = normalizeLanguageFamily(targetLang);
  if (!targetFamily || targetFamily === "und") {
    return true;
  }
  return supportedLanguages.some((code) => normalizeLanguageFamily(code) === targetFamily);
}

function estimateVendorBenchmarkCostCny(
  vendor: CloudTtsVendorConfig,
  usdToCnyRate: number,
): number {
  if (!vendor.billing) {
    return Number.POSITIVE_INFINITY;
  }
  return computeTtsSliceCost({
    billing: vendor.billing,
    charCount: 10_000,
    durationMs: 600_000,
    usdToCnyRate,
  }).costCny;
}

function compareVendorsByCostThenPriority(
  a: CloudTtsVendorConfig,
  b: CloudTtsVendorConfig,
  usdToCnyRate: number,
  useCostOrdering: boolean,
): number {
  if (useCostOrdering) {
    const costDiff =
      estimateVendorBenchmarkCostCny(a, usdToCnyRate) -
      estimateVendorBenchmarkCostCny(b, usdToCnyRate);
    if (Math.abs(costDiff) > 1e-9) {
      return costDiff;
    }
  }
  return a.priority - b.priority || a.id.localeCompare(b.id);
}

function evaluateVendorCandidate(
  vendor: CloudTtsVendorConfig,
  deployRegion: RegionCode,
  targetLang: string,
): { readonly audit: TtsRouteCandidateAudit; readonly regionAndKeyOk: boolean } {
  if (
    !vendorRegionMatches(vendor.region, deployRegion, {
      protocol: vendor.protocol,
      baseUrl: vendor.baseUrl,
    })
  ) {
    return {
      regionAndKeyOk: false,
      audit: {
        id: vendor.id,
        region: vendor.region,
        eligible: false,
        reason: `region_mismatch:${vendor.region}!=${deployRegion}`,
      },
    };
  }
  if (!vendor.enabled) {
    return {
      regionAndKeyOk: false,
      audit: {
        id: vendor.id,
        region: vendor.region,
        eligible: false,
        reason: "disabled",
      },
    };
  }
  if (vendor.apiKey.trim().length === 0) {
    return {
      regionAndKeyOk: false,
      audit: {
        id: vendor.id,
        region: vendor.region,
        eligible: false,
        reason: "missing_api_key",
      },
    };
  }
  if (!vendorSupportsTargetLanguage(vendor.supportedLanguages, targetLang)) {
    return {
      regionAndKeyOk: true,
      audit: {
        id: vendor.id,
        region: vendor.region,
        eligible: false,
        reason: `unsupported_language:${targetLang}`,
      },
    };
  }
  return {
    regionAndKeyOk: true,
    audit: {
      id: vendor.id,
      region: vendor.region,
      eligible: true,
      reason:
        vendor.supportedLanguages && vendor.supportedLanguages.length > 0
          ? "eligible_language_matched"
          : "eligible_same_region",
    },
  };
}

/**
 * Strictly region-isolated multi-vendor neural TTS router with language capability & cost-aware selection.
 */
export class SessionTtsIntelligentRouter {
  private readonly vendors: readonly CloudTtsVendorConfig[];
  private readonly fetchImpl: typeof fetch;

  constructor(vendors: readonly CloudTtsVendorConfig[], fetchImpl: typeof fetch = fetch) {
    this.vendors = vendors;
    this.fetchImpl = fetchImpl;
  }

  public listPublicStatus(filterRegion?: RegionCode): readonly RedactedTtsVendorStatus[] {
    return this.vendors
      .filter((vendor) =>
        filterRegion
          ? vendorRegionMatches(vendor.region, filterRegion, {
              protocol: vendor.protocol,
              baseUrl: vendor.baseUrl,
            })
          : true,
      )
      .slice()
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
      .map(redactTtsVendorConfig);
  }

  private selectSortedCloudCandidates(input: TtsRouteSelectionInput): {
    readonly audits: readonly TtsRouteCandidateAudit[];
    readonly hasLangMatch: boolean;
    readonly sortedCandidates: readonly CloudTtsVendorConfig[];
  } {
    const usdToCnyRate = input.usdToCnyRate ?? DEFAULT_USD_TO_CNY_RATE;
    const evaluations = this.vendors.map((vendor) => ({
      vendor,
      ...evaluateVendorCandidate(vendor, input.deployRegion, input.targetLang),
    }));
    const langMatched = evaluations.filter((e) => e.audit.eligible).map((e) => e.vendor);
    const fallbackPool = evaluations
      .filter((e) => e.regionAndKeyOk && !e.audit.eligible)
      .map((e) => e.vendor);
    const hasLangMatch = langMatched.length > 0;
    const activePool = hasLangMatch ? langMatched : fallbackPool;
    const useCostOrdering =
      !hasLangMatch || activePool.some((vendor) => vendor.billing !== undefined);
    const sortedCandidates = activePool
      .slice()
      .sort((a, b) => compareVendorsByCostThenPriority(a, b, usdToCnyRate, useCostOrdering));
    return {
      audits: evaluations.map((e) => e.audit),
      hasLangMatch,
      sortedCandidates,
    };
  }

  private buildCloudMatchedRoute(params: {
    readonly firstVendor: CloudTtsVendorConfig;
    readonly secondVendor: CloudTtsVendorConfig | undefined;
    readonly hasLangMatch: boolean;
    readonly input: TtsRouteSelectionInput;
    readonly audits: readonly TtsRouteCandidateAudit[];
  }): ResolvedTtsRoute {
    const primary = new HttpNeuralTtsAdapter(params.firstVendor, this.fetchImpl);
    const secondary = params.secondVendor
      ? new HttpNeuralTtsAdapter(params.secondVendor, this.fetchImpl)
      : params.input.fallbackProvider;
    const matchedReason = params.secondVendor
      ? "multi_vendor_primary_with_same_region_failover"
      : "single_vendor_with_local_fallback";
    return {
      primary,
      secondary,
      explanation: {
        selectedProviderId: primary.providerName,
        secondaryProviderId: secondary.providerName,
        routeReason: params.hasLangMatch
          ? matchedReason
          : "cheapest_fallback_for_unsupported_language",
        strictRegion: params.input.deployRegion,
        candidatesConsidered: params.audits,
      },
    };
  }

  public resolveRoute(input: TtsRouteSelectionInput): ResolvedTtsRoute {
    const { audits, hasLangMatch, sortedCandidates } = this.selectSortedCloudCandidates(input);
    const firstVendor = sortedCandidates[0];
    const secondVendor = sortedCandidates[1];

    if (input.tier === "FREE" && input.overrideOsProvider) {
      const secondary = firstVendor
        ? new HttpNeuralTtsAdapter(firstVendor, this.fetchImpl)
        : input.fallbackProvider;
      return {
        primary: input.overrideOsProvider,
        secondary,
        explanation: {
          selectedProviderId: input.overrideOsProvider.providerName,
          secondaryProviderId: secondary.providerName,
          routeReason: "free_tier_host_os_preferred",
          strictRegion: input.deployRegion,
          candidatesConsidered: audits,
        },
      };
    }

    if (firstVendor) {
      return this.buildCloudMatchedRoute({
        firstVendor,
        secondVendor,
        hasLangMatch,
        input,
        audits,
      });
    }

    const primary = input.overrideOsProvider ?? input.fallbackProvider;
    return {
      primary,
      secondary: input.fallbackProvider,
      explanation: {
        selectedProviderId: primary.providerName,
        secondaryProviderId: input.fallbackProvider.providerName,
        routeReason: input.overrideOsProvider
          ? "no_cloud_key_os_fallback"
          : "no_cloud_key_deterministic_fallback",
        strictRegion: input.deployRegion,
        candidatesConsidered: audits,
      },
    };
  }

  public createHedgedGateway(
    input: TtsRouteSelectionInput,
    config: HedgedTtsConfig,
    observability: ObservabilityPort,
    nowEpochMs: () => number = () => Date.now(),
  ): { readonly gateway: HedgedTtsGateway; readonly explanation: TtsRouteExplanation } {
    const resolved = this.resolveRoute(input);
    const gateway = new HedgedTtsGateway(
      resolved.primary,
      resolved.secondary,
      config,
      observability,
      nowEpochMs,
    );
    return { gateway, explanation: resolved.explanation };
  }
}
