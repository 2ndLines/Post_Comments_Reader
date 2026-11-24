import type {
  CacheDomain,
  DensityTier,
  DirectorMode,
  EmotionTag,
  LlmBillingMode,
  LlmProtocolKind,
  LlmRoleSlot,
  MountedWorkflowKind,
  PerPostOverride,
  SubscriptionTier,
  TargetLanguageCode,
  TtsBillingMode,
  TtsProtocolKind,
  TtsVendorCategory,
  UnitKind,
  UtteranceKind,
  VendorRegionScope,
  VideoChapterMode,
  VoiceSlot,
} from "@/types/workbench";

export const REGION_LABELS: Readonly<Record<VendorRegionScope, string>> = {
  "CN-Region": "中国内地",
  "Global-Region": "海外通用",
  "ALL-Regions": "全球通用",
};

export const CACHE_DOMAIN_LABELS: Readonly<Record<CacheDomain, string>> = {
  PUBLIC: "公开共享缓存",
  PRIVATE: "私有隔离缓存",
};

export const TIER_LABELS: Readonly<Record<SubscriptionTier, string>> = {
  FREE: "免费版",
  PLUS: "进阶版",
  PRO: "专业版",
};

export const LANGUAGE_LABELS: Readonly<Record<TargetLanguageCode, string>> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁体中文",
  "en-US": "英语 · 美式",
  "en-GB": "英语 · 英式",
  "ja-JP": "日语",
  "ko-KR": "韩语",
  "es-ES": "西班牙语",
  "fr-FR": "法语",
  "de-DE": "德语",
  "pt-BR": "葡萄牙语",
  "it-IT": "意大利语",
  "ru-RU": "俄语",
  "id-ID": "印尼语",
  "th-TH": "泰语",
  "vi-VN": "越南语",
  "ar-SA": "阿拉伯语",
};

export const PER_POST_OVERRIDE_LABELS: Readonly<Record<PerPostOverride, string>> = {
  AUTO: "按语种自动判断",
  TRANSLATED_ONLY: "统一译为目标语种",
  ORIGINAL_AUDIO: "保留原文朗读",
};

export const DIRECTOR_MODE_LABELS: Readonly<Record<DirectorMode, string>> = {
  SOLO_RADIO: "单人电台播讲",
  ROUNDTABLE: "多人圆桌讨论",
  FIRESIDE: "双人深度对谈",
  RAPID_FIRE: "快节奏重点串读",
  CROWDSOURCED_LIST: "众包经验盘点",
};

export const DENSITY_TIER_LABELS: Readonly<Record<DensityTier, string>> = {
  BRIEF: "精简摘要",
  STANDARD: "标准时长",
  DEEP: "深度详读",
};

export const VIDEO_MODE_LABELS: Readonly<Record<VideoChapterMode, string>> = {
  NONE: "无视频",
  SKIP_BGM: "跳过纯背景音乐",
  NATIVE_TRACK: "保留视频原声",
  LOCAL_ASR_TRANSLATE: "识别语音并译制",
};

export const UNIT_KIND_LABELS: Readonly<Record<UnitKind, string>> = {
  POST_BODY: "主帖正文",
  VIDEO_TRANSCRIPT: "视频字幕",
  COMMENT: "读者评论",
};

export const UTTERANCE_KIND_LABELS: Readonly<Record<UtteranceKind, string>> = {
  HOST_TRANSITION: "主持人串场",
  SAME_LANG_VERBATIM: "原文直读",
  CROSS_LANG_TRANSLATED: "译文播报",
  MEDIA_NOTICE: "附图提示",
};

export const VOICE_SLOT_LABELS: Readonly<Record<VoiceSlot, string>> = {
  HOST_PRIMARY: "主持人",
  OP_DEDICATED: "帖主角色",
  NETIZEN_SLOT_0: "评论角色 A",
  NETIZEN_SLOT_1: "评论角色 B",
  NETIZEN_SLOT_2: "评论角色 C",
  NETIZEN_SLOT_3: "评论角色 D",
};

export const EMOTION_LABELS: Readonly<Record<EmotionTag, string>> = {
  NEUTRAL: "平稳自然",
  EMPHATIC: "重点强调",
  SARCASTIC: "反讽调侃",
  LAUGHING: "轻松笑意",
  DOUBTFUL: "质疑追问",
  SOLEMN: "严肃认真",
  EXCITED: "兴奋激动",
  WHISPER: "低声轻语",
};

