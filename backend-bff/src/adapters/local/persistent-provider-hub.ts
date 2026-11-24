import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { RegionCode } from "../../domain/contracts";
import {
  type TtsBillingConfig,
  TtsBillingConfigSchema,
  type TtsVendorCategory,
  type VendorRegionScope,
  VendorRegionScopeSchema,
} from "../../domain/tts-pricing";
import { type TtsProtocolKind, maskSecretPreview } from "../cloud/multi-vendor-tts";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";
import {
  TTS_VENDOR_CATALOG_PRESETS,
  type TtsPresetVoiceOption,
  TtsProtocolKindSchema,
} from "./persistent-tts-store";

export type LlmProtocolKind = "openai_compatible" | "gemini_native" | "anthropic_native";
export type ModelCapabilityKind = "llm" | "tts";

export const LlmProtocolKindSchema = z.enum([
  "openai_compatible",
  "gemini_native",
  "anthropic_native",
]);

export const LlmBillingConfigSchema = z.object({
  currency: z.enum(["USD", "CNY"]),
  billing_mode: z.enum(["PER_1M_TOKENS", "PER_CALL"]),
  input_price_per_1m_tokens: z.number().min(0),
  cached_input_price_per_1m_tokens: z.number().min(0),
  output_price_per_1m_tokens: z.number().min(0),
  price_per_call: z.number().min(0),
});

export type LlmBillingConfig = z.infer<typeof LlmBillingConfigSchema>;

export const VoiceOptionSchema = z.object({
  voice_id: z.string().trim().min(1).max(128),
  label: z.string().trim().min(1).max(128),
  lang: z.string().trim().max(32).optional(),
});

export interface UnifiedVendorCatalogEntry {
  readonly vendor_key: string;
  readonly display_name: string;
  readonly default_region: RegionCode;
  readonly capabilities: readonly ModelCapabilityKind[];
  readonly default_llm_protocol?: LlmProtocolKind;
  readonly default_llm_base_url: string;
  readonly default_tts_protocol?: TtsProtocolKind;
  readonly default_tts_base_url: string;
  readonly requires_app_id?: boolean;
  readonly requires_group_id?: boolean;
}

export interface StoredModelMetadata {
  readonly vendor_key: string;
  readonly model_id: string;
  readonly label: string;
  readonly capability: ModelCapabilityKind;
  readonly tts_category?: TtsVendorCategory;
  readonly protocol: LlmProtocolKind | TtsProtocolKind;
  readonly base_url: string;
  readonly supported_languages: readonly string[];
  readonly voices: readonly TtsPresetVoiceOption[];
  readonly default_voice_map: Readonly<Record<string, string>>;
  readonly llm_billing?: LlmBillingConfig;
  readonly tts_billing?: TtsBillingConfig;
  readonly source: "builtin" | "discovered" | "custom";
  readonly updated_at_ms: number;
}

export interface ProviderAccountRecord {
  readonly id: string;
  vendor_key: string;
  display_name: string;
  region: VendorRegionScope;
  api_key: string;
  app_id?: string;
  group_id?: string;
  default_llm_base_url: string;
  default_tts_base_url: string;
  readonly created_at_ms: number;
  updated_at_ms: number;
}

export interface ProviderAccountPublicView {
  readonly id: string;
  readonly vendor_key: string;
  readonly display_name: string;
  readonly region: VendorRegionScope;
  readonly default_llm_base_url: string;
  readonly default_tts_base_url: string;
  readonly app_id?: string;
  readonly group_id?: string;
  readonly has_api_key: boolean;
  readonly masked_key_preview: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

export const UpsertProviderAccountRequestSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  vendor_key: z.string().trim().min(1).max(64),
  display_name: z.string().trim().min(1).max(120),
  region: VendorRegionScopeSchema,
  api_key: z.string().max(512).optional(),
  app_id: z.string().trim().max(128).optional(),
  group_id: z.string().trim().max(128).optional(),
  default_llm_base_url: z.string().trim().max(512).optional(),
  default_tts_base_url: z.string().trim().max(512).optional(),
});

