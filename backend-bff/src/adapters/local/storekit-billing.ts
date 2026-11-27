import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  type BffError,
  type Result,
  type SubscriptionTier,
  SubscriptionTierSchema,
} from "../../domain/contracts";
import { resolveMonthlyQuotaMsForTier } from "../../domain/metering";
import type { RuntimeParams } from "../../domain/runtime-params";
import { sha256HexSync } from "../../domain/sha256";
import {
  decodeBase64UrlBytes,
  decodeBase64UrlJsonObject,
  extractJwtSegments,
} from "./ios-auth-store";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";
import type { PersistentQuotaLedger } from "./persistent-quota-ledger";
import type { PersistentUserStore } from "./persistent-user-store";

export const StoreKitVerifyRequestSchema = z
  .object({
    signed_transaction_jws: z.string().trim().min(1).max(16384),
    expected_product_id: z.string().trim().min(1).max(160).optional(),
  })
  .strict();

export interface StoreKitBillingRuntimeConfig {
  readonly expectedBundleIds: readonly string[];
  readonly enforceJwsSignature: boolean;
  readonly pinnedPublicKeyPem?: string;
  readonly productTierMap: Record<string, SubscriptionTier>;
}

export interface VerifiedStoreKitTransaction {
  readonly transactionId: string;
  readonly originalTransactionId: string;
  readonly bundleId: string;
  readonly productId: string;
  readonly tier: SubscriptionTier;
  readonly purchasedAtEpochMs: number;
  readonly expiresAtEpochMs: number | null;
  readonly environment: string;
}

export interface PersistedBillingTransactionRecord {
  readonly transaction_id: string;
  readonly original_transaction_id: string;
  readonly account_scope_hash: string;
  readonly product_id: string;
  readonly tier: SubscriptionTier;
  readonly expires_at_epoch_ms: number | null;
  readonly verified_at_epoch_ms: number;
}

export interface BillingCatalogItem {
  readonly tier: Exclude<SubscriptionTier, "FREE">;
  readonly product_id: string;
  readonly monthly_quota_sec: number;
  readonly pricing_status: "CONFIGURED_IN_APP_STORE_CONNECT";
}

function makeBillingError(
  status: BffError["status"],
  errorCode: string,
  message: string,
  traceId: string,
): Result<never, BffError> {
  return {
    ok: false,
    error: {
      status,
      error_code: errorCode,
      message,
      trace_id: traceId,
    },
  };
}

function parseCsvSet(raw: string | undefined, defaults: readonly string[]): readonly string[] {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return defaults;
  }
  const list = trimmed
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return list.length > 0 ? list : defaults;
}

export function resolveStoreKitBillingConfig(
  overrides?: Partial<StoreKitBillingRuntimeConfig>,
  env: Record<string, string | undefined> = process.env,
): StoreKitBillingRuntimeConfig {
  const plusProductId = env.PCR_STOREKIT_PRODUCT_PLUS?.trim() || "com.pcr.global.plus.monthly";
  const proProductId = env.PCR_STOREKIT_PRODUCT_PRO?.trim() || "com.pcr.global.pro.monthly";
  const defaultProductMap: Record<string, SubscriptionTier> = {
    [plusProductId]: "PLUS",
    [proProductId]: "PRO",
  };
  const isProd = (env.NODE_ENV?.trim().toLowerCase() ?? "") === "production";
  const rawVerify = env.PCR_STOREKIT_JWS_VERIFY?.trim().toLowerCase();
  const enforceFromEnv = isProd || rawVerify === "1" || rawVerify === "true";
  const pinnedPem = overrides?.pinnedPublicKeyPem ?? env.PCR_STOREKIT_PUBLIC_KEY_PEM?.trim();
  return {
    expectedBundleIds:
      overrides?.expectedBundleIds ?? parseCsvSet(env.PCR_APPLE_BUNDLE_IDS, ["com.pcr.app"]),
    enforceJwsSignature: isProd ? true : (overrides?.enforceJwsSignature ?? enforceFromEnv),
    ...(pinnedPem ? { pinnedPublicKeyPem: pinnedPem } : {}),
    productTierMap: overrides?.productTierMap ?? defaultProductMap,
  };
}