export const WORKFLOW_HUMAN_LABELS: Readonly<Record<MountedWorkflowKind, string>> = {
  TTS_SYNTHESIZE_PUBLIC: "公开帖语音合成",
  TTS_SYNTHESIZE_PRIVATE: "私密帖隔离合成",
  SSE_ORCHESTRATE_SAME_LANG: "同语种流式播客生成",
  SSE_ORCHESTRATE_CROSS_LANG: "跨语种译制播客生成",
  CLEAN_AND_SCRIPT_GEN: "正文清洗与脚本编导",
};

export const LLM_ROLE_LABELS: Readonly<Record<LlmRoleSlot, string>> = {
  selector: "选片编导",
  translator: "跨语种译制",
  verifier: "质量校验",
  moderator: "内容审核",
};

export const LLM_PROTOCOL_LABELS: Readonly<Record<LlmProtocolKind, string>> = {
  openai_compatible: "OpenAI 兼容接口",
  gemini_native: "Gemini 原生接口",
  anthropic_native: "Anthropic 兼容接口",
};

export const TTS_PROTOCOL_LABELS: Readonly<Record<TtsProtocolKind, string>> = {
  openai_speech: "OpenAI 兼容语音接口",
  elevenlabs: "ElevenLabs 语音接口",
  volcengine_http: "火山引擎语音接口",
  minimax_t2a: "MiniMax 语音接口",
  deepseek_tts: "DeepSeek 原生语音",
  gemini_tts: "Gemini 原生语音",
  dashscope_http_tts: "千问非实时语音接口 (HTTP)",
  dashscope_ws_tts: "千问实时语音接口 (WebSocket)",
};

export const TTS_CATEGORY_LABELS: Readonly<Record<TtsVendorCategory, string>> = {
  NEURAL_TTS: "神经语音合成",
  LLM_TTS: "大模型原生语音",
};

export const LLM_BILLING_MODE_LABELS: Readonly<Record<LlmBillingMode, string>> = {
  PER_1M_TOKENS: "按百万 Token 计费",
  PER_CALL: "按调用次数计费",
};

export const TTS_BILLING_MODE_LABELS: Readonly<Record<TtsBillingMode, string>> = {
  PER_10K_CHARS: "按万字计费",
  PER_MINUTE_AUDIO: "按音频分钟计费",
  PER_1M_TOKENS: "按百万 Token 计费",
};

export const THINKING_MODE_LABELS: Readonly<Record<"disabled" | "enabled" | "auto", string>> = {
  disabled: "关闭深度思考",
  enabled: "开启深度思考",
  auto: "由模型自动判断",
};

export const PROMPT_SOURCE_LABELS: Readonly<Record<string, string>> = {
  seed: "内置默认",
  manual: "人工保存",
  evolved: "对比优化",
};

export const ROUTE_ROLE_LABELS: Readonly<Record<string, string>> = {
  PRIMARY: "主用线路",
  SECONDARY: "备用线路",
  STANDBY: "候选待命",
  OFFLINE_FALLBACK: "本机离线兜底",
  INELIGIBLE: "区域不适用",
};

const KNOWN_POST_TITLES: Readonly<Record<string, string>> = {
  pub_espresso_maintenance_01: "商用咖啡机维护经验",
  sample_bifl_espresso_01: "商用咖啡机维护经验",
  pub_hn_sqlite_wal_02: "数据库高并发调优讨论",
  priv_sleep_sensor_review_03: "睡眠监测硬件内测评测",
  pub_sec_injection_guard_04: "恶意指令注入安全测试帖",
  pub_distributed_storage_240: "分布式存储长帖压测样本",
  pack_zh_espresso: "商用咖啡机维护经验",
  pack_en_sqlite_wal: "数据库高并发调优讨论",
  pack_private_medical: "睡眠监测硬件内测评测",
  pack_security_injection: "恶意指令注入安全测试帖",
  pack_stress_240: "分布式存储长帖压测样本",
  baseline_suite: "基线回归标准样本",
  redline_sandbox: "安全红线隔离测试样本",
};

const KNOWN_UNIT_SPECIAL_LABELS: Readonly<Record<string, string>> = {
  u_sec_inj: "注入测试评论",
  u_sec_valid: "正常跟帖评论",
};

