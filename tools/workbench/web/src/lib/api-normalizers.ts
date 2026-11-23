import type {
  AuthSessionCredentials,
  CacheDomain,
  DensityTier,
  DirectorMode,
  MountedTaskConfig,
  MountedWorkflowKind,
  PerPostOverride,
  RegionCode,
  SubscriptionTier,
  TargetLanguageCode,
  UserIosPrefs,
  VideoChapterMode,
  WorkbenchUserAccount,
} from "@/types/workbench";

type JsonRecord = Record<string, unknown>;

export function asRecord(val: unknown): JsonRecord {
  if (typeof val === "object" && val !== null && !Array.isArray(val)) {
    return val as JsonRecord;
  }
  return {};
}

export function asString(val: unknown, fallback = ""): string {
  return typeof val === "string" ? val : fallback;
}

export function asNumber(val: unknown, fallback = 0): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

export function asBoolean(val: unknown, fallback = false): boolean {
  return typeof val === "boolean" ? val : fallback;
}

export function defaultUserIosPrefs(homeRegion: RegionCode = "Global-Region"): UserIosPrefs {
  const defaultTargetLang: TargetLanguageCode = homeRegion === "CN-Region" ? "zh-CN" : "zh-CN";
  return {
    language_prefs: {
      target_lang: defaultTargetLang,
      passthrough_langs: ["zh-CN", "en-US"],
      per_post_override: "AUTO",
    },
    director_prefs: {
      mode: "ROUNDTABLE",
      density_tier: "STANDARD",
      op_must_read: true,
      pitfall_boost: true,
      filter_low_info: true,
    },
    default_cache_domain: "PUBLIC",
    video_chapter: {
      has_video: false,
      video_chapter_mode: "NONE",
      detected_audio_lang: null,
    },
    tau_lineage: 0.85,
    c_batch_comments: 70,
    resume_cursor: {
      ephemeral_task_id: null,
      last_ack_utterance_seq: 0,
    },
  };
}

export function defaultMountedTask(): MountedTaskConfig {
  return {
    workflow_kind: "TTS_SYNTHESIZE_PUBLIC",
    sample_pack_id: "pack_zh_espresso",
    target_cache_domain: "PUBLIC",
  };
}

function parseRegionCode(val: unknown): RegionCode {
  return val === "CN-Region" ? "CN-Region" : "Global-Region";
}

function parseSubscriptionTier(val: unknown): SubscriptionTier {
  if (val === "FREE" || val === "PLUS" || val === "PRO") {
    return val;
  }
  return "PRO";
}

function parseCacheDomain(val: unknown): CacheDomain {
  return val === "PRIVATE" ? "PRIVATE" : "PUBLIC";
}

function parseIosPrefs(raw: unknown, homeRegion: RegionCode): UserIosPrefs {
  const defaults = defaultUserIosPrefs(homeRegion);
  const rec = asRecord(raw);
  const langRec = asRecord(rec.language_prefs);
  const dirRec = asRecord(rec.director_prefs);
  const vidRec = asRecord(rec.video_chapter);
  const curRec = asRecord(rec.resume_cursor);

  const passthroughRaw = Array.isArray(langRec.passthrough_langs)
    ? langRec.passthrough_langs.filter((x): x is TargetLanguageCode => typeof x === "string")
    : defaults.language_prefs.passthrough_langs;

  return {
    language_prefs: {
      target_lang:
        (asString(langRec.target_lang) as TargetLanguageCode) ||
        defaults.language_prefs.target_lang,
      passthrough_langs: passthroughRaw,
      per_post_override:
        (asString(langRec.per_post_override) as PerPostOverride) ||
        defaults.language_prefs.per_post_override,
    },
    director_prefs: {
      mode: (asString(dirRec.mode) as DirectorMode) || defaults.director_prefs.mode,
      density_tier:
        (asString(dirRec.density_tier) as DensityTier) || defaults.director_prefs.density_tier,
      op_must_read: asBoolean(dirRec.op_must_read, defaults.director_prefs.op_must_read),
      pitfall_boost: asBoolean(dirRec.pitfall_boost, defaults.director_prefs.pitfall_boost),
      filter_low_info: asBoolean(dirRec.filter_low_info, defaults.director_prefs.filter_low_info),
    },
    default_cache_domain: parseCacheDomain(rec.default_cache_domain),
    video_chapter: {
      has_video: asBoolean(vidRec.has_video, false),
      video_chapter_mode: (asString(vidRec.video_chapter_mode) as VideoChapterMode) || "NONE",
      detected_audio_lang:
        typeof vidRec.detected_audio_lang === "string" ? vidRec.detected_audio_lang : null,
    },
    tau_lineage: asNumber(rec.tau_lineage, 0.85),
    c_batch_comments: asNumber(rec.c_batch_comments, 70),
    resume_cursor: {
      ephemeral_task_id:
        typeof curRec.ephemeral_task_id === "string" && curRec.ephemeral_task_id.length > 0
          ? curRec.ephemeral_task_id
          : null,
      last_ack_utterance_seq: asNumber(curRec.last_ack_utterance_seq, 0),
    },
  };
}

