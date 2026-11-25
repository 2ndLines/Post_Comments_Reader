import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { BffError, RegionCode, Result } from "../../domain/contracts";
import {
  type RoutingPolicyConfig,
  type SimVendorCandidate,
  type TtsBillingConfig,
  TtsBillingConfigSchema,
  type TtsVendorCategory,
  TtsVendorCategorySchema,
  type VendorRegionScope,
  VendorRegionScopeSchema,
  isGlobalOnlyVendor,
  vendorRegionMatches,
} from "../../domain/tts-pricing";
import {
  type CloudTtsVendorConfig,
  type TtsProtocolKind,
  maskSecretPreview,
} from "../cloud/multi-vendor-tts";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";

export const TtsProtocolKindSchema = z.enum([
  "openai_speech",
  "elevenlabs",
  "volcengine_http",
  "minimax_t2a",
  "deepseek_tts",
  "gemini_tts",
  "dashscope_ws_tts",
  "dashscope_http_tts",
]);

export interface TtsPresetVoiceOption {
  readonly voice_id: string;
  readonly label: string;
  readonly lang?: string;
}

export interface TtsCatalogPresetModel {
  readonly model_id: string;
  readonly label: string;
  readonly default_billing: TtsBillingConfig;
  readonly protocol?: TtsProtocolKind;
  readonly default_base_url?: string;
  readonly supported_languages?: readonly string[];
  readonly voices?: readonly TtsPresetVoiceOption[];
  readonly default_voice_map?: Readonly<Record<string, string>>;
}

export interface TtsCatalogPreset {
  readonly vendor_key: string;
  readonly vendor_category: TtsVendorCategory | "custom";
  readonly display_name: string;
  readonly default_region: RegionCode;
  readonly protocol: TtsProtocolKind;
  readonly default_base_url: string;
  readonly default_model_id: string;
  readonly default_billing: TtsBillingConfig;
  readonly supports_llm_key_reuse: boolean;
  readonly requires_app_id?: boolean;
  readonly requires_group_id?: boolean;
  readonly models: readonly TtsCatalogPresetModel[];
  readonly voices: readonly TtsPresetVoiceOption[];
  readonly default_voice_map: Readonly<Record<string, string>>;
}

export interface PersistedTtsVendorRecord {
  readonly id: string;
  provider_id?: string | null;
  preset_vendor_key: string;
  vendor_category: TtsVendorCategory;
  display_name: string;
  region: VendorRegionScope;
  protocol: TtsProtocolKind;
  base_url: string;
  api_key: string;
  app_id?: string;
  group_id?: string;
  model_id: string;
  enabled: boolean;
  priority: number;
  timeout_ms: number;
  billing: TtsBillingConfig;
  linked_llm_vendor_id: string | null;
  voice_map: Record<string, string>;
  supported_languages?: string[];
}

export interface TtsVendorPublicView {
  readonly id: string;
  readonly provider_id: string | null;
  readonly preset_vendor_key: string;
  readonly vendor_category: TtsVendorCategory;
  readonly display_name: string;
  readonly region: VendorRegionScope;
  readonly protocol: TtsProtocolKind;
  readonly base_url: string;
  readonly model_id: string;
  readonly enabled: boolean;
  readonly priority: number;
  readonly timeout_ms: number;
  readonly billing: TtsBillingConfig;
  readonly linked_llm_vendor_id: string | null;
  readonly voice_map: Readonly<Record<string, string>>;
  readonly supported_languages: readonly string[];
  readonly app_id?: string;
  readonly group_id?: string;
  readonly has_api_key: boolean;
  readonly masked_key_preview: string;
}

export const UpsertTtsVendorRequestSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  provider_id: z.string().trim().min(1).max(80).nullable().optional(),
  preset_vendor_key: z.string().trim().min(1).max(64).optional(),
  vendor_category: z.enum(["NEURAL_TTS", "LLM_TTS", "custom"]).optional(),
  display_name: z.string().trim().min(1).max(120),
  region: VendorRegionScopeSchema,
  protocol: TtsProtocolKindSchema,
  base_url: z.string().trim().max(512).optional(),
  api_key: z.string().max(512).optional(),
  app_id: z.string().trim().max(128).optional(),
  group_id: z.string().trim().max(128).optional(),
  model_id: z.string().trim().min(1).max(128),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(1).max(1000).optional(),
  timeout_ms: z.number().int().min(500).max(120_000).optional(),
  billing: TtsBillingConfigSchema.optional(),
  linked_llm_vendor_id: z.string().trim().max(128).nullable().optional(),
  voice_map: z.record(z.string()).optional(),
  supported_languages: z.array(z.string().trim().min(1).max(32)).max(32).optional(),
});

export const UpdateRoutingPolicySchema = z.object({
  t_hedge_ms: z.number().int().min(50).max(30_000).optional(),
  t_tts_timeout_ms: z.number().int().min(200).max(120_000).optional(),
  usd_to_cny_rate: z.number().gt(0).max(100).optional(),
  max_run_budget_cny: z.number().gt(0).max(100_000).optional(),
  free_tier_prefer_macos_offline: z.boolean().optional(),
  public_domain_whitelist: z.array(z.string().trim().min(1).max(255)).max(200).optional(),
  public_whitelist_domains: z.array(z.string().trim().min(1).max(255)).max(200).optional(),
});

export const DEEPSEEK_TTS_SUPPORTED_LANGUAGES: readonly string[] = [
  "zh-CN",
  "yue-HK",
  "en-US",
  "ja-JP",
  "ko-KR",
  "ms-MY",
  "ar-SA",
  "id-ID",
  "th-TH",
  "vi-VN",
];

const GLOBAL_MULTILINGUAL_TTS_LANGUAGES: readonly string[] = [
  "zh-CN",
  "zh-TW",
  "yue-HK",
  "en-US",
  "en-GB",
  "ja-JP",
  "ko-KR",
  "es-ES",
  "fr-FR",
  "de-DE",
  "pt-BR",
  "it-IT",
  "ru-RU",
  "id-ID",
  "ms-MY",
  "th-TH",
  "vi-VN",
  "ar-SA",
];