export const UpsertModelMetadataInputSchema = z.object({
  vendor_key: z.string().trim().min(1).max(64),
  model_id: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(200).optional(),
  capability: z.enum(["llm", "tts"]),
  tts_category: z.enum(["LLM_TTS", "NEURAL_TTS"]).optional(),
  protocol: z.union([LlmProtocolKindSchema, TtsProtocolKindSchema]),
  base_url: z.string().trim().max(512),
  supported_languages: z.array(z.string().trim().min(1).max(32)).max(32).optional(),
  voices: z.array(VoiceOptionSchema).max(300).optional(),
  default_voice_map: z.record(z.string()).optional(),
  llm_billing: LlmBillingConfigSchema.optional(),
  tts_billing: TtsBillingConfigSchema.optional(),
  source: z.enum(["builtin", "discovered", "custom"]).optional(),
});

const MULTILINGUAL_CORE: readonly string[] = [
  "zh-CN",
  "en-US",
  "ja-JP",
  "ko-KR",
  "es-ES",
  "fr-FR",
  "de-DE",
];
const ZH_EN_LANGS: readonly string[] = ["zh-CN", "en-US"];

export const UNIFIED_VENDOR_CATALOG: readonly UnifiedVendorCatalogEntry[] = [
  {
    vendor_key: "qwen",
    display_name: "阿里云百炼 / 千问 (Qwen)",
    default_region: "CN-Region",
    capabilities: ["llm", "tts"],
    default_llm_protocol: "openai_compatible",
    default_llm_base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
    default_tts_protocol: "dashscope_http_tts",
    default_tts_base_url:
      "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
  },
  {
    vendor_key: "deepseek",
    display_name: "DeepSeek (深度求索)",
    default_region: "CN-Region",
    capabilities: ["llm", "tts"],
    default_llm_protocol: "openai_compatible",
    default_llm_base_url: "https://api.deepseek.com",
    default_tts_protocol: "deepseek_tts",
    default_tts_base_url: "https://api.deepseek.com",
  },
  {
    vendor_key: "gemini",
    display_name: "Google Gemini",
    default_region: "Global-Region",
    capabilities: ["llm", "tts"],
    default_llm_protocol: "gemini_native",
    default_llm_base_url: "https://generativelanguage.googleapis.com",
    default_tts_protocol: "gemini_tts",
    default_tts_base_url: "https://generativelanguage.googleapis.com",
  },
  {
    vendor_key: "openai",
    display_name: "OpenAI",
    default_region: "Global-Region",
    capabilities: ["llm", "tts"],
    default_llm_protocol: "openai_compatible",
    default_llm_base_url: "https://api.openai.com/v1",
    default_tts_protocol: "openai_speech",
    default_tts_base_url: "https://api.openai.com/v1",
  },
  {
    vendor_key: "anthropic",
    display_name: "Anthropic Claude",
    default_region: "Global-Region",
    capabilities: ["llm"],
    default_llm_protocol: "anthropic_native",
    default_llm_base_url: "https://api.anthropic.com",
    default_tts_base_url: "",
  },
  {
    vendor_key: "zhipu",
    display_name: "智谱清言 (GLM)",
    default_region: "CN-Region",
    capabilities: ["llm"],
    default_llm_protocol: "openai_compatible",
    default_llm_base_url: "https://open.bigmodel.cn/api/paas/v4",
    default_tts_base_url: "",
  },
  {
    vendor_key: "volcengine",
    display_name: "字节火山引擎 (豆包语音)",
    default_region: "CN-Region",
    capabilities: ["tts"],
    default_llm_base_url: "",
    default_tts_protocol: "volcengine_http",
    default_tts_base_url: "https://openspeech.bytedance.com",
    requires_app_id: true,
  },
  {
    vendor_key: "minimax",
    display_name: "MiniMax (海螺语音)",
    default_region: "CN-Region",
    capabilities: ["tts"],
    default_llm_base_url: "",
    default_tts_protocol: "minimax_t2a",
    default_tts_base_url: "https://api.minimax.chat",
    requires_group_id: true,
  },
  {
    vendor_key: "elevenlabs",
    display_name: "ElevenLabs",
    default_region: "Global-Region",
    capabilities: ["tts"],
    default_llm_base_url: "",
    default_tts_protocol: "elevenlabs",
    default_tts_base_url: "https://api.elevenlabs.io",
  },
  {
    vendor_key: "custom",
    display_name: "自定义厂商 (Custom)",
    default_region: "Global-Region",
    capabilities: ["llm", "tts"],
    default_llm_protocol: "openai_compatible",
    default_llm_base_url: "",
    default_tts_protocol: "openai_speech",
    default_tts_base_url: "",
  },
];

