import type { Result } from "../../domain/contracts";
import { sha256HexSync } from "../../domain/sha256";
import type {
  DualDomainAudioCachePort,
  ObservabilityPort,
  PrivateSliceAccessParams,
  PublicSliceOriginMeta,
  TtsSynthesisChunk,
} from "../../ports";
import { signHmacSha256Hex, verifyHmacSha256Hex } from "./auth-hmac";

const encoder = new TextEncoder();

export function computePublicAudioCacheKey(params: {
  readonly ttsCleanText: string;
  readonly targetLang: string;
  readonly providerVoiceId: string;
  readonly emotion: string;
  readonly regionWatermarkProfile: string;
}): string {
  const canonical = [
    params.ttsCleanText,
    params.targetLang,
    params.providerVoiceId,
    params.emotion,
    params.regionWatermarkProfile,
  ].join("|");
  return `pub_aud_v24_${sha256HexSync(canonical)}`;
}

interface PublicCacheEntry {
  readonly chunk: TtsSynthesisChunk;
  voiceUsed: string | null;
  providerUsed: string | null;
  archivedNormalized: boolean;
  archivedLufs: number | null;
  archivedTruePeakDbtp: number | null;
}

interface PrivateEncryptedEntry {
  readonly ephemeralTaskId: string;
  readonly utteranceId: string;
  readonly ownerScopeHash: string;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly durationMs: number;
  readonly audioSha256: string;
  readonly expiresAtEpochMs: number;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function importUrlSigningKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export class InMemoryDualDomainAudioCache implements DualDomainAudioCachePort {
  private readonly publicMap = new Map<string, PublicCacheEntry>();
  private readonly inFlightPublicMap = new Map<string, Promise<TtsSynthesisChunk>>();
  private readonly privateMap = new Map<string, PrivateEncryptedEntry>();
  private readonly volatileTaskAesKeys = new Map<string, CryptoKey>();
  private readonly urlSigningKeyPromise: Promise<CryptoKey>;

  private publicIndexReads = 0;
  private publicIndexWrites = 0;
  private readonly archivedLufsTargets: number[] = [];

  constructor(
    private readonly observability: ObservabilityPort,
    private readonly privateUrlSigningSecret = "pcr_private_slice_url_secret_v26",
  ) {
    this.urlSigningKeyPromise = importUrlSigningKey(privateUrlSigningSecret);
  }

  public async getPublicSlice(cacheKey: string): Promise<TtsSynthesisChunk | null> {
    this.publicIndexReads += 1;
    const hit = this.publicMap.get(cacheKey);
    return hit ? hit.chunk : null;
  }

  public async hasPublicSlice(cacheKey: string): Promise<boolean> {
    this.publicIndexReads += 1;
    return this.publicMap.has(cacheKey);
  }

  public async putPublicSlice(
    cacheKey: string,
    chunk: TtsSynthesisChunk,
    meta?: PublicSliceOriginMeta,
  ): Promise<void> {
    this.publicIndexWrites += 1;
    this.publicMap.set(cacheKey, {
      chunk,
      voiceUsed: meta?.voiceUsed ?? null,
      providerUsed: meta?.providerUsed ?? null,
      archivedNormalized: false,
      archivedLufs: null,
      archivedTruePeakDbtp: null,
    });
  }

  public getPublicSliceMeta(cacheKey: string): PublicSliceOriginMeta | null {
    const existing = this.publicMap.get(cacheKey);
    if (!existing) {
      return null;
    }
    return {
      ...(existing.voiceUsed ? { voiceUsed: existing.voiceUsed } : {}),
      ...(existing.providerUsed ? { providerUsed: existing.providerUsed } : {}),
    };
  }

  public async getOrSynthesizePublicSlice(
    cacheKey: string,
    synthesizeFn: () => Promise<TtsSynthesisChunk>,
    meta?: PublicSliceOriginMeta,
  ): Promise<{ readonly chunk: TtsSynthesisChunk; readonly cacheHit: boolean }> {
    const existing = await this.getPublicSlice(cacheKey);
    if (existing) {
      return { chunk: existing, cacheHit: true };
    }
    const inFlight = this.inFlightPublicMap.get(cacheKey);
    if (inFlight) {
      const coalescedChunk = await inFlight;
      return { chunk: coalescedChunk, cacheHit: true };
    }

    const leaderPromise = (async () => {
      const freshChunk = await synthesizeFn();
      await this.putPublicSlice(cacheKey, freshChunk, meta);
      return freshChunk;
    })();
    this.inFlightPublicMap.set(cacheKey, leaderPromise);
    try {
      const freshChunk = await leaderPromise;
      return { chunk: freshChunk, cacheHit: false };
    } finally {
      this.inFlightPublicMap.delete(cacheKey);
    }
  }

  public removePublicSlices(cacheKeys: readonly string[]): {
    readonly removed_count: number;
    readonly freed_bytes: number;
  } {
    let removedCount = 0;
    let freedBytes = 0;
    for (const key of cacheKeys) {
      const existing = this.publicMap.get(key);
      if (existing) {
        freedBytes += existing.chunk.audioBytes.byteLength;
        this.publicMap.delete(key);
        removedCount += 1;
      }
    }
    return {
      removed_count: removedCount,
      freed_bytes: freedBytes,
    };
  }

  public async enqueuePublicArchiveSlowTrack(params: {
    readonly cacheKey: string;
    readonly chunk: TtsSynthesisChunk;
    readonly targetLoudnessLufs: number;
    readonly maxTruePeakDbtp: number;
  }): Promise<void> {
    await Promise.resolve();
    const existing = this.publicMap.get(params.cacheKey);
    if (!existing) {
      return;
    }
    existing.archivedNormalized = true;
    existing.archivedLufs = params.targetLoudnessLufs;
    existing.archivedTruePeakDbtp = params.maxTruePeakDbtp;
    this.archivedLufsTargets.push(params.targetLoudnessLufs);
  }

  public async putPrivateEphemeralSlice(params: {
    readonly ephemeralTaskId: string;
    readonly utteranceId: string;
    readonly ownerScopeHash: string;
    readonly sessionDerivedKeyBytes: Uint8Array;
    readonly chunk: TtsSynthesisChunk;
    readonly ttlSec: number;
    readonly nowEpochMs: number;
  }): Promise<{ readonly streamUrlPath: string; readonly expiresAtEpochSec: number }> {
    const aesKey = await this.getOrImportTaskAesKey(
      params.ephemeralTaskId,
      params.sessionDerivedKeyBytes,
    );
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const aad = encoder.encode(
      `${params.ephemeralTaskId}|${params.utteranceId}|${params.ownerScopeHash}`,
    );

    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
      aesKey,
      toArrayBuffer(params.chunk.audioBytes),
    );

    const expiresAtEpochMs = params.nowEpochMs + params.ttlSec * 1000;
    const expiresAtEpochSec = Math.floor(expiresAtEpochMs / 1000);
    const sliceKey = `${params.ephemeralTaskId}:${params.utteranceId}`;

    this.privateMap.set(sliceKey, {
      ephemeralTaskId: params.ephemeralTaskId,
      utteranceId: params.utteranceId,
      ownerScopeHash: params.ownerScopeHash,
      iv,
      ciphertext: new Uint8Array(encrypted),
      durationMs: params.chunk.durationMs,
      audioSha256: params.chunk.audioSha256,
      expiresAtEpochMs,
    });

    const sigHex = await signHmacSha256Hex(
      this.privateUrlSigningSecret,
      `${params.ephemeralTaskId}|${params.utteranceId}|${expiresAtEpochSec}`,
    );

    return {
      streamUrlPath: `/v2/streams/audio/private/${params.ephemeralTaskId}/${params.utteranceId}?exp=${expiresAtEpochSec}&sig=${sigHex}`,
      expiresAtEpochSec,
    };
  }