export const TTS_VENDOR_CATALOG_PRESETS: readonly TtsCatalogPreset[] = [
  {
    vendor_key: "volcengine",
    vendor_category: "NEURAL_TTS",
    display_name: "字节火山豆包语音 TTS",
    default_region: "CN-Region",
    protocol: "volcengine_http",
    default_base_url: "https://openspeech.bytedance.com",
    default_model_id: "seed-tts-1.0",
    default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 4.5 },
    supports_llm_key_reuse: false,
    requires_app_id: true,
    models: [
      {
        model_id: "seed-tts-1.0",
        label: "Seed TTS 1.0 (火山豆包语音)",
        default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 4.5 },
      },
    ],
    voices: [
      { voice_id: "BV700_V2_streaming", label: "灿灿 (女声主持)", lang: "zh-CN" },
      { voice_id: "BV001_streaming", label: "通用女声", lang: "zh-CN" },
      { voice_id: "BV002_streaming", label: "通用男声", lang: "zh-CN" },
      { voice_id: "BV033_streaming", label: "温润男声", lang: "zh-CN" },
      { voice_id: "BV034_streaming", label: "知性女声", lang: "zh-CN" },
    ],
    default_voice_map: {
      HOST_PRIMARY: "BV700_V2_streaming",
      OP_DEDICATED: "BV001_streaming",
      NETIZEN_SLOT_0: "BV002_streaming",
      NETIZEN_SLOT_1: "BV033_streaming",
      NETIZEN_SLOT_2: "BV034_streaming",
      NETIZEN_SLOT_3: "BV001_streaming",
    },
  },
  {
    vendor_key: "minimax",
    vendor_category: "NEURAL_TTS",
    display_name: "MiniMax 海螺语音 T2A v2",
    default_region: "CN-Region",
    protocol: "minimax_t2a",
    default_base_url: "https://api.minimaxi.chat",
    default_model_id: "speech-02-turbo",
    default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 3.5 },
    supports_llm_key_reuse: false,
    requires_group_id: true,
    models: [
      {
        model_id: "speech-02-turbo",
        label: "Speech 02 Turbo",
        default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 3.5 },
      },
      {
        model_id: "speech-02-hd",
        label: "Speech 02 HD",
        default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 6.0 },
      },
    ],
    voices: [
      { voice_id: "female-shaonv", label: "清亮女声", lang: "zh-CN" },
      { voice_id: "male-qn-qingse", label: "青年男声", lang: "zh-CN" },
      { voice_id: "presenter_male", label: "男性主持", lang: "zh-CN" },
      { voice_id: "presenter_female", label: "女性主持", lang: "zh-CN" },
    ],
    default_voice_map: {
      HOST_PRIMARY: "presenter_female",
      OP_DEDICATED: "male-qn-qingse",
      NETIZEN_SLOT_0: "presenter_male",
      NETIZEN_SLOT_1: "female-shaonv",
      NETIZEN_SLOT_2: "presenter_male",
      NETIZEN_SLOT_3: "female-shaonv",
    },
  },
  {
    vendor_key: "openai_speech",
    vendor_category: "NEURAL_TTS",
    display_name: "OpenAI Audio Speech",
    default_region: "Global-Region",
    protocol: "openai_speech",
    default_base_url: "https://api.openai.com/v1",
    default_model_id: "tts-1",
    default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 0.15 },
    supports_llm_key_reuse: true,
    models: [
      {
        model_id: "tts-1",
        label: "OpenAI TTS-1 (标准现役)",
        default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 0.15 },
      },
      {
        model_id: "tts-1-hd",
        label: "OpenAI TTS-1 HD (高音质)",
        default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 0.3 },
      },
      {
        model_id: "gpt-4o-mini-tts-2025-12-15",
        label: "GPT-4o Mini TTS (旧快照 · 官方已弃用)",
        default_billing: { currency: "USD", billing_mode: "PER_MINUTE_AUDIO", price_rate: 0.015 },
      },
    ],
    voices: [
      { voice_id: "alloy", label: "alloy (Balanced)", lang: "en-US" },
      { voice_id: "ash", label: "ash (Clear)", lang: "en-US" },
      { voice_id: "coral", label: "coral (Friendly)", lang: "en-US" },
      { voice_id: "echo", label: "echo (Steady)", lang: "en-US" },
      { voice_id: "fable", label: "fable (Expressive)", lang: "en-US" },
      { voice_id: "onyx", label: "onyx (Deep)", lang: "en-US" },
      { voice_id: "nova", label: "nova (Bright)", lang: "en-US" },
      { voice_id: "shimmer", label: "shimmer (Soft)", lang: "en-US" },
    ],
    default_voice_map: {
      HOST_PRIMARY: "alloy",
      OP_DEDICATED: "echo",
      NETIZEN_SLOT_0: "fable",
      NETIZEN_SLOT_1: "onyx",
      NETIZEN_SLOT_2: "nova",
      NETIZEN_SLOT_3: "shimmer",
    },
  },
  {
    vendor_key: "elevenlabs",
    vendor_category: "NEURAL_TTS",
    display_name: "ElevenLabs Flash v2.5",
    default_region: "Global-Region",
    protocol: "elevenlabs",
    default_base_url: "https://api.elevenlabs.io",
    default_model_id: "eleven_flash_v2_5",
    default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 1.5 },
    supports_llm_key_reuse: false,
    models: [
      {
        model_id: "eleven_flash_v2_5",
        label: "Eleven Flash v2.5 (超低延迟)",
        default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 1.5 },
      },
      {
        model_id: "eleven_v4",
        label: "Eleven v4 (最新高表现力)",
        default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 3.0 },
      },
      {
        model_id: "eleven_multilingual_v2",
        label: "Eleven Multilingual v2 (稳健叙事)",
        default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 3.0 },
      },
    ],
    voices: [
      { voice_id: "21m00Tcm4TlvDq8ikWAM", label: "Rachel (Narrator)", lang: "en-US" },
      { voice_id: "AZnzlk1XvdvUeBnXmlld", label: "Domi (Clear)", lang: "en-US" },
      { voice_id: "EXAVITQu4vr4xnSDxMaL", label: "Bella (Soft)", lang: "en-US" },
      { voice_id: "ErXwobaYiN019PkySvjV", label: "Antoni (Warm)", lang: "en-US" },
    ],
    default_voice_map: {
      HOST_PRIMARY: "21m00Tcm4TlvDq8ikWAM",
      OP_DEDICATED: "AZnzlk1XvdvUeBnXmlld",
      NETIZEN_SLOT_0: "EXAVITQu4vr4xnSDxMaL",
      NETIZEN_SLOT_1: "ErXwobaYiN019PkySvjV",
      NETIZEN_SLOT_2: "21m00Tcm4TlvDq8ikWAM",
      NETIZEN_SLOT_3: "EXAVITQu4vr4xnSDxMaL",
    },
  },
  {
    vendor_key: "qwen",
    vendor_category: "LLM_TTS",
    display_name: "阿里云百炼 / 千问 (Qwen)",
    default_region: "CN-Region",
    protocol: "dashscope_http_tts",
    default_base_url: "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
    default_model_id: "qwen-audio-3.1-tts-plus",
    default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 1.4 },
    supports_llm_key_reuse: true,
    models: [
      {
        model_id: "qwen-audio-3.1-tts-plus",
        label: "Qwen-Audio-3.1-TTS-Plus (非实时 HTTP · 指令控制 · 按字符计费)",
        protocol: "dashscope_http_tts",
        default_base_url:
          "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
        supported_languages: ["zh-CN", "en-US", "ja-JP", "ko-KR", "fr-FR", "de-DE", "es-ES"],
        default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 1.4 },
        voices: [
          {
            voice_id: "longanlingxin_v3.1",
            label: "龙安灵心_v3.1 (女 · 旗舰)",
            lang: "zh-CN",
          },
          { voice_id: "xunanchuan_v3.1", label: "许南川 (男 · 旗舰)", lang: "zh-CN" },
          { voice_id: "longanhuan_v3.1", label: "龙安欢_v3.1 (女 · 旗舰)", lang: "zh-CN" },
          { voice_id: "longanfengyue_v3.1", label: "龙安风悦_v3.1 (女 · 旗舰)", lang: "zh-CN" },
        ],
        default_voice_map: {
          HOST_PRIMARY: "longanlingxin_v3.1",
          OP_DEDICATED: "xunanchuan_v3.1",
          NETIZEN_SLOT_0: "longanhuan_v3.1",
          NETIZEN_SLOT_1: "longanfengyue_v3.1",
          NETIZEN_SLOT_2: "longanlingxin_v3.1",
          NETIZEN_SLOT_3: "xunanchuan_v3.1",
        },
      },
      {
        model_id: "qwen-audio-3.1-tts-flash",
        label: "Qwen-Audio-3.1-TTS-Flash (非实时 HTTP · 多语种方言 · 按 Token 计费)",
        protocol: "dashscope_http_tts",
        default_base_url:
          "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
        supported_languages: ["zh-CN", "en-US", "ja-JP", "ko-KR", "fr-FR", "de-DE", "es-ES"],
        default_billing: { currency: "CNY", billing_mode: "PER_1M_TOKENS", price_rate: 10.0 },
        voices: [
          {
            voice_id: "longanlingxin_v3.1",
            label: "龙安灵心_v3.1 (女 · 旗舰)",
            lang: "zh-CN",
          },
          { voice_id: "xunanchuan_v3.1", label: "许南川 (男 · 旗舰)", lang: "zh-CN" },
          { voice_id: "longanhuan_v3.1", label: "龙安欢_v3.1 (女 · 旗舰)", lang: "zh-CN" },
          { voice_id: "longanfengyue_v3.1", label: "龙安风悦_v3.1 (女 · 旗舰)", lang: "zh-CN" },
        ],
        default_voice_map: {
          HOST_PRIMARY: "longanlingxin_v3.1",
          OP_DEDICATED: "xunanchuan_v3.1",
          NETIZEN_SLOT_0: "longanhuan_v3.1",
          NETIZEN_SLOT_1: "longanfengyue_v3.1",
          NETIZEN_SLOT_2: "longanlingxin_v3.1",
          NETIZEN_SLOT_3: "xunanchuan_v3.1",
        },
      },
      {
        model_id: "qwen-audio-3.0-tts-plus",
        label: "Qwen-Audio-3.0-TTS-Plus (非实时 HTTP · 按字符计费)",
        protocol: "dashscope_http_tts",
        default_base_url:
          "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
        supported_languages: ["zh-CN", "en-US", "ja-JP", "ko-KR"],
        default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 1.4 },
        voices: [
          { voice_id: "longanlingxin", label: "龙安灵心 (女 · 旗舰)", lang: "zh-CN" },
          { voice_id: "longanlufeng", label: "龙安鲁风 (男 · 旗舰)", lang: "zh-CN" },
        ],
        default_voice_map: {
          HOST_PRIMARY: "longanlingxin",
          OP_DEDICATED: "longanlufeng",
          NETIZEN_SLOT_0: "longanlingxin",
          NETIZEN_SLOT_1: "longanlufeng",
          NETIZEN_SLOT_2: "longanlingxin",
          NETIZEN_SLOT_3: "longanlufeng",
        },
      },
      {
        model_id: "qwen-audio-3.0-tts-flash",
        label: "Qwen-Audio-3.0-TTS-Flash (非实时 HTTP · 按字符计费)",
        protocol: "dashscope_http_tts",
        default_base_url:
          "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
        supported_languages: ["zh-CN", "en-US", "ja-JP", "ko-KR"],
        default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 1.0 },
        voices: [
          { voice_id: "longanfengyue", label: "龙安风悦 (女)", lang: "zh-CN" },
          { voice_id: "longanyuanfei", label: "龙安元妃 (女)", lang: "zh-CN" },
          { voice_id: "longanlingxi", label: "龙安灵希 (女)", lang: "zh-CN" },
          { voice_id: "longanxiaoxin", label: "龙安小昕 (女)", lang: "zh-CN" },
        ],
        default_voice_map: {
          HOST_PRIMARY: "longanfengyue",
          OP_DEDICATED: "longanyuanfei",
          NETIZEN_SLOT_0: "longanlingxi",
          NETIZEN_SLOT_1: "longanxiaoxin",
          NETIZEN_SLOT_2: "longanfengyue",
          NETIZEN_SLOT_3: "longanyuanfei",
        },
      },
      {
        model_id: "qwen3-tts-flash",
        label: "Qwen3-TTS-Flash (非实时 HTTP · 17 拟人音色 · ¥0.8/万字)",
        protocol: "dashscope_http_tts",
        default_base_url:
          "https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
        supported_languages: ["zh-CN", "en-US", "ja-JP", "ko-KR", "es-ES", "fr-FR", "de-DE"],
        default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 0.8 },
        voices: [
          { voice_id: "Cherry", label: "Cherry (阳光亲切女声 · 默认)", lang: "zh-CN" },
          { voice_id: "Serena", label: "Serena (温和知性女声)", lang: "zh-CN" },
          { voice_id: "Ethan", label: "Ethan (阳光清朗男声)", lang: "zh-CN" },
          { voice_id: "Chelsie", label: "Chelsie (活泼灵动女声)", lang: "zh-CN" },
          { voice_id: "Momo", label: "Momo (俏皮女声)", lang: "zh-CN" },
          { voice_id: "Ryan", label: "Ryan (磁性男声)", lang: "en-US" },
        ],
        default_voice_map: {
          HOST_PRIMARY: "Cherry",
          OP_DEDICATED: "Ethan",
          NETIZEN_SLOT_0: "Serena",
          NETIZEN_SLOT_1: "Chelsie",
          NETIZEN_SLOT_2: "Momo",
          NETIZEN_SLOT_3: "Ryan",
        },
      },
    ],
    voices: [
      { voice_id: "Cherry", label: "Cherry (阳光亲切女声 · 默认)", lang: "zh-CN" },
      { voice_id: "Serena", label: "Serena (温和知性女声)", lang: "zh-CN" },
      { voice_id: "Ethan", label: "Ethan (阳光清朗男声)", lang: "zh-CN" },
      { voice_id: "Chelsie", label: "Chelsie (活泼灵动女声)", lang: "zh-CN" },
    ],
    default_voice_map: {
      HOST_PRIMARY: "Cherry",
      OP_DEDICATED: "Ethan",
      NETIZEN_SLOT_0: "Serena",
      NETIZEN_SLOT_1: "Chelsie",
      NETIZEN_SLOT_2: "Cherry",
      NETIZEN_SLOT_3: "Ethan",
    },
  },
  {
    vendor_key: "deepseek_tts",
    vendor_category: "LLM_TTS",
    display_name: "DeepSeek 官方语音 (TTS)",
    default_region: "CN-Region",
    protocol: "deepseek_tts",
    default_base_url: "https://api.deepseek.com",
    default_model_id: "deepseek-tts-v1",
    default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 0.45 },
    supports_llm_key_reuse: true,
    models: [
      {
        model_id: "deepseek-tts-v1",
        label: "DeepSeek TTS (/v1/tools/tts · 支持 10 语种)",
        supported_languages: DEEPSEEK_TTS_SUPPORTED_LANGUAGES,
        default_billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 0.45 },
      },
    ],
    voices: [
      { voice_id: "stella", label: "stella (女声 · 默认)", lang: "zh-CN" },
      { voice_id: "tide", label: "tide (男声 · 沉稳)", lang: "zh-CN" },
    ],
    default_voice_map: {
      HOST_PRIMARY: "stella",
      OP_DEDICATED: "tide",
      NETIZEN_SLOT_0: "stella",
      NETIZEN_SLOT_1: "tide",
      NETIZEN_SLOT_2: "stella",
      NETIZEN_SLOT_3: "tide",
    },
  },
  {
    vendor_key: "gemini_tts",
    vendor_category: "LLM_TTS",
    display_name: "Google Gemini 3.8 TTS",
    default_region: "Global-Region",
    protocol: "gemini_tts",
    default_base_url: "https://generativelanguage.googleapis.com",
    default_model_id: "gemini-3.8-flash-lite-tts",
    default_billing: { currency: "USD", billing_mode: "PER_1M_TOKENS", price_rate: 0.8 },
    supports_llm_key_reuse: true,
    models: [
      {
        model_id: "gemini-3.8-flash-lite-tts",
        label: "Gemini 3.8 Flash-Lite TTS (高吞吐 GA)",
        default_billing: { currency: "USD", billing_mode: "PER_1M_TOKENS", price_rate: 0.8 },
      },
      {
        model_id: "gemini-3.8-flash-tts",
        label: "Gemini 3.8 Flash TTS (旗舰高表现力 GA)",
        default_billing: { currency: "USD", billing_mode: "PER_1M_TOKENS", price_rate: 1.2 },
      },
      {
        model_id: "gemini-2.5-flash-preview-tts",
        label: "Gemini 2.5 Flash TTS (旧版预览)",
        default_billing: { currency: "USD", billing_mode: "PER_1M_TOKENS", price_rate: 1.2 },
      },
    ],
    voices: [
      { voice_id: "Kore", label: "Kore (Firm)", lang: "en-US" },
      { voice_id: "Puck", label: "Puck (Upbeat)", lang: "en-US" },
      { voice_id: "Charon", label: "Charon (Informative)", lang: "en-US" },
      { voice_id: "Aoede", label: "Aoede (Natural)", lang: "en-US" },
      { voice_id: "Zephyr", label: "Zephyr (Bright)", lang: "en-US" },
      { voice_id: "Fenrir", label: "Fenrir (Energetic)", lang: "en-US" },
    ],
    default_voice_map: {
      HOST_PRIMARY: "Kore",
      OP_DEDICATED: "Puck",
      NETIZEN_SLOT_0: "Charon",
      NETIZEN_SLOT_1: "Aoede",
      NETIZEN_SLOT_2: "Zephyr",
      NETIZEN_SLOT_3: "Fenrir",
    },
  },
  {
    vendor_key: "custom",
    vendor_category: "custom",
    display_name: "自定义 TTS 供应商",
    default_region: "Global-Region",
    protocol: "openai_speech",
    default_base_url: "",
    default_model_id: "",
    default_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 2.0 },
    supports_llm_key_reuse: true,
    models: [],
    voices: [],
    default_voice_map: {},
  },
];