function tokenBilling(
  currency: "USD" | "CNY",
  inPrice: number,
  cachedPrice: number,
  outPrice: number,
): LlmBillingConfig {
  return {
    currency,
    billing_mode: "PER_1M_TOKENS",
    input_price_per_1m_tokens: inPrice,
    cached_input_price_per_1m_tokens: cachedPrice,
    output_price_per_1m_tokens: outPrice,
    price_per_call: 0,
  };
}

const BUILTIN_LLM_MODELS: readonly StoredModelMetadata[] = [
  {
    vendor_key: "qwen",
    model_id: "qwen-plus",
    label: "Qwen Plus (高性价比主力)",
    capability: "llm",
    protocol: "openai_compatible",
    base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("CNY", 0.8, 0.2, 2.0),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "qwen",
    model_id: "qwen-max",
    label: "Qwen Max (旗舰推理)",
    capability: "llm",
    protocol: "openai_compatible",
    base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("CNY", 2.4, 0.6, 9.6),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "deepseek",
    model_id: "deepseek-flash",
    label: "DeepSeek V4 Flash",
    capability: "llm",
    protocol: "openai_compatible",
    base_url: "https://api.deepseek.com",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("CNY", 2.16, 0.043, 8.64),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "deepseek",
    model_id: "deepseek-v4-pro",
    label: "DeepSeek V4 Pro",
    capability: "llm",
    protocol: "openai_compatible",
    base_url: "https://api.deepseek.com",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("CNY", 9.5, 0.32, 28.5),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "gemini",
    model_id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite",
    capability: "llm",
    protocol: "gemini_native",
    base_url: "https://generativelanguage.googleapis.com",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("USD", 0.3, 0.075, 2.5),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "gemini",
    model_id: "gemini-3.6-flash",
    label: "Gemini 3.6 Flash",
    capability: "llm",
    protocol: "gemini_native",
    base_url: "https://generativelanguage.googleapis.com",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("USD", 1.5, 0.375, 7.5),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "gemini",
    model_id: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    capability: "llm",
    protocol: "gemini_native",
    base_url: "https://generativelanguage.googleapis.com",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("USD", 0.15, 0.04, 0.6),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "openai",
    model_id: "gpt-4o-mini",
    label: "GPT-4o Mini",
    capability: "llm",
    protocol: "openai_compatible",
    base_url: "https://api.openai.com/v1",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("USD", 0.15, 0.075, 0.6),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "openai",
    model_id: "gpt-4o",
    label: "GPT-4o",
    capability: "llm",
    protocol: "openai_compatible",
    base_url: "https://api.openai.com/v1",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("USD", 2.5, 1.25, 10.0),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "anthropic",
    model_id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    capability: "llm",
    protocol: "anthropic_native",
    base_url: "https://api.anthropic.com",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("USD", 0.1, 0.01, 0.5),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "anthropic",
    model_id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    capability: "llm",
    protocol: "anthropic_native",
    base_url: "https://api.anthropic.com",
    supported_languages: MULTILINGUAL_CORE,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("USD", 2.0, 0.1, 10.0),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "zhipu",
    model_id: "glm-4-flash",
    label: "GLM-4 Flash",
    capability: "llm",
    protocol: "openai_compatible",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    supported_languages: ZH_EN_LANGS,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("CNY", 0.1, 0.05, 0.1),
    source: "builtin",
    updated_at_ms: 0,
  },
  {
    vendor_key: "zhipu",
    model_id: "glm-4-plus",
    label: "GLM-4 Plus",
    capability: "llm",
    protocol: "openai_compatible",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    supported_languages: ZH_EN_LANGS,
    voices: [],
    default_voice_map: {},
    llm_billing: tokenBilling("CNY", 5.0, 1.25, 5.0),
    source: "builtin",
    updated_at_ms: 0,
  },
];

