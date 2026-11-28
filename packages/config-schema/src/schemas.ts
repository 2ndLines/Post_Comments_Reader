import { CurrencyCodeSchema, RegionCodeSchema, TargetLanguageCodeSchema } from "@pcr/contracts";
import { z } from "zod";

export const TtsBillingModeSchema = z.enum(["PER_10K_CHARS", "PER_1M_TOKENS", "PER_MINUTE_AUDIO"]);
export type TtsBillingMode = z.infer<typeof TtsBillingModeSchema>;

export const LlmVendorProtocolSchema = z.enum(["openai_compatible", "anthropic", "gemini"]);
export type LlmVendorProtocol = z.infer<typeof LlmVendorProtocolSchema>;

export const TtsVendorProtocolSchema = z.enum(["openai_compatible", "tts_http", "tts_ws"]);
export type TtsVendorProtocol = z.infer<typeof TtsVendorProtocolSchema>;

export const AsrVendorProtocolSchema = z.enum(["openai_compatible", "asr_http"]);
export type AsrVendorProtocol = z.infer<typeof AsrVendorProtocolSchema>;

export const ApiKeyEnvVarSchema = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/);
export const VendorEndpointUrlSchema = z.string().url().max(512);

export const TextCreditRateItemSchema = z
  .object({
    provider_id: z.string().min(1).max(64),
    model_id: z.string().min(1).max(128),
    input_mc_per_1m_tokens: z.number().int().min(0),
    cached_input_mc_per_1m_tokens: z.number().int().min(0),
    output_mc_per_1m_tokens: z.number().int().min(0),
  })
  .strict();

export const TtsCreditRateItemSchema = z
  .object({
    provider_id: z.string().min(1).max(64),
    model_id: z.string().min(1).max(128),
    billing_mode: TtsBillingModeSchema,
    rate_mc_per_unit: z.number().int().min(0),
  })
  .strict();

export const CreditRatesConfigSchema = z
  .object({
    schema_version: z.literal("1"),
    region_code: RegionCodeSchema,
    effective_from_epoch_ms: z.number().int().min(0),
    text_rates: z.array(TextCreditRateItemSchema).min(1),
    tts_rates: z.array(TtsCreditRateItemSchema).min(1),
  })
  .strict();
export type CreditRatesConfig = z.infer<typeof CreditRatesConfigSchema>;