function resolveDefaultSupportedLanguages(rec: PersistedTtsVendorRecord): readonly string[] {
  if (rec.supported_languages && rec.supported_languages.length > 0) {
    return [...rec.supported_languages];
  }
  if (rec.protocol === "deepseek_tts" || rec.preset_vendor_key === "deepseek_tts") {
    return DEEPSEEK_TTS_SUPPORTED_LANGUAGES;
  }
  const preset = TTS_VENDOR_CATALOG_PRESETS.find(
    (p) => p.vendor_key === rec.preset_vendor_key || p.protocol === rec.protocol,
  );
  const modelSpec = preset?.models.find((m) => m.model_id === rec.model_id) ?? preset?.models[0];
  if (modelSpec?.supported_languages && modelSpec.supported_languages.length > 0) {
    return [...modelSpec.supported_languages];
  }
  if (
    rec.protocol === "openai_speech" ||
    rec.protocol === "elevenlabs" ||
    rec.protocol === "gemini_tts"
  ) {
    return GLOBAL_MULTILINGUAL_TTS_LANGUAGES;
  }
  return ["zh-CN", "en-US"];
}

function inferCategoryFromProtocol(
  rawCategory: "NEURAL_TTS" | "LLM_TTS" | "custom" | undefined,
  protocol: TtsProtocolKind,
): TtsVendorCategory {
  const parsed = TtsVendorCategorySchema.safeParse(rawCategory);
  if (parsed.success) {
    return parsed.data;
  }
  return protocol === "deepseek_tts" ||
    protocol === "gemini_tts" ||
    protocol === "dashscope_ws_tts" ||
    protocol === "dashscope_http_tts"
    ? "LLM_TTS"
    : "NEURAL_TTS";
}

