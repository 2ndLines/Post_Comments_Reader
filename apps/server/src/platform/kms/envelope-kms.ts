import crypto from "node:crypto";
import type { DbTransactionPort, ServerDatabasePort, UserKeyRecord } from "../db/uow.ts";

const ENVELOPE_HEADER = Buffer.from("v1", "ascii");
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const DEK_LENGTH_BYTES = 32;
const MIN_ENVELOPE_BYTES = ENVELOPE_HEADER.byteLength + IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES;

export class DekNotFoundError extends Error {
  readonly statusCode = 410;
  readonly errorCode = "DEK_NOT_FOUND_OR_DESTROYED" as const;

  constructor(subjectLabel: string) {
    super(`Per-user DEK is missing or has been cryptographically destroyed (${subjectLabel})`);
    this.name = "DekNotFoundError";
  }
}

export class KmsCryptoError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message);
    this.name = "KmsCryptoError";
    this.errorCode = errorCode;
  }
}

export interface WrappedDekEnvelope {
  readonly wrappedDekB64: string;
  readonly kmsKeyId: string;
}

export interface KmsWrapperPort {
  readonly activeKmsKeyId: string;
  wrapDek(plaintextDek: Uint8Array): Promise<WrappedDekEnvelope>;
  unwrapDek(wrappedDekB64: string, kmsKeyId: string): Promise<Uint8Array>;
}

export function computeAccountScopeHash(userId: string, regionSalt: string): string {
  if (!userId || !regionSalt) {
    throw new KmsCryptoError("INVALID_SCOPE_HASH_INPUT", "userId and regionSalt are required");
  }
  return crypto.createHmac("sha256", regionSalt).update(userId, "utf8").digest("hex");
}

