import { synthesizeDeterministicPcmWav, synthesizeSilentPcmWav } from "../../domain/audio-format";
import type { RegionCode, SubscriptionTier } from "../../domain/contracts";
import { bytesToHex, hexToBytes, sha256BytesSync } from "../../domain/sha256";
import { sanitizeTtsInputText } from "../../domain/tts-sanitizer";
import { type HedgedTtsConfig, HedgedTtsGateway } from "../../pipeline/hedged-tts";
import type { ObservabilityPort, TtsProviderPort, TtsSynthesisChunk } from "../../ports";

export type TtsProtocolKind =
  | "openai_speech"
  | "elevenlabs"
  | "volcengine_http"
  | "minimax_t2a"
  | "deepseek_tts"
  | "gemini_tts";

export interface CloudTtsVendorConfig {
  readonly id: string;
  readonly displayName: string;
  readonly region: RegionCode;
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
}

export interface RedactedTtsVendorStatus {
  readonly id: string;
  readonly displayName: string;
  readonly region: RegionCode;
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
  readonly region: RegionCode;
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
  readonly responseMode: "binary" | "volcengine_json" | "minimax_json" | "gemini_interactions_json";
}

const DEFAULT_VOICE_BY_PROTOCOL: Readonly<Record<TtsProtocolKind, string>> = {
  openai_speech: "alloy",
  elevenlabs: "21m00Tcm4TlvDq8ikWAM",
  volcengine_http: "BV001_streaming",
  minimax_t2a: "male-qn-qingse",
  deepseek_tts: "stella",
  gemini_tts: "Kore",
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

function buildProtocolHttpSpec(
  config: CloudTtsVendorConfig,
  voiceId: string,
  text: string,
  ephemeralTaskId: string,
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

/**
 * Worker-compatible HTTP neural TTS adapter backed strictly by Web-standard fetch + AbortSignal.
 */
export class HttpNeuralTtsAdapter implements TtsProviderPort {
  public readonly providerName: string;
  private readonly config: CloudTtsVendorConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: CloudTtsVendorConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.providerName = config.id;
    this.fetchImpl = fetchImpl;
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
    const spec = buildProtocolHttpSpec(this.config, voiceId, sanitizedText, params.ephemeralTaskId);
    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const { signal, cleanup } = mergeAbortSignals(params.signal, timeoutMs);

    try {
      const response = await this.fetchImpl(spec.url, {
        method: "POST",
        headers: spec.headers,
        body: spec.body,
        signal,
      });

      if (!response.ok) {
        throw new Error(`${this.providerName}: upstream HTTP ${response.status} from ${spec.url}`);
      }

      const rawAudioBytes = await this.parseResponseAudioBytes(response, spec.responseMode);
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

  private async parseResponseAudioBytes(
    response: Response,
    mode: ProtocolHttpSpec["responseMode"],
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
    return extractMinimaxAudioBytes(parsed, this.providerName);
  }
}

function evaluateVendorCandidate(
  vendor: CloudTtsVendorConfig,
  deployRegion: RegionCode,
): TtsRouteCandidateAudit {
  if (vendor.region !== deployRegion) {
    return {
      id: vendor.id,
      region: vendor.region,
      eligible: false,
      reason: `region_mismatch:${vendor.region}!=${deployRegion}`,
    };
  }
  if (!vendor.enabled) {
    return {
      id: vendor.id,
      region: vendor.region,
      eligible: false,
      reason: "disabled",
    };
  }
  if (vendor.apiKey.trim().length === 0) {
    return {
      id: vendor.id,
      region: vendor.region,
      eligible: false,
      reason: "missing_api_key",
    };
  }
  return {
    id: vendor.id,
    region: vendor.region,
    eligible: true,
    reason: "eligible_same_region",
  };
}

/**
 * Strictly region-isolated multi-vendor neural TTS router with tier-aware OS override and hedging failover.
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
      .filter((vendor) => (filterRegion ? vendor.region === filterRegion : true))
      .slice()
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
      .map(redactTtsVendorConfig);
  }

  public resolveRoute(input: TtsRouteSelectionInput): ResolvedTtsRoute {
    const audits = this.vendors.map((vendor) =>
      evaluateVendorCandidate(vendor, input.deployRegion),
    );
    const eligibleIds = new Set(audits.filter((audit) => audit.eligible).map((audit) => audit.id));
    const eligibleVendors = this.vendors
      .filter((vendor) => eligibleIds.has(vendor.id))
      .slice()
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

    const firstVendor = eligibleVendors[0];
    const secondVendor = eligibleVendors[1];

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
      const primary = new HttpNeuralTtsAdapter(firstVendor, this.fetchImpl);
      const secondary = secondVendor
        ? new HttpNeuralTtsAdapter(secondVendor, this.fetchImpl)
        : input.fallbackProvider;
      return {
        primary,
        secondary,
        explanation: {
          selectedProviderId: primary.providerName,
          secondaryProviderId: secondary.providerName,
          routeReason: secondVendor
            ? "multi_vendor_primary_with_same_region_failover"
            : "single_vendor_with_local_fallback",
          strictRegion: input.deployRegion,
          candidatesConsidered: audits,
        },
      };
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