function toPublicVendorView(record: PersistedTtsVendorRecord): TtsVendorPublicView {
  const ownKeyTrimmed = record.api_key.trim();
  const hasLinked = Boolean(record.linked_llm_vendor_id && record.linked_llm_vendor_id.length > 0);
  const hasApiKey = ownKeyTrimmed.length > 0 || hasLinked;
  const maskedPreview =
    ownKeyTrimmed.length > 0
      ? maskSecretPreview(ownKeyTrimmed)
      : hasLinked
        ? `linked:${record.linked_llm_vendor_id}`
        : "";

  return {
    id: record.id,
    provider_id: record.provider_id ?? null,
    preset_vendor_key: record.preset_vendor_key,
    vendor_category: record.vendor_category,
    display_name: record.display_name,
    region: record.region,
    protocol: record.protocol,
    base_url: record.base_url,
    model_id: record.model_id,
    enabled: record.enabled,
    priority: record.priority,
    timeout_ms: record.timeout_ms,
    billing: record.billing,
    linked_llm_vendor_id: record.linked_llm_vendor_id,
    voice_map: { ...record.voice_map },
    supported_languages: [...(record.supported_languages ?? [])],
    ...(record.app_id ? { app_id: record.app_id } : {}),
    ...(record.group_id ? { group_id: record.group_id } : {}),
    has_api_key: hasApiKey,
    masked_key_preview: maskedPreview,
  };
}