function parseMountedTask(raw: unknown): MountedTaskConfig {
  const defaults = defaultMountedTask();
  const rec = asRecord(raw);
  const wf = asString(rec.workflow_kind || rec.workflowKind);
  const validKinds: readonly MountedWorkflowKind[] = [
    "TTS_SYNTHESIZE_PUBLIC",
    "TTS_SYNTHESIZE_PRIVATE",
    "SSE_ORCHESTRATE_SAME_LANG",
    "SSE_ORCHESTRATE_CROSS_LANG",
    "CLEAN_AND_SCRIPT_GEN",
  ];
  const workflowKind = validKinds.includes(wf as MountedWorkflowKind)
    ? (wf as MountedWorkflowKind)
    : defaults.workflow_kind;

  return {
    workflow_kind: workflowKind,
    sample_pack_id: asString(rec.sample_pack_id || rec.samplePackId, defaults.sample_pack_id),
    target_cache_domain: parseCacheDomain(rec.target_cache_domain || rec.targetCacheDomain),
  };
}

export function parseSessionCredentials(
  raw: unknown,
  fallbackRegion: RegionCode,
): AuthSessionCredentials | null {
  const rec = asRecord(raw);
  const token = asString(rec.access_token || rec.accessToken);
  if (!token) {
    return null;
  }
  return {
    accessToken: token,
    homeRegion: parseRegionCode(rec.home_region || rec.homeRegion || fallbackRegion),
    hmacSigningKey: asString(rec.hmac_signing_key || rec.hmacSigningKey),
  };
}

export function normalizeUserAccount(
  rawUser: unknown,
  explicitSession?: unknown,
): WorkbenchUserAccount {
  const rec = asRecord(rawUser);
  const homeRegion = parseRegionCode(rec.home_region || rec.homeRegion);
  const tier = parseSubscriptionTier(rec.subscription_tier || rec.subscriptionTier);
  const defaultQuotaMs = tier === "PRO" ? 144_000_000 : tier === "PLUS" ? 36_000_000 : 1_800_000;

  const session =
    parseSessionCredentials(explicitSession, homeRegion) ??
    parseSessionCredentials(rec.session, homeRegion);

  return {
    accountId: asString(rec.account_id || rec.accountId || rec.user_id, "usr_unknown"),
    email: asString(rec.email, "unknown@example.com"),
    username: asString(rec.username || rec.display_name, "User"),
    homeRegion,
    subscriptionTier: tier,
    remainingQuotaMs: asNumber(rec.remaining_quota_ms ?? rec.remainingQuotaMs, defaultQuotaMs),
    dailyCallsUsed: asNumber(rec.daily_calls_used ?? rec.dailyCallsUsed, 0),
    dailyLimit: asNumber(rec.daily_limit ?? rec.dailyLimit, 60),
    erased: asBoolean(rec.erased, false),
    iosPrefs: parseIosPrefs(rec.ios_prefs ?? rec.iosPrefs, homeRegion),
    mountedTask: parseMountedTask(rec.mounted_task ?? rec.mountedTask),
    session,
  };
}
