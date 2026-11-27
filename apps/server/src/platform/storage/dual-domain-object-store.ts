import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { CacheDomain } from "@pcr/contracts";
import {
  type CacheArtifactKind,
  type CacheIndexRecord,
  PrivateCacheForbiddenError,
  type ServerDatabasePort,
} from "../db/uow.ts";
import type { EnvelopeEncryptionService } from "../kms/envelope-kms.ts";
import type { SingleFlightCoordinator } from "../redis/single-flight.ts";

export { PrivateCacheForbiddenError };

export class PublicCacheDenylistedError extends Error {
  readonly statusCode = 451 as const;
  readonly errorCode = "PUBLIC_CACHE_DENYLISTED" as const;

  constructor(message = "PUBLIC cache write rejected because content is denylisted") {
    super(message);
    this.name = "PublicCacheDenylistedError";
  }
}

export interface PurgePublicContentResult {
  readonly deletedObjectCount: number;
  readonly deletedIndexCount: number;
}

const MS_PER_HOUR = 3_600_000;
const S3_DELETE_BATCH_SIZE = 1_000;

export interface PutObjectInput {
  readonly bucket: string;
  readonly key: string;
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly metadata?: Record<string, string>;
}

export interface StoredObject {
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface ObjectStoragePort {
  putObject(input: PutObjectInput): Promise<void>;
  getObject(bucket: string, key: string): Promise<StoredObject | null>;
  deleteObject(bucket: string, key: string): Promise<boolean>;
  deleteObjects(bucket: string, keys: string[]): Promise<number>;
  listKeysByPrefix(bucket: string, prefix: string): Promise<string[]>;
  getPresignedGetUrl(bucket: string, key: string, expiresInSec: number): Promise<string>;
}

export interface S3StorageConfig {
  readonly region: string;
  readonly endpoint?: string;
  readonly forcePathStyle?: boolean;
  readonly credentials?: {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
  };
}

function isS3NotFoundError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const record = err as Record<string, unknown>;
  if (record.name === "NoSuchKey" || record.name === "NotFound") {
    return true;
  }
  const metadata = record.$metadata;
  if (typeof metadata === "object" && metadata !== null) {
    const status = (metadata as Record<string, unknown>).httpStatusCode;
    return status === 404;
  }
  return false;
}

export class S3CompatibleObjectStorage implements ObjectStoragePort {
  readonly #client: S3Client;

  constructor(client: S3Client) {
    this.#client = client;
  }

  static fromConfig(config: S3StorageConfig): S3CompatibleObjectStorage {
    const s3Config: S3ClientConfig = {
      region: config.region,
      ...(config.endpoint !== undefined ? { endpoint: config.endpoint } : {}),
      ...(config.forcePathStyle !== undefined ? { forcePathStyle: config.forcePathStyle } : {}),
      ...(config.credentials !== undefined ? { credentials: config.credentials } : {}),
    };
    return new S3CompatibleObjectStorage(new S3Client(s3Config));
  }

  async putObject(input: PutObjectInput): Promise<void> {
    await this.#client.send(
      new PutObjectCommand({
        Bucket: input.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
        ...(input.metadata !== undefined ? { Metadata: input.metadata } : {}),
      }),
    );
  }

  async getObject(bucket: string, key: string): Promise<StoredObject | null> {
    try {
      const response = await this.#client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!response.Body) {
        return null;
      }
      const bytes = await response.Body.transformToByteArray();
      return {
        body: bytes,
        contentType: response.ContentType ?? "application/octet-stream",
        sizeBytes: bytes.byteLength,
      };
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  async deleteObject(bucket: string, key: string): Promise<boolean> {
    await this.#client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  }

  async deleteObjects(bucket: string, keys: string[]): Promise<number> {
    let deletedTotal = 0;
    for (let offset = 0; offset < keys.length; offset += S3_DELETE_BATCH_SIZE) {
      const batch = keys.slice(offset, offset + S3_DELETE_BATCH_SIZE);
      const response = await this.#client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: batch.map((k) => ({ Key: k })), Quiet: false },
        }),
      );
      if (response.Errors && response.Errors.length > 0) {
        const failedSummary = response.Errors.map(
          (entry) => `${entry.Key ?? "<unknown>"}(${entry.Code ?? "UNKNOWN"})`,
        ).join(", ");
        throw new Error(`S3_DELETE_OBJECTS_PARTIAL_FAILURE: ${failedSummary}`);
      }
      deletedTotal += response.Deleted?.length ?? batch.length;
    }
    return deletedTotal;
  }

  async listKeysByPrefix(bucket: string, prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const response = await this.#client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ...(continuationToken !== undefined ? { ContinuationToken: continuationToken } : {}),
        }),
      );
      for (const item of response.Contents ?? []) {
        if (item.Key !== undefined) {
          keys.push(item.Key);
        }
      }
      continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
    } while (continuationToken !== undefined);
    return keys;
  }

  async getPresignedGetUrl(bucket: string, key: string, expiresInSec: number): Promise<string> {
    return getSignedUrl(this.#client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
      expiresIn: expiresInSec,
    });
  }
}

