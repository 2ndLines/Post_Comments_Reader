export const REGION_CODES = ["CN-Region", "Global-Region"] as const;
export type RegionCode = (typeof REGION_CODES)[number];

export const VENDOR_REGION_SCOPES = ["CN-Region", "Global-Region", "ALL-Regions"] as const;
export type VendorRegionScope = (typeof VENDOR_REGION_SCOPES)[number];

export const GLOBAL_ONLY_VENDOR_KEYS: ReadonlySet<string> = new Set([
  "openai",
  "openai_speech",
  "gemini",
  "gemini_tts",
  "anthropic",
  "elevenlabs",
]);

export const CACHE_DOMAINS = ["PUBLIC", "PRIVATE"] as const;
export type CacheDomain = (typeof CACHE_DOMAINS)[number];

export const SUBSCRIPTION_TIERS = ["FREE", "PLUS", "PRO"] as const;
export type SubscriptionTier = (typeof SUBSCRIPTION_TIERS)[number];

export const TARGET_LANGUAGES = [
  "zh-CN",
  "zh-TW",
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
  "th-TH",
  "vi-VN",
  "ar-SA",
] as const;
export type TargetLanguageCode = (typeof TARGET_LANGUAGES)[number];

export const PER_POST_OVERRIDES = ["AUTO", "TRANSLATED_ONLY", "ORIGINAL_AUDIO"] as const;
export type PerPostOverride = (typeof PER_POST_OVERRIDES)[number];

export const DIRECTOR_MODES = [
  "SOLO_RADIO",
  "ROUNDTABLE",
  "FIRESIDE",
  "RAPID_FIRE",
  "CROWDSOURCED_LIST",
] as const;
export type DirectorMode = (typeof DIRECTOR_MODES)[number];

export const DENSITY_TIERS = ["BRIEF", "STANDARD", "DEEP"] as const;
export type DensityTier = (typeof DENSITY_TIERS)[number];

export const EMOTION_TAGS = [
  "NEUTRAL",
  "EMPHATIC",
  "SARCASTIC",
  "LAUGHING",
  "DOUBTFUL",
  "SOLEMN",
  "EXCITED",
  "WHISPER",
] as const;
export type EmotionTag = (typeof EMOTION_TAGS)[number];

