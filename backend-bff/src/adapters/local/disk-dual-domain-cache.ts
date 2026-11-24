import fs from "node:fs";
import path from "node:path";
import type { Result } from "../../domain/contracts";
import type {
  DualDomainAudioCachePort,
  ObservabilityPort,
  PrivateSliceAccessParams,
  PublicSliceOriginMeta,
  TtsSynthesisChunk,
} from "../../ports";
import { InMemoryDualDomainAudioCache } from "./dual-domain-cache";
import { ensureDirSync, readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";

export interface PublicAudioCacheStats {
  readonly entry_count: number;
  readonly total_bytes: number;
  readonly hit_count: number;
  readonly miss_count: number;
  readonly hit_rate_pct: number;
}

interface DiskPublicEntryMeta {
  readonly cache_key: string;
  readonly duration_ms: number;
  readonly audio_sha256: string;
  readonly size_bytes: number;
  readonly created_at_ms: number;
  voice_used: string | null;
  provider_used: string | null;
  archived_normalized: boolean;
  archived_lufs: number | null;
  archived_true_peak_dbtp: number | null;
}

interface DiskPublicIndexFile {
  readonly version: 1;
  readonly hit_count: number;
  readonly miss_count: number;
  readonly entries: Record<string, DiskPublicEntryMeta>;
}

const SAFE_CACHE_KEY_RE = /^[a-zA-Z0-9_-]{8,140}$/;
let binaryWriteSeq = 0;

function isRecordObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function assertSafeCacheKey(cacheKey: string): void {
  if (!SAFE_CACHE_KEY_RE.test(cacheKey)) {
    throw new Error("Invalid public audio cache key format");
  }
}

function readNullableStringField(val: unknown): string | null {
  return typeof val === "string" && val.length > 0 ? val : null;
}

function readNullableNumberField(val: unknown): number | null {
  return typeof val === "number" ? val : null;
}

function parseEntryMeta(raw: unknown): DiskPublicEntryMeta | null {
  if (!isRecordObject(raw)) {
    return null;
  }
  const cacheKey = raw.cache_key;
  const durationMs = raw.duration_ms;
  const audioSha256 = raw.audio_sha256;
  const sizeBytes = raw.size_bytes;
  const createdAtMs = raw.created_at_ms;
  if (
    typeof cacheKey !== "string" ||
    typeof durationMs !== "number" ||
    typeof audioSha256 !== "string" ||
    typeof sizeBytes !== "number" ||
    typeof createdAtMs !== "number"
  ) {
    return null;
  }
  return {
    cache_key: cacheKey,
    duration_ms: durationMs,
    audio_sha256: audioSha256,
    size_bytes: sizeBytes,
    created_at_ms: createdAtMs,
    voice_used: readNullableStringField(raw.voice_used),
    provider_used: readNullableStringField(raw.provider_used),
    archived_normalized: Boolean(raw.archived_normalized),
    archived_lufs: readNullableNumberField(raw.archived_lufs),
    archived_true_peak_dbtp: readNullableNumberField(raw.archived_true_peak_dbtp),
  };
}

export class DiskBackedDualDomainAudioCache implements DualDomainAudioCachePort {
  private readonly publicDir: string;
  private readonly indexPath: string;
  private readonly entries = new Map<string, DiskPublicEntryMeta>();
  private readonly inFlightPublicMap = new Map<string, Promise<TtsSynthesisChunk>>();
  private readonly privateVolatileCache: InMemoryDualDomainAudioCache;
  private hitCount = 0;
  private missCount = 0;

  constructor(
    dataDir: string,
    observability: ObservabilityPort,
    private readonly nowEpochMs: () => number = () => Date.now(),
    privateUrlSigningSecret = "pcr_private_slice_url_secret_v26",
  ) {
    this.publicDir = path.join(dataDir, "public-audio-cache");
    this.indexPath = path.join(this.publicDir, "index.json");
    this.privateVolatileCache = new InMemoryDualDomainAudioCache(
      observability,
      privateUrlSigningSecret,
    );
    ensureDirSync(this.publicDir);
    this.loadIndexFromDisk();
  }

  private resolveAudioFilePath(cacheKey: string): string {
    assertSafeCacheKey(cacheKey);
    return path.join(this.publicDir, `${cacheKey}.audio`);
  }

  private loadEntriesMap(rawEntries: unknown): void {
    if (!isRecordObject(rawEntries)) {
      return;
    }
    for (const [key, rawMeta] of Object.entries(rawEntries)) {
      if (!SAFE_CACHE_KEY_RE.test(key)) {
        continue;
      }
      const meta = parseEntryMeta(rawMeta);
      if (meta && fs.existsSync(this.resolveAudioFilePath(key))) {
        this.entries.set(key, meta);
      }
    }
  }

  private loadIndexFromDisk(): void {
    const parsed = readJsonFileOrNullSync(this.indexPath);
    if (!isRecordObject(parsed)) {
      this.flushIndexToDisk();
      return;
    }
    this.hitCount = typeof parsed.hit_count === "number" ? Math.max(0, parsed.hit_count) : 0;
    this.missCount = typeof parsed.miss_count === "number" ? Math.max(0, parsed.miss_count) : 0;
    this.loadEntriesMap(parsed.entries);
  }

  private flushIndexToDisk(): void {
    const entriesRecord: Record<string, DiskPublicEntryMeta> = {};
    for (const [key, meta] of this.entries.entries()) {
      entriesRecord[key] = meta;
    }
    const payload: DiskPublicIndexFile = {
      version: 1,
      hit_count: this.hitCount,
      miss_count: this.missCount,
      entries: entriesRecord,
    };
    writeSecureJsonFileSync(this.indexPath, payload);
  }

  private readChunkFromDisk(cacheKey: string): TtsSynthesisChunk | null {
    if (!SAFE_CACHE_KEY_RE.test(cacheKey)) {
      return null;
    }
    const meta = this.entries.get(cacheKey);
    if (!meta) {
      return null;
    }
    const audioPath = this.resolveAudioFilePath(cacheKey);
    if (!fs.existsSync(audioPath)) {
      this.entries.delete(cacheKey);
      return null;
    }
    const buf = fs.readFileSync(audioPath);
    return {
      audioBytes: new Uint8Array(buf),
      durationMs: meta.duration_ms,
      audioSha256: meta.audio_sha256,
    };
  }

  private writeChunkToDisk(
    cacheKey: string,
    chunk: TtsSynthesisChunk,
    meta?: PublicSliceOriginMeta,
  ): void {
    const audioPath = this.resolveAudioFilePath(cacheKey);
    ensureDirSync(this.publicDir);
    binaryWriteSeq += 1;
    const tmpPath = `${audioPath}.tmp.${process.pid}.${binaryWriteSeq}`;
    fs.writeFileSync(tmpPath, chunk.audioBytes, { mode: 0o600 });
    fs.renameSync(tmpPath, audioPath);

    this.entries.set(cacheKey, {
      cache_key: cacheKey,
      duration_ms: chunk.durationMs,
      audio_sha256: chunk.audioSha256,
      size_bytes: chunk.audioBytes.byteLength,
      created_at_ms: this.nowEpochMs(),
      voice_used: meta?.voiceUsed ?? null,
      provider_used: meta?.providerUsed ?? null,
      archived_normalized: false,
      archived_lufs: null,
      archived_true_peak_dbtp: null,
    });
    this.flushIndexToDisk();
  }

  public getPublicSliceMeta(cacheKey: string): PublicSliceOriginMeta | null {
    const meta = this.entries.get(cacheKey);
    if (!meta) {
      return null;
    }
    return {
      ...(meta.voice_used ? { voiceUsed: meta.voice_used } : {}),
      ...(meta.provider_used ? { providerUsed: meta.provider_used } : {}),
    };
  }

  public async getPublicSlice(cacheKey: string): Promise<TtsSynthesisChunk | null> {
    return this.readChunkFromDisk(cacheKey);
  }

  public async hasPublicSlice(cacheKey: string): Promise<boolean> {
    if (!SAFE_CACHE_KEY_RE.test(cacheKey) || !this.entries.has(cacheKey)) {
      return false;
    }
    return fs.existsSync(this.resolveAudioFilePath(cacheKey));
  }

  public async putPublicSlice(
    cacheKey: string,
    chunk: TtsSynthesisChunk,
    meta?: PublicSliceOriginMeta,
  ): Promise<void> {
    this.writeChunkToDisk(cacheKey, chunk, meta);
  }

  public async getOrSynthesizePublicSlice(
    cacheKey: string,
    synthesizeFn: () => Promise<TtsSynthesisChunk>,
    meta?: PublicSliceOriginMeta,
  ): Promise<{ readonly chunk: TtsSynthesisChunk; readonly cacheHit: boolean }> {
    assertSafeCacheKey(cacheKey);
    const diskHit = this.readChunkFromDisk(cacheKey);
    if (diskHit) {
      this.hitCount += 1;
      this.flushIndexToDisk();
      return { chunk: diskHit, cacheHit: true };
    }

    const inFlight = this.inFlightPublicMap.get(cacheKey);
    if (inFlight) {
      const coalescedChunk = await inFlight;
      this.hitCount += 1;
      this.flushIndexToDisk();
      return { chunk: coalescedChunk, cacheHit: true };
    }

    const leaderPromise = (async () => {
      const synthesized = await synthesizeFn();
      this.missCount += 1;
      this.writeChunkToDisk(cacheKey, synthesized, meta);
      return synthesized;
    })();
    this.inFlightPublicMap.set(cacheKey, leaderPromise);

    try {
      const synthesized = await leaderPromise;
      return { chunk: synthesized, cacheHit: false };
    } finally {
      this.inFlightPublicMap.delete(cacheKey);
    }
  }

  public async enqueuePublicArchiveSlowTrack(params: {
    readonly cacheKey: string;
    readonly chunk: TtsSynthesisChunk;
    readonly targetLoudnessLufs: number;
    readonly maxTruePeakDbtp: number;
  }): Promise<void> {
    await Promise.resolve();
    const existing = this.entries.get(params.cacheKey);
    if (!existing) {
      return;
    }
    existing.archived_normalized = true;
    existing.archived_lufs = params.targetLoudnessLufs;
    existing.archived_true_peak_dbtp = params.maxTruePeakDbtp;
    this.flushIndexToDisk();
  }

  public getPublicCacheStats(): PublicAudioCacheStats {
    let totalBytes = 0;
    for (const meta of this.entries.values()) {
      totalBytes += meta.size_bytes;
    }
    const totalLookups = this.hitCount + this.missCount;
    const hitRatePct =
      totalLookups > 0 ? Number(((100 * this.hitCount) / totalLookups).toFixed(2)) : 0;

    return {
      entry_count: this.entries.size,
      total_bytes: totalBytes,
      hit_count: this.hitCount,
      miss_count: this.missCount,
      hit_rate_pct: hitRatePct,
    };
  }

  public removePublicSlices(cacheKeys: readonly string[]): {
    readonly removed_count: number;
    readonly freed_bytes: number;
  } {
    let removedCount = 0;
    let freedBytes = 0;
    for (const key of cacheKeys) {
      if (!SAFE_CACHE_KEY_RE.test(key)) {
        continue;
      }
      const existing = this.entries.get(key);
      const filePath = this.resolveAudioFilePath(key);
      let removedFile = false;
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        removedFile = true;
      }
      if (existing) {
        freedBytes += existing.size_bytes;
        this.entries.delete(key);
        removedCount += 1;
      } else if (removedFile) {
        removedCount += 1;
      }
    }
    if (removedCount > 0) {
      this.flushIndexToDisk();
    }
    return {
      removed_count: removedCount,
      freed_bytes: freedBytes,
    };
  }

  public clearPublicCache(): {
    readonly cleared: true;
    readonly removed_entries: number;
    readonly freed_bytes: number;
    readonly public_cache_stats: PublicAudioCacheStats;
  } {
    const priorStats = this.getPublicCacheStats();
    for (const key of this.entries.keys()) {
      const filePath = this.resolveAudioFilePath(key);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }
    this.entries.clear();
    this.hitCount = 0;
    this.missCount = 0;
    this.flushIndexToDisk();

    return {
      cleared: true,
      removed_entries: priorStats.entry_count,
      freed_bytes: priorStats.total_bytes,
      public_cache_stats: this.getPublicCacheStats(),
    };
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
    return this.privateVolatileCache.putPrivateEphemeralSlice(params);
  }

  public async getPrivateEphemeralSlice(
    params: PrivateSliceAccessParams,
  ): Promise<Result<TtsSynthesisChunk, "PRIVATE_CACHE_FORBIDDEN" | "PRIVATE_SLICE_GONE">> {
    return this.privateVolatileCache.getPrivateEphemeralSlice(params);
  }

  public async hasAlivePrivateSessionSlices(
    ephemeralTaskId: string,
    utteranceIds: readonly string[],
    nowEpochMs: number,
  ): Promise<boolean> {
    return this.privateVolatileCache.hasAlivePrivateSessionSlices(
      ephemeralTaskId,
      utteranceIds,
      nowEpochMs,
    );
  }

  public async shredPrivateSessionSlices(ephemeralTaskId: string): Promise<number> {
    return this.privateVolatileCache.shredPrivateSessionSlices(ephemeralTaskId);
  }

  public async eraseAllPrivateSlicesForAccount(ownerScopeHash: string): Promise<number> {
    return this.privateVolatileCache.eraseAllPrivateSlicesForAccount(ownerScopeHash);
  }

  public inspectStatsForTest(): {
    readonly publicIndexReads: number;
    readonly publicIndexWrites: number;
    readonly archivedLufsTargets: readonly number[];
  } {
    const targets: number[] = [];
    for (const entry of this.entries.values()) {
      if (entry.archived_lufs !== null) {
        targets.push(entry.archived_lufs);
      }
    }
    return {
      publicIndexReads: this.hitCount + this.missCount,
      publicIndexWrites: this.missCount,
      archivedLufsTargets: targets,
    };
  }

  public inspectPrivateCiphertextForTest(
    ephemeralTaskId: string,
    utteranceId: string,
  ): Uint8Array | null {
    return this.privateVolatileCache.inspectPrivateCiphertextForTest(ephemeralTaskId, utteranceId);
  }
}