function encryptAes256GcmEnvelope(
  keyBytes: Uint8Array,
  plaintext: Uint8Array,
  aad?: string,
): Uint8Array {
  if (keyBytes.byteLength !== DEK_LENGTH_BYTES) {
    throw new KmsCryptoError("INVALID_AES_KEY_BYTES", "AES-256-GCM requires a 32-byte key");
  }
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBytes, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  if (aad !== undefined) {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([ENVELOPE_HEADER, iv, encrypted, authTag]);
}

function decryptAes256GcmEnvelope(
  keyBytes: Uint8Array,
  ciphertext: Uint8Array,
  aad?: string,
): Uint8Array {
  if (keyBytes.byteLength !== DEK_LENGTH_BYTES) {
    throw new KmsCryptoError("INVALID_AES_KEY_BYTES", "AES-256-GCM requires a 32-byte key");
  }
  if (ciphertext.byteLength < MIN_ENVELOPE_BYTES) {
    throw new KmsCryptoError("INVALID_CIPHERTEXT_FORMAT", "Envelope ciphertext is truncated");
  }
  if (ciphertext[0] !== ENVELOPE_HEADER[0] || ciphertext[1] !== ENVELOPE_HEADER[1]) {
    throw new KmsCryptoError("UNSUPPORTED_ENVELOPE_VERSION", "Unsupported ciphertext header");
  }
  const ivStart = ENVELOPE_HEADER.byteLength;
  const bodyStart = ivStart + IV_LENGTH_BYTES;
  const tagStart = ciphertext.byteLength - AUTH_TAG_LENGTH_BYTES;
  const iv = ciphertext.subarray(ivStart, bodyStart);
  const body = ciphertext.subarray(bodyStart, tagStart);
  const authTag = ciphertext.subarray(tagStart);

  const decipher = crypto.createDecipheriv("aes-256-gcm", keyBytes, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  if (aad !== undefined) {
    decipher.setAAD(Buffer.from(aad, "utf8"));
  }
  decipher.setAuthTag(authTag);
  try {
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new KmsCryptoError(
      "DECRYPTION_AUTH_FAILED",
      "Ciphertext integrity or key verification failed",
    );
  }
}

export interface LocalAesMasterKeyWrapperOptions {
  readonly activeKmsKeyId: string;
  readonly masterKeysById: ReadonlyMap<string, Uint8Array>;
}

/**
 * Local/dev AES-256-GCM master key wrapper supporting versioned `kmsKeyId` rotation.
 */
export class LocalAesMasterKeyWrapper implements KmsWrapperPort {
  readonly activeKmsKeyId: string;
  readonly #masterKeysById: Map<string, Uint8Array>;

  constructor(options: LocalAesMasterKeyWrapperOptions) {
    this.#masterKeysById = new Map();
    for (const [keyId, keyBytes] of options.masterKeysById.entries()) {
      if (keyBytes.byteLength !== DEK_LENGTH_BYTES) {
        throw new KmsCryptoError(
          "INVALID_MASTER_KEY_LENGTH",
          `Master key "${keyId}" must be 32 bytes`,
        );
      }
      this.#masterKeysById.set(keyId, Uint8Array.from(keyBytes));
    }
    if (!this.#masterKeysById.has(options.activeKmsKeyId)) {
      throw new KmsCryptoError(
        "ACTIVE_KMS_KEY_MISSING",
        `Active KMS key "${options.activeKmsKeyId}" not found`,
      );
    }
    this.activeKmsKeyId = options.activeKmsKeyId;
  }

  async wrapDek(plaintextDek: Uint8Array): Promise<WrappedDekEnvelope> {
    if (plaintextDek.byteLength !== DEK_LENGTH_BYTES) {
      throw new KmsCryptoError("INVALID_DEK_LENGTH", "Per-user DEK must be 32 bytes");
    }
    const masterKey = this.#masterKeysById.get(this.activeKmsKeyId);
    if (!masterKey) {
      throw new KmsCryptoError("ACTIVE_KMS_KEY_MISSING", "Active KMS key missing");
    }
    const wrapped = encryptAes256GcmEnvelope(masterKey, plaintextDek, this.activeKmsKeyId);
    return {
      wrappedDekB64: Buffer.from(wrapped).toString("base64"),
      kmsKeyId: this.activeKmsKeyId,
    };
  }

  async unwrapDek(wrappedDekB64: string, kmsKeyId: string): Promise<Uint8Array> {
    const masterKey = this.#masterKeysById.get(kmsKeyId);
    if (!masterKey) {
      throw new KmsCryptoError("KMS_KEY_NOT_FOUND", `Unknown KMS key version "${kmsKeyId}"`);
    }
    const raw = Buffer.from(wrappedDekB64, "base64");
    return decryptAes256GcmEnvelope(masterKey, raw, kmsKeyId);
  }
}

interface CachedDekEntry {
  readonly userId: string;
  readonly accountScopeHash: string;
  readonly dekBytes: Uint8Array;
  readonly expiresAtMs: number;
}

export interface EnvelopeEncryptionServiceOptions {
  readonly db: ServerDatabasePort;
  readonly kms: KmsWrapperPort;
  readonly dekCacheTtlMs: number;
  readonly dekCacheMaxEntries?: number;
  readonly nowMs?: () => number;
}

export class EnvelopeEncryptionService {
  readonly #db: ServerDatabasePort;
  readonly #kms: KmsWrapperPort;
  readonly #dekCacheTtlMs: number;
  readonly #dekCacheMaxEntries: number;
  readonly #nowMs: () => number;
  readonly #cacheByUserId = new Map<string, CachedDekEntry>();
  readonly #scopeToUserId = new Map<string, string>();

  constructor(options: EnvelopeEncryptionServiceOptions) {
    if (options.dekCacheTtlMs <= 0) {
      throw new KmsCryptoError("INVALID_DEK_CACHE_TTL_MS", "dekCacheTtlMs must be positive");
    }
    this.#db = options.db;
    this.#kms = options.kms;
    this.#dekCacheTtlMs = options.dekCacheTtlMs;
    this.#dekCacheMaxEntries = options.dekCacheMaxEntries ?? 1_024;
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  async ensureUserDek(
    userId: string,
    accountScopeHash: string,
    tx?: DbTransactionPort,
  ): Promise<UserKeyRecord> {
    if (tx) {
      // Never populate in-memory DEK cache inside an uncommitted external transaction.
      return this.#insertUserDekInTx(userId, accountScopeHash, tx);
    }

    const existing = await this.#db.withTransaction((innerTx) =>
      innerTx.findUserKeyByUserId(userId),
    );
    if (existing) {
      return existing;
    }

    const plaintextDek = crypto.randomBytes(DEK_LENGTH_BYTES);
    try {
      const wrapped = await this.#kms.wrapDek(plaintextDek);
      const committed = await this.#db.withTransaction((innerTx) =>
        innerTx.insertUserKeyIfAbsent({
          userId,
          accountScopeHash,
          wrappedDekB64: wrapped.wrappedDekB64,
          kmsKeyId: wrapped.kmsKeyId,
          keyVersion: 1,
          createdAt: new Date(this.#nowMs()),
        }),
      );
      if (committed.wrappedDekB64 === wrapped.wrappedDekB64) {
        this.#cacheDek(committed.userId, committed.accountScopeHash, plaintextDek);
      }
      return committed;
    } finally {
      plaintextDek.fill(0);
    }
  }

  async encryptForUser(userId: string, plaintext: Uint8Array, aad?: string): Promise<Uint8Array> {
    const dek = await this.#resolveDekByUserId(userId);
    try {
      return encryptAes256GcmEnvelope(dek, plaintext, aad);
    } finally {
      dek.fill(0);
    }
  }

  async decryptForUser(userId: string, ciphertext: Uint8Array, aad?: string): Promise<Uint8Array> {
    const dek = await this.#resolveDekByUserId(userId);
    try {
      return decryptAes256GcmEnvelope(dek, ciphertext, aad);
    } finally {
      dek.fill(0);
    }
  }

  async encryptForAccountScope(
    accountScopeHash: string,
    plaintext: Uint8Array,
    aad?: string,
  ): Promise<Uint8Array> {
    const dek = await this.#resolveDekByAccountScope(accountScopeHash);
    try {
      return encryptAes256GcmEnvelope(dek, plaintext, aad);
    } finally {
      dek.fill(0);
    }
  }

  async decryptForAccountScope(
    accountScopeHash: string,
    ciphertext: Uint8Array,
    aad?: string,
  ): Promise<Uint8Array> {
    const dek = await this.#resolveDekByAccountScope(accountScopeHash);
    try {
      return decryptAes256GcmEnvelope(dek, ciphertext, aad);
    } finally {
      dek.fill(0);
    }
  }

  evictUserDek(userId: string): void {
    const cached = this.#cacheByUserId.get(userId);
    if (cached) {
      cached.dekBytes.fill(0);
      this.#scopeToUserId.delete(cached.accountScopeHash);
      this.#cacheByUserId.delete(userId);
    }
  }

  evictAccountScopeDek(accountScopeHash: string): void {
    const userId = this.#scopeToUserId.get(accountScopeHash);
    if (userId !== undefined) {
      this.evictUserDek(userId);
    }
  }

  async #insertUserDekInTx(
    userId: string,
    accountScopeHash: string,
    tx: DbTransactionPort,
  ): Promise<UserKeyRecord> {
    const existing = await tx.findUserKeyByUserId(userId);
    if (existing) {
      return existing;
    }
    const plaintextDek = crypto.randomBytes(DEK_LENGTH_BYTES);
    try {
      const wrapped = await this.#kms.wrapDek(plaintextDek);
      return await tx.insertUserKeyIfAbsent({
        userId,
        accountScopeHash,
        wrappedDekB64: wrapped.wrappedDekB64,
        kmsKeyId: wrapped.kmsKeyId,
        keyVersion: 1,
        createdAt: new Date(this.#nowMs()),
      });
    } finally {
      plaintextDek.fill(0);
    }
  }

  async #resolveDekByUserId(userId: string): Promise<Uint8Array> {
    const cached = this.#readLiveCacheByUserId(userId);
    if (cached) {
      return cached;
    }
    const record = await this.#db.withTransaction((tx) => tx.findUserKeyByUserId(userId));
    if (!record) {
      throw new DekNotFoundError("user");
    }
    return this.#unwrapAndCache(record);
  }

  async #resolveDekByAccountScope(accountScopeHash: string): Promise<Uint8Array> {
    const mappedUserId = this.#scopeToUserId.get(accountScopeHash);
    if (mappedUserId !== undefined) {
      const cached = this.#readLiveCacheByUserId(mappedUserId);
      if (cached) {
        return cached;
      }
    }
    const record = await this.#db.withTransaction((tx) =>
      tx.findUserKeyByAccountScopeHash(accountScopeHash),
    );
    if (!record) {
      throw new DekNotFoundError("account_scope");
    }
    return this.#unwrapAndCache(record);
  }

  async #unwrapAndCache(record: UserKeyRecord): Promise<Uint8Array> {
    const unwrapped = await this.#kms.unwrapDek(record.wrappedDekB64, record.kmsKeyId);
    try {
      this.#cacheDek(record.userId, record.accountScopeHash, unwrapped);
      return Uint8Array.from(unwrapped);
    } finally {
      unwrapped.fill(0);
    }
  }

  #readLiveCacheByUserId(userId: string): Uint8Array | null {
    const entry = this.#cacheByUserId.get(userId);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs <= this.#nowMs()) {
      this.evictUserDek(userId);
      return null;
    }
    this.#cacheByUserId.delete(userId);
    this.#cacheByUserId.set(userId, entry);
    return Uint8Array.from(entry.dekBytes);
  }

  #cacheDek(userId: string, accountScopeHash: string, dekBytes: Uint8Array): void {
    this.evictUserDek(userId);
    while (this.#cacheByUserId.size >= this.#dekCacheMaxEntries) {
      const oldestKey = this.#cacheByUserId.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.evictUserDek(oldestKey);
    }
    this.#cacheByUserId.set(userId, {
      userId,
      accountScopeHash,
      dekBytes: Uint8Array.from(dekBytes),
      expiresAtMs: this.#nowMs() + this.#dekCacheTtlMs,
    });
    this.#scopeToUserId.set(accountScopeHash, userId);
  }
}