function mapTtsPresetKeyToUnifiedVendorKey(presetKey: string): string {
  if (presetKey === "openai_speech") return "openai";
  if (presetKey === "deepseek_tts") return "deepseek";
  if (presetKey === "gemini_tts") return "gemini";
  return presetKey;
}

function deriveTtsModelsFromPreset(
  preset: (typeof TTS_VENDOR_CATALOG_PRESETS)[number],
): StoredModelMetadata[] {
  const vendorKey = mapTtsPresetKeyToUnifiedVendorKey(preset.vendor_key);
  const ttsCategory: TtsVendorCategory =
    preset.vendor_category === "LLM_TTS" ? "LLM_TTS" : "NEURAL_TTS";
  return preset.models.map((model) => {
    const voices = model.voices ?? preset.voices;
    const voiceLangs = Array.from(
      new Set(voices.map((v) => v.lang).filter((lang): lang is string => Boolean(lang))),
    );
    const langs =
      model.supported_languages ?? (voiceLangs.length > 0 ? voiceLangs : MULTILINGUAL_CORE);
    return {
      vendor_key: vendorKey,
      model_id: model.model_id,
      label: model.label,
      capability: "tts",
      tts_category: ttsCategory,
      protocol: model.protocol ?? preset.protocol,
      base_url: model.default_base_url ?? preset.default_base_url,
      supported_languages: [...langs],
      voices: [...voices],
      default_voice_map: { ...(model.default_voice_map ?? preset.default_voice_map) },
      tts_billing: model.default_billing,
      source: "builtin",
      updated_at_ms: 0,
    };
  });
}

function deriveBuiltinTtsModels(): StoredModelMetadata[] {
  return TTS_VENDOR_CATALOG_PRESETS.filter((p) => p.vendor_key !== "custom").flatMap(
    deriveTtsModelsFromPreset,
  );
}

const BUILTIN_MODEL_METADATA: readonly StoredModelMetadata[] = [
  ...BUILTIN_LLM_MODELS,
  ...deriveBuiltinTtsModels(),
];

function pickNonEmptyList<T>(next: readonly T[] | undefined, fallback: readonly T[]): T[] {
  return next && next.length > 0 ? [...next] : [...fallback];
}

function pickVoiceMap(
  next: Readonly<Record<string, string>> | undefined,
  fallback: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  if (next && Object.keys(next).length > 0) {
    return { ...next };
  }
  return { ...(fallback ?? {}) };
}

function pickOptionalModelFields(
  input: z.infer<typeof UpsertModelMetadataInputSchema>,
  prior: StoredModelMetadata | null,
): Pick<StoredModelMetadata, "tts_category" | "llm_billing" | "tts_billing"> {
  const ttsCategory = input.tts_category ?? prior?.tts_category;
  const llmBilling = input.llm_billing ?? prior?.llm_billing;
  const ttsBilling = input.tts_billing ?? prior?.tts_billing;
  return {
    ...(ttsCategory ? { tts_category: ttsCategory } : {}),
    ...(llmBilling ? { llm_billing: llmBilling } : {}),
    ...(ttsBilling ? { tts_billing: ttsBilling } : {}),
  };
}