export const LlmVendorPricingItemSchema = z
  .object({
    provider_id: z.string().min(1).max(64),
    model_id: z.string().min(1).max(128),
    currency: CurrencyCodeSchema,
    input_micros_per_1m_tokens: z.number().int().min(0),
    cached_input_micros_per_1m_tokens: z.number().int().min(0),
    output_micros_per_1m_tokens: z.number().int().min(0),
    protocol: LlmVendorProtocolSchema.optional(),
    endpoint: VendorEndpointUrlSchema.optional(),
    api_key_env_var: ApiKeyEnvVarSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export const TtsVendorPricingItemSchema = z
  .object({
    provider_id: z.string().min(1).max(64),
    model_id: z.string().min(1).max(128),
    currency: CurrencyCodeSchema,
    billing_mode: TtsBillingModeSchema,
    unit_price_micros: z.number().int().min(0),
    protocol: TtsVendorProtocolSchema.optional(),
    endpoint: VendorEndpointUrlSchema.optional(),
    api_key_env_var: ApiKeyEnvVarSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export const AsrVendorPricingItemSchema = z
  .object({
    provider_id: z.string().min(1).max(64),
    model_id: z.string().min(1).max(128),
    currency: CurrencyCodeSchema,
    billing_mode: TtsBillingModeSchema,
    unit_price_micros: z.number().int().min(0),
    protocol: AsrVendorProtocolSchema.optional(),
    endpoint: VendorEndpointUrlSchema.optional(),
    api_key_env_var: ApiKeyEnvVarSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export const VendorPricingConfigSchema = z
  .object({
    schema_version: z.literal("1"),
    region_code: RegionCodeSchema,
    usd_to_cny_rate: z.number().positive(),
    llm_vendors: z.array(LlmVendorPricingItemSchema).min(1),
    tts_vendors: z.array(TtsVendorPricingItemSchema).min(1),
    asr_vendors: z.array(AsrVendorPricingItemSchema).optional(),
  })
  .strict();
export type VendorPricingConfig = z.infer<typeof VendorPricingConfigSchema>;

export const VoiceCalibrationItemSchema = z
  .object({
    voice_id: z.string().min(1).max(64),
    provider_id: z.string().min(1).max(64),
    resolved_voice_id: z.string().min(1).max(128),
    target_lang: TargetLanguageCodeSchema,
    gain_db: z.number().min(-24).max(24),
    peak_limit_dbtp: z.number().min(-6).max(-1),
  })
  .strict();

export const VoicesConfigSchema = z
  .object({
    schema_version: z.literal("1"),
    region_code: RegionCodeSchema,
    target_loudness_lufs: z.number().min(-24).max(-10),
    voices: z.array(VoiceCalibrationItemSchema).min(1),
  })
  .strict();
export type VoicesConfig = z.infer<typeof VoicesConfigSchema>;

export const TierQuotaPolicySchema = z
  .object({
    period_pool_mc: z.number().int().min(0),
    daily_fup_calls: z.number().int().min(1),
  })
  .strict();

export const QuotasConfigSchema = z
  .object({
    schema_version: z.literal("1"),
    region_code: RegionCodeSchema,
    charge_shared_cache_hit: z.boolean(),
    comp_max_mc: z.number().int().min(1),
    comp_daily_mc: z.number().int().min(1),
    tiers: z
      .object({
        FREE: TierQuotaPolicySchema,
        PLUS: TierQuotaPolicySchema,
        PRO: TierQuotaPolicySchema,
      })
      .strict(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.comp_max_mc > val.comp_daily_mc) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "comp_max_mc must not exceed comp_daily_mc",
      });
    }
  });
export type QuotasConfig = z.infer<typeof QuotasConfigSchema>;

export const OpsConfigSchema = z
  .object({
    schema_version: z.literal("1"),
    region_code: RegionCodeSchema,
    reauth_sec: z.number().int().min(30).max(3600),
    admin_idle_sec: z.number().int().min(60).max(86400),
    flag_max_hours: z.number().int().min(1).max(168),
    flag_apply_sec: z.number().int().min(1).max(300),
    purge_max_sec: z.number().int().min(1).max(3600),
    require_maker_checker: z.boolean(),
    log_export_max_records: z.number().int().min(1).max(10000),
    log_export_max_bytes: z.number().int().min(1024).max(10_485_760),
  })
  .strict();
export type OpsConfig = z.infer<typeof OpsConfigSchema>;

export const RuntimeConfigSchema = z
  .object({
    schema_version: z.literal("1"),
    region_code: RegionCodeSchema,
    window_ahead_sec: z.number().int().min(5).max(600),
    ahead_max_utterances: z.number().int().min(1).max(100),
    low_water_sec: z.number().int().min(1).max(599),
    pause_abort_sec: z.number().int().min(5).max(600),
    resume_ttl_sec: z.number().int().min(60).max(86400),
    hedge_ms: z.number().int().min(50).max(30000),
    tts_timeout_ms: z.number().int().min(100).max(60000),
    llm_timeout_ms: z.number().int().min(500).max(120000),
    voice_slot_count: z.number().int().min(4).max(32),
    public_text_ttl_hours: z.number().int().min(1).max(8760),
    public_audio_ttl_hours: z.number().int().min(1).max(8760),
    private_ttl_hours: z.number().int().min(1).max(720),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.low_water_sec >= val.window_ahead_sec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "low_water_sec must be strictly less than window_ahead_sec",
      });
    }
    if (val.hedge_ms >= val.tts_timeout_ms) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "hedge_ms must be strictly less than tts_timeout_ms",
      });
    }
  });
export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;

function checkBundleRegionAlignment(
  bundleRegion: string,
  subRegions: readonly (readonly [string, string])[],
  ctx: z.RefinementCtx,
): void {
  for (const [domain, domainRegion] of subRegions) {
    if (domainRegion !== bundleRegion) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Domain ${domain} region_code (${domainRegion}) must match bundle region_code (${bundleRegion})`,
      });
    }
  }
}

export const ConfigBundlePayloadSchema = z
  .object({
    bundle_version: z.literal("1"),
    config_version: z.string().min(1).max(64),
    region_code: RegionCodeSchema,
    git_sha: z.string().regex(/^[0-9a-f]{40}$/),
    created_at_epoch_ms: z.number().int().min(0),
    credit_rates: CreditRatesConfigSchema,
    vendor_pricing: VendorPricingConfigSchema,
    voices: VoicesConfigSchema,
    quotas: QuotasConfigSchema,
    ops: OpsConfigSchema,
    runtime: RuntimeConfigSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    checkBundleRegionAlignment(
      val.region_code,
      [
        ["credit_rates", val.credit_rates.region_code],
        ["vendor_pricing", val.vendor_pricing.region_code],
        ["voices", val.voices.region_code],
        ["quotas", val.quotas.region_code],
        ["ops", val.ops.region_code],
        ["runtime", val.runtime.region_code],
      ],
      ctx,
    );
  });
export type ConfigBundlePayload = z.infer<typeof ConfigBundlePayloadSchema>;