export function buildBillingCatalog(
  config: StoreKitBillingRuntimeConfig,
  runtimeParams: RuntimeParams,
): readonly BillingCatalogItem[] {
  const plusEntry = Object.entries(config.productTierMap).find(([, tier]) => tier === "PLUS");
  const proEntry = Object.entries(config.productTierMap).find(([, tier]) => tier === "PRO");
  const items: BillingCatalogItem[] = [];
  if (plusEntry) {
    items.push({
      tier: "PLUS",
      product_id: plusEntry[0],
      monthly_quota_sec: runtimeParams.commercial.q_plus_standard_sec,
      pricing_status: "CONFIGURED_IN_APP_STORE_CONNECT",
    });
  }
  if (proEntry) {
    items.push({
      tier: "PRO",
      product_id: proEntry[0],
      monthly_quota_sec: runtimeParams.commercial.q_pro_standard_sec,
      pricing_status: "CONFIGURED_IN_APP_STORE_CONNECT",
    });
  }
  return items;
}

function resolvePublicKeyFromJwsHeader(
  headerObj: Record<string, unknown>,
  pinnedPublicKeyPem: string | undefined,
): crypto.KeyObject | null {
  if (pinnedPublicKeyPem) {
    return crypto.createPublicKey(pinnedPublicKeyPem);
  }
  const x5c = headerObj.x5c;
  if (!Array.isArray(x5c) || typeof x5c[0] !== "string" || x5c[0].trim().length === 0) {
    return null;
  }
  try {
    const derBytes = Buffer.from(x5c[0], "base64");
    const cert = new crypto.X509Certificate(derBytes);
    return cert.publicKey;
  } catch {
    return null;
  }
}

function verifyJwsCryptographicSignature(params: {
  readonly segments: readonly [string, string, string];
  readonly headerObj: Record<string, unknown>;
  readonly pinnedPublicKeyPem: string | undefined;
}): boolean {
  const alg = typeof params.headerObj.alg === "string" ? params.headerObj.alg : "";
  if (alg !== "ES256" && alg !== "RS256") {
    return false;
  }
  const publicKey = resolvePublicKeyFromJwsHeader(params.headerObj, params.pinnedPublicKeyPem);
  const sigBytes = decodeBase64UrlBytes(params.segments[2]);
  if (!publicKey || !sigBytes) {
    return false;
  }
  const signingInput = Buffer.from(`${params.segments[0]}.${params.segments[1]}`, "utf8");
  try {
    if (alg === "ES256") {
      return crypto.verify(
        "sha256",
        signingInput,
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        sigBytes,
      );
    }
    return crypto.verify("sha256", signingInput, publicKey, sigBytes);
  } catch {
    return false;
  }
}

function readTrimmedStringClaim(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  return typeof val === "string" ? val.trim() : "";
}

function validateStoreKitStatusDates(
  payloadObj: Record<string, unknown>,
  nowEpochMs: number,
  traceId: string,
): Result<
  { readonly purchasedAtEpochMs: number; readonly expiresAtEpochMs: number | null },
  BffError
> {
  if (typeof payloadObj.revocationDate === "number") {
    return makeBillingError(
      403,
      "STOREKIT_TRANSACTION_REVOKED",
      "StoreKit transaction has been revoked.",
      traceId,
    );
  }
  const expiresDateRaw = payloadObj.expiresDate;
  if (expiresDateRaw !== undefined) {
    const valid =
      typeof expiresDateRaw === "number" &&
      Number.isFinite(expiresDateRaw) &&
      expiresDateRaw > nowEpochMs;
    if (!valid) {
      return makeBillingError(
        403,
        "STOREKIT_SUBSCRIPTION_EXPIRED",
        "StoreKit subscription has expired.",
        traceId,
      );
    }
  }
  const purchaseRaw = payloadObj.purchaseDate;
  const purchasedAtEpochMs =
    typeof purchaseRaw === "number" && Number.isFinite(purchaseRaw) ? purchaseRaw : nowEpochMs;
  return {
    ok: true,
    value: {
      purchasedAtEpochMs,
      expiresAtEpochMs: typeof expiresDateRaw === "number" ? expiresDateRaw : null,
    },
  };
}