  public async getPrivateEphemeralSlice(
    params: PrivateSliceAccessParams,
  ): Promise<Result<TtsSynthesisChunk, "PRIVATE_CACHE_FORBIDDEN" | "PRIVATE_SLICE_GONE">> {
    const sliceKey = `${params.ephemeralTaskId}:${params.utteranceId}`;
    const entry = this.privateMap.get(sliceKey);
    if (!entry) {
      return { ok: false, error: "PRIVATE_SLICE_GONE" };
    }

    if (params.nowEpochMs > entry.expiresAtEpochMs) {
      this.privateMap.delete(sliceKey);
      return { ok: false, error: "PRIVATE_SLICE_GONE" };
    }

    if (entry.ownerScopeHash !== params.requesterScopeHash) {
      this.observability.incrementCounter("private_cache_cross_access_total");
      return { ok: false, error: "PRIVATE_CACHE_FORBIDDEN" };
    }

    const sigValid = await this.verifySliceUrlSignature(params);
    if (!sigValid || params.nowEpochMs > params.expiresAtEpochSec * 1000) {
      return { ok: false, error: "PRIVATE_CACHE_FORBIDDEN" };
    }

    const aesKey = this.volatileTaskAesKeys.get(params.ephemeralTaskId);
    if (!aesKey) {
      return { ok: false, error: "PRIVATE_SLICE_GONE" };
    }

    return this.decryptEntry(entry, aesKey);
  }