interface InMemoryStoredBlob {
  readonly body: Uint8Array;
  readonly contentType: string;
}

export class InMemoryObjectStorage implements ObjectStoragePort {
  readonly #buckets = new Map<string, Map<string, InMemoryStoredBlob>>();

  #getOrCreateBucket(bucket: string): Map<string, InMemoryStoredBlob> {
    let store = this.#buckets.get(bucket);
    if (!store) {
      store = new Map();
      this.#buckets.set(bucket, store);
    }
    return store;
  }

  async putObject(input: PutObjectInput): Promise<void> {
    const store = this.#getOrCreateBucket(input.bucket);
    store.set(input.key, {
      body: Uint8Array.from(input.body),
      contentType: input.contentType,
    });
  }

  async getObject(bucket: string, key: string): Promise<StoredObject | null> {
    const blob = this.#buckets.get(bucket)?.get(key);
    if (!blob) {
      return null;
    }
    const copy = Uint8Array.from(blob.body);
    return {
      body: copy,
      contentType: blob.contentType,
      sizeBytes: copy.byteLength,
    };
  }

  async deleteObject(bucket: string, key: string): Promise<boolean> {
    return this.#buckets.get(bucket)?.delete(key) ?? false;
  }

  async deleteObjects(bucket: string, keys: string[]): Promise<number> {
    const store = this.#buckets.get(bucket);
    if (!store) {
      return 0;
    }
    let deleted = 0;
    for (const key of keys) {
      if (store.delete(key)) {
        deleted += 1;
      }
    }
    return deleted;
  }

  async listKeysByPrefix(bucket: string, prefix: string): Promise<string[]> {
    const store = this.#buckets.get(bucket);
    if (!store) {
      return [];
    }
    const matched: string[] = [];
    for (const key of store.keys()) {
      if (key.startsWith(prefix)) {
        matched.push(key);
      }
    }
    return matched.sort();
  }

  async getPresignedGetUrl(bucket: string, key: string, expiresInSec: number): Promise<string> {
    return `https://storage.local/${encodeURIComponent(bucket)}/${encodeURIComponent(key)}?expires_in_sec=${expiresInSec}`;
  }
}

export interface DualDomainCacheConfig {
  readonly publicBucket: string;
  readonly privateBucket: string;
  readonly pubTtlHours: number;
  readonly privTtlHours: number;
  readonly pubMaxBytes: number;
  readonly privMaxBytes: number;
  readonly presignedUrlTtlSec?: number;
  readonly nowMs?: () => number;
}

export interface DualDomainCacheRepositoryDeps {
  readonly db: ServerDatabasePort;
  readonly storage: ObjectStoragePort;
  readonly kms: EnvelopeEncryptionService;
  readonly singleFlight: SingleFlightCoordinator;
  readonly config: DualDomainCacheConfig;
  readonly isPublicContentDenylisted?: (contentSha256OrKey: string) => boolean;
}

export interface PutCacheArtifactInput {
  readonly cacheKey: string;
  readonly cacheDomain: CacheDomain;
  readonly artifactKind: CacheArtifactKind;
  readonly accountScopeHash: string | null;
  readonly providerId: string;
  readonly resolvedVoiceId: string | null;
  readonly audioDurationMs: number;
  readonly serverTextSha256: string;
  readonly audioSha256: string | null;
  readonly contentType: string;
  readonly payload: Uint8Array;
}

