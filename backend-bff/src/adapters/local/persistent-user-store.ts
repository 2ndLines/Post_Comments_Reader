import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  type BffError,
  type CacheDomain,
  CacheDomainSchema,
  type DirectorPrefs,
  DirectorPrefsSchema,
  type LanguagePrefs,
  LanguagePrefsSchema,
  type RegionCode,
  RegionCodeSchema,
  type Result,
  type SubscriptionTier,
  SubscriptionTierSchema,
} from "../../domain/contracts";
import { resolveMonthlyQuotaMsForTier } from "../../domain/metering";
import type { RuntimeParams } from "../../domain/runtime-params";
import {
  DEFAULT_REGION_AUTH_SECRETS,
  DEFAULT_REGION_HMAC_SECRETS,
  signTestAuthToken,
} from "./auth-hmac";
import type { AuthIdentityProvider } from "./ios-auth-store";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";
import type { PersistentQuotaLedger } from "./persistent-quota-ledger";

const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_KEY_BYTES = 32;

export const VideoChapterPrefsSchema = z
  .object({
    has_video: z.boolean(),
    video_chapter_mode: z.enum(["NONE", "SKIP_BGM", "NATIVE_TRACK", "LOCAL_ASR_TRANSLATE"]),
    detected_audio_lang: z.string().max(16).nullable(),
  })
  .strict();

export const ResumeCursorPrefsSchema = z
  .object({
    ephemeral_task_id: z.string().max(64).nullable(),
    last_ack_utterance_seq: z.number().int().min(0),
  })
  .strict();

export const UserIosPrefsSchema = z.object({
  language_prefs: LanguagePrefsSchema.optional(),
  director_prefs: DirectorPrefsSchema.optional(),
  default_cache_domain: CacheDomainSchema.optional(),
  video_chapter: VideoChapterPrefsSchema.optional(),
  tau_lineage: z.number().gt(0).max(1).optional(),
  c_batch_comments: z.number().int().min(10).max(2000).optional(),
  resume_cursor: ResumeCursorPrefsSchema.optional(),
});

export interface UserIosPrefs {
  readonly language_prefs: LanguagePrefs;
  readonly director_prefs: DirectorPrefs;
  readonly default_cache_domain: CacheDomain;
  readonly video_chapter: z.infer<typeof VideoChapterPrefsSchema>;
  readonly tau_lineage: number;
  readonly c_batch_comments: number;
  readonly resume_cursor: z.infer<typeof ResumeCursorPrefsSchema>;
}

export interface PersistedIdentityBinding {
  readonly provider: AuthIdentityProvider;
  readonly provider_sub_hash: string;
  readonly bound_at_ms: number;
}

export interface PersistedUserRecord {
  readonly account_id: string;
  readonly email: string;
  username: string;
  home_region: RegionCode;
  subscription_tier: SubscriptionTier;
  password_salt_hex: string;
  password_hash_hex: string;
  password_iterations: number;
  apple_sub_hash?: string | null;
  identities?: PersistedIdentityBinding[];
  erased: boolean;
  erased_at_ms: number | null;
  ios_prefs: UserIosPrefs;
  mounted_task: Record<string, unknown> | null;
  readonly created_at_ms: number;
  updated_at_ms: number;
}

export interface UserSessionCredentials {
  readonly access_token: string;
  readonly home_region: RegionCode;
  readonly hmac_signing_key: string;
}

export interface IosAccountSummary {
  readonly account_id: string;
  readonly display_name: string;
  readonly email: string;
  readonly home_region: RegionCode;
  readonly tier: SubscriptionTier;
  readonly remaining_quota_ms: number;
  readonly monthly_quota_ms: number;
  readonly daily_calls_used: number;
  readonly daily_limit: number;
  readonly erased: boolean;
}

export interface IosAuthOutcome {
  readonly account: IosAccountSummary;
  readonly user: UserAccountPublicView;
  readonly session: UserSessionCredentials;
  readonly is_new_account: boolean;
}