  public async hasAlivePrivateSessionSlices(
    ephemeralTaskId: string,
    utteranceIds: readonly string[],
    nowEpochMs: number,
  ): Promise<boolean> {
    if (!this.volatileTaskAesKeys.has(ephemeralTaskId) || utteranceIds.length === 0) {
      return false;
    }
    for (const uttId of utteranceIds) {
      const entry = this.privateMap.get(`${ephemeralTaskId}:${uttId}`);
      if (!entry || nowEpochMs > entry.expiresAtEpochMs) {
        return false;
      }
    }
    return true;
  }

  public async shredPrivateSessionSlices(ephemeralTaskId: string): Promise<number> {
    this.volatileTaskAesKeys.delete(ephemeralTaskId);
    let wiped = 0;
    for (const [key, entry] of this.privateMap.entries()) {
      if (entry.ephemeralTaskId === ephemeralTaskId) {
        this.privateMap.delete(key);
        wiped += 1;
      }
    }
    return wiped;
  }

  public async eraseAllPrivateSlicesForAccount(ownerScopeHash: string): Promise<number> {
    const taskIdsToWipe = new Set<string>();
    let wiped = 0;
    for (const [key, entry] of this.privateMap.entries()) {
      if (entry.ownerScopeHash === ownerScopeHash) {
        taskIdsToWipe.add(entry.ephemeralTaskId);
        this.privateMap.delete(key);
        wiped += 1;
      }
    }
    for (const taskId of taskIdsToWipe) {
      this.volatileTaskAesKeys.delete(taskId);
    }
    return wiped;
  }

  public inspectStatsForTest(): {
    readonly publicIndexReads: number;
    readonly publicIndexWrites: number;
    readonly archivedLufsTargets: readonly number[];
  } {
    return {
      publicIndexReads: this.publicIndexReads,
      publicIndexWrites: this.publicIndexWrites,
      archivedLufsTargets: [...this.archivedLufsTargets],
    };
  }

  public inspectPrivateCiphertextForTest(
    ephemeralTaskId: string,
    utteranceId: string,
  ): Uint8Array | null {
    return this.privateMap.get(`${ephemeralTaskId}:${utteranceId}`)?.ciphertext ?? null;
  }

  private async getOrImportTaskAesKey(
    ephemeralTaskId: string,
    keyBytes: Uint8Array,
  ): Promise<CryptoKey> {
    const existing = this.volatileTaskAesKeys.get(ephemeralTaskId);
    if (existing) {
      return existing;
    }
    const imported = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(keyBytes),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
    this.volatileTaskAesKeys.set(ephemeralTaskId, imported);
    return imported;
  }

  private async verifySliceUrlSignature(params: PrivateSliceAccessParams): Promise<boolean> {
    const key = await this.urlSigningKeyPromise;
    const canonical = `${params.ephemeralTaskId}|${params.utteranceId}|${params.expiresAtEpochSec}`;
    return verifyHmacSha256Hex(key, canonical, params.signatureHex);
  }

  private async decryptEntry(
    entry: PrivateEncryptedEntry,
    aesKey: CryptoKey,
  ): Promise<Result<TtsSynthesisChunk, "PRIVATE_CACHE_FORBIDDEN" | "PRIVATE_SLICE_GONE">> {
    try {
      const aad = encoder.encode(
        `${entry.ephemeralTaskId}|${entry.utteranceId}|${entry.ownerScopeHash}`,
      );
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: toArrayBuffer(entry.iv), additionalData: toArrayBuffer(aad) },
        aesKey,
        toArrayBuffer(entry.ciphertext),
      );
      return {
        ok: true,
        value: {
          audioBytes: new Uint8Array(plaintext),
          durationMs: entry.durationMs,
          audioSha256: entry.audioSha256,
        },
      };
    } catch {
      return { ok: false, error: "PRIVATE_CACHE_FORBIDDEN" };
    }
  }
}
