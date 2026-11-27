import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { load as parseYaml } from "js-yaml";
import type { LocalArtifactStore } from "./artifacts.ts";
import type { RetentionCleanupReport, TestbenchStorePorts } from "./ports.ts";

export const RUN_RETENTION_DAYS = 30;
export const RUN_RETENTION_MS = RUN_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const GATE_AUDIT_RETENTION_DAYS = 365;
export const GATE_AUDIT_RETENTION_MS = GATE_AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const REPRO_MAX_RETENTION_DAYS = 14;
export const REPRO_MAX_RETENTION_MS = REPRO_MAX_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const RECORDING_MAX_RETENTION_DAYS = 30;
export const RECORDING_MAX_RETENTION_MS = RECORDING_MAX_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export interface RetentionCleanupOptions {
  readonly store: TestbenchStorePorts;
  readonly artifactStore?: LocalArtifactStore;
  readonly reproFixturesDir?: string;
  readonly nowMs?: () => number;
  readonly nowEpochMs?: number;
}

export interface TestbenchRetentionJobReport extends RetentionCleanupReport {
  readonly purgedArtifactFilesCount: number;
  readonly purgedReproFixturesCount: number;
}

export interface RetentionSchedulerOptions extends RetentionCleanupOptions {
  readonly intervalMs?: number;
  readonly onError?: (err: unknown) => void;
}

export interface RetentionSchedulerHandle {
  runNow(): Promise<TestbenchRetentionJobReport>;
  stop(): void;
}

function assertValidEpochMs(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Expected non-negative safe integer epoch ms (received ${String(value)})`);
  }
  return value;
}

function parseFiniteEpochMs(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const ms = Date.parse(raw.trim());
    return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
  }
  return null;
}

function extractReproExpiryEpochMs(parsed: unknown): number | null {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const rec = parsed as Record<string, unknown>;
  const explicitExpiry =
    parseFiniteEpochMs(rec.expires_at_epoch_ms) ?? parseFiniteEpochMs(rec.expiresAt);
  if (explicitExpiry !== null) {
    return explicitExpiry;
  }
  const createdAt =
    parseFiniteEpochMs(rec.created_at_epoch_ms) ?? parseFiniteEpochMs(rec.createdAt);
  if (createdAt !== null) {
    return createdAt + REPRO_MAX_RETENTION_MS;
  }
  return null;
}

function parseReproDocument(filePath: string, raw: string): unknown {
  if (filePath.endsWith(".json")) {
    return JSON.parse(raw);
  }
  return parseYaml(raw);
}

async function listReproCandidateFiles(dirPath: string): Promise<string[]> {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const dirStat = await fsp.lstat(dirPath);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return [];
  }
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listReproCandidateFiles(fullPath)));
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".json") || entry.name.endsWith(".yaml") || entry.name.endsWith(".yml"))
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

export async function purgeExpiredReproFixtures(
  reproFixturesDir: string,
  nowEpochMs: number,
): Promise<number> {
  const safeNow = assertValidEpochMs(nowEpochMs);
  const resolvedRoot = path.resolve(reproFixturesDir);
  const files = await listReproCandidateFiles(resolvedRoot);
  let purged = 0;
  for (const filePath of files) {
    try {
      const raw = await fsp.readFile(filePath, "utf8");
      const parsed = parseReproDocument(filePath, raw);
      const expiryMs = extractReproExpiryEpochMs(parsed);
      if (expiryMs !== null && expiryMs <= safeNow) {
        await fsp.unlink(filePath);
        purged += 1;
      }
    } catch {
      // Skip unreadable or malformed repro metadata without failing retention sweep.
    }
  }
  return purged;
}

async function deleteExpiredArtifactObjects(
  artifactStore: LocalArtifactStore | undefined,
  objectKeys: readonly string[],
): Promise<number> {
  if (!artifactStore || objectKeys.length === 0) {
    return 0;
  }
  let deleted = 0;
  for (const key of objectKeys) {
    const removed = await artifactStore.deleteObject(key);
    if (removed) {
      deleted += 1;
    }
  }
  return deleted;
}

export async function runRetentionCleanup(
  options: RetentionCleanupOptions,
): Promise<TestbenchRetentionJobReport> {
  const nowFn = options.nowMs ?? Date.now;
  const nowEpochMs = assertValidEpochMs(options.nowEpochMs ?? nowFn());
  const expiredObjectKeys =
    (await options.store.run_artifacts.listExpiredObjectKeys?.(nowEpochMs)) ?? [];
  const dbReport = await options.store.purgeExpired(nowEpochMs);
  const purgedArtifactFilesCount = await deleteExpiredArtifactObjects(
    options.artifactStore,
    expiredObjectKeys,
  );
  const purgedReproFixturesCount = options.reproFixturesDir
    ? await purgeExpiredReproFixtures(options.reproFixturesDir, nowEpochMs)
    : 0;
  return {
    ...dbReport,
    purgedArtifactFilesCount,
    purgedReproFixturesCount,
  };
}

export function startRetentionCleanupScheduler(
  options: RetentionSchedulerOptions,
): RetentionSchedulerHandle {
  const intervalMs = options.intervalMs ?? 3_600_000;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) {
    throw new RangeError("Retention cleanup intervalMs must be a positive safe integer");
  }
  let running = false;
  const runNow = async (): Promise<TestbenchRetentionJobReport> => {
    running = true;
    try {
      return await runRetentionCleanup(options);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => {
    if (running) {
      return;
    }
    runNow().catch((err) => {
      options.onError?.(err);
    });
  }, intervalMs);
  timer.unref();

  return {
    runNow,
    stop() {
      clearInterval(timer);
    },
  };
}