export function buildIosAccountSummary(params: {
  readonly accountId: string;
  readonly displayName: string;
  readonly email: string;
  readonly homeRegion: RegionCode;
  readonly tier: SubscriptionTier;
  readonly remainingQuotaMs: number;
  readonly dailyCallsUsed: number;
  readonly erased: boolean;
  readonly runtimeParams: RuntimeParams;
}): IosAccountSummary {
  return {
    account_id: params.accountId,
    display_name: params.displayName,
    email: params.email,
    home_region: params.homeRegion,
    tier: params.tier,
    remaining_quota_ms: params.remainingQuotaMs,
    monthly_quota_ms: resolveMonthlyQuotaMsForTier(params.tier, params.runtimeParams),
    daily_calls_used: params.dailyCallsUsed,
    daily_limit: params.runtimeParams.commercial.r_daily_fup,
    erased: params.erased,
  };
}

export interface UserAccountPublicView {
  readonly account_id: string;
  readonly email: string;
  readonly username: string;
  readonly home_region: RegionCode;
  readonly subscription_tier: SubscriptionTier;
  readonly remaining_quota_ms: number;
  readonly daily_calls_used: number;
  readonly daily_limit: number;
  readonly erased: boolean;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
  readonly erased_at_ms: number | null;
  readonly ios_prefs: UserIosPrefs;
  readonly mounted_task: Record<string, unknown> | null;
  readonly session: UserSessionCredentials | null;
}

export const RegisterUserRequestSchema = z.object({
  email: z.string().trim().email().max(160),
  username: z.string().trim().min(1).max(80).optional(),
  password: z.string().min(6).max(128).optional(),
  home_region: RegionCodeSchema.optional(),
  subscription_tier: SubscriptionTierSchema.optional(),
});

export const LoginUserRequestSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128),
});

export const BatchSeedUsersRequestSchema = z.object({
  users: z
    .array(
      z.object({
        email: z.string().trim().email().max(160),
        username: z.string().trim().min(1).max(80).optional(),
        password: z.string().min(6).max(128).optional(),
        home_region: RegionCodeSchema.optional(),
        subscription_tier: SubscriptionTierSchema.optional(),
      }),
    )
    .max(100)
    .optional(),
  count: z.number().int().min(1).max(50).optional(),
  home_region: RegionCodeSchema.optional(),
  subscription_tier: SubscriptionTierSchema.optional(),
});

export const PatchUserRequestSchema = z.object({
  username: z.string().trim().min(1).max(80).optional(),
  home_region: RegionCodeSchema.optional(),
  subscription_tier: SubscriptionTierSchema.optional(),
  ios_prefs: UserIosPrefsSchema.optional(),
  mounted_task: z.record(z.unknown()).nullable().optional(),
  set_remaining_quota_ms: z.number().min(0).max(1_000_000_000).optional(),
  reset_daily_calls: z.boolean().optional(),
});