export const UNIT_KINDS = ["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];

export const MEDIA_ONLY_TYPES = ["NONE", "IMAGE"] as const;
export type MediaOnlyType = (typeof MEDIA_ONLY_TYPES)[number];

export const VIDEO_CHAPTER_MODES = [
  "NONE",
  "SKIP_BGM",
  "NATIVE_TRACK",
  "LOCAL_ASR_TRANSLATE",
] as const;
export type VideoChapterMode = (typeof VIDEO_CHAPTER_MODES)[number];

export const UTTERANCE_KINDS = [
  "HOST_TRANSITION",
  "SAME_LANG_VERBATIM",
  "CROSS_LANG_TRANSLATED",
  "MEDIA_NOTICE",
] as const;
export type UtteranceKind = (typeof UTTERANCE_KINDS)[number];

export const VOICE_SLOTS = [
  "HOST_PRIMARY",
  "OP_DEDICATED",
  "NETIZEN_SLOT_0",
  "NETIZEN_SLOT_1",
  "NETIZEN_SLOT_2",
  "NETIZEN_SLOT_3",
] as const;
export type VoiceSlot = (typeof VOICE_SLOTS)[number];

export const CURRENCY_CODES = ["CNY", "USD"] as const;
export type CurrencyCode = (typeof CURRENCY_CODES)[number];

export const LLM_BILLING_MODES = ["PER_1M_TOKENS", "PER_CALL"] as const;
export type LlmBillingMode = (typeof LLM_BILLING_MODES)[number];

export const LLM_PROTOCOLS = ["openai_compatible", "gemini_native", "anthropic_native"] as const;
export type LlmProtocolKind = (typeof LLM_PROTOCOLS)[number];

export const LLM_PROTOCOLS_BY_REGION: Readonly<
  Record<VendorRegionScope, readonly LlmProtocolKind[]>
> = {
  "CN-Region": ["openai_compatible", "anthropic_native"],
  "Global-Region": ["openai_compatible", "gemini_native", "anthropic_native"],
  "ALL-Regions": ["openai_compatible", "anthropic_native"],
};

export const LLM_ROLES = ["selector", "translator", "verifier", "moderator"] as const;
export type LlmRoleSlot = (typeof LLM_ROLES)[number];

export const TTS_VENDOR_CATEGORIES = ["NEURAL_TTS", "LLM_TTS"] as const;
export type TtsVendorCategory = (typeof TTS_VENDOR_CATEGORIES)[number];

export const TTS_PROTOCOLS = [
  "openai_speech",
  "elevenlabs",
  "volcengine_http",
  "minimax_t2a",
  "deepseek_tts",
  "gemini_tts",
  "dashscope_ws_tts",
  "dashscope_http_tts",
] as const;
export type TtsProtocolKind = (typeof TTS_PROTOCOLS)[number];

export const TTS_PROTOCOLS_BY_REGION: Readonly<
  Record<VendorRegionScope, readonly TtsProtocolKind[]>
> = {
  "CN-Region": [
    "dashscope_http_tts",
    "dashscope_ws_tts",
    "volcengine_http",
    "minimax_t2a",
    "deepseek_tts",
    "openai_speech",
  ],
  "Global-Region": ["openai_speech", "elevenlabs", "gemini_tts", "minimax_t2a"],
  "ALL-Regions": [
    "dashscope_http_tts",
    "dashscope_ws_tts",
    "volcengine_http",
    "minimax_t2a",
    "deepseek_tts",
    "openai_speech",
  ],
};

export const TTS_BILLING_MODES = ["PER_10K_CHARS", "PER_MINUTE_AUDIO", "PER_1M_TOKENS"] as const;
export type TtsBillingMode = (typeof TTS_BILLING_MODES)[number];

export const MOUNTED_WORKFLOW_KINDS = [
  "TTS_SYNTHESIZE_PUBLIC",
  "TTS_SYNTHESIZE_PRIVATE",
  "SSE_ORCHESTRATE_SAME_LANG",
  "SSE_ORCHESTRATE_CROSS_LANG",
  "CLEAN_AND_SCRIPT_GEN",
] as const;
export type MountedWorkflowKind = (typeof MOUNTED_WORKFLOW_KINDS)[number];

export type WorkbenchNavKey =
  | "dashboard"
  | "reports"
  | "quality"
  | "concurrency"
  | "accounts"
  | "infra";

export type QualityLabStep = "ingest" | "script" | "tts";

export const TEST_RUN_KINDS = [
  "QUALITY_PIPELINE",
  "CONCURRENCY_LOAD",
  "SECURITY_REDLINES",
  "COST_SIMULATION",
  "BASELINE_SUITE",
] as const;
export type TestRunKind = (typeof TEST_RUN_KINDS)[number];

export const GATE_VERDICTS = ["PASS", "WARN", "FAIL"] as const;
export type GateVerdict = (typeof GATE_VERDICTS)[number];

export const TEST_DIMENSION_KEYS = [
  "FUNCTIONAL",
  "AI_ACOUSTIC_QUALITY",
  "SECURITY_REDLINES",
  "CONCURRENCY_CACHE",
  "FINOPS_COST",
] as const;
export type TestDimensionKey = (typeof TEST_DIMENSION_KEYS)[number];

export interface LanguagePrefs {
  target_lang: TargetLanguageCode;
  passthrough_langs: TargetLanguageCode[];
  per_post_override: PerPostOverride;
}

export interface DirectorPrefs {
  mode: DirectorMode;
  density_tier: DensityTier;
  op_must_read: boolean;
  pitfall_boost: boolean;
  filter_low_info: boolean;
}

export interface VideoChapterDescriptor {
  has_video: boolean;
  video_chapter_mode: VideoChapterMode;
  detected_audio_lang: string | null;
}

export interface ResumeCursor {
  ephemeral_task_id: string | null;
  last_ack_utterance_seq: number;
}

export interface UserIosPrefs {
  language_prefs: LanguagePrefs;
  director_prefs: DirectorPrefs;
  default_cache_domain: CacheDomain;
  video_chapter: VideoChapterDescriptor;
  tau_lineage: number;
  c_batch_comments: number;
  resume_cursor: ResumeCursor;
}

export interface MountedTaskConfig {
  workflow_kind: MountedWorkflowKind;
  sample_pack_id: string;
  target_cache_domain: CacheDomain;
}

export interface AuthSessionCredentials {
  accessToken: string;
  homeRegion: RegionCode;
  hmacSigningKey: string;
}

export interface WorkbenchUserAccount {
  accountId: string;
  email: string;
  username: string;
  homeRegion: RegionCode;
  subscriptionTier: SubscriptionTier;
  remainingQuotaMs: number;
  dailyCallsUsed: number;
  dailyLimit: number;
  erased?: boolean;
  iosPrefs: UserIosPrefs;
  mountedTask: MountedTaskConfig;
  session: AuthSessionCredentials | null;
}

export interface LlmBillingConfig {
  currency: CurrencyCode;
  billing_mode: LlmBillingMode;
  input_price_per_1m_tokens: number;
  cached_input_price_per_1m_tokens: number;
  output_price_per_1m_tokens: number;
  price_per_call: number;
}

export interface LlmInferenceParams {
  temperature: number;
  top_p: number;
  max_tokens: number;
  thinking_mode: "disabled" | "enabled" | "auto";
  thinking_budget_tokens: number;
  seed: number | null;
}

export interface LlmVendorInstance {
  id: string;
  provider_id?: string | null;
  preset_vendor_key: string;
  display_name: string;
  region: VendorRegionScope;
  protocol: LlmProtocolKind;
  base_url: string;
  model_id: string;
  enabled: boolean;
  priority: number;
  roles: LlmRoleSlot[];
  timeout_ms: number;
  billing: LlmBillingConfig;
  inference_params: LlmInferenceParams;
  supported_languages?: string[];
  has_api_key: boolean;
  masked_key_preview: string;
}

export interface LlmPresetModelItem {
  model_id: string;
  label: string;
  default_billing: LlmBillingConfig;
}

export interface LlmCatalogPreset {
  vendor_key: string;
  display_name: string;
  default_region: RegionCode;
  protocol: LlmProtocolKind;
  default_base_url: string;
  models: LlmPresetModelItem[];
}

export interface TokenUsageSummary {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  is_estimated: boolean;
}

export interface CostAmount {
  currency: CurrencyCode;
  amount: number;
}

export interface LlmProbeResult {
  ok: boolean;
  latency_ms: number;
  model_id: string;
  sample_reply: string;
  usage: TokenUsageSummary;
  estimated_cost: CostAmount;
  error_detail: string;
}

export interface DiscoveredLlmModel {
  model_id: string;
  display_name: string;
  owned_by: string;
}

export interface LlmModelDiscoveryResult {
  ok: boolean;
  latency_ms: number;
  protocol: LlmProtocolKind;
  models: DiscoveredLlmModel[];
  error: string;
  error_detail: string;
}

export interface TtsBillingConfig {
  currency: CurrencyCode;
  billing_mode: TtsBillingMode;
  price_rate: number;
}

export interface TtsVendorInstance {
  id: string;
  provider_id?: string | null;
  preset_vendor_key: string;
  vendor_category: TtsVendorCategory;
  display_name: string;
  region: VendorRegionScope;
  protocol: TtsProtocolKind;
  base_url: string;
  model_id: string;
  enabled: boolean;
  priority: number;
  timeout_ms: number;
  billing: TtsBillingConfig;
  linked_llm_vendor_id: string | null;
  voice_map: Record<string, string>;
  supported_languages?: string[];
  app_id?: string;
  group_id?: string;
  has_api_key: boolean;
  masked_key_preview: string;
}

export type ModelCapabilityKind = "llm" | "tts";

export interface UnifiedVendorCatalogEntry {
  vendor_key: string;
  display_name: string;
  default_region: RegionCode;
  capabilities: ModelCapabilityKind[];
  default_llm_protocol?: LlmProtocolKind;
  default_llm_base_url: string;
  default_tts_protocol?: TtsProtocolKind;
  default_tts_base_url: string;
  requires_app_id?: boolean;
  requires_group_id?: boolean;
}

export interface ProviderAccountView {
  id: string;
  vendor_key: string;
  display_name: string;
  region: VendorRegionScope;
  default_llm_base_url: string;
  default_tts_base_url: string;
  app_id?: string;
  group_id?: string;
  has_api_key: boolean;
  masked_key_preview: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface StoredModelMetadata {
  vendor_key: string;
  model_id: string;
  label: string;
  capability: ModelCapabilityKind;
  tts_category?: TtsVendorCategory;
  protocol: LlmProtocolKind | TtsProtocolKind;
  base_url: string;
  supported_languages: string[];
  voices: { voice_id: string; label: string; lang?: string }[];
  default_voice_map: Record<string, string>;
  llm_billing?: LlmBillingConfig;
  tts_billing?: TtsBillingConfig;
  source: "builtin" | "discovered" | "custom";
  updated_at_ms: number;
}

export interface ProviderHubSnapshot {
  catalog_vendors: UnifiedVendorCatalogEntry[];
  providers: ProviderAccountView[];
  stored_models: StoredModelMetadata[];
}

export interface ProviderModelDiscoverResult {
  ok: boolean;
  latency_ms: number;
  discovered_count: number;
  stored_models: StoredModelMetadata[];
  notice?: string;
  error_detail?: string;
}

export const VOICE_DISCOVERY_PROTOCOLS: readonly TtsProtocolKind[] = [
  "elevenlabs",
  "minimax_t2a",
  "dashscope_http_tts",
  "dashscope_ws_tts",
];

export interface ProviderVoiceDiscoverResult {
  ok: boolean;
  supported: boolean;
  latency_ms: number;
  discovered_count: number;
  voices: TtsPresetVoiceOption[];
  stored_models: StoredModelMetadata[];
  notice: string;
  error_detail?: string;
}

export interface TtsPresetVoiceOption {
  voice_id: string;
  label: string;
  lang?: string;
}

export interface TtsCatalogPreset {
  vendor_key: string;
  vendor_category: TtsVendorCategory | "custom";
  display_name: string;
  default_region: RegionCode;
  protocol: TtsProtocolKind;
  default_base_url: string;
  default_model_id: string;
  default_billing: TtsBillingConfig;
  supports_llm_key_reuse?: boolean;
  voices: TtsPresetVoiceOption[];
}

export interface MacosNativeStatus {
  available: boolean;
  total_voices: number;
  featured_voices: TtsPresetVoiceOption[];
}

export interface PublicAudioCacheStats {
  entry_count: number;
  total_bytes: number;
  hit_count: number;
  miss_count: number;
  hit_rate_pct: number;
}

export interface RawInputUnitItem {
  unit_id: string;
  unit_kind: UnitKind;
  author_id: string;
  is_anonymous: boolean;
  parent_id: string | null;
  dom_confidence: number;
  has_image: boolean;
  upvotes: number;
  published_offset_hours: number;
  raw_text: string;
}

export interface CanonicalUnit {
  unit_id: string;
  unit_kind: UnitKind;
  author_id: string;
  is_anonymous: boolean;
  parent_id: string | null;
  dom_confidence?: number;
  lineage_degraded: boolean;
  media_only_type: MediaOnlyType;
  upvotes: number;
  published_offset_hours: number;
  clean_text: string;
  text_sha256: string;
}

export interface CleaningReportEntry {
  unit_id: string;
  stripped_html_or_ctrl: boolean;
  lineage_degraded: boolean;
  media_only_type: MediaOnlyType;
  char_count_before: number;
  char_count_after: number;
}

export interface CleaningTestResponse {
  cleaned_units: CanonicalUnit[];
  cleaning_report: CleaningReportEntry[];
}

export interface TranslationResultItem {
  unit_id: string;
  source_text: string;
  translated_text: string;
  sanity_passed: boolean;
  guard_reason: string | null;
}

export interface TranslationTestResponse {
  results: TranslationResultItem[];
  vendor_used: string;
  latency_ms: number;
  usage: TokenUsageSummary;
  cost: CostAmount;
  cache_hit?: boolean;
  cached_at_ms?: number | null;
  expires_at_ms?: number | null;
}

export interface TextCachePolicyResponse {
  translation_ttl_hours: number;
  script_ttl_hours: number;
  default_ttl_hours: number;
  updated_at_ms: number;
  translation_entry_count: number;
  script_entry_count: number;
}

export interface UpdateTextCachePolicyResponse {
  policy: TextCachePolicyResponse;
  pruned_translations: number;
  pruned_scripts: number;
}

export interface PostCacheAssociationsResponse {
  post_id: string;
  target_lang: string;
  translation: TranslationTestResponse | null;
  scripts: GeneratedScriptResponse[];
  translation_ttl_hours: number;
  script_ttl_hours: number;
}

export interface PromptVersionEntry {
  version_id: string;
  label: string;
  system_prompt_body: string;
  created_at_ms: number;
  source: "seed" | "manual" | "evolved";
  parent_version_id: string | null;
  change_summary: string;
}

export interface PromptDomainState {
  active_version_id: string;
  protocol_suffix_readonly: string;
  versions: PromptVersionEntry[];
}

export interface BenchmarkCaseEntry {
  case_id: string;
  title: string;
  post_id: string;
  units: CanonicalUnit[];
  reference_script: ScriptLine[];
  human_score: number;
  notes: string;
  created_at_ms?: number;
}

export interface PromptsStoreResponse {
  director: PromptDomainState;
  translator: PromptDomainState;
  benchmark_cases: BenchmarkCaseEntry[];
}

export interface DirectorBatchSession {
  session_id: string;
  post_id: string;
  source_domain?: string;
  detected_source_lang?: string;
  batch_count: number;
  total_units: number;
  covered_topics: string[];
  units: CanonicalUnit[];
}

export interface ScriptLine {
  line_seq: number;
  utterance_id: string;
  chapter_id: string;
  chapter_title: string;
  utterance_kind: UtteranceKind;
  unit_id: string;
  author_id: string;
  is_op: boolean;
  voice_slot: string;
  emotion: EmotionTag;
  pause_before_ms: number;
  display_text: string;
  source_clean_text: string;
  text_sha256: string;
  editable_text: boolean;
}

export interface EditableScriptLine extends ScriptLine {
  included: boolean;
}

export interface GeneratedScriptResponse {
  script_id: string;
  session_id: string;
  detected_source_lang: string;
  effective_target_lang: string;
  need_translation: boolean;
  override_rejected_reason: string | null;
  llm_vendor_used: string;
  fallback_to_offline: boolean;
  fallback_reason: string | null;
  prompt_version_id: string;
  latency_ms: number;
  usage: TokenUsageSummary;
  cost: CostAmount;
  guard_metrics: Record<string, number | boolean | string>;
  lines: ScriptLine[];
  cache_hit?: boolean;
  cached_at_ms?: number | null;
  expires_at_ms?: number | null;
}

export interface AiScriptSlot {
  slot_id: string;
  slot_name: string;
  prompt_version_id: string;
  prompt_label: string;
  generated_at_ms: number | null;
  generated_script: GeneratedScriptResponse | null;
  lines: ScriptLine[];
}

export interface PromptEvolutionResponse {
  analysis_summary: string;
  detected_deltas: string[];
  candidate_system_prompt: string;
  recommended_inference_params: LlmInferenceParams;
  vendor_used: string;
  latency_ms: number;
  usage: TokenUsageSummary;
  cost: CostAmount;
}

export interface SynthesizedSlice {
  line_seq: number;
  utterance_id: string;
  chapter_title: string;
  utterance_kind: UtteranceKind;
  voice_slot: string;
  voice_used: string;
  provider_used: string;
  emotion: EmotionTag;
  pause_before_ms: number;
  display_text: string;
  audio_url: string;
  duration_ms: number;
  tts_latency_ms: number;
  audio_sha256: string;
  cache_hit: boolean;
  cost_cny: number;
  saved_cost_cny: number;
}

export interface QuotaHandoverPayload {
  completed_utterance_seq: number;
  remaining_quota_ms: number;
  handover_units: Array<{
    unit_id: string;
    utterance_kind: string;
    text_sha256: string;
    translated_tts_text: string | null;
  }>;
}

export interface ScriptSynthesisBillingSummary {
  currency_display: CurrencyCode;
  usd_to_cny_rate: number;
  synthesized_cost_cny: number;
  cache_saved_cost_cny: number;
  cache_hit_count: number;
  total_slices: number;
  billed_duration_ms: number;
  remaining_quota_ms: number;
}

export interface SynthesizeScriptResponse {
  ephemeral_task_id: string;
  effective_cache_domain: CacheDomain;
  slices: SynthesizedSlice[];
  handover: QuotaHandoverPayload | null;
  billing_summary: ScriptSynthesisBillingSummary;
}

export interface TtsAuditionResponse {
  ok: boolean;
  provider_used: string;
  voice_used: string;
  audio_url: string;
  audio_base64?: string;
  mime_type?: string;
  duration_ms: number;
  tts_latency_ms: number;
  audio_sha256: string;
  cache_hit: boolean;
  cost_cny: number;
  saved_cost_cny: number;
  error_detail?: string;
}

export interface RoutingPolicyConfig {
  t_hedge_ms: number;
  usd_to_cny_rate: number;
  max_run_budget_cny: number;
  free_tier_prefer_macos_offline: boolean;
  public_domain_whitelist: string[];
}

export interface RouteSimulationRow {
  vendor_id: string;
  display_name: string;
  vendor_category: string;
  region: VendorRegionScope;
  eligible: boolean;
  role_in_chain: string;
  reason: string;
  single_post_raw_cost_cny: number;
  single_post_net_cost_cny: number;
  single_post_saved_cny: number;
  ten_k_posts_net_cost_cny: number;
  ten_k_posts_net_cost_usd: number;
}

export interface RouteSimulationResponse {
  region_code: RegionCode;
  subscription_tier: SubscriptionTier;
  expected_cache_hit_rate_pct: number;
  usd_to_cny_rate: number;
  primary_vendor_id: string;
  secondary_vendor_id: string;
  candidates: RouteSimulationRow[];
}

export interface QueuedPostDraft {
  postId: string;
  title: string;
  sourceDomain: string;
  detectedSourceLang: string;
  cacheDomain: CacheDomain;
  videoChapter: VideoChapterDescriptor;
  rawBatches: RawInputUnitItem[][];
  cleanedUnits: CanonicalUnit[];
  sessionId: string | null;
}

export interface ConcurrencyRunUserOutcome {
  runSeq: number;
  accountId: string;
  email: string;
  regionCode: RegionCode;
  subscriptionTier: SubscriptionTier;
  workflowKind: MountedWorkflowKind;
  httpStatus: number;
  latencyMs: number;
  cacheHits: number;
  totalSlices: number;
  costCny: number;
  savedCostCny: number;
  billedDurationMs: number;
  remainingQuotaMsAfter: number | null;
  errorCode: string | null;
}

export interface GateCheckItem {
  dimension: TestDimensionKey;
  check_id: string;
  label: string;
  status: GateVerdict;
  observed: string;
  threshold: string;
}

export interface TestRunVendorSummary {
  llm_vendor_id: string;
  tts_vendor_id: string;
  prompt_version_id: string;
}

export interface TestRunMetrics {
  total_requests: number;
  success_rate_pct: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  p99_latency_ms: number;
  rps: number;
  cache_hit_rate_pct: number;
  singleflight_saved_requests: number;
  sanity_pass_rate_pct: number;
  quality_score: number;
  acoustic_score: number;
  llm_cost_cny: number;
  tts_cost_cny: number;
  total_net_cost_cny: number;
  cache_saved_cost_cny: number;
  usd_to_cny_rate: number;
  estimated_single_post_cost_cny: number;
}

export interface TestRunRecord {
  run_id: string;
  created_at_ms: number;
  run_kind: TestRunKind;
  title: string;
  actor_account_id: string;
  region_code: RegionCode;
  subscription_tier: SubscriptionTier;
  post_id: string;
  vendor_summary: TestRunVendorSummary;
  gate_status: GateVerdict;
  summary_note: string;
  gate_checks: GateCheckItem[];
  metrics: TestRunMetrics;
}

export interface DashboardKpis {
  total_runs: number;
  pass_runs: number;
  warn_runs: number;
  fail_runs: number;
  gate_pass_rate_pct: number;
  latest_redline_status: GateVerdict | "UNVERIFIED";
  latest_p95_latency_ms: number;
  avg_cache_hit_rate_pct: number;
  cumulative_net_cost_cny: number;
  cumulative_saved_cost_cny: number;
  usd_to_cny_rate: number;
  registered_users_count: number;
  public_cache_entries: number;
  public_cache_bytes: number;
}

export interface DashboardLatencyPoint {
  run_id: string;
  label: string;
  created_at_ms: number;
  run_kind: TestRunKind;
  p50_latency_ms: number;
  p95_latency_ms: number;
  p99_latency_ms: number;
}

export interface DashboardCostPoint {
  run_id: string;
  label: string;
  created_at_ms: number;
  llm_cost_cny: number;
  tts_cost_cny: number;
  cache_saved_cost_cny: number;
}

export interface DashboardDimensionHealth {
  dimension: TestDimensionKey;
  label: string;
  pass_count: number;
  warn_count: number;
  fail_count: number;
  pass_rate_pct: number;
}

export interface DashboardVendorRow {
  vendor_key: string;
  vendor_type: string;
  sample_runs: number;
  avg_p95_latency_ms: number;
  avg_success_rate_pct: number;
  avg_single_post_cost_cny: number;
}

export interface DashboardAnalyticsResponse {
  has_real_runs: boolean;
  kpis: DashboardKpis;
  latency_trend_series: DashboardLatencyPoint[];
  cost_breakdown_series: DashboardCostPoint[];
  dimension_health_series: DashboardDimensionHealth[];
  vendor_comparison_rows: DashboardVendorRow[];
}

export interface BaselineSuiteResponse {
  suite_runs: TestRunRecord[];
  primary_run: TestRunRecord;
}

export type UserPostStatus = "LINK_ADDED" | "PARSED" | "SCRIPT_READY" | "AUDIO_READY";

export type UserPostParserKind =
  | "HACKER_NEWS"
  | "REDDIT"
  | "GITHUB_ISSUE"
  | "HTML_ARTICLE"
  | "CLIENT_DOM_EXTRACT"
  | "SCRIPT_DERIVED"
  | "PASTED_TEXT";

export interface UserParsedUnit {
  unit_id: string;
  unit_kind: "POST_BODY" | "VIDEO_TRANSCRIPT" | "COMMENT";
  author_label: string;
  is_op: boolean;
  parent_id: string | null;
  depth: number;
  published_offset_hours: number;
  raw_text: string;
  clean_text: string;
  has_image: boolean;
}

export interface UserParsedSummary {
  parser_kind: UserPostParserKind;
  parsed_at_ms: number;
  source_url: string;
  raw_excerpt: string;
  post_body_count: number;
  comment_count: number;
}

export interface UserPostScriptLine {
  line_seq: number;
  utterance_id: string;
  utterance_kind: UtteranceKind;
  voice_slot: string;
  emotion: EmotionTag;
  pause_before_ms: number;
  display_text: string;
  unit_id?: string;
  author_label?: string;
  is_op?: boolean;
  chapter_title?: string;
}

export interface UserPostAudioSlice {
  line_seq: number;
  utterance_id: string;
  voice_slot: string;
  voice_used: string;
  provider_used: string;
  mime_type: string;
  duration_ms: number;
  audio_bytes: number;
  cache_hit: boolean;
  cost_cny: number;
  audio_file_key: string;
  synthesized_at_ms: number;
}

export interface UserPostRecord {
  post_id: string;
  source_url: string;
  source_domain: string;
  title: string;
  cache_domain: CacheDomain;
  status: UserPostStatus;
  created_at_ms: number;
  updated_at_ms: number;
  expires_at_ms: number;
  parsed_units: UserParsedUnit[];
  parsed_summary: UserParsedSummary | null;
  script_lines: UserPostScriptLine[];
  audio_slices: UserPostAudioSlice[];
}

export interface UserWorkspaceResponse {
  account_id: string;
  retention_hours: number;
  posts: UserPostRecord[];
}

export interface UserWorkspacePolicy {
  retention_hours: number;
  default_retention_hours: number;
  updated_at_ms: number;
}

export interface UserWorkspacePolicyUpdateResult extends UserWorkspacePolicy {
  pruned_expired_posts: number;
}
