import crypto from "node:crypto";
import type { QuotasConfig } from "@pcr/config-schema";
import {
  type ClientAuthOutcome,
  ClientAuthOutcomeSchema,
  type RegionCode,
  type TierCode,
} from "@pcr/contracts";
import {
  type ServerDatabasePort,
  SessionAuthError,
  type UserRecord,
} from "../../platform/db/uow.ts";
import {
  computeAccountScopeHash,
  type EnvelopeEncryptionService,
} from "../../platform/kms/envelope-kms.ts";
import { verifyActiveSession } from "../erasure/account-erasure-service.ts";
import { computeRemainingMc } from "../quota/ledger-service.ts";
import { ensureCurrentBillingPeriod } from "../quota/period-scheduler.ts";
import { computeNextQuotaResetEpochMs, computeRemainingQuotaPct } from "./quota-display.ts";
import { assertStorefrontMatchesRegion } from "./storefront-region-guard.ts";
import { type AuthenticatedClient, type AuthVerifier, ClientGatewayError } from "./types.ts";

export const DEFAULT_SESSION_TTL_HOURS = 168;
export const DEFAULT_DEV_EMAIL_HASH_PEPPER = "local-dev-email-hash-pepper-change-me";
export const DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER = "local-dev-account-scope-pepper-change-me";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUPPORT_CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export interface VerifiedAppleIdentity {
  readonly subject: string;
  readonly email?: string | null;
}

export interface AppleIdentityVerifierPort {
  verifyIdentityToken(input: {
    readonly identityToken: string;
    readonly authorizationCode: string;
    readonly regionCode: RegionCode;
  }): Promise<VerifiedAppleIdentity>;
}

export function resolvePositiveIntEnv(
  rawValue: string | undefined,
  fallback: number,
  envName: string,
): number {
  if (rawValue === undefined || rawValue.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`INVALID_CONFIG_INT:${envName}`);
  }
  return parsed;
}

export function resolveEmailHashPepper(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidate = explicit?.trim() || env.PCR_EMAIL_HASH_PEPPER?.trim() || "";
  return candidate.length > 0 ? candidate : DEFAULT_DEV_EMAIL_HASH_PEPPER;
}

export function resolveAccountScopePepper(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidate = explicit?.trim() || env.PCR_ACCOUNT_SCOPE_PEPPER?.trim() || "";
  return candidate.length > 0 ? candidate : DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER;
}

export function normalizeAndValidateEmail(rawEmail: string): string {
  const normalized = rawEmail.trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 320 || !EMAIL_PATTERN.test(normalized)) {
    throw new ClientGatewayError(400, "INVALID_EMAIL", "Email address format is invalid");
  }
  return normalized;
}

export function computeEmailHash(normalizedEmail: string, pepper: string): string {
  return crypto.createHmac("sha256", pepper).update(normalizedEmail, "utf8").digest("hex");
}

export function computeSessionIdFromToken(accessToken: string): string {
  const hex = crypto.createHash("sha256").update(accessToken, "utf8").digest("hex");
  return `ses_${hex}`;
}

export function maskEmailDisplayName(normalizedEmail: string): string {
  const atIdx = normalizedEmail.indexOf("@");
  const local = atIdx > 0 ? normalizedEmail.slice(0, atIdx) : normalizedEmail;
  const firstChar = local.slice(0, 1);
  return firstChar.length > 0 ? `${firstChar}***` : "u***";
}

function randomCodeSegment(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (const byte of bytes) {
    out += SUPPORT_CODE_CHARS[byte % SUPPORT_CODE_CHARS.length] ?? "A";
  }
  return out;
}

export function generateSupportCode(): string {
  return `SUP-${randomCodeSegment(4)}-${randomCodeSegment(3)}`;
}

function sha256Hex(raw: string | Uint8Array): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function isUniqueConstraintViolation(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return err.message.includes("UNIQUE_CONSTRAINT_VIOLATION") || err.message.includes("23505");
}

export interface SessionAuthServiceDeps {
  readonly db: ServerDatabasePort;
  readonly kms: EnvelopeEncryptionService;
  readonly quotasConfig: QuotasConfig;
  readonly regionCode: RegionCode;
  readonly rateVersion: string;
  readonly emailHashPepper: string;
  readonly accountScopePepper: string;
  readonly sessionTtlHours?: number;
  readonly appleIdentityVerifier?: AppleIdentityVerifierPort;
  readonly nowMs?: () => number;
}