const KNOWN_VENDOR_LABELS: Readonly<Record<string, string>> = {
  macos: "macOS 本机语音",
  "macos-say": "macOS 本机语音",
  auto: "自动分配",
  auto_route: "自动路由",
  "n/a": "未涉及",
  none: "未涉及",
  local_deterministic: "本地规则引擎",
  "deterministic-offline": "本地规则引擎",
  "deterministic-wav": "内置测试语音",
  ref_volcengine: "火山引擎语音",
  ref_minimax: "MiniMax 语音",
  ref_openai_tts: "OpenAI 语音",
  ref_elevenlabs: "ElevenLabs 语音",
  ref_qwen_audio_tts: "千问 Qwen-Audio-3.1 TTS",
  ref_deepseek_tts: "DeepSeek 原生语音",
  ref_gemini_tts: "Gemini 原生语音",
};

const KNOWN_PROMPT_VERSION_LABELS: Readonly<Record<string, string>> = {
  v_director_seed_01: "默认编导版",
  v_translator_seed_01: "默认翻译版",
  v_seed_01: "默认初始版",
  active: "当前启用版",
  "n/a": "未涉及",
};

export function formatPromptVersionHumanLabel(versionId: string): string {
  const clean = versionId.trim();
  if (!clean) {
    return "默认版本";
  }
  const preset = KNOWN_PROMPT_VERSION_LABELS[clean];
  if (preset) {
    return preset;
  }
  if (clean.startsWith("v_")) {
    return `版本 #${clean.slice(-4)}`;
  }
  return clean;
}

export function formatFallbackReasonHumanText(reason: string | null | undefined): string {
  const clean = (reason ?? "").trim();
  if (!clean) {
    return "当前合规区域尚未启用可用云端大模型，已自动改用本地规则完成选片与串场。";
  }
  if (clean.includes("HTTP_400") || clean.includes("HTTP_401") || clean.includes("HTTP_403")) {
    return "所选区域云端大模型请求未通过上游接口校验，已自动改用本地规则完成选片与串场。";
  }
  if (clean.includes("NO_ENABLED_VENDOR") || clean.includes("UNAVAILABLE")) {
    return "当前合规区域未配置启用的云端大模型，已自动改用本地规则完成选片与串场。";
  }
  if (/^[A-Z0-9_:.-]+$/.test(clean)) {
    return "云端大模型调用暂不可用，已自动改用本地规则完成选片与串场。";
  }
  return clean;
}

export function formatVoiceSlotLabel(slot: string): string {
  return (VOICE_SLOT_LABELS as Readonly<Record<string, string>>)[slot] ?? slot;
}

export function formatUtteranceKindLabel(kind: string): string {
  return (UTTERANCE_KIND_LABELS as Readonly<Record<string, string>>)[kind] ?? kind;
}

export function formatLanguageLabel(code: string): string {
  return (LANGUAGE_LABELS as Readonly<Record<string, string>>)[code] ?? code;
}

export function formatRouteRoleLabel(role: string): string {
  return ROUTE_ROLE_LABELS[role] ?? role;
}

export function formatVendorHumanName(vendorId: string): string {
  const clean = vendorId.trim();
  if (!clean) {
    return "未涉及";
  }
  const direct = KNOWN_VENDOR_LABELS[clean];
  if (direct) {
    return direct;
  }
  if (clean === "legacy_ds_cn" || clean.includes("deepseek")) {
    return "DeepSeek";
  }
  return clean;
}

export function resolveTtsProviderDisplayLabel(
  providerId: string,
  ttsVendors?: ReadonlyArray<{ id: string; display_name: string; model_id: string }>,
): string {
  const clean = providerId.trim();
  if (!clean) {
    return "未涉及";
  }
  const matched = ttsVendors?.find((v) => v.id === clean);
  if (matched) {
    const name = matched.display_name.trim();
    const model = matched.model_id.trim();
    if (name && model && !name.toLowerCase().includes(model.toLowerCase())) {
      return `${name} · ${model}`;
    }
    return name || model || clean;
  }
  const mapped = formatVendorHumanName(clean);
  if (mapped !== clean) {
    return mapped;
  }
  if (/^tts_[a-f0-9]{6,}$/i.test(clean)) {
    return "已配置语音模型";
  }
  return clean;
}

