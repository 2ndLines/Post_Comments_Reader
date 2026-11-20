import { z } from "zod";

export const RuntimeParamsSchema = z
  .object({
    selection: z
      .object({
        n_brief: z.number().int().min(1),
        n_min: z.number().int().min(1),
        n_max: z.number().int().min(1),
        n_deep: z.number().int().min(2),
      })
      .strict(),
    ingestion: z
      .object({
        n_pre_posts: z.number().int().min(1),
        c_batch_comments: z.number().int().min(10),
        n_redir_max: z.number().int().min(0).max(10),
        b_max_bytes: z.number().int().min(65536),
        tau_lineage: z.number().gt(0).max(1),
        ext_grab_timeout_ms: z.number().int().min(500).max(2500),
      })
      .strict(),
    reranker: z
      .object({
        w_u: z.number().min(0),
        w_d: z.number().min(0),
        w_s: z.number().min(0),
        w_t: z.number().min(0),
        l_sat: z.number().int().min(1),
        theta_brief: z.number().gt(0).lt(1),
        theta_junk: z.number().gt(0).lt(1),
        beta_op: z.number().gt(1),
        beta_warn: z.number().gt(1),
        t_half_hours: z.number().gt(0),
      })
      .strict(),
    synthesis: z
      .object({
        k_voice: z.number().int().min(4),
        eta_pub_target_pct: z.number().gt(0).lt(100),
        t_hedge_ms: z.number().int().min(50),
        t_tts_timeout_ms: z.number().int().min(100),
        t_utt_max_sec: z.number().int().min(5),
        t_sil_max_ms: z.number().int().min(200),
        t_priv_ttl_min: z.number().int().min(1),
        target_loudness_lufs: z.number(),
        max_true_peak_dbtp: z.number(),
        pause_turn_ms: z.number().int().min(50),
        pause_topic_ms: z.number().int().min(50),
        pause_narrative_ms: z.number().int().min(50),
      })
      .strict(),
    client_limits: z
      .object({
        ext_ram_max_bytes: z.number().int().max(15728640),
        bg_ram_max_bytes: z.number().int().min(16777216),
        audio_lru_max_bytes: z.number().int().max(104857600),
        db_hwm_bytes: z.number().int().min(10485760),
        disk_total_max_bytes: z.number().int().max(419430400),
        unbookmarked_retention_days: z.number().int().min(1),
        audio_preload_buffer_sec: z.number().min(2.0),
        prev_guard_sec: z.number().min(1.0),
        rewind_step_sec: z.number().min(5.0),
      })
      .strict(),
    commercial: z
      .object({
        q_free_standard_sec: z.number().int().min(0),
        q_plus_standard_sec: z.number().int().min(0),
        q_pro_standard_sec: z.number().int().min(0),
        p_plus_usd: z.number().min(0),
        p_pro_usd: z.number().min(0),
        r_daily_fup: z.number().int().min(1),
      })
      .strict(),
  })
  .strict();

export type RuntimeParams = z.infer<typeof RuntimeParamsSchema>;

export type RuntimeParamsOverrides = {
  readonly [K in keyof RuntimeParams]?: Partial<RuntimeParams[K]>;
};

export const DEFAULT_RUNTIME_PARAMS: RuntimeParams = {
  selection: {
    n_brief: 3,
    n_min: 8,
    n_max: 12,
    n_deep: 20,
  },
  ingestion: {
    n_pre_posts: 3,
    c_batch_comments: 70,
    n_redir_max: 3,
    b_max_bytes: 5242880,
    tau_lineage: 0.85,
    ext_grab_timeout_ms: 2500,
  },
  reranker: {
    w_u: 0.35,
    w_d: 0.35,
    w_s: 0.2,
    w_t: 0.1,
    l_sat: 60,
    theta_brief: 0.45,
    theta_junk: 0.15,
    beta_op: 1.5,
    beta_warn: 1.35,
    t_half_hours: 72.0,
  },
  synthesis: {
    k_voice: 4,
    eta_pub_target_pct: 50.0,
    t_hedge_ms: 650,
    t_tts_timeout_ms: 1000,
    t_utt_max_sec: 45,
    t_sil_max_ms: 1200,
    t_priv_ttl_min: 30,
    target_loudness_lufs: -16.0,
    max_true_peak_dbtp: -1.0,
    pause_turn_ms: 200,
    pause_topic_ms: 350,
    pause_narrative_ms: 550,
  },
  client_limits: {
    ext_ram_max_bytes: 15728640,
    bg_ram_max_bytes: 83886080,
    audio_lru_max_bytes: 104857600,
    db_hwm_bytes: 251658240,
    disk_total_max_bytes: 419430400,
    unbookmarked_retention_days: 30,
    audio_preload_buffer_sec: 10.0,
    prev_guard_sec: 3.0,
    rewind_step_sec: 15.0,
  },
  commercial: {
    q_free_standard_sec: 1800,
    q_plus_standard_sec: 36000,
    q_pro_standard_sec: 144000,
    p_plus_usd: 4.99,
    p_pro_usd: 14.99,
    r_daily_fup: 60,
  },
};

export function mergeRuntimeParams(overrides?: RuntimeParamsOverrides): RuntimeParams {
  if (!overrides) {
    return DEFAULT_RUNTIME_PARAMS;
  }
  return RuntimeParamsSchema.parse({
    selection: { ...DEFAULT_RUNTIME_PARAMS.selection, ...overrides.selection },
    ingestion: { ...DEFAULT_RUNTIME_PARAMS.ingestion, ...overrides.ingestion },
    reranker: { ...DEFAULT_RUNTIME_PARAMS.reranker, ...overrides.reranker },
    synthesis: { ...DEFAULT_RUNTIME_PARAMS.synthesis, ...overrides.synthesis },
    client_limits: { ...DEFAULT_RUNTIME_PARAMS.client_limits, ...overrides.client_limits },
    commercial: { ...DEFAULT_RUNTIME_PARAMS.commercial, ...overrides.commercial },
  });
}