export class SessionAuthService {
  readonly #db: ServerDatabasePort;
  readonly #kms: EnvelopeEncryptionService;
  readonly #quotasConfig: QuotasConfig;
  readonly #regionCode: RegionCode;
  readonly #rateVersion: string;
  readonly #emailHashPepper: string;
  readonly #accountScopePepper: string;
  readonly #sessionTtlHours: number;
  readonly #appleVerifier: AppleIdentityVerifierPort | undefined;
  readonly #nowMs: () => number;

  constructor(deps: SessionAuthServiceDeps) {
    const ttlHours = deps.sessionTtlHours ?? DEFAULT_SESSION_TTL_HOURS;
    if (!Number.isSafeInteger(ttlHours) || ttlHours <= 0) {
      throw new Error("INVALID_SESSION_TTL_HOURS");
    }
    this.#db = deps.db;
    this.#kms = deps.kms;
    this.#quotasConfig = deps.quotasConfig;
    this.#regionCode = deps.regionCode;
    this.#rateVersion = deps.rateVersion;
    this.#emailHashPepper = deps.emailHashPepper;
    this.#accountScopePepper = deps.accountScopePepper;
    this.#sessionTtlHours = ttlHours;
    this.#appleVerifier = deps.appleIdentityVerifier;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
  }

  get regionCode(): RegionCode {
    return this.#regionCode;
  }

  get emailHashPepper(): string {
    return this.#emailHashPepper;
  }

  get accountScopePepper(): string {
    return this.#accountScopePepper;
  }

  async findOrCreateUserByEmail(
    normalizedEmail: string,
    requestedRegion: RegionCode,
    initialTier: TierCode = "FREE",
    storefrontCountryCode?: string,
  ): Promise<UserRecord> {
    if (requestedRegion !== this.#regionCode) {
      throw new ClientGatewayError(
        403,
        "REGION_MISMATCH",
        `Requested region ${requestedRegion} does not match deployed region ${this.#regionCode}`,
      );
    }
    assertStorefrontMatchesRegion(storefrontCountryCode, this.#regionCode);
    const emailHash = computeEmailHash(normalizedEmail, this.#emailHashPepper);
    return this.#findOrCreateByIdentityHash({
      identityHash: emailHash,
      plaintextEmail: normalizedEmail,
      requestedRegion,
      initialTier,
    });
  }

