import crypto from "node:crypto";
import type { QuotasConfig } from "@pcr/config-schema";
import {
  ClientSubscriptionSyncRequestSchema,
  type ClientSubscriptionSyncResponse,
  ClientSubscriptionSyncResponseSchema,
  type TierCode,
} from "@pcr/contracts";
import type { QuotaBalanceRecord, ServerDatabasePort, UserRecord } from "../../platform/db/uow.ts";
import { computeRemainingMc } from "../quota/ledger-service.ts";
import { getUtcCalendarMonthKey, resolveTierGrantedMc } from "../quota/period-scheduler.ts";
import { computeNextQuotaResetEpochMs, computeRemainingQuotaPct } from "./quota-display.ts";
import type { SessionAuthService } from "./session-auth.ts";
import { type AuthenticatedClient, ClientGatewayError, isProductionEnv } from "./types.ts";

export const DEFAULT_LOCAL_STOREKIT_JWS_SECRET = "local-dev-storekit-jws-secret-change-me";

export const DEFAULT_STOREKIT_PRODUCT_TIER_MAP: Readonly<Record<string, TierCode>> = {
  "com.pcr.sub.plus.monthly": "PLUS",
  "com.pcr.sub.plus.yearly": "PLUS",
  "com.pcr.sub.plus.annual": "PLUS",
  "com.pcr.sub.pro.monthly": "PRO",
  "com.pcr.sub.pro.yearly": "PRO",
  "com.pcr.sub.pro.annual": "PRO",
};

export interface VerifiedStoreKitTransaction {
  readonly transactionId: string;
  readonly productId: string;
  readonly environment: "Sandbox" | "Production";
  readonly tier?: TierCode;
  readonly expiresAtEpochMs?: number;
  readonly revokedAtEpochMs?: number | null;
}

export interface StoreKitTransactionVerifierPort {
  verifySignedTransaction(input: {
    readonly signedTransactionJws: string;
    readonly productId: string;
    readonly transactionId: string;
    readonly environment: "Sandbox" | "Production";
  }): Promise<VerifiedStoreKitTransaction>;
}

export interface LocalDevStoreKitJwsPayload {
  readonly transactionId: string;
  readonly productId: string;
  readonly environment: "Sandbox" | "Production";
  readonly expiresAtEpochMs?: number;
  readonly revokedAtEpochMs?: number | null;
}

export function mapProductIdToTier(
  productId: string,
  customMap: Readonly<Record<string, TierCode>> = DEFAULT_STOREKIT_PRODUCT_TIER_MAP,
): TierCode | null {
  const normalized = productId.trim();
  if (normalized.length === 0) {
    return null;
  }
  return customMap[normalized] ?? null;
}

function toBase64Url(raw: string | Buffer): string {
  return Buffer.from(raw).toString("base64url");
}

export function signLocalDevStoreKitJws(
  payload: LocalDevStoreKitJwsPayload,
  secret: string = DEFAULT_LOCAL_STOREKIT_JWS_SECRET,
): string {
  const headerSegment = toBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadSegment = toBase64Url(JSON.stringify(payload));
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(signingInput, "utf8")
    .digest("base64url");
  return `${signingInput}.${signature}`;
}

function verifyHmacSegment(signingInput: string, providedSig: string, secret: string): boolean {
  const expected = crypto.createHmac("sha256", secret).update(signingInput, "utf8").digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(providedSig, "base64url");
  } catch {
    return false;
  }
  if (provided.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(expected, provided);
}

function parseJsonRecord(segment: string): Record<string, unknown> | null {
  try {
    const raw = Buffer.from(segment, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readOptionalFiniteMs(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.trunc(value);
}

function parseAndVerifyJwsPayload(
  signedTransactionJws: string,
  secret: string,
): Record<string, unknown> {
  const parts = signedTransactionJws.split(".");
  if (parts.length !== 3) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Malformed signed transaction JWS");
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  if (!headerPart || !payloadPart || !signaturePart) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Incomplete signed transaction JWS");
  }
  if (!verifyHmacSegment(`${headerPart}.${payloadPart}`, signaturePart, secret)) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Invalid transaction JWS signature");
  }
  const payload = parseJsonRecord(payloadPart);
  if (payload === null) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Malformed signed transaction payload");
  }
  return payload;
}

function assertJwsClaimsMatch(
  payload: Record<string, unknown>,
  input: {
    readonly transactionId: string;
    readonly productId: string;
    readonly environment: "Sandbox" | "Production";
  },
): void {
  const matches =
    payload.transactionId === input.transactionId &&
    payload.productId === input.productId &&
    payload.environment === input.environment;
  if (!matches) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Signed transaction claims mismatch");
  }
}