const LEGACY_INVALID_VOICES_BY_MODEL: Readonly<
  Record<string, { readonly invalid: ReadonlySet<string>; readonly replacement: string }>
> = {
  "qwen-audio-3.0-tts-flash": {
    invalid: new Set(["longanyang", "longanhuan"]),
    replacement: "longanfengyue",
  },
  "qwen-audio-3.0-tts-plus": {
    invalid: new Set(["longanyang", "longanhuan"]),
    replacement: "longanlingxin",
  },
  "qwen-audio-3.1-tts-plus": {
    invalid: new Set(["longanqian_v3.1", "longanyang_v3.1", "longcheng_v3.1"]),
    replacement: "longanlingxin_v3.1",
  },
};

function migrateLegacyTtsVendorRecord(item: PersistedTtsVendorRecord): {
  readonly record: PersistedTtsVendorRecord;
  readonly changed: boolean;
} {
  const rule = LEGACY_INVALID_VOICES_BY_MODEL[item.model_id.trim().toLowerCase()];
  if (!rule) {
    return { record: item, changed: false };
  }
  let changed = false;
  const nextVoiceMap: Record<string, string> = {};
  for (const [slot, val] of Object.entries(item.voice_map)) {
    if (rule.invalid.has(val)) {
      nextVoiceMap[slot] = rule.replacement;
      changed = true;
    } else {
      nextVoiceMap[slot] = val;
    }
  }
  if (!changed) {
    return { record: item, changed: false };
  }
  return {
    record: { ...item, voice_map: nextVoiceMap },
    changed: true,
  };
}

export class PersistentTtsVendorStore {
  private readonly filePath: string;
  private readonly vendorsById = new Map<string, PersistedTtsVendorRecord>();