function normalizeVoiceOptions(
  voices: readonly z.infer<typeof VoiceOptionSchema>[] | undefined,
): TtsPresetVoiceOption[] | undefined {
  if (!voices) return undefined;
  return voices.map((v) => ({
    voice_id: v.voice_id,
    label: v.label,
    ...(v.lang ? { lang: v.lang } : {}),
  }));
}

function mergeStoredModelRecord(
  input: z.infer<typeof UpsertModelMetadataInputSchema>,
  prior: StoredModelMetadata | null,
  nowMs: number,
): StoredModelMetadata {
  return {
    vendor_key: input.vendor_key,
    model_id: input.model_id,
    label: input.label?.trim() || prior?.label || input.model_id,
    capability: input.capability,
    ...pickOptionalModelFields(input, prior),
    protocol: input.protocol,
    base_url: input.base_url.trim() || prior?.base_url || "",
    supported_languages: pickNonEmptyList(
      input.supported_languages,
      prior?.supported_languages ?? MULTILINGUAL_CORE,
    ),
    voices: pickNonEmptyList(normalizeVoiceOptions(input.voices), prior?.voices ?? []),
    default_voice_map: pickVoiceMap(input.default_voice_map, prior?.default_voice_map),
    source: input.source ?? "custom",
    updated_at_ms: nowMs,
  };
}

function makeModelMetaKey(
  vendorKey: string,
  capability: ModelCapabilityKind,
  modelId: string,
): string {
  return `${vendorKey.trim().toLowerCase()}::${capability}::${modelId.trim()}`;
}

function toPublicProviderView(rec: ProviderAccountRecord): ProviderAccountPublicView {
  const keyTrimmed = rec.api_key.trim();
  return {
    id: rec.id,
    vendor_key: rec.vendor_key,
    display_name: rec.display_name,
    region: rec.region,
    default_llm_base_url: rec.default_llm_base_url,
    default_tts_base_url: rec.default_tts_base_url,
    ...(rec.app_id ? { app_id: rec.app_id } : {}),
    ...(rec.group_id ? { group_id: rec.group_id } : {}),
    has_api_key: keyTrimmed.length > 0,
    masked_key_preview: maskSecretPreview(keyTrimmed),
    created_at_ms: rec.created_at_ms,
    updated_at_ms: rec.updated_at_ms,
  };
}

const QWEN_SPEECH_SYNTHESIZER_URL =
  "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer";
const QWEN3_TTS_HTTP_URL =
  "https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation";
const QWEN_TTS_WS_URL = "wss://maas.qianwenaiapi.com/api-ws/v1/inference";

const TTS_MODEL_PATTERN =
  /(?:^|[-_/])(tts|cosyvoice|sambert)(?:$|[-_/0-9.])|(?:^|[-_/])speech-[0-9]/i;
const NON_TEXT_MODEL_PATTERNS: readonly RegExp[] = [
  /(?:^|[-_/])(asr|whisper|transcribe|paraformer|sensevoice|realtime|s2s|livetranslate|audio|voice|speech)(?:$|[-_/0-9.])/i,
  /(?:^|[-_/])(image|img|wanx|wan[0-9]|flux|dall-?e|imagen|sora|veo|video|t2i|i2i|t2v|i2v|ocr|vl|omni|gui)(?:$|[-_/0-9.])/i,
  /(?:^|[-_/])(embedding|embed|rerank|moderation|intent-detect|babbage|davinci)(?:$|[-_/0-9.])/i,
];

export function classifyDiscoveredModel(
  vendorKey: string,
  modelId: string,
): "llm" | "tts" | "ignore" {
  const clean = modelId.trim();
  if (!clean) return "ignore";
  const lower = clean.toLowerCase();
  if (TTS_MODEL_PATTERN.test(lower)) {
    if (vendorKey === "qwen" && lower.includes("minimax/")) {
      return "ignore";
    }
    return "tts";
  }
  if (NON_TEXT_MODEL_PATTERNS.some((re) => re.test(lower))) {
    return "ignore";
  }
  return "llm";
}