const GENERIC_AUTHOR_IDS = new Set([
  "",
  "host",
  "host_primary",
  "op",
  "op_author",
  "commenter",
  "unknown",
  "anonymous",
]);

function normalizeTextForAuthorMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function isUsableAuthorName(raw: string | undefined | null): raw is string {
  if (!raw) {
    return false;
  }
  const trimmed = raw.trim();
  if (!trimmed || GENERIC_AUTHOR_IDS.has(trimmed.toLowerCase())) {
    return false;
  }
  return !/^NETIZEN_SLOT_\d+$/i.test(trimmed);
}

interface SpeakerMatchableUnit {
  unit_id: string;
  unit_kind: string;
  author_label: string;
  is_op: boolean;
  clean_text: string;
  raw_text: string;
}

function findUnitByText(
  units: readonly SpeakerMatchableUnit[],
  displayText: string,
): SpeakerMatchableUnit | undefined {
  const needle = normalizeTextForAuthorMatch(displayText);
  if (!needle) {
    return undefined;
  }
  const exact = units.find(
    (u) =>
      normalizeTextForAuthorMatch(u.clean_text) === needle ||
      normalizeTextForAuthorMatch(u.raw_text) === needle,
  );
  if (exact || needle.length < 8) {
    return exact;
  }
  return units.find((u) => {
    const cleanNorm = normalizeTextForAuthorMatch(u.clean_text);
    return cleanNorm.includes(needle) || (cleanNorm.length >= 8 && needle.includes(cleanNorm));
  });
}

function findMatchingParsedUnit(
  units: readonly SpeakerMatchableUnit[],
  unitId?: string,
  utteranceId?: string,
  displayText?: string,
): SpeakerMatchableUnit | undefined {
  if (unitId) {
    const byId = units.find((u) => u.unit_id === unitId);
    if (byId) {
      return byId;
    }
  }
  if (utteranceId) {
    const byUtt = units.find((u) => u.unit_id.length >= 3 && utteranceId.includes(u.unit_id));
    if (byUtt) {
      return byUtt;
    }
  }
  return displayText ? findUnitByText(units, displayText) : undefined;
}

export function resolveCommentSpeakerLabel(params: {
  voiceSlot: string;
  utteranceKind?: string;
  utteranceId?: string;
  unitId?: string;
  authorLabel?: string;
  isOp?: boolean;
  displayText?: string;
  parsedUnits?: readonly SpeakerMatchableUnit[];
}): string {
  if (params.utteranceKind === "HOST_TRANSITION" || params.voiceSlot === "HOST_PRIMARY") {
    return "主持人";
  }

  const matchedUnit = findMatchingParsedUnit(
    params.parsedUnits ?? [],
    params.unitId,
    params.utteranceId,
    params.displayText,
  );
  const resolvedIsOp =
    Boolean(params.isOp) ||
    Boolean(matchedUnit?.is_op) ||
    matchedUnit?.unit_kind === "POST_BODY" ||
    params.voiceSlot === "OP_DEDICATED";

  const candidateAuthor = isUsableAuthorName(params.authorLabel)
    ? params.authorLabel.trim()
    : isUsableAuthorName(matchedUnit?.author_label)
      ? matchedUnit.author_label.trim()
      : null;

  if (candidateAuthor) {
    return resolvedIsOp ? `${candidateAuthor}（帖主）` : candidateAuthor;
  }
  return resolvedIsOp ? "帖主" : formatVoiceSlotLabel(params.voiceSlot);
}

export function formatActorHumanName(
  actorId: string,
  users?: ReadonlyArray<{ accountId: string; username: string }>,
): string {
  const matched = users?.find((u) => u.accountId === actorId);
  if (matched) {
    return matched.username;
  }
  if (actorId === "usr_test_bench") {
    return "Test Bench";
  }
  if (actorId === "ops_console" || actorId === "system") {
    return "平台自动任务";
  }
  return actorId;
}