export function createLocalHmacStoreKitVerifier(
  secret: string = DEFAULT_LOCAL_STOREKIT_JWS_SECRET,
): StoreKitTransactionVerifierPort {
  return {
    async verifySignedTransaction(input): Promise<VerifiedStoreKitTransaction> {
      const payload = parseAndVerifyJwsPayload(input.signedTransactionJws, secret);
      assertJwsClaimsMatch(payload, input);
      const expiresAtEpochMs = readOptionalFiniteMs(payload.expiresAtEpochMs);
      const revokedAtEpochMs = readOptionalFiniteMs(payload.revokedAtEpochMs);
      return {
        transactionId: input.transactionId,
        productId: input.productId,
        environment: input.environment,
        ...(expiresAtEpochMs !== undefined ? { expiresAtEpochMs } : {}),
        ...(revokedAtEpochMs !== undefined ? { revokedAtEpochMs } : {}),
      };
    },
  };
}

function resolveSafeNowMs(nowMs: () => number): number {
  const candidate = nowMs();
  if (Number.isFinite(candidate) && candidate >= 0) {
    return Math.trunc(candidate);
  }
  return Date.now();
}

function resolveEffectiveTier(
  verified: VerifiedStoreKitTransaction,
  nowEpochMs: number,
  productTierMap: Readonly<Record<string, TierCode>>,
): TierCode {
  if (
    typeof verified.revokedAtEpochMs === "number" &&
    Number.isFinite(verified.revokedAtEpochMs) &&
    verified.revokedAtEpochMs <= nowEpochMs
  ) {
    return "FREE";
  }
  const resolved = verified.tier ?? mapProductIdToTier(verified.productId, productTierMap);
  if (resolved === null) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Unsupported subscription product_id");
  }
  return resolved;
}

function sanitizeBalanceInt(value: number): number {
  return Number.isSafeInteger(value) ? value : 0;
}

export interface SubscriptionSyncServiceDeps {
  readonly db: ServerDatabasePort;
  readonly quotasConfig: QuotasConfig;
  readonly rateVersion: string;
  readonly sessionAuth?: Pick<SessionAuthService, "resolveMaskedDisplayName">;
  readonly verifier?: StoreKitTransactionVerifierPort;
  readonly productTierMap?: Readonly<Record<string, TierCode>>;
  readonly nowMs?: () => number;
  readonly env?: NodeJS.ProcessEnv;
}

export class SubscriptionSyncService {
  readonly #db: ServerDatabasePort;
  readonly #quotasConfig: QuotasConfig;
  readonly #rateVersion: string;
  readonly #sessionAuth: Pick<SessionAuthService, "resolveMaskedDisplayName"> | undefined;
  readonly #verifier: StoreKitTransactionVerifierPort | undefined;
  readonly #productTierMap: Readonly<Record<string, TierCode>>;
  readonly #nowMs: () => number;
  readonly #env: NodeJS.ProcessEnv;

  constructor(deps: SubscriptionSyncServiceDeps) {
    this.#db = deps.db;
    this.#quotasConfig = deps.quotasConfig;
    this.#rateVersion = deps.rateVersion;
    this.#sessionAuth = deps.sessionAuth;
    this.#verifier = deps.verifier;
    this.#productTierMap = deps.productTierMap ?? DEFAULT_STOREKIT_PRODUCT_TIER_MAP;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
    this.#env = deps.env ?? process.env;
  }

  #resolveVerifier(): StoreKitTransactionVerifierPort {
    if (this.#verifier !== undefined) {
      return this.#verifier;
    }
    if (isProductionEnv(this.#env)) {
      throw new ClientGatewayError(
        503,
        "SERVICE_UNAVAILABLE",
        "StoreKit transaction verifier is not configured",
      );
    }
    return createLocalHmacStoreKitVerifier(DEFAULT_LOCAL_STOREKIT_JWS_SECRET);
  }