export function resolveCanonicalQwenTtsUrl(modelId: string, protocol: string): string {
  const lower = modelId.trim().toLowerCase();
  if (
    protocol === "dashscope_ws_tts" ||
    lower.includes("realtime") ||
    lower.startsWith("cosyvoice")
  ) {
    return QWEN_TTS_WS_URL;
  }
  if (lower.startsWith("qwen-audio")) {
    return QWEN_SPEECH_SYNTHESIZER_URL;
  }
  return QWEN3_TTS_HTTP_URL;
}

const VENDOR_NATIVE_MODEL_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  qwen: ["qwen"],
  deepseek: ["deepseek"],
  gemini: ["gemini"],
  openai: ["gpt-", "o1", "o3", "o4", "tts-"],
  anthropic: ["claude"],
  zhipu: ["glm"],
  minimax: ["minimax", "speech-", "abab"],
  volcengine: ["doubao", "seed-"],
  elevenlabs: ["eleven"],
};

function computeModelSortRank(vendorKey: string, model: StoredModelMetadata): number {
  if (model.source === "builtin") return 0;
  const lower = model.model_id.toLowerCase();
  const prefixes = VENDOR_NATIVE_MODEL_PREFIXES[vendorKey] ?? [];
  if (prefixes.some((p) => lower.startsWith(p))) {
    return 1;
  }
  if (!lower.includes("/")) {
    return 2;
  }
  return 3;
}

function isStaleQwenTtsUrl(url: string): boolean {
  const clean = url.trim().replace(/\/+$/, "").toLowerCase();
  return (
    clean === "https://cn-beijing.maas.qianwenaiapi.com/api/v1" ||
    clean ===
      "https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation" ||
    clean === "wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/inference"
  );
}

function normalizePersistedProvider(item: ProviderAccountRecord): {
  readonly record: ProviderAccountRecord;
  readonly changed: boolean;
} {
  if (item.vendor_key === "qwen" && isStaleQwenTtsUrl(item.default_tts_base_url)) {
    return {
      record: { ...item, default_tts_base_url: QWEN_SPEECH_SYNTHESIZER_URL },
      changed: true,
    };
  }
  return { record: item, changed: false };
}

const LEGACY_INVALID_QWEN30_VOICES = new Set(["longanyang", "longanhuan"]);

function cleanStaleQwen30Voices(meta: StoredModelMetadata): {
  readonly record: StoredModelMetadata;
  readonly changed: boolean;
} {
  const isQwen30 =
    meta.vendor_key === "qwen" &&
    meta.capability === "tts" &&
    (meta.model_id === "qwen-audio-3.0-tts-flash" || meta.model_id === "qwen-audio-3.0-tts-plus");
  if (!isQwen30) {
    return { record: meta, changed: false };
  }
  const hasInvalid = meta.voices.some((v) => LEGACY_INVALID_QWEN30_VOICES.has(v.voice_id));
  if (!hasInvalid) {
    return { record: meta, changed: false };
  }
  const filtered = meta.voices.filter((v) => !LEGACY_INVALID_QWEN30_VOICES.has(v.voice_id));
  const fallbackFirst = filtered[0]?.voice_id ?? "";
  const nextVoiceMap: Record<string, string> = {};
  for (const [slot, val] of Object.entries(meta.default_voice_map)) {
    nextVoiceMap[slot] = LEGACY_INVALID_QWEN30_VOICES.has(val) ? fallbackFirst : val;
  }
  return {
    record: { ...meta, voices: filtered, default_voice_map: nextVoiceMap },
    changed: true,
  };
}