  async signInWithApple(input: {
    readonly identityToken: string;
    readonly authorizationCode: string;
    readonly homeRegion: RegionCode;
    readonly storefrontCountryCode?: string;
  }): Promise<ClientAuthOutcome> {
    if (input.homeRegion !== this.#regionCode) {
      throw new ClientGatewayError(
        403,
        "REGION_MISMATCH",
        `Requested region ${input.homeRegion} does not match deployed region ${this.#regionCode}`,
      );
    }
    assertStorefrontMatchesRegion(input.storefrontCountryCode, this.#regionCode);
    if (this.#appleVerifier === undefined) {
      throw new ClientGatewayError(
        503,
        "SERVICE_UNAVAILABLE",
        "Apple identity verification is not configured",
      );
    }
    const verified = await this.#appleVerifier.verifyIdentityToken({
      identityToken: input.identityToken,
      authorizationCode: input.authorizationCode,
      regionCode: input.homeRegion,
    });
    const identityHash = computeEmailHash(`apple:${verified.subject}`, this.#emailHashPepper);
    const plaintextEmail = verified.email
      ? normalizeAndValidateEmail(verified.email)
      : `apple_${verified.subject.slice(0, 12)}@apple.id.internal`;
    const user = await this.#findOrCreateByIdentityHash({
      identityHash,
      plaintextEmail,
      requestedRegion: input.homeRegion,
      initialTier: "FREE",
    });
    return this.issueSessionForUser(user);
  }

  async issueSessionForUser(user: UserRecord): Promise<ClientAuthOutcome> {
    if (user.homeRegion !== this.#regionCode) {
      throw new ClientGatewayError(
        403,
        "REGION_MISMATCH",
        `Account region ${user.homeRegion} does not match deployed region ${this.#regionCode}`,
      );
    }
    if (user.status !== "ACTIVE") {
      throw new ClientGatewayError(401, "AUTH_REVOKED", "Account is suspended or erased");
    }

    const nowEpochMs = this.#nowMs();
    const accountScopeHash = computeAccountScopeHash(user.userId, this.#accountScopePepper);
    await this.#kms.ensureUserDek(user.userId, accountScopeHash);

    const accessToken = `pcr_at_${crypto.randomBytes(32).toString("base64url")}`;
    const sessionId = computeSessionIdFromToken(accessToken);
    const refreshTokenHash = sha256Hex(crypto.randomBytes(32));
    const hmacSigningKey = crypto.randomBytes(32).toString("base64url");
    const sessionKeyCipher = await this.#kms.encryptForUser(
      user.userId,
      Buffer.from(hmacSigningKey, "utf8"),
      `session_key:${sessionId}`,
    );
    const sessionKeyEnc = Buffer.from(sessionKeyCipher).toString("base64");
    const expiresAt = new Date(nowEpochMs + this.#sessionTtlHours * 3_600_000);

    await this.#db.withTransaction((tx) =>
      tx.createSession({
        sessionId,
        userId: user.userId,
        refreshTokenHash,
        sessionKeyEnc,
        revokedAt: null,
        expiresAt,
        createdAt: new Date(nowEpochMs),
      }),
    );

    const { balance } = await ensureCurrentBillingPeriod(this.#db, {
      userId: user.userId,
      tier: "FREE",
      rateVersion: this.#rateVersion,
      quotasConfig: this.#quotasConfig,
      nowEpochMs,
    });
    const displayName = await this.resolveMaskedDisplayName(user);
    const grantedMc = Math.max(0, balance.grantedMc + balance.adjustmentMc);
    const remainingMc = Math.max(0, computeRemainingMc(balance));

    return ClientAuthOutcomeSchema.parse({
      account: {
        account_id: user.userId,
        support_code: user.supportCode,
        display_name: displayName,
        home_region: user.homeRegion,
        tier: balance.tier,
        remaining_mc: remainingMc,
        granted_mc: grantedMc,
        remaining_quota_pct: computeRemainingQuotaPct(remainingMc, grantedMc),
        quota_reset_at_epoch_ms: computeNextQuotaResetEpochMs(nowEpochMs),
      },
      session: {
        access_token: accessToken,
        home_region: user.homeRegion,
        hmac_signing_key: hmacSigningKey,
      },
    });
  }

  async resolveMaskedDisplayName(user: UserRecord): Promise<string> {
    if (!user.emailEnc) {
      return "u***";
    }
    try {
      const plainBytes = await this.#kms.decryptForUser(
        user.userId,
        Buffer.from(user.emailEnc, "base64"),
        `user_email:${user.userId}`,
      );
      return maskEmailDisplayName(Buffer.from(plainBytes).toString("utf8"));
    } catch {
      return "u***";
    }
  }

  async revokeBearerToken(accessToken: string): Promise<boolean> {
    const sessionId = computeSessionIdFromToken(accessToken);
    const revokedAt = new Date(this.#nowMs());
    return this.#db.withTransaction((tx) => tx.revokeSessionById(sessionId, revokedAt));
  }

  async refreshSession(accessToken: string): Promise<ClientAuthOutcome> {
    const trimmed = accessToken.trim();
    if (trimmed.length === 0) {
      throw new ClientGatewayError(401, "AUTH_REVOKED", "Session token is invalid or revoked");
    }
    const nowEpochMs = this.#nowMs();
    if (!Number.isSafeInteger(nowEpochMs) || nowEpochMs < 0) {
      throw new ClientGatewayError(503, "SERVICE_UNAVAILABLE", "Invalid server clock timestamp");
    }
    const sessionId = computeSessionIdFromToken(trimmed);
    const session = await this.#verifyRefreshableSession(sessionId, nowEpochMs);
    const user = await this.#db.withTransaction((tx) => tx.findUserById(session.userId));
    if (!user || user.status !== "ACTIVE") {
      throw new ClientGatewayError(401, "AUTH_REVOKED", "Account is suspended or erased");
    }
    if (user.homeRegion !== this.#regionCode) {
      throw new ClientGatewayError(
        403,
        "REGION_MISMATCH",
        `Account region ${user.homeRegion} does not match deployed region ${this.#regionCode}`,
      );
    }
    const revoked = await this.#db.withTransaction((tx) =>
      tx.revokeSessionById(sessionId, new Date(nowEpochMs)),
    );
    if (!revoked) {
      throw new ClientGatewayError(401, "AUTH_REVOKED", "Session has already been revoked");
    }
    return this.issueSessionForUser(user);
  }

  async #verifyRefreshableSession(sessionId: string, nowEpochMs: number) {
    try {
      return await verifyActiveSession(this.#db, sessionId, nowEpochMs);
    } catch (err) {
      if (err instanceof SessionAuthError) {
        throw new ClientGatewayError(401, "AUTH_REVOKED", err.message);
      }
      throw new ClientGatewayError(401, "AUTH_REVOKED", "Session is revoked or expired");
    }
  }

  createAuthVerifier(): AuthVerifier {
    return {
      verifyBearerToken: async (token): Promise<AuthenticatedClient> => {
        const sessionId = computeSessionIdFromToken(token);
        const nowEpochMs = this.#nowMs();
        const session = await verifyActiveSession(this.#db, sessionId, nowEpochMs);
        const user = await this.#db.withTransaction((tx) => tx.findUserById(session.userId));
        if (!user || user.status !== "ACTIVE") {
          throw new SessionAuthError("AUTH_REVOKED", "Account is not active");
        }
        const requestSigningKey = await this.#decryptSessionKey(
          session.userId,
          sessionId,
          session.sessionKeyEnc,
        );
        const { balance } = await ensureCurrentBillingPeriod(this.#db, {
          userId: user.userId,
          tier: "FREE",
          rateVersion: this.#rateVersion,
          quotasConfig: this.#quotasConfig,
          nowEpochMs,
        });
        return {
          userId: user.userId,
          sessionId: session.sessionId,
          regionCode: user.homeRegion,
          supportCode: user.supportCode,
          accountScopeHash: computeAccountScopeHash(user.userId, this.#accountScopePepper),
          billingPeriodKey: balance.billingPeriodKey,
          tier: balance.tier,
          requestSigningKey,
        };
      },
    };
  }

  async #decryptSessionKey(
    userId: string,
    sessionId: string,
    sessionKeyEnc: string,
  ): Promise<string> {
    try {
      const bytes = await this.#kms.decryptForUser(
        userId,
        Buffer.from(sessionKeyEnc, "base64"),
        `session_key:${sessionId}`,
      );
      return Buffer.from(bytes).toString("utf8");
    } catch {
      throw new SessionAuthError("AUTH_UNAUTHENTICATED", "Session signing key unavailable");
    }
  }

  async #findOrCreateByIdentityHash(params: {
    readonly identityHash: string;
    readonly plaintextEmail: string;
    readonly requestedRegion: RegionCode;
    readonly initialTier: TierCode;
  }): Promise<UserRecord> {
    const existing = await this.#db.withTransaction((tx) =>
      tx.findUserByEmailHash(params.identityHash),
    );
    if (existing !== null) {
      if (existing.homeRegion !== params.requestedRegion) {
        throw new ClientGatewayError(
          403,
          "REGION_MISMATCH",
          `Account region ${existing.homeRegion} does not match requested region ${params.requestedRegion}`,
        );
      }
      if (existing.status !== "ACTIVE") {
        throw new ClientGatewayError(401, "AUTH_REVOKED", "Account is suspended or erased");
      }
      return existing;
    }

    const nowEpochMs = this.#nowMs();
    const userId = `usr_${crypto.randomBytes(16).toString("hex")}`;
    const supportCode = generateSupportCode();
    const accountScopeHash = computeAccountScopeHash(userId, this.#accountScopePepper);

    let createdUser: UserRecord;
    try {
      createdUser = await this.#db.withTransaction((tx) =>
        tx.createUser({
          userId,
          homeRegion: params.requestedRegion,
          status: "ACTIVE",
          supportCode,
          emailHash: params.identityHash,
          emailEnc: null,
          createdAt: new Date(nowEpochMs),
          erasedAt: null,
        }),
      );
    } catch (err) {
      if (isUniqueConstraintViolation(err)) {
        const raced = await this.#db.withTransaction((tx) =>
          tx.findUserByEmailHash(params.identityHash),
        );
        if (raced !== null) {
          return raced;
        }
      }
      throw err;
    }

    await this.#kms.ensureUserDek(createdUser.userId, accountScopeHash);
    const cipherBytes = await this.#kms.encryptForUser(
      createdUser.userId,
      Buffer.from(params.plaintextEmail, "utf8"),
      `user_email:${createdUser.userId}`,
    );
    const emailEnc = Buffer.from(cipherBytes).toString("base64");
    const withEmail = await this.#db.withTransaction((tx) =>
      tx.updateUserEmailEnc(createdUser.userId, emailEnc),
    );
    await ensureCurrentBillingPeriod(this.#db, {
      userId: createdUser.userId,
      tier: params.initialTier,
      rateVersion: this.#rateVersion,
      quotasConfig: this.#quotasConfig,
      nowEpochMs,
    });
    return withEmail ?? { ...createdUser, emailEnc };
  }
}