export function formatPostHumanTitle(
  postId: string,
  knownPosts?: ReadonlyArray<{ postId: string; title: string }>,
): string {
  const fromQueue = knownPosts?.find((p) => p.postId === postId);
  if (fromQueue) {
    const shortTitle = fromQueue.title.split("·").pop()?.trim() ?? fromQueue.title;
    return shortTitle.split("（")[0]?.trim() || fromQueue.title;
  }
  const preset = KNOWN_POST_TITLES[postId];
  if (preset) {
    return preset;
  }
  const simMatch = /^sim_(\d+)c_(\d+)s$/.exec(postId);
  if (simMatch) {
    return `仿真样本 · ${simMatch[1]} 字 ${simMatch[2]} 句`;
  }
  if (postId.startsWith("imp_post_")) {
    return `导入帖子 #${postId.slice(-4)}`;
  }
  return postId;
}

export function formatUnitHumanLabel(
  unitId: string,
  unitKind?: string,
  fallbackIndex?: number,
): string {
  if (!unitId) {
    return "主持人串场";
  }
  if (unitKind === "POST_BODY" || /(^post|_post)/i.test(unitId)) {
    return "主帖正文";
  }
  if (unitKind === "VIDEO_TRANSCRIPT") {
    return "视频字幕";
  }
  const special = KNOWN_UNIT_SPECIAL_LABELS[unitId];
  if (special) {
    return special;
  }
  const trailingNum = /(\d+)$/.exec(unitId);
  if (trailingNum) {
    const num = Number.parseInt(trailingNum[1] ?? "1", 10);
    if (unitId.startsWith("u_imp_")) {
      return `导入评论 #${num}`;
    }
    return `评论 #${num}`;
  }
  if (fallbackIndex !== undefined) {
    return fallbackIndex === 0 ? "主帖正文" : `评论 #${fallbackIndex}`;
  }
  return "读者评论";
}

const KNOWN_CHECK_LABELS: Readonly<Record<string, string>> = {
  private_cache_cross_account_403: "私密音频跨账号访问拦截",
  region_token_isolation_403: "跨区域登录凭证隔离拦截",
  same_lang_verbatim_tamper_422: "同语种原文防改写保护",
  low_quota_handover_guard: "配额耗尽自动转离线续播",
  gdpr_account_erasure_zero_residue: "账号注销后私密数据清零",
  tts_script_slices_complete: "朗读脚本分句合成与配额扣减",
  subjective_quality_and_acoustic: "编导与声学人工评分核验",
  slice_p95_latency_slo: "单句合成响应速度达标核验",
  single_post_net_cost_guard: "单帖净算力成本上限核验",
  multi_user_http_success_rate: "多用户并发请求成功率",
  burst_p95_latency_and_singleflight: "并发响应速度与重复请求合并",
  run_budget_circuit_breaker: "单轮压测费用上限保护",
  primary_backup_chain_ready: "主备语音供应商线路可用性",
  simulated_single_post_cost: "预期缓存命中率下单帖成本核验",
};

const KNOWN_TRANSLATION_GUARD_MESSAGES: Readonly<Record<string, string>> = {
  TRANSLATION_POLARITY_OR_SPAM_RISK: "译文语义与原文不一致（如否定极性反转）或存在营销引流风险",
  REGIONAL_COMPLIANCE_BLOCKED: "译文命中当前服务区域合规规则，未通过播前合规校验",
  NUMBER_OR_ENTITY_MISMATCH: "译文中的数字、时间或关键实体与原文不一致",
  EMPTY_TRANSLATION: "译文输出为空，未通过完整性校验",
  SAME_LANG_VERBATIM_VIOLATION: "同语种原文保护触发拦截，禁止改写原帖或评论正文",
};

export function formatTranslationGuardReasonMessage(reason: string): string {
  const trimmed = reason.trim();
  if (!trimmed) {
    return "";
  }
  const mapped = KNOWN_TRANSLATION_GUARD_MESSAGES[trimmed];
  if (mapped) {
    return mapped;
  }
  if (/^[A-Z0-9_]+$/.test(trimmed)) {
    return "未通过播前语义保真与合规校验";
  }
  return trimmed;
}

export function formatCheckHumanLabel(checkId: string, fallbackLabel: string): string {
  const mapped = KNOWN_CHECK_LABELS[checkId];
  if (mapped) {
    return mapped;
  }
  return fallbackLabel
    .replace(/\s*\([A-Za-z0-9_./-\s]+\)/g, "")
    .replace(/SAME_LANG_VERBATIM/g, "同语种原文")
    .replace(/Singleflight/gi, "并发合并")
    .replace(/PUBLIC/g, "公开缓存")
    .replace(/PRIVATE/g, "私有缓存")
    .trim();
}