function normalizePersistedModel(meta: StoredModelMetadata): {
  readonly keep: boolean;
  readonly record: StoredModelMetadata;
  readonly changed: boolean;
} {
  if (
    meta.capability === "llm" &&
    meta.source === "discovered" &&
    classifyDiscoveredModel(meta.vendor_key, meta.model_id) !== "llm"
  ) {
    return { keep: false, record: meta, changed: true };
  }
  if (meta.vendor_key === "qwen" && meta.capability === "tts" && isStaleQwenTtsUrl(meta.base_url)) {
    const isRealtime = meta.model_id.toLowerCase().includes("realtime");
    const nextProtocol = isRealtime ? "dashscope_ws_tts" : meta.protocol;
    return {
      keep: true,
      record: {
        ...meta,
        protocol: nextProtocol,
        base_url: resolveCanonicalQwenTtsUrl(meta.model_id, nextProtocol),
      },
      changed: true,
    };
  }
  const voiceFix = cleanStaleQwen30Voices(meta);
  return { keep: true, record: voiceFix.record, changed: voiceFix.changed };
}

interface PersistedHubDiskShape {
  readonly providers: ProviderAccountRecord[];
  readonly stored_models: StoredModelMetadata[];
}

export class PersistentProviderHubStore {
  private readonly filePath: string;
  private readonly nowEpochMs: () => number;
  private readonly providersById = new Map<string, ProviderAccountRecord>();
  private readonly storedModelsByKey = new Map<string, StoredModelMetadata>();

  constructor(dataDir: string, nowEpochMs: () => number = () => Date.now()) {
    this.filePath = path.join(dataDir, "provider-hub.json");
    this.nowEpochMs = nowEpochMs;
    this.loadFromDisk();
  }

  private loadProvidersList(items: readonly ProviderAccountRecord[] | undefined): boolean {
    if (!Array.isArray(items)) return false;
    let mutated = false;
    for (const item of items) {
      if (item && typeof item.id === "string" && item.id.trim().length > 0) {
        const normalized = normalizePersistedProvider(item);
        this.providersById.set(item.id, normalized.record);
        if (normalized.changed) mutated = true;
      }
    }
    return mutated;
  }

  private loadStoredModelsList(items: readonly StoredModelMetadata[] | undefined): boolean {
    if (!Array.isArray(items)) return false;
    let mutated = false;
    for (const meta of items) {
      if (meta && typeof meta.model_id === "string" && typeof meta.vendor_key === "string") {
        const normalized = normalizePersistedModel(meta);
        if (normalized.changed) mutated = true;
        if (normalized.keep) {
          this.storedModelsByKey.set(
            makeModelMetaKey(meta.vendor_key, meta.capability, meta.model_id),
            normalized.record,
          );
        }
      }
    }
    return mutated;
  }

  private loadFromDisk(): void {
    const parsed = readJsonFileOrNullSync(this.filePath) as Partial<PersistedHubDiskShape> | null;
    if (!parsed) return;
    const providersChanged = this.loadProvidersList(parsed.providers);
    const modelsChanged = this.loadStoredModelsList(parsed.stored_models);
    if (providersChanged || modelsChanged) {
      this.flushToDisk();
    }
  }

  private flushToDisk(): void {
    const payload: PersistedHubDiskShape = {
      providers: Array.from(this.providersById.values()),
      stored_models: Array.from(this.storedModelsByKey.values()),
    };
    writeSecureJsonFileSync(this.filePath, payload);
  }

  public getCatalogVendors(): readonly UnifiedVendorCatalogEntry[] {
    return UNIFIED_VENDOR_CATALOG;
  }

  public listProvidersPublic(): readonly ProviderAccountPublicView[] {
    return Array.from(this.providersById.values())
      .sort((a, b) => a.created_at_ms - b.created_at_ms)
      .map(toPublicProviderView);
  }

  public getProviderRecord(providerId: string): ProviderAccountRecord | null {
    return this.providersById.get(providerId) ?? null;
  }