  constructor(
    dataDir: string,
    private readonly orchestratorUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.filePath = path.join(dataDir, "tts_vendors.json");
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFileOrNullSync(this.filePath);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !Array.isArray((parsed as { vendors?: unknown }).vendors)
    ) {
      this.flushToDisk();
      return;
    }
    const rawList = (parsed as { vendors: PersistedTtsVendorRecord[] }).vendors;
    let mutated = false;
    for (const item of rawList) {
      if (item && typeof item.id === "string" && typeof item.protocol === "string") {
        const migrated = migrateLegacyTtsVendorRecord(item);
        this.vendorsById.set(item.id, migrated.record);
        if (migrated.changed) {
          mutated = true;
        }
      }
    }
    if (mutated) {
      this.flushToDisk();
    }
  }

  private flushToDisk(): void {
    const sorted = [...this.vendorsById.values()].sort(
      (a, b) => a.priority - b.priority || a.id.localeCompare(b.id),
    );
    writeSecureJsonFileSync(this.filePath, { version: 1, vendors: sorted });
  }

  public listPublicViews(): readonly TtsVendorPublicView[] {
    return [...this.vendorsById.values()]
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
      .map(toPublicVendorView);
  }

  public listSimCandidates(): readonly SimVendorCandidate[] {
    const configured = this.listPublicViews();
    if (configured.length > 0) {
      return configured.map((v) => ({
        id: v.id,
        display_name: v.display_name,
        vendor_category: v.vendor_category,
        region: v.region,
        enabled: v.enabled,
        priority: v.priority,
        has_api_key: v.has_api_key,
        billing: v.billing,
        preset_vendor_key: v.preset_vendor_key,
        protocol: v.protocol,
        base_url: v.base_url,
      }));
    }
    return TTS_VENDOR_CATALOG_PRESETS.filter(
      (p): p is TtsCatalogPreset & { vendor_category: TtsVendorCategory } =>
        p.vendor_category !== "custom",
    ).map((preset, idx) => ({
      id: `ref_${preset.vendor_key}`,
      display_name: `${preset.display_name} (目录参考价)`,
      vendor_category: preset.vendor_category,
      region: preset.default_region,
      enabled: true,
      priority: idx + 1,
      has_api_key: true,
      billing: preset.default_billing,
    }));
  }

  public getVendorRecord(vendorId: string): PersistedTtsVendorRecord | null {
    return this.vendorsById.get(vendorId) ?? null;
  }

  public async resolveLinkedLlmCredentials(
    llmVendorId: string,
    expectedRegion: VendorRegionScope,
    traceId: string,
  ): Promise<Result<{ readonly apiKey: string; readonly baseUrl: string }, BffError>> {
    const targetUrl = `${this.orchestratorUrl.replace(/\/+$/, "")}/internal/v2/vendors/resolve-linked-key`;
    try {
      const resp = await this.fetchImpl(targetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          llm_vendor_id: llmVendorId,
          expected_region: expectedRegion,
        }),
      });
      if (resp.status === 403) {
        return {
          ok: false,
          error: {
            status: 403,
            error_code: "REGION_ISOLATION_MISMATCH",
            message: "Cross-region LLM key reuse for TTS is strictly prohibited.",
            trace_id: traceId,
          },
        };
      }
      if (!resp.ok) {
        return {
          ok: false,
          error: {
            status: resp.status === 404 ? 404 : 502,
            error_code: "LINKED_LLM_KEY_RESOLUTION_FAILED",
            message: `Failed to resolve linked LLM vendor ${llmVendorId} (HTTP ${resp.status}).`,
            trace_id: traceId,
          },
        };
      }
      const data = (await resp.json()) as { api_key?: unknown; base_url?: unknown };
      const apiKey = typeof data.api_key === "string" ? data.api_key.trim() : "";
      const baseUrl = typeof data.base_url === "string" ? data.base_url.trim() : "";
      return { ok: true, value: { apiKey, baseUrl } };
    } catch {
      return {
        ok: false,
        error: {
          status: 502,
          error_code: "ORCHESTRATOR_UNAVAILABLE",
          message: "Unable to reach AI Orchestrator to resolve linked LLM vendor key.",
          trace_id: traceId,
        },
      };
    }
  }

  public async upsertVendor(
    rawBody: unknown,
    traceId: string,
  ): Promise<Result<TtsVendorPublicView, BffError>> {
    const parsed = UpsertTtsVendorRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          status: 422,
          error_code: "INVALID_TTS_VENDOR_CONFIG",
          message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          trace_id: traceId,
        },
      };
    }
    const input = parsed.data;
    if (
      isGlobalOnlyVendor({
        vendorKey: input.preset_vendor_key,
        protocol: input.protocol,
        baseUrl: input.base_url,
      }) &&
      input.region !== "Global-Region"
    ) {
      return {
        ok: false,
        error: {
          status: 422,
          error_code: "INVALID_VENDOR_REGION",
          message:
            "海外厂商（OpenAI / Gemini / ElevenLabs）仅允许配置为「海外通用 (Global-Region)」。",
          trace_id: traceId,
        },
      };
    }
    if (!input.billing) {
      return {
        ok: false,
        error: {
          status: 422,
          error_code: "INVALID_TTS_BILLING",
          message: "TTS vendor billing configuration is mandatory.",
          trace_id: traceId,
        },
      };
    }

    const existing = input.id ? this.vendorsById.get(input.id) : undefined;
    const resolvedInput = await this.validateAndResolveUpsertCredentials(input, existing, traceId);
    if (!resolvedInput.ok) {
      return resolvedInput;
    }

    const record = this.buildPersistedRecord(input, input.billing, existing, resolvedInput.value);
    this.vendorsById.set(record.id, record);
    this.flushToDisk();
    return { ok: true, value: toPublicVendorView(record) };
  }

  private resolveOptionalAppGroup(
    input: z.infer<typeof UpsertTtsVendorRequestSchema>,
    existing: PersistedTtsVendorRecord | undefined,
  ): { readonly app_id?: string; readonly group_id?: string } {
    const appId = input.app_id ?? existing?.app_id;
    const groupId = input.group_id ?? existing?.group_id;
    return {
      ...(appId ? { app_id: appId } : {}),
      ...(groupId ? { group_id: groupId } : {}),
    };
  }

  private buildPersistedRecord(
    input: z.infer<typeof UpsertTtsVendorRequestSchema>,
    billing: TtsBillingConfig,
    existing: PersistedTtsVendorRecord | undefined,
    resolved: {
      readonly effectiveApiKey: string;
      readonly effectiveBaseUrl: string;
      readonly linkedId: string | null;
    },
  ): PersistedTtsVendorRecord {
    const fallbackId = input.id ?? `tts_${crypto.randomBytes(4).toString("hex")}`;
    return {
      id: existing?.id ?? fallbackId,
      provider_id: input.provider_id ?? existing?.provider_id ?? null,
      preset_vendor_key: input.preset_vendor_key ?? existing?.preset_vendor_key ?? "custom",
      vendor_category: inferCategoryFromProtocol(input.vendor_category, input.protocol),
      display_name: input.display_name,
      region: input.region,
      protocol: input.protocol,
      base_url: resolved.effectiveBaseUrl,
      api_key: resolved.effectiveApiKey,
      ...this.resolveOptionalAppGroup(input, existing),
      model_id: input.model_id,
      enabled: input.enabled ?? existing?.enabled ?? true,
      priority: input.priority ?? existing?.priority ?? this.vendorsById.size + 1,
      timeout_ms: input.timeout_ms ?? existing?.timeout_ms ?? 15_000,
      billing,
      linked_llm_vendor_id: resolved.linkedId,
      voice_map: input.voice_map ?? existing?.voice_map ?? {},
      supported_languages: [...(input.supported_languages ?? existing?.supported_languages ?? [])],
    };
  }

  private static applyProviderSyncPatch(
    rec: PersistedTtsVendorRecord,
    patch: {
      readonly region: VendorRegionScope;
      readonly apiKey?: string;
      readonly appId?: string;
      readonly groupId?: string;
    },
  ): PersistedTtsVendorRecord {
    const effectiveRegion: VendorRegionScope = isGlobalOnlyVendor({
      vendorKey: rec.preset_vendor_key,
      protocol: rec.protocol,
      baseUrl: rec.base_url,
    })
      ? "Global-Region"
      : patch.region;
    const trimmedKey = patch.apiKey?.trim() ?? "";
    return {
      ...rec,
      region: effectiveRegion,
      ...(trimmedKey.length > 0 ? { api_key: trimmedKey } : {}),
      ...(patch.appId !== undefined ? { app_id: patch.appId } : {}),
      ...(patch.groupId !== undefined ? { group_id: patch.groupId } : {}),
    };
  }

  public syncProviderCredentials(
    providerId: string,
    patch: {
      readonly region: VendorRegionScope;
      readonly apiKey?: string;
      readonly appId?: string;
      readonly groupId?: string;
    },
  ): number {
    let updatedCount = 0;
    for (const [id, rec] of this.vendorsById.entries()) {
      if (rec.provider_id !== providerId) {
        continue;
      }
      this.vendorsById.set(id, PersistentTtsVendorStore.applyProviderSyncPatch(rec, patch));
      updatedCount += 1;
    }
    if (updatedCount > 0) {
      this.flushToDisk();
    }
    return updatedCount;
  }

  public deleteVendorsForProvider(providerId: string): number {
    let deleted = 0;
    for (const [id, rec] of [...this.vendorsById.entries()]) {
      if (rec.provider_id === providerId) {
        this.vendorsById.delete(id);
        deleted += 1;
      }
    }
    if (deleted > 0) {
      this.flushToDisk();
    }
    return deleted;
  }

  private resolveNormalizedLinkedId(
    input: z.infer<typeof UpsertTtsVendorRequestSchema>,
    existing: PersistedTtsVendorRecord | undefined,
  ): string | null {
    const rawLinked =
      input.linked_llm_vendor_id !== undefined
        ? input.linked_llm_vendor_id
        : (existing?.linked_llm_vendor_id ?? null);
    return rawLinked && rawLinked.trim().length > 0 ? rawLinked.trim() : null;
  }

  private async validateAndResolveUpsertCredentials(
    input: z.infer<typeof UpsertTtsVendorRequestSchema>,
    existing: PersistedTtsVendorRecord | undefined,
    traceId: string,
  ): Promise<
    Result<
      {
        readonly effectiveApiKey: string;
        readonly effectiveBaseUrl: string;
        readonly linkedId: string | null;
      },
      BffError
    >
  > {
    const incomingKey = input.api_key?.trim() ?? "";
    const effectiveApiKey = incomingKey.length > 0 ? incomingKey : (existing?.api_key ?? "");
    const linkedId = this.resolveNormalizedLinkedId(input, existing);
    let effectiveBaseUrl = (input.base_url?.trim() || existing?.base_url || "").trim();

    if (linkedId && effectiveApiKey.length === 0) {
      const linkedRes = await this.resolveLinkedLlmCredentials(linkedId, input.region, traceId);
      if (!linkedRes.ok) {
        return linkedRes;
      }
      effectiveBaseUrl = effectiveBaseUrl || linkedRes.value.baseUrl;
    }

    if (effectiveBaseUrl.length === 0) {
      return {
        ok: false,
        error: {
          status: 422,
          error_code: "INVALID_TTS_BASE_URL",
          message: "base_url is required for cloud TTS vendor.",
          trace_id: traceId,
        },
      };
    }

    return { ok: true, value: { effectiveApiKey, effectiveBaseUrl, linkedId } };
  }

  public deleteVendor(vendorId: string): boolean {
    const deleted = this.vendorsById.delete(vendorId);
    if (deleted) {
      this.flushToDisk();
    }
    return deleted;
  }

  public async buildRuntimeCloudVendors(
    regionFilter?: RegionCode,
  ): Promise<readonly CloudTtsVendorConfig[]> {
    const out: CloudTtsVendorConfig[] = [];
    for (const rec of this.vendorsById.values()) {
      if (
        regionFilter &&
        !vendorRegionMatches(rec.region, regionFilter, {
          vendorKey: rec.preset_vendor_key,
          protocol: rec.protocol,
          baseUrl: rec.base_url,
        })
      ) {
        continue;
      }
      const resolved = await this.toCloudConfigWithResolvedKey(rec, "trc_runtime_route");
      if (resolved.ok) {
        out.push(resolved.value);
      }
    }
    return out;
  }

  public async toCloudConfigWithResolvedKey(
    rec: PersistedTtsVendorRecord,
    traceId: string,
  ): Promise<Result<CloudTtsVendorConfig, BffError>> {
    let apiKey = rec.api_key.trim();
    let baseUrl = rec.base_url.trim();

    if (apiKey.length === 0 && rec.linked_llm_vendor_id) {
      const linked = await this.resolveLinkedLlmCredentials(
        rec.linked_llm_vendor_id,
        rec.region,
        traceId,
      );
      if (!linked.ok) {
        return linked;
      }
      apiKey = linked.value.apiKey;
      if (baseUrl.length === 0) {
        baseUrl = linked.value.baseUrl;
      }
    }

    return {
      ok: true,
      value: {
        id: rec.id,
        displayName: rec.display_name,
        region: rec.region,
        protocol: rec.protocol,
        baseUrl,
        apiKey,
        ...(rec.app_id ? { appId: rec.app_id } : {}),
        ...(rec.group_id ? { groupId: rec.group_id } : {}),
        modelId: rec.model_id,
        enabled: rec.enabled,
        priority: rec.priority,
        voiceMap: rec.voice_map,
        timeoutMs: rec.timeout_ms,
        supportedLanguages: resolveDefaultSupportedLanguages(rec),
        billing: rec.billing,
      },
    };
  }
}