function validateStoreKitClaims(params: {
  readonly payloadObj: Record<string, unknown>;
  readonly expectedProductId: string | undefined;
  readonly config: StoreKitBillingRuntimeConfig;
  readonly nowEpochMs: number;
  readonly traceId: string;
}): Result<VerifiedStoreKitTransaction, BffError> {
  const bundleId = readTrimmedStringClaim(params.payloadObj, "bundleId");
  const productId = readTrimmedStringClaim(params.payloadObj, "productId");
  const transactionId = readTrimmedStringClaim(params.payloadObj, "transactionId");
  const originalTransactionId =
    readTrimmedStringClaim(params.payloadObj, "originalTransactionId") || transactionId;
  if (!bundleId || !productId || !transactionId) {
    return makeBillingError(
      401,
      "STOREKIT_JWS_INVALID",
      "StoreKit transaction payload is missing required claims.",
      params.traceId,
    );
  }
  if (!params.config.expectedBundleIds.includes(bundleId)) {
    return makeBillingError(
      403,
      "STOREKIT_BUNDLE_MISMATCH",
      "StoreKit transaction bundleId is not authorized.",
      params.traceId,
    );
  }
  if (params.expectedProductId && params.expectedProductId !== productId) {
    return makeBillingError(
      400,
      "STOREKIT_PRODUCT_MISMATCH",
      "StoreKit transaction productId does not match request.",
      params.traceId,
    );
  }
  const mappedTier = params.config.productTierMap[productId];
  if (!mappedTier) {
    return makeBillingError(
      400,
      "STOREKIT_PRODUCT_UNKNOWN",
      "StoreKit productId is not registered in billing catalog.",
      params.traceId,
    );
  }
  const datesRes = validateStoreKitStatusDates(
    params.payloadObj,
    params.nowEpochMs,
    params.traceId,
  );
  if (!datesRes.ok) {
    return datesRes;
  }
  const environment = readTrimmedStringClaim(params.payloadObj, "environment") || "Production";
  return {
    ok: true,
    value: {
      transactionId,
      originalTransactionId,
      bundleId,
      productId,
      tier: mappedTier,
      purchasedAtEpochMs: datesRes.value.purchasedAtEpochMs,
      expiresAtEpochMs: datesRes.value.expiresAtEpochMs,
      environment,
    },
  };
}

export function verifyStoreKitSignedTransaction(params: {
  readonly signedTransactionJws: string;
  readonly expectedProductId: string | undefined;
  readonly config: StoreKitBillingRuntimeConfig;
  readonly nowEpochMs: number;
  readonly traceId: string;
}): Result<VerifiedStoreKitTransaction, BffError> {
  const segments = extractJwtSegments(params.signedTransactionJws);
  if (!segments) {
    return makeBillingError(
      401,
      "STOREKIT_JWS_INVALID",
      "Malformed StoreKit signed transaction JWS.",
      params.traceId,
    );
  }
  const headerObj = decodeBase64UrlJsonObject(segments[0]);
  const payloadObj = decodeBase64UrlJsonObject(segments[1]);
  if (!headerObj || !payloadObj) {
    return makeBillingError(
      401,
      "STOREKIT_JWS_INVALID",
      "Invalid StoreKit JWS header or payload JSON.",
      params.traceId,
    );
  }
  if (
    params.config.enforceJwsSignature &&
    !verifyJwsCryptographicSignature({
      segments,
      headerObj,
      pinnedPublicKeyPem: params.config.pinnedPublicKeyPem,
    })
  ) {
    return makeBillingError(
      401,
      "STOREKIT_JWS_SIGNATURE_INVALID",
      "StoreKit transaction JWS cryptographic signature verification failed.",
      params.traceId,
    );
  }
  return validateStoreKitClaims({
    payloadObj,
    expectedProductId: params.expectedProductId,
    config: params.config,
    nowEpochMs: params.nowEpochMs,
    traceId: params.traceId,
  });
}

interface PersistedBillingFileShape {
  readonly version: 1;
  readonly transactions: Record<string, PersistedBillingTransactionRecord>;
}

export class PersistentBillingTransactionStore {
  private readonly filePath: string;
  private readonly txById = new Map<string, PersistedBillingTransactionRecord>();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "billing_transactions.json");
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const parsed = readJsonFileOrNullSync(
      this.filePath,
    ) as Partial<PersistedBillingFileShape> | null;
    if (!parsed || typeof parsed.transactions !== "object" || parsed.transactions === null) {
      this.flushToDisk();
      return;
    }
    for (const [txId, rawRec] of Object.entries(parsed.transactions)) {
      const checkedTier = SubscriptionTierSchema.safeParse(rawRec?.tier);
      if (
        rawRec &&
        typeof rawRec.transaction_id === "string" &&
        typeof rawRec.account_scope_hash === "string" &&
        typeof rawRec.product_id === "string" &&
        checkedTier.success
      ) {
        this.txById.set(txId, {
          ...rawRec,
          tier: checkedTier.data,
        });
      }
    }
  }

  private flushToDisk(): void {
    const transactions: Record<string, PersistedBillingTransactionRecord> = {};
    for (const [txId, rec] of this.txById.entries()) {
      transactions[txId] = rec;
    }
    writeSecureJsonFileSync(this.filePath, { version: 1, transactions });
  }

  public getTransaction(transactionId: string): PersistedBillingTransactionRecord | null {
    return this.txById.get(transactionId) ?? null;
  }

  public recordTransaction(record: PersistedBillingTransactionRecord): void {
    this.txById.set(record.transaction_id, record);
    this.flushToDisk();
  }

  public eraseForAccountScope(accountScopeHash: string): number {
    let removed = 0;
    for (const [txId, rec] of this.txById.entries()) {
      if (rec.account_scope_hash === accountScopeHash) {
        this.txById.delete(txId);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.flushToDisk();
    }
    return removed;
  }
}