  public getMergedModelsMetadata(): readonly StoredModelMetadata[] {
    const merged = new Map<string, StoredModelMetadata>();
    for (const item of BUILTIN_MODEL_METADATA) {
      merged.set(makeModelMetaKey(item.vendor_key, item.capability, item.model_id), item);
    }
    for (const [key, item] of this.storedModelsByKey.entries()) {
      const builtin = merged.get(key);
      if (builtin && item.source === "builtin") {
        merged.set(key, {
          ...item,
          protocol: builtin.protocol,
          base_url: builtin.base_url,
          label: builtin.label,
        });
      } else {
        merged.set(key, item);
      }
    }
    return Array.from(merged.values()).sort((a, b) => {
      if (a.vendor_key !== b.vendor_key) return a.vendor_key.localeCompare(b.vendor_key);
      if (a.capability !== b.capability) return a.capability.localeCompare(b.capability);
      const rankDiff =
        computeModelSortRank(a.vendor_key, a) - computeModelSortRank(b.vendor_key, b);
      if (rankDiff !== 0) return rankDiff;
      return a.model_id.localeCompare(b.model_id);
    });
  }

  public findModelMetadata(
    vendorKey: string,
    capability: ModelCapabilityKind,
    modelId: string,
  ): StoredModelMetadata | null {
    const key = makeModelMetaKey(vendorKey, capability, modelId);
    const custom = this.storedModelsByKey.get(key);
    if (custom) return custom;
    return (
      BUILTIN_MODEL_METADATA.find(
        (m) => makeModelMetaKey(m.vendor_key, m.capability, m.model_id) === key,
      ) ?? null
    );
  }

  public upsertProvider(
    input: z.infer<typeof UpsertProviderAccountRequestSchema>,
  ): ProviderAccountPublicView {
    const nowMs = this.nowEpochMs();
    const existing = input.id ? this.providersById.get(input.id) : undefined;
    const preset = UNIFIED_VENDOR_CATALOG.find((c) => c.vendor_key === input.vendor_key);
    const id =
      existing?.id ??
      input.id ??
      `prov_${input.vendor_key}_${crypto.randomBytes(3).toString("hex")}`;
    const effectiveKey = (input.api_key ?? "").trim() || existing?.api_key || "";
    const appId = input.app_id ?? existing?.app_id;
    const groupId = input.group_id ?? existing?.group_id;
    const defaultLlmUrl =
      input.default_llm_base_url ??
      existing?.default_llm_base_url ??
      preset?.default_llm_base_url ??
      "";
    const defaultTtsUrl =
      input.default_tts_base_url ??
      existing?.default_tts_base_url ??
      preset?.default_tts_base_url ??
      "";

    const record: ProviderAccountRecord = {
      id,
      vendor_key: input.vendor_key,
      display_name: input.display_name,
      region: input.region,
      api_key: effectiveKey,
      ...(appId ? { app_id: appId } : {}),
      ...(groupId ? { group_id: groupId } : {}),
      default_llm_base_url: defaultLlmUrl,
      default_tts_base_url: defaultTtsUrl,
      created_at_ms: existing?.created_at_ms ?? nowMs,
      updated_at_ms: nowMs,
    };

    this.providersById.set(id, record);
    this.flushToDisk();
    return toPublicProviderView(record);
  }

  public deleteProvider(providerId: string): boolean {
    const existed = this.providersById.delete(providerId);
    if (existed) {
      this.flushToDisk();
    }
    return existed;
  }

  public upsertModelMetadata(
    input: z.infer<typeof UpsertModelMetadataInputSchema>,
  ): StoredModelMetadata {
    const key = makeModelMetaKey(input.vendor_key, input.capability, input.model_id);
    const prior = this.findModelMetadata(input.vendor_key, input.capability, input.model_id);
    const record = mergeStoredModelRecord(input, prior, this.nowEpochMs());
    this.storedModelsByKey.set(key, record);
    this.flushToDisk();
    return record;
  }
}