export interface GetCacheArtifactInput {
  readonly cacheKey: string;
  readonly cacheDomain?: CacheDomain;
  readonly requesterAccountScopeHash: string | null;
}

export interface CacheReadResult {
  readonly hit: boolean;
  readonly record: CacheIndexRecord;
  readonly payload: Uint8Array;
}

export interface GetOrComputeRequest {
  readonly cacheKey: string;
  readonly cacheDomain: CacheDomain;
  readonly artifactKind: CacheArtifactKind;
  readonly requesterAccountScopeHash: string | null;
}

export interface ComputedArtifactPayload {
  readonly providerId: string;
  readonly resolvedVoiceId: string | null;
  readonly audioDurationMs: number;
  readonly serverTextSha256: string;
  readonly audioSha256: string | null;
  readonly contentType: string;
  readonly payload: Uint8Array;
}

export interface PurgePrivateAccountResult {
  readonly deletedObjectCount: number;
  readonly deletedIndexCount: number;
}

function buildObjectKey(
  cacheDomain: CacheDomain,
  artifactKind: CacheArtifactKind,
  cacheKey: string,
  accountScopeHash: string | null,
): string {
  const kindSegment = artifactKind.toLowerCase();
  if (cacheDomain === "PUBLIC") {
    return `public/${kindSegment}/${cacheKey}`;
  }
  if (!accountScopeHash) {
    throw new PrivateCacheForbiddenError("PRIVATE cache write requires accountScopeHash");
  }
  return `private/${accountScopeHash}/${kindSegment}/${cacheKey}`;
}

function computeEffectiveRecordBytes(record: CacheIndexRecord): number {
  return record.payloadBytes > 0 ? record.payloadBytes : record.audioBytes;
}

function assertPrivateOwnership(
  record: CacheIndexRecord,
  requesterAccountScopeHash: string | null,
): void {
  if (record.cacheDomain !== "PRIVATE") {
    return;
  }
  if (requesterAccountScopeHash === null || requesterAccountScopeHash !== record.accountScopeHash) {
    throw new PrivateCacheForbiddenError();
  }
}

function hasOwnershipConflict(
  existing: CacheIndexRecord,
  targetDomain: CacheDomain,
  targetScopeHash: string | null,
): boolean {
  return existing.cacheDomain !== targetDomain || existing.accountScopeHash !== targetScopeHash;
}

function cloneReadResult(result: CacheReadResult, hit: boolean): CacheReadResult {
  return {
    hit,
    record: { ...result.record },
    payload: Uint8Array.from(result.payload),
  };
}

export class DualDomainCacheRepository {
  readonly #db: ServerDatabasePort;
  readonly #storage: ObjectStoragePort;
  readonly #kms: EnvelopeEncryptionService;
  readonly #singleFlight: SingleFlightCoordinator;
  readonly #config: DualDomainCacheConfig;
  readonly #nowMs: () => number;
  #isPublicContentDenylisted: ((contentSha256OrKey: string) => boolean) | undefined;

  constructor(deps: DualDomainCacheRepositoryDeps) {
    this.#db = deps.db;
    this.#storage = deps.storage;
    this.#kms = deps.kms;
    this.#singleFlight = deps.singleFlight;
    this.#config = deps.config;
    this.#nowMs = deps.config.nowMs ?? (() => Date.now());
    this.#isPublicContentDenylisted = deps.isPublicContentDenylisted;
  }

  attachPublicDenylistChecker(
    checker: ((contentSha256OrKey: string) => boolean) | undefined,
  ): void {
    this.#isPublicContentDenylisted = checker;
  }