export class PersistentRoutingPolicyStore {
  private readonly filePath: string;
  private policy: RoutingPolicyConfig;
  public readonly livePublicDomainsSet: Set<string>;

  constructor(
    dataDir: string,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {
    this.filePath = path.join(dataDir, "routing_policy.json");
    this.policy = this.loadOrInitPolicy();
    this.livePublicDomainsSet = new Set(
      this.policy.public_domain_whitelist.map((d) => d.toLowerCase()),
    );
  }

  private loadOrInitPolicy(): RoutingPolicyConfig {
    const parsed = readJsonFileOrNullSync(this.filePath);
    const defaultPolicy: RoutingPolicyConfig = {
      t_hedge_ms: 650,
      t_tts_timeout_ms: 12_000,
      usd_to_cny_rate: 7.2,
      max_run_budget_cny: 5.0,
      free_tier_prefer_macos_offline: true,
      public_domain_whitelist: [
        "www.reddit.com",
        "news.ycombinator.com",
        "v2ex.com",
        "public.samples.internal",
      ],
      updated_at_ms: this.nowEpochMs(),
    };
    if (typeof parsed !== "object" || parsed === null) {
      writeSecureJsonFileSync(this.filePath, defaultPolicy);
      return defaultPolicy;
    }
    const rec = parsed as Partial<RoutingPolicyConfig>;
    return {
      t_hedge_ms: typeof rec.t_hedge_ms === "number" ? rec.t_hedge_ms : defaultPolicy.t_hedge_ms,
      t_tts_timeout_ms:
        typeof rec.t_tts_timeout_ms === "number"
          ? rec.t_tts_timeout_ms
          : defaultPolicy.t_tts_timeout_ms,
      usd_to_cny_rate:
        typeof rec.usd_to_cny_rate === "number"
          ? rec.usd_to_cny_rate
          : defaultPolicy.usd_to_cny_rate,
      max_run_budget_cny:
        typeof rec.max_run_budget_cny === "number"
          ? rec.max_run_budget_cny
          : defaultPolicy.max_run_budget_cny,
      free_tier_prefer_macos_offline:
        typeof rec.free_tier_prefer_macos_offline === "boolean"
          ? rec.free_tier_prefer_macos_offline
          : defaultPolicy.free_tier_prefer_macos_offline,
      public_domain_whitelist: Array.isArray(rec.public_domain_whitelist)
        ? rec.public_domain_whitelist.filter((x): x is string => typeof x === "string")
        : defaultPolicy.public_domain_whitelist,
      updated_at_ms:
        typeof rec.updated_at_ms === "number" ? rec.updated_at_ms : defaultPolicy.updated_at_ms,
    };
  }

  public getPolicy(): RoutingPolicyConfig {
    return this.policy;
  }

  public updatePolicy(patch: z.infer<typeof UpdateRoutingPolicySchema>): RoutingPolicyConfig {
    const incomingDomains = patch.public_domain_whitelist ?? patch.public_whitelist_domains;
    const normalizedDomains = incomingDomains
      ? [...new Set(incomingDomains.map((d) => d.trim().toLowerCase()).filter(Boolean))]
      : this.policy.public_domain_whitelist;

    this.policy = {
      t_hedge_ms: patch.t_hedge_ms ?? this.policy.t_hedge_ms,
      t_tts_timeout_ms: patch.t_tts_timeout_ms ?? this.policy.t_tts_timeout_ms,
      usd_to_cny_rate: patch.usd_to_cny_rate ?? this.policy.usd_to_cny_rate,
      max_run_budget_cny: patch.max_run_budget_cny ?? this.policy.max_run_budget_cny,
      free_tier_prefer_macos_offline:
        patch.free_tier_prefer_macos_offline ?? this.policy.free_tier_prefer_macos_offline,
      public_domain_whitelist: normalizedDomains,
      updated_at_ms: this.nowEpochMs(),
    };

    this.livePublicDomainsSet.clear();
    for (const dom of normalizedDomains) {
      this.livePublicDomainsSet.add(dom.toLowerCase());
    }
    writeSecureJsonFileSync(this.filePath, this.policy);
    return this.policy;
  }
}