function buildDefaultIosPrefs(): UserIosPrefs {
  return {
    language_prefs: {
      target_lang: "zh-CN",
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

function buildDefaultMountedTask(): Record<string, unknown> {
  return {
    workflow_kind: "TTS_SYNTHESIZE_PUBLIC",
    sample_pack_id: "pack_zh_espresso",
    target_cache_domain: "PUBLIC",
  };
}

function mergeIosPrefs(
  current: UserIosPrefs,
  incoming?: z.infer<typeof UserIosPrefsSchema>,
): UserIosPrefs {
  if (!incoming) {
    return current;
  }
  return {
    language_prefs: incoming.language_prefs ?? current.language_prefs,
    director_prefs: incoming.director_prefs ?? current.director_prefs,
    default_cache_domain: incoming.default_cache_domain ?? current.default_cache_domain,
    video_chapter: incoming.video_chapter ?? current.video_chapter,
    tau_lineage: incoming.tau_lineage ?? current.tau_lineage,
    c_batch_comments: incoming.c_batch_comments ?? current.c_batch_comments,
    resume_cursor: incoming.resume_cursor ?? current.resume_cursor,
  };
}

function hashPasswordPbkdf2(plainPassword: string): {
  readonly saltHex: string;
  readonly hashHex: string;
  readonly iterations: number;
} {
  const saltBuf = crypto.randomBytes(16);
  const derivedBuf = crypto.pbkdf2Sync(
    plainPassword,
    saltBuf,
    PBKDF2_ITERATIONS,
    PBKDF2_KEY_BYTES,
    "sha256",
  );
  return {
    saltHex: saltBuf.toString("hex"),
    hashHex: derivedBuf.toString("hex"),
    iterations: PBKDF2_ITERATIONS,
  };
}

function verifyPasswordPbkdf2(
  plainPassword: string,
  saltHex: string,
  expectedHashHex: string,
  iterations: number,
): boolean {
  if (saltHex.length === 0 || expectedHashHex.length === 0 || iterations < 1000) {
    return false;
  }
  const saltBuf = Buffer.from(saltHex, "hex");
  const expectedBuf = Buffer.from(expectedHashHex, "hex");
  if (saltBuf.byteLength === 0 || expectedBuf.byteLength !== PBKDF2_KEY_BYTES) {
    return false;
  }
  const actualBuf = crypto.pbkdf2Sync(
    plainPassword,
    saltBuf,
    iterations,
    PBKDF2_KEY_BYTES,
    "sha256",
  );
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function normalizeEmail(rawEmail: string): string {
  return rawEmail.trim().toLowerCase();
}

function defaultDisplayNameForProvider(provider: AuthIdentityProvider): string {
  switch (provider) {
    case "apple":
      return "Apple User";
    case "google":
      return "Google User";
    case "x":
      return "X User";
    case "wechat":
      return "WeChat User";
    case "phone":
      return "Phone User";
  }
}

export class PersistentUserStore {
  private readonly filePath: string;
  private readonly usersById = new Map<string, PersistedUserRecord>();

  constructor(
    dataDir: string,
    private readonly quotaLedger: PersistentQuotaLedger,
    private readonly runtimeParams: RuntimeParams,
    private readonly authSecrets: Record<RegionCode, string> = DEFAULT_REGION_AUTH_SECRETS,
    private readonly hmacSecrets: Record<RegionCode, string> = DEFAULT_REGION_HMAC_SECRETS,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {
    this.filePath = path.join(dataDir, "users.json");
    this.loadAndSeedDefaultAccount();
  }

  private hydrateUsersFromParsedFile(parsed: unknown): void {
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !Array.isArray((parsed as { users?: unknown }).users)
    ) {
      return;
    }
    const rawUsers = (parsed as { users: PersistedUserRecord[] }).users;
    for (const item of rawUsers) {
      if (!item || typeof item.account_id !== "string" || typeof item.email !== "string") {
        continue;
      }
      if (!Array.isArray(item.identities) && item.apple_sub_hash) {
        item.identities = [
          {
            provider: "apple",
            provider_sub_hash: item.apple_sub_hash,
            bound_at_ms: item.created_at_ms,
          },
        ];
      }
      this.usersById.set(item.account_id, item);
    }
  }

  private loadAndSeedDefaultAccount(): void {
    this.hydrateUsersFromParsedFile(readJsonFileOrNullSync(this.filePath));

    const benchEmail = "test_bench@gmail.com";
    const existingBench = this.findActiveByEmail(benchEmail);
    if (!existingBench) {
      const hashed = hashPasswordPbkdf2("test123456");
      const nowMs = this.nowEpochMs();
      const seeded: PersistedUserRecord = {
        account_id: "usr_test_bench",
        email: benchEmail,
        username: "Test Bench",
        home_region: "Global-Region",
        subscription_tier: "PRO",
        password_salt_hex: hashed.saltHex,
        password_hash_hex: hashed.hashHex,
        password_iterations: hashed.iterations,
        erased: false,
        erased_at_ms: null,
        ios_prefs: buildDefaultIosPrefs(),
        mounted_task: buildDefaultMountedTask(),
        created_at_ms: nowMs,
        updated_at_ms: nowMs,
      };
      this.usersById.set(seeded.account_id, seeded);
      this.quotaLedger.ensureAccountInitialized(seeded.account_id, seeded.subscription_tier);
      this.flushToDisk();
      return;
    }

    this.quotaLedger.ensureAccountInitialized(
      existingBench.account_id,
      existingBench.subscription_tier,
    );
  }

  private flushToDisk(): void {
    const list = [...this.usersById.values()];
    writeSecureJsonFileSync(this.filePath, { version: 1, users: list });
  }

  private findActiveByEmail(email: string): PersistedUserRecord | null {
    const normalized = normalizeEmail(email);
    for (const user of this.usersById.values()) {
      if (!user.erased && normalizeEmail(user.email) === normalized) {
        return user;
      }
    }
    return null;
  }

  private findActiveByExternalIdentity(
    provider: AuthIdentityProvider,
    providerSubHash: string,
  ): PersistedUserRecord | null {
    for (const user of this.usersById.values()) {
      if (user.erased) {
        continue;
      }
      if (provider === "apple" && user.apple_sub_hash === providerSubHash) {
        return user;
      }
      const matched = user.identities?.some(
        (id) => id.provider === provider && id.provider_sub_hash === providerSubHash,
      );
      if (matched) {
        return user;
      }
    }
    return null;
  }

  private createPersistedRecord(params: {
    readonly email: string;
    readonly username: string;
    readonly password: string;
    readonly homeRegion: RegionCode;
    readonly subscriptionTier: SubscriptionTier;
    readonly appleSubHash?: string | null;
    readonly identities?: readonly PersistedIdentityBinding[];
  }): PersistedUserRecord {
    const hashed = hashPasswordPbkdf2(params.password);
    const nowMs = this.nowEpochMs();
    const accountId = `usr_${crypto.randomBytes(6).toString("hex")}`;
    const created: PersistedUserRecord = {
      account_id: accountId,
      email: params.email,
      username: params.username,
      home_region: params.homeRegion,
      subscription_tier: params.subscriptionTier,
      password_salt_hex: hashed.saltHex,
      password_hash_hex: hashed.hashHex,
      password_iterations: hashed.iterations,
      ...(params.appleSubHash ? { apple_sub_hash: params.appleSubHash } : {}),
      ...(params.identities ? { identities: [...params.identities] } : {}),
      erased: false,
      erased_at_ms: null,
      ios_prefs: buildDefaultIosPrefs(),
      mounted_task: buildDefaultMountedTask(),
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
    };
    this.usersById.set(accountId, created);
    this.quotaLedger.setRemainingQuotaMs(
      accountId,
      resolveMonthlyQuotaMsForTier(params.subscriptionTier, this.runtimeParams),
      params.subscriptionTier,
    );
    this.flushToDisk();
    return created;
  }

  private async buildIosAuthOutcome(
    user: PersistedUserRecord,
    isNewAccount: boolean,
  ): Promise<IosAuthOutcome> {
    const session = await this.buildSessionForUser(user);
    const view = await this.toPublicView(user);
    return {
      account: buildIosAccountSummary({
        accountId: user.account_id,
        displayName: user.username,
        email: user.email,
        homeRegion: user.home_region,
        tier: user.subscription_tier,
        remainingQuotaMs: view.remaining_quota_ms,
        dailyCallsUsed: view.daily_calls_used,
        erased: user.erased,
        runtimeParams: this.runtimeParams,
      }),
      user: view,
      session,
      is_new_account: isNewAccount,
    };
  }

  private async buildSessionForUser(user: PersistedUserRecord): Promise<UserSessionCredentials> {
    const expSec = Math.floor(this.nowEpochMs() / 1000) + 86_400 * 30;
    const accessToken = await signTestAuthToken({
      userId: user.account_id,
      homeRegion: user.home_region,
      subscriptionTier: user.subscription_tier,
      expSec,
      secret: this.authSecrets[user.home_region],
    });
    return {
      access_token: accessToken,
      home_region: user.home_region,
      hmac_signing_key: this.hmacSecrets[user.home_region],
    };
  }

  private async toPublicView(user: PersistedUserRecord): Promise<UserAccountPublicView> {
    const usage = user.erased
      ? {
          remainingQuotaMs: 0,
          dailyCallsUsed: 0,
          dailyLimit: this.runtimeParams.commercial.r_daily_fup,
        }
      : this.quotaLedger.getAccountUsageSnapshot(user.account_id, user.subscription_tier);
    const session = user.erased ? null : await this.buildSessionForUser(user);

    return {
      account_id: user.account_id,
      email: user.email,
      username: user.username,
      home_region: user.home_region,
      subscription_tier: user.subscription_tier,
      remaining_quota_ms: usage.remainingQuotaMs,
      daily_calls_used: usage.dailyCallsUsed,
      daily_limit: usage.dailyLimit,
      erased: user.erased,
      created_at_ms: user.created_at_ms,
      updated_at_ms: user.updated_at_ms,
      erased_at_ms: user.erased_at_ms,
      ios_prefs: user.ios_prefs,
      mounted_task: user.mounted_task,
      session,
    };
  }

  public getUserRecord(accountId: string): PersistedUserRecord | null {
    return this.usersById.get(accountId) ?? null;
  }

  public async registerUser(
    rawInput: z.infer<typeof RegisterUserRequestSchema>,
    traceId: string,
  ): Promise<
    Result<
      { readonly user: UserAccountPublicView; readonly session: UserSessionCredentials },
      BffError
    >
  > {
    const email = normalizeEmail(rawInput.email);
    if (this.findActiveByEmail(email)) {
      return {
        ok: false,
        error: {
          status: 409,
          error_code: "EMAIL_ALREADY_REGISTERED",
          message: `Email ${email} is already registered.`,
          trace_id: traceId,
        },
      };
    }

    const created = this.createPersistedRecord({
      email,
      username: rawInput.username?.trim() || email.split("@")[0] || "User",
      password: rawInput.password ?? "test123456",
      homeRegion: rawInput.home_region ?? "Global-Region",
      subscriptionTier: rawInput.subscription_tier ?? "PRO",
    });

    const session = await this.buildSessionForUser(created);
    const view = await this.toPublicView(created);
    return { ok: true, value: { user: view, session } };
  }

  public async loginOrRegisterByVerifiedEmail(params: {
    readonly email: string;
    readonly homeRegion?: RegionCode;
  }): Promise<IosAuthOutcome> {
    const normalizedEmail = normalizeEmail(params.email);
    const existing = this.findActiveByEmail(normalizedEmail);
    if (existing) {
      return this.buildIosAuthOutcome(existing, false);
    }

    const created = this.createPersistedRecord({
      email: normalizedEmail,
      username: normalizedEmail.split("@")[0] || "Listener",
      password: crypto.randomBytes(24).toString("hex"),
      homeRegion: params.homeRegion ?? "Global-Region",
      subscriptionTier: "FREE",
    });
    return this.buildIosAuthOutcome(created, true);
  }

  public async loginOrRegisterByExternalIdentity(
    params: {
      readonly provider: AuthIdentityProvider;
      readonly providerSubHash: string;
      readonly email?: string;
      readonly emailVerified?: boolean;
      readonly displayName?: string;
      readonly homeRegion?: RegionCode;
    },
    traceId: string,
  ): Promise<Result<IosAuthOutcome, BffError>> {
    const byIdentity = this.findActiveByExternalIdentity(params.provider, params.providerSubHash);
    if (byIdentity) {
      return { ok: true, value: await this.buildIosAuthOutcome(byIdentity, false) };
    }

    const normalizedEmail = params.email ? normalizeEmail(params.email) : undefined;
    if (normalizedEmail && params.emailVerified === true) {
      const mergeOutcome = await this.tryMergeVerifiedEmailIdentity(
        normalizedEmail,
        params,
        traceId,
      );
      if (mergeOutcome) {
        return mergeOutcome;
      }
    }

    const accountEmail = this.resolveNewExternalAccountEmail(
      params.provider,
      params.providerSubHash,
      normalizedEmail,
    );
    const nowMs = this.nowEpochMs();
    const created = this.createPersistedRecord({
      email: accountEmail,
      username: params.displayName?.trim() || defaultDisplayNameForProvider(params.provider),
      password: crypto.randomBytes(24).toString("hex"),
      homeRegion: params.homeRegion ?? "Global-Region",
      subscriptionTier: "FREE",
      ...(params.provider === "apple" ? { appleSubHash: params.providerSubHash } : {}),
      identities: [
        {
          provider: params.provider,
          provider_sub_hash: params.providerSubHash,
          bound_at_ms: nowMs,
        },
      ],
    });
    return { ok: true, value: await this.buildIosAuthOutcome(created, true) };
  }

  private async tryMergeVerifiedEmailIdentity(
    normalizedEmail: string,
    params: {
      readonly provider: AuthIdentityProvider;
      readonly providerSubHash: string;
      readonly homeRegion?: RegionCode;
    },
    traceId: string,
  ): Promise<Result<IosAuthOutcome, BffError> | null> {
    const byEmail = this.findActiveByEmail(normalizedEmail);
    if (!byEmail) {
      return null;
    }
    if (params.homeRegion && byEmail.home_region !== params.homeRegion) {
      return {
        ok: false,
        error: {
          status: 401,
          error_code: "AUTH_REJECTED",
          message: "Existing email account belongs to a different service region.",
          trace_id: traceId,
        },
      };
    }
    const existingBinding = byEmail.identities?.find((id) => id.provider === params.provider);
    if (existingBinding && existingBinding.provider_sub_hash !== params.providerSubHash) {
      return {
        ok: false,
        error: {
          status: 401,
          error_code: "AUTH_REJECTED",
          message: "External identity mismatch for existing email.",
          trace_id: traceId,
        },
      };
    }
    const nowMs = this.nowEpochMs();
    const list = byEmail.identities ?? [];
    if (!existingBinding) {
      list.push({
        provider: params.provider,
        provider_sub_hash: params.providerSubHash,
        bound_at_ms: nowMs,
      });
    }
    byEmail.identities = list;
    if (params.provider === "apple") {
      byEmail.apple_sub_hash = params.providerSubHash;
    }
    byEmail.updated_at_ms = nowMs;
    this.flushToDisk();
    return { ok: true, value: await this.buildIosAuthOutcome(byEmail, false) };
  }

  private resolveNewExternalAccountEmail(
    provider: AuthIdentityProvider,
    providerSubHash: string,
    normalizedEmail?: string,
  ): string {
    if (normalizedEmail && !this.findActiveByEmail(normalizedEmail)) {
      return normalizedEmail;
    }
    const shortHash = providerSubHash.slice(0, 12);
    if (normalizedEmail) {
      return `${provider}_${shortHash}@unverified.identity.local`;
    }
    return provider === "apple"
      ? `apple_${shortHash}@privaterelay.appleid.local`
      : `${provider}_${shortHash}@oauth.identity.local`;
  }

  public async loginOrRegisterByAppleSub(
    params: {
      readonly appleSubHash: string;
      readonly email?: string;
      readonly emailVerified?: boolean;
      readonly displayName?: string;
      readonly homeRegion?: RegionCode;
    },
    traceId: string,
  ): Promise<Result<IosAuthOutcome, BffError>> {
    return this.loginOrRegisterByExternalIdentity(
      {
        provider: "apple",
        providerSubHash: params.appleSubHash,
        ...(params.email !== undefined ? { email: params.email } : {}),
        ...(params.emailVerified !== undefined ? { emailVerified: params.emailVerified } : {}),
        ...(params.displayName !== undefined ? { displayName: params.displayName } : {}),
        ...(params.homeRegion !== undefined ? { homeRegion: params.homeRegion } : {}),
      },
      traceId,
    );
  }

  public async loginUser(
    rawInput: z.infer<typeof LoginUserRequestSchema>,
    traceId: string,
  ): Promise<
    Result<
      { readonly user: UserAccountPublicView; readonly session: UserSessionCredentials },
      BffError
    >
  > {
    const user = this.findActiveByEmail(rawInput.email);
    if (!user) {
      return {
        ok: false,
        error: {
          status: 401,
          error_code: "INVALID_CREDENTIALS",
          message: "Invalid email or password.",
          trace_id: traceId,
        },
      };
    }

    const passwordValid = verifyPasswordPbkdf2(
      rawInput.password,
      user.password_salt_hex,
      user.password_hash_hex,
      user.password_iterations,
    );
    if (!passwordValid) {
      return {
        ok: false,
        error: {
          status: 401,
          error_code: "INVALID_CREDENTIALS",
          message: "Invalid email or password.",
          trace_id: traceId,
        },
      };
    }

    const session = await this.buildSessionForUser(user);
    const view = await this.toPublicView(user);
    return { ok: true, value: { user: view, session } };
  }

  public async batchSeedUsers(
    rawInput: z.infer<typeof BatchSeedUsersRequestSchema>,
    traceId: string,
  ): Promise<{
    readonly created: readonly UserAccountPublicView[];
    readonly skipped_emails: readonly string[];
    readonly users: readonly UserAccountPublicView[];
  }> {
    const requestedItems = rawInput.users ?? this.generateBatchSeedItems(rawInput);
    const createdViews: UserAccountPublicView[] = [];
    const skippedEmails: string[] = [];

    for (const item of requestedItems) {
      const outcome = await this.registerUser(
        {
          email: item.email,
          ...(item.username !== undefined ? { username: item.username } : {}),
          password: item.password ?? "test123456",
          home_region: item.home_region ?? rawInput.home_region ?? "Global-Region",
          subscription_tier: item.subscription_tier ?? rawInput.subscription_tier ?? "PRO",
        },
        traceId,
      );
      if (outcome.ok) {
        createdViews.push(outcome.value.user);
      } else {
        skippedEmails.push(normalizeEmail(item.email));
      }
    }

    const allUsers = await this.listUsersWithSessions();
    return {
      created: createdViews,
      skipped_emails: skippedEmails,
      users: allUsers,
    };
  }

  private generateBatchSeedItems(rawInput: z.infer<typeof BatchSeedUsersRequestSchema>): Array<{
    email: string;
    username: string;
    password?: string;
    home_region: RegionCode;
    subscription_tier: SubscriptionTier;
  }> {
    const count = rawInput.count ?? 4;
    const regions: readonly RegionCode[] = ["Global-Region", "CN-Region"];
    const tiers: readonly SubscriptionTier[] = ["PRO", "PLUS", "FREE"];
    const suffix = crypto.randomBytes(2).toString("hex");
    const items = [];
    for (let i = 0; i < count; i += 1) {
      items.push({
        email: `loadtest_${suffix}_${i + 1}@example.com`,
        username: `LoadUser ${i + 1}`,
        home_region: rawInput.home_region ?? regions[i % regions.length] ?? "Global-Region",
        subscription_tier: rawInput.subscription_tier ?? tiers[i % tiers.length] ?? "PRO",
      });
    }
    return items;
  }

  public async listUsersWithSessions(): Promise<readonly UserAccountPublicView[]> {
    const views: UserAccountPublicView[] = [];
    for (const user of this.usersById.values()) {
      views.push(await this.toPublicView(user));
    }
    return views;
  }

  public async updateUser(
    accountId: string,
    patch: z.infer<typeof PatchUserRequestSchema>,
    traceId: string,
  ): Promise<
    Result<
      { readonly user: UserAccountPublicView; readonly session: UserSessionCredentials | null },
      BffError
    >
  > {
    const user = this.usersById.get(accountId);
    if (!user) {
      return {
        ok: false,
        error: {
          status: 404,
          error_code: "USER_NOT_FOUND",
          message: `Account ${accountId} not found.`,
          trace_id: traceId,
        },
      };
    }

    this.applyRecordFieldsPatch(user, patch);
    this.applyQuotaPatch(user, patch);
    user.updated_at_ms = this.nowEpochMs();
    this.flushToDisk();

    const view = await this.toPublicView(user);
    return { ok: true, value: { user: view, session: view.session } };
  }

  private applyRecordFieldsPatch(
    user: PersistedUserRecord,
    patch: z.infer<typeof PatchUserRequestSchema>,
  ): void {
    if (patch.username !== undefined) {
      user.username = patch.username;
    }
    if (patch.home_region !== undefined) {
      user.home_region = patch.home_region;
    }
    if (patch.ios_prefs !== undefined) {
      user.ios_prefs = mergeIosPrefs(user.ios_prefs, patch.ios_prefs);
    }
    if (patch.mounted_task !== undefined) {
      user.mounted_task = patch.mounted_task;
    }
  }

  private applyQuotaPatch(
    user: PersistedUserRecord,
    patch: z.infer<typeof PatchUserRequestSchema>,
  ): void {
    const tierChanged =
      patch.subscription_tier !== undefined && patch.subscription_tier !== user.subscription_tier;
    if (patch.subscription_tier !== undefined) {
      user.subscription_tier = patch.subscription_tier;
    }
    if (patch.set_remaining_quota_ms !== undefined) {
      this.quotaLedger.setRemainingQuotaMs(
        user.account_id,
        patch.set_remaining_quota_ms,
        user.subscription_tier,
      );
    } else if (tierChanged) {
      this.quotaLedger.setRemainingQuotaMs(
        user.account_id,
        resolveMonthlyQuotaMsForTier(user.subscription_tier, this.runtimeParams),
        user.subscription_tier,
      );
    }
    if (patch.reset_daily_calls === true) {
      this.quotaLedger.resetDailyCalls(user.account_id, user.subscription_tier);
    }
  }

  public markAccountErased(accountId: string): boolean {
    const user = this.usersById.get(accountId);
    if (!user) {
      return false;
    }
    user.erased = true;
    user.erased_at_ms = this.nowEpochMs();
    user.password_salt_hex = "";
    user.password_hash_hex = "";
    user.apple_sub_hash = null;
    user.identities = [];
    user.updated_at_ms = user.erased_at_ms;
    this.flushToDisk();
    return true;
  }

  public countRegisteredUsers(): number {
    let activeCount = 0;
    for (const user of this.usersById.values()) {
      if (!user.erased) {
        activeCount += 1;
      }
    }
    return activeCount;
  }

  public removeUserRecord(accountId: string): boolean {
    if (accountId === "usr_test_bench") {
      return false;
    }
    const deleted = this.usersById.delete(accountId);
    if (deleted) {
      this.flushToDisk();
    }
    return deleted;
  }
}