  #isPublicEntryDenylisted(candidates: readonly (string | null | undefined)[]): boolean {
    const checker = this.#isPublicContentDenylisted;
    if (checker === undefined) {
      return false;
    }
    for (const candidate of candidates) {
      if (
        candidate !== null &&
        candidate !== undefined &&
        candidate.length > 0 &&
        checker(candidate)
      ) {
        return true;
      }
    }
    return false;
  }

  #bucketForDomain(cacheDomain: CacheDomain): string {
    return cacheDomain === "PUBLIC" ? this.#config.publicBucket : this.#config.privateBucket;
  }

  #ttlMsForDomain(cacheDomain: CacheDomain): number {
    const hours = cacheDomain === "PUBLIC" ? this.#config.pubTtlHours : this.#config.privTtlHours;
    return hours * MS_PER_HOUR;
  }

  #maxBytesForDomain(cacheDomain: CacheDomain): number {
    return cacheDomain === "PUBLIC" ? this.#config.pubMaxBytes : this.#config.privMaxBytes;
  }

  async put(input: PutCacheArtifactInput): Promise<CacheIndexRecord> {
    if (
      input.cacheDomain === "PUBLIC" &&
      this.#isPublicEntryDenylisted([input.cacheKey, input.serverTextSha256, input.audioSha256])
    ) {
      throw new PublicCacheDenylistedError();
    }
    const scopeHash = input.cacheDomain === "PUBLIC" ? null : input.accountScopeHash;
    if (input.cacheDomain === "PRIVATE" && !scopeHash) {
      throw new PrivateCacheForbiddenError("PRIVATE cache put requires accountScopeHash");
    }

    const existing = await this.#db.withTransaction((tx) => tx.findCacheIndexByKey(input.cacheKey));
    if (existing !== null && hasOwnershipConflict(existing, input.cacheDomain, scopeHash)) {
      throw new PrivateCacheForbiddenError(
        "Cannot overwrite existing cache key belonging to another domain or account",
      );
    }

    const objectKey = buildObjectKey(
      input.cacheDomain,
      input.artifactKind,
      input.cacheKey,
      scopeHash,
    );
    const bytesToStore =
      input.cacheDomain === "PRIVATE" && scopeHash !== null
        ? await this.#kms.encryptForAccountScope(scopeHash, input.payload, scopeHash)
        : Uint8Array.from(input.payload);

    await this.#storage.putObject({
      bucket: this.#bucketForDomain(input.cacheDomain),
      key: objectKey,
      body: bytesToStore,
      contentType: input.contentType,
    });

    const nowDate = new Date(this.#nowMs());
    const expiresAt = new Date(this.#nowMs() + this.#ttlMsForDomain(input.cacheDomain));
    const audioBytes = input.artifactKind === "AUDIO_SLICE" ? input.payload.byteLength : 0;

    const saved = await this.#db.withTransaction((tx) =>
      tx.upsertCacheIndex({
        cacheKey: input.cacheKey,
        cacheDomain: input.cacheDomain,
        artifactKind: input.artifactKind,
        accountScopeHash: scopeHash,
        objectKey,
        providerId: input.providerId,
        resolvedVoiceId: input.resolvedVoiceId,
        audioDurationMs: input.audioDurationMs,
        audioBytes,
        payloadBytes: bytesToStore.byteLength,
        serverTextSha256: input.serverTextSha256,
        audioSha256: input.audioSha256,
        expiresAt,
        lastAccessedAt: nowDate,
        createdAt: nowDate,
      }),
    );

    await this.#enforceCapacityLru(input.cacheDomain, scopeHash, input.cacheKey);
    return saved;
  }

  async get(input: GetCacheArtifactInput): Promise<CacheReadResult | null> {
    if (input.cacheDomain === "PUBLIC" && this.#isPublicEntryDenylisted([input.cacheKey])) {
      return null;
    }
    const record = await this.#db.withTransaction((tx) => tx.findCacheIndexByKey(input.cacheKey));
    if (!record) {
      return null;
    }

    assertPrivateOwnership(record, input.requesterAccountScopeHash);

    if (
      record.cacheDomain === "PUBLIC" &&
      this.#isPublicEntryDenylisted([record.cacheKey, record.serverTextSha256, record.audioSha256])
    ) {
      return null;
    }

    if (input.cacheDomain !== undefined && record.cacheDomain !== input.cacheDomain) {
      if (record.cacheDomain === "PRIVATE") {
        throw new PrivateCacheForbiddenError(
          "Cannot read PRIVATE cache artifact through PUBLIC domain query",
        );
      }
      return null;
    }

    if (record.expiresAt.getTime() <= this.#nowMs()) {
      await this.#removeSingleEntry(record);
      return null;
    }

    const stored = await this.#storage.getObject(
      this.#bucketForDomain(record.cacheDomain),
      record.objectKey,
    );
    if (!stored) {
      await this.#db.withTransaction((tx) => tx.deleteCacheIndexByKeys([record.cacheKey]));
      return null;
    }

    const plaintext = await this.#decryptIfPrivate(record, stored.body);
    const accessedAt = new Date(this.#nowMs());
    await this.#db.withTransaction((tx) => tx.touchCacheIndexAccessed(record.cacheKey, accessedAt));

    return {
      hit: true,
      record: { ...record, lastAccessedAt: accessedAt },
      payload: plaintext,
    };
  }

  async getOrCompute(
    request: GetOrComputeRequest,
    compute: () => Promise<ComputedArtifactPayload>,
  ): Promise<CacheReadResult> {
    if (request.cacheDomain === "PRIVATE" && !request.requesterAccountScopeHash) {
      throw new PrivateCacheForbiddenError("PRIVATE getOrCompute requires accountScopeHash");
    }

    const targetScopeHash =
      request.cacheDomain === "PUBLIC" ? null : request.requesterAccountScopeHash;
    const existing = await this.#db.withTransaction((tx) =>
      tx.findCacheIndexByKey(request.cacheKey),
    );
    if (existing !== null && hasOwnershipConflict(existing, request.cacheDomain, targetScopeHash)) {
      throw new PrivateCacheForbiddenError(
        "Cache key already exists under a different domain or account",
      );
    }

    const fastHit = await this.get({
      cacheKey: request.cacheKey,
      cacheDomain: request.cacheDomain,
      requesterAccountScopeHash: request.requesterAccountScopeHash,
    });
    if (fastHit !== null) {
      return fastHit;
    }

    const flightKey =
      request.cacheDomain === "PUBLIC"
        ? `pub:${request.cacheKey}`
        : `priv:${request.requesterAccountScopeHash ?? ""}:${request.cacheKey}`;

    const outcome = await this.#singleFlight.executeWithMeta(flightKey, {
      tryReadCached: () =>
        this.get({
          cacheKey: request.cacheKey,
          cacheDomain: request.cacheDomain,
          requesterAccountScopeHash: request.requesterAccountScopeHash,
        }),
      compute: async () => {
        const computed = await compute();
        const record = await this.put({
          cacheKey: request.cacheKey,
          cacheDomain: request.cacheDomain,
          artifactKind: request.artifactKind,
          accountScopeHash: targetScopeHash,
          providerId: computed.providerId,
          resolvedVoiceId: computed.resolvedVoiceId,
          audioDurationMs: computed.audioDurationMs,
          serverTextSha256: computed.serverTextSha256,
          audioSha256: computed.audioSha256,
          contentType: computed.contentType,
          payload: computed.payload,
        });
        return { hit: false, record, payload: Uint8Array.from(computed.payload) };
      },
    });

    if (outcome.coalesced) {
      return cloneReadResult(outcome.value, true);
    }
    return cloneReadResult(outcome.value, outcome.value.hit);
  }

  async getPresignedObjectUrl(
    record: CacheIndexRecord,
    requesterAccountScopeHash: string | null,
    expiresInSec = this.#config.presignedUrlTtlSec ?? 300,
  ): Promise<string> {
    assertPrivateOwnership(record, requesterAccountScopeHash);
    return this.#storage.getPresignedGetUrl(
      this.#bucketForDomain(record.cacheDomain),
      record.objectKey,
      expiresInSec,
    );
  }

  async purgePrivateAccount(accountScopeHash: string): Promise<PurgePrivateAccountResult> {
    const indexedRows = await this.#db.withTransaction((tx) =>
      tx.listCacheIndexByDomain("PRIVATE", accountScopeHash),
    );
    const prefix = `private/${accountScopeHash}/`;
    const listedKeys = await this.#storage.listKeysByPrefix(this.#config.privateBucket, prefix);
    const keySet = new Set<string>(listedKeys);
    for (const row of indexedRows) {
      keySet.add(row.objectKey);
    }
    const keysToDelete = Array.from(keySet);
    const deletedObjectCount =
      keysToDelete.length > 0
        ? await this.#storage.deleteObjects(this.#config.privateBucket, keysToDelete)
        : 0;

    const deletedIndexRows = await this.#db.withTransaction((tx) =>
      tx.deletePrivateCacheIndexByAccountScopeHash(accountScopeHash),
    );
    return {
      deletedObjectCount,
      deletedIndexCount: deletedIndexRows.length,
    };
  }

  async purgePublicByContentSha256(contentSha256: string): Promise<PurgePublicContentResult> {
    const normalized = contentSha256.trim().toLowerCase();
    const publicRows = await this.#db.withTransaction((tx) =>
      tx.listCacheIndexByDomain("PUBLIC", null),
    );
    const matchedCacheKeys: string[] = [];
    const matchedObjectKeys: string[] = [];
    for (const row of publicRows) {
      const isMatch =
        row.cacheKey.toLowerCase() === normalized ||
        row.serverTextSha256.toLowerCase() === normalized ||
        (row.audioSha256 !== null && row.audioSha256.toLowerCase() === normalized);
      if (isMatch) {
        matchedCacheKeys.push(row.cacheKey);
        matchedObjectKeys.push(row.objectKey);
      }
    }
    const deletedObjectCount =
      matchedObjectKeys.length > 0
        ? await this.#storage.deleteObjects(this.#config.publicBucket, matchedObjectKeys)
        : 0;
    const deletedIndexCount =
      matchedCacheKeys.length > 0
        ? await this.#db.withTransaction((tx) => tx.deleteCacheIndexByKeys(matchedCacheKeys))
        : 0;
    return { deletedObjectCount, deletedIndexCount };
  }

  async evictExpired(): Promise<number> {
    const expiredRows = await this.#db.withTransaction((tx) =>
      tx.deleteExpiredCacheIndex(new Date(this.#nowMs())),
    );
    const publicKeys: string[] = [];
    const privateKeys: string[] = [];
    for (const row of expiredRows) {
      if (row.cacheDomain === "PUBLIC") {
        publicKeys.push(row.objectKey);
      } else {
        privateKeys.push(row.objectKey);
      }
    }
    if (publicKeys.length > 0) {
      await this.#storage.deleteObjects(this.#config.publicBucket, publicKeys);
    }
    if (privateKeys.length > 0) {
      await this.#storage.deleteObjects(this.#config.privateBucket, privateKeys);
    }
    return expiredRows.length;
  }

  async #decryptIfPrivate(record: CacheIndexRecord, rawBytes: Uint8Array): Promise<Uint8Array> {
    if (record.cacheDomain !== "PRIVATE") {
      return rawBytes;
    }
    if (record.accountScopeHash === null) {
      throw new PrivateCacheForbiddenError("Corrupted PRIVATE cache index missing scope hash");
    }
    return this.#kms.decryptForAccountScope(
      record.accountScopeHash,
      rawBytes,
      record.accountScopeHash,
    );
  }

  async #removeSingleEntry(record: CacheIndexRecord): Promise<void> {
    await this.#storage.deleteObject(this.#bucketForDomain(record.cacheDomain), record.objectKey);
    await this.#db.withTransaction((tx) => tx.deleteCacheIndexByKeys([record.cacheKey]));
  }

  async #enforceCapacityLru(
    cacheDomain: CacheDomain,
    accountScopeHash: string | null,
    protectedCacheKey: string,
  ): Promise<void> {
    const maxBytes = this.#maxBytesForDomain(cacheDomain);
    const entries = await this.#db.withTransaction((tx) =>
      tx.listCacheIndexByDomain(cacheDomain, accountScopeHash),
    );

    let totalBytes = 0;
    for (const entry of entries) {
      totalBytes += computeEffectiveRecordBytes(entry);
    }
    if (totalBytes <= maxBytes) {
      return;
    }

    const victimCacheKeys: string[] = [];
    const victimObjectKeys: string[] = [];
    for (const entry of entries) {
      if (totalBytes <= maxBytes) {
        break;
      }
      if (entry.cacheKey === protectedCacheKey) {
        continue;
      }
      totalBytes -= computeEffectiveRecordBytes(entry);
      victimCacheKeys.push(entry.cacheKey);
      victimObjectKeys.push(entry.objectKey);
    }

    if (victimCacheKeys.length === 0) {
      return;
    }
    await this.#storage.deleteObjects(this.#bucketForDomain(cacheDomain), victimObjectKeys);
    await this.#db.withTransaction((tx) => tx.deleteCacheIndexByKeys(victimCacheKeys));
  }
}