export async function processAppleBillingVerification(params: {
  readonly userId: string;
  readonly accountScopeHash: string;
  readonly body: unknown;
  readonly billingConfig: StoreKitBillingRuntimeConfig;
  readonly billingTxStore: PersistentBillingTransactionStore;
  readonly userStore: PersistentUserStore;
  readonly quotaLedger: PersistentQuotaLedger;
  readonly runtimeParams: RuntimeParams;
  readonly nowEpochMs: () => number;
  readonly traceId: string;
}): Promise<
  Result<
    {
      readonly upgraded: true;
      readonly idempotent_replay: boolean;
      readonly tier: SubscriptionTier;
      readonly remaining_quota_ms: number;
      readonly monthly_quota_ms: number;
      readonly transaction_id: string;
      readonly product_id: string;
    },
    BffError
  >
> {
  const parsed = StoreKitVerifyRequestSchema.safeParse(params.body);
  if (!parsed.success) {
    return makeBillingError(
      400,
      "INVALID_BILLING_PAYLOAD",
      parsed.error.issues.map((i) => i.message).join("; "),
      params.traceId,
    );
  }
  const verifiedTx = verifyStoreKitSignedTransaction({
    signedTransactionJws: parsed.data.signed_transaction_jws,
    expectedProductId: parsed.data.expected_product_id,
    config: params.billingConfig,
    nowEpochMs: params.nowEpochMs(),
    traceId: params.traceId,
  });
  if (!verifiedTx.ok) {
    return verifiedTx;
  }
  const tx = verifiedTx.value;
  const existingTx = params.billingTxStore.getTransaction(tx.transactionId);
  if (existingTx) {
    if (existingTx.account_scope_hash !== params.accountScopeHash) {
      return makeBillingError(
        409,
        "TRANSACTION_ALREADY_CLAIMED",
        "Transaction is already bound to another account.",
        params.traceId,
      );
    }
    const remainingQuotaMs = await params.quotaLedger.getRemainingQuotaMs(
      params.userId,
      existingTx.tier,
    );
    return {
      ok: true,
      value: {
        upgraded: true,
        idempotent_replay: true,
        tier: existingTx.tier,
        remaining_quota_ms: remainingQuotaMs,
        monthly_quota_ms: resolveMonthlyQuotaMsForTier(existingTx.tier, params.runtimeParams),
        transaction_id: existingTx.transaction_id,
        product_id: existingTx.product_id,
      },
    };
  }

  const grantRes = params.quotaLedger.grantSubscriptionPeriodQuota({
    userId: params.userId,
    tier: tx.tier,
    grantKey: `storekit:${tx.transactionId}`,
    billingPeriodKey: `sub:${tx.tier}:${tx.transactionId}`,
    periodExpiresAtMs: tx.expiresAtEpochMs,
  });
  if (grantRes.idempotentReplay) {
    return {
      ok: true,
      value: {
        upgraded: true,
        idempotent_replay: true,
        tier: tx.tier,
        remaining_quota_ms: grantRes.remainingQuotaMs,
        monthly_quota_ms: resolveMonthlyQuotaMsForTier(tx.tier, params.runtimeParams),
        transaction_id: tx.transactionId,
        product_id: tx.productId,
      },
    };
  }
  const patchRes = await params.userStore.updateUser(
    params.userId,
    {
      subscription_tier: tx.tier,
      set_remaining_quota_ms: grantRes.remainingQuotaMs,
    },
    params.traceId,
  );
  if (!patchRes.ok) {
    return patchRes;
  }

  params.billingTxStore.recordTransaction({
    transaction_id: tx.transactionId,
    original_transaction_id: tx.originalTransactionId,
    account_scope_hash: params.accountScopeHash,
    product_id: tx.productId,
    tier: tx.tier,
    expires_at_epoch_ms: tx.expiresAtEpochMs,
    verified_at_epoch_ms: params.nowEpochMs(),
  });

  return {
    ok: true,
    value: {
      upgraded: true,
      idempotent_replay: false,
      tier: tx.tier,
      remaining_quota_ms: grantRes.remainingQuotaMs,
      monthly_quota_ms: resolveMonthlyQuotaMsForTier(tx.tier, params.runtimeParams),
      transaction_id: tx.transactionId,
      product_id: tx.productId,
    },
  };
}

export function computeTransactionScopeHashForAccount(userId: string): string {
  return sha256HexSync(`scope_v26||${userId}`);
}