  async syncTransaction(
    client: AuthenticatedClient,
    rawBody: unknown,
  ): Promise<ClientSubscriptionSyncResponse> {
    const parsed = ClientSubscriptionSyncRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Invalid subscription sync payload");
    }
    const req = parsed.data;
    const verifier = this.#resolveVerifier();
    const verified = await verifier.verifySignedTransaction({
      signedTransactionJws: req.signed_transaction_jws,
      productId: req.product_id,
      transactionId: req.transaction_id,
      environment: req.environment,
    });
    const nowEpochMs = resolveSafeNowMs(this.#nowMs);
    const targetTier = resolveEffectiveTier(verified, nowEpochMs, this.#productTierMap);
    const outcome = await this.#applySyncTransaction(client, verified, targetTier, nowEpochMs);
    return this.#buildResponse(outcome.user, outcome.balance, outcome.idempotentReplay, nowEpochMs);
  }

  async #applySyncTransaction(
    client: AuthenticatedClient,
    verified: VerifiedStoreKitTransaction,
    targetTier: TierCode,
    nowEpochMs: number,
  ): Promise<{
    readonly user: UserRecord;
    readonly balance: QuotaBalanceRecord;
    readonly idempotentReplay: boolean;
  }> {
    const periodKey = getUtcCalendarMonthKey(nowEpochMs);
    const idempotencyKey = `sub_sync:${verified.transactionId}`;
    const updatedAt = new Date(nowEpochMs);

    return this.#db.withTransaction(async (tx) => {
      const user = await tx.findUserById(client.userId);
      if (!user || user.status !== "ACTIVE") {
        throw new ClientGatewayError(401, "AUTH_REVOKED", "Account is suspended or erased");
      }

      const existingLedger = await tx.findQuotaLedgerByIdempotencyKey(idempotencyKey);
      if (existingLedger !== null) {
        if (existingLedger.userId !== client.userId) {
          throw new ClientGatewayError(
            409,
            "REVISION_CONFLICT",
            "Subscription transaction already bound to another account",
          );
        }
        const currentBalance =
          (await tx.lockQuotaBalance(client.userId, periodKey)) ??
          (await tx.upsertQuotaBalance({
            userId: client.userId,
            billingPeriodKey: periodKey,
            tier: client.tier,
            rateVersion: this.#rateVersion,
            grantedMc: resolveTierGrantedMc(client.tier, this.#quotasConfig),
            usedMc: 0,
            adjustmentMc: 0,
            updatedAt,
          }));
        return { user, balance: currentBalance, idempotentReplay: true };
      }

      const existingBalance = await tx.lockQuotaBalance(client.userId, periodKey);
      const preservedUsedMc = sanitizeBalanceInt(existingBalance?.usedMc ?? 0);
      const preservedAdjustmentMc = sanitizeBalanceInt(existingBalance?.adjustmentMc ?? 0);
      const previousGrantedMc = sanitizeBalanceInt(existingBalance?.grantedMc ?? 0);
      const nextGrantedMc = resolveTierGrantedMc(targetTier, this.#quotasConfig);
      const deltaMc = nextGrantedMc - previousGrantedMc;

      const updatedBalance = await tx.upsertQuotaBalance({
        userId: client.userId,
        billingPeriodKey: periodKey,
        tier: targetTier,
        rateVersion: this.#rateVersion,
        grantedMc: nextGrantedMc,
        usedMc: preservedUsedMc,
        adjustmentMc: preservedAdjustmentMc,
        updatedAt,
      });

      await tx.insertQuotaLedgerEntry({
        entryId: `led_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
        userId: client.userId,
        billingPeriodKey: periodKey,
        usageId: null,
        idempotencyKey,
        stage: "subscription_sync",
        deltaMc,
        reason: `storekit_sync:${targetTier}:${verified.environment}`,
        rateVersion: this.#rateVersion,
        createdAt: updatedAt,
      });

      return { user, balance: updatedBalance, idempotentReplay: false };
    });
  }

  async #buildResponse(
    user: UserRecord,
    balance: QuotaBalanceRecord,
    idempotentReplay: boolean,
    nowEpochMs: number,
  ): Promise<ClientSubscriptionSyncResponse> {
    const displayName = this.#sessionAuth
      ? await this.#sessionAuth.resolveMaskedDisplayName(user)
      : "u***";
    const grantedMc = Math.max(0, balance.grantedMc + balance.adjustmentMc);
    const rawRemainingMc = computeRemainingMc(balance);
    const clampedRemainingMc = Math.max(0, rawRemainingMc);
    const remainingQuotaPct = computeRemainingQuotaPct(rawRemainingMc, grantedMc);

    return ClientSubscriptionSyncResponseSchema.parse({
      synced: true,
      idempotent_replay: idempotentReplay,
      account: {
        account_id: user.userId,
        support_code: user.supportCode,
        display_name: displayName,
        home_region: user.homeRegion,
        tier: balance.tier,
        remaining_mc: clampedRemainingMc,
        granted_mc: grantedMc,
        remaining_quota_pct: remainingQuotaPct,
        quota_reset_at_epoch_ms: computeNextQuotaResetEpochMs(nowEpochMs),
      },
    });
  }
}
