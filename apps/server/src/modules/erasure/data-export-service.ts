import crypto from "node:crypto";
import {
  type DataExportRecord,
  DataExportRecordSchema,
  type DataExportStatus,
  DirectorPrefsSchema,
  LanguagePrefsSchema,
  type RegionCode,
  RegionCodeSchema,
  type TierCode,
} from "@pcr/contracts";
import type {
  QuotaBalanceRecord,
  SanitizedUserRecord,
  ServerDatabasePort,
  UserPreferencesRecord,
} from "../../platform/db/uow.ts";
import { ClientGatewayError } from "../client-gateway/types.ts";
import { computeRemainingMc } from "../quota/ledger-service.ts";

/** Personal data export download link validity window: 7 days in milliseconds (PRD IOS-PRIV-03). */
export const DATA_EXPORT_TTL_MS = 7 * 86_400_000;

export interface DataExportServiceDeps {
  readonly db: ServerDatabasePort;
  readonly nowMs?: () => number;
  readonly onPrepareExportHook?: (exportId: string) => Promise<void>;
}

interface InternalExportEntry {
  readonly exportId: string;
  readonly userId: string;
  readonly regionCode: RegionCode;
  status: DataExportStatus;
  readonly requestedAtEpochMs: number;
  readyAtEpochMs: number | null;
  expiresAtEpochMs: number | null;
  archiveBytes: Uint8Array | null;
}

interface SanitizedPreferencesExport {
  readonly language_prefs: ReturnType<typeof LanguagePrefsSchema.parse> | null;
  readonly director_prefs: ReturnType<typeof DirectorPrefsSchema.parse> | null;
}

function resolveValidEpochMs(nowMs: () => number): number {
  const value = nowMs();
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Invalid clock timestamp");
  }
  return value;
}

function normalizeUserId(rawUserId: string): string {
  const trimmed = rawUserId.trim();
  if (trimmed.length === 0) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Invalid account identifier");
  }
  return trimmed;
}

function parseJsonSafely(raw: string | null): unknown | null {
  if (raw === null || raw.trim().length === 0) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseSanitizedPreferences(
  record: UserPreferencesRecord | null,
): SanitizedPreferencesExport {
  if (record === null) {
    return { language_prefs: null, director_prefs: null };
  }
  const rawLang = parseJsonSafely(record.languagePrefsJson);
  const rawDirector = parseJsonSafely(record.directorPrefsJson);
  const langResult = rawLang !== null ? LanguagePrefsSchema.safeParse(rawLang) : null;
  const directorResult = rawDirector !== null ? DirectorPrefsSchema.safeParse(rawDirector) : null;
  return {
    language_prefs: langResult?.success ? langResult.data : null,
    director_prefs: directorResult?.success ? directorResult.data : null,
  };
}

function buildQuotaSummary(balances: readonly QuotaBalanceRecord[]): {
  readonly tier: TierCode;
  readonly billing_period_key: string | null;
  readonly granted_mc: number;
  readonly used_mc: number;
  readonly adjustment_mc: number;
  readonly remaining_mc: number;
} {
  const latest = balances[0] ?? null;
  if (latest === null) {
    return {
      tier: "FREE",
      billing_period_key: null,
      granted_mc: 0,
      used_mc: 0,
      adjustment_mc: 0,
      remaining_mc: 0,
    };
  }
  const grantedMc = Number.isFinite(latest.grantedMc) ? Math.max(0, latest.grantedMc) : 0;
  const usedMc = Number.isFinite(latest.usedMc) ? Math.max(0, latest.usedMc) : 0;
  const adjustmentMc = Number.isFinite(latest.adjustmentMc) ? latest.adjustmentMc : 0;
  const remainingMc = Math.max(0, computeRemainingMc(latest));
  return {
    tier: latest.tier,
    billing_period_key: latest.billingPeriodKey,
    granted_mc: grantedMc,
    used_mc: usedMc,
    adjustment_mc: adjustmentMc,
    remaining_mc: remainingMc,
  };
}

function serializeSanitizedArchive(input: {
  readonly exportId: string;
  readonly user: SanitizedUserRecord;
  readonly balances: readonly QuotaBalanceRecord[];
  readonly preferences: UserPreferencesRecord | null;
  readonly readyAtEpochMs: number;
  readonly expiresAtEpochMs: number;
}): Uint8Array {
  const quota = buildQuotaSummary(input.balances);
  const payload = {
    schema_version: 1,
    export_id: input.exportId,
    exported_at_epoch_ms: input.readyAtEpochMs,
    expires_at_epoch_ms: input.expiresAtEpochMs,
    account: {
      account_id: input.user.userId,
      support_code: input.user.supportCode,
      home_region: input.user.homeRegion,
      status: input.user.status,
      created_at_epoch_ms: input.user.createdAt.getTime(),
    },
    subscription: {
      tier: quota.tier,
      billing_period_key: quota.billing_period_key,
    },
    quota_summary: {
      granted_mc: quota.granted_mc,
      used_mc: quota.used_mc,
      adjustment_mc: quota.adjustment_mc,
      remaining_mc: quota.remaining_mc,
    },
    preferences: parseSanitizedPreferences(input.preferences),
    content_exclusion_notice:
      "Contains account metadata, subscription tier, quota balance summary, and non-content preferences only.",
  };
  return new TextEncoder().encode(JSON.stringify(payload, null, 2));
}

function toContractRecord(entry: InternalExportEntry): DataExportRecord {
  return DataExportRecordSchema.parse({
    export_id: entry.exportId,
    status: entry.status,
    requested_at_epoch_ms: entry.requestedAtEpochMs,
    ready_at_epoch_ms: entry.readyAtEpochMs,
    expires_at_epoch_ms: entry.expiresAtEpochMs,
  });
}

function markExpiredIfPastDeadline(entry: InternalExportEntry, nowEpochMs: number): void {
  if (
    entry.status === "READY" &&
    entry.expiresAtEpochMs !== null &&
    nowEpochMs >= entry.expiresAtEpochMs
  ) {
    entry.status = "EXPIRED";
    entry.archiveBytes = null;
  }
}

export class DataExportService {
  readonly #db: ServerDatabasePort;
  readonly #nowMs: () => number;
  readonly #onPrepareExportHook: ((exportId: string) => Promise<void>) | undefined;
  readonly #exportsById = new Map<string, InternalExportEntry>();
  readonly #latestExportIdByUser = new Map<string, string>();

  constructor(deps: DataExportServiceDeps) {
    this.#db = deps.db;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
    this.#onPrepareExportHook = deps.onPrepareExportHook;
  }

  async createExport(userId: string, regionCode: RegionCode): Promise<DataExportRecord> {
    const cleanUserId = normalizeUserId(userId);
    const parsedRegion = RegionCodeSchema.safeParse(regionCode);
    if (!parsedRegion.success) {
      throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Invalid region code");
    }
    const requestedAtEpochMs = resolveValidEpochMs(this.#nowMs);
    this.#assertNoPendingExport(cleanUserId);

    const exportId = `exp_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const entry: InternalExportEntry = {
      exportId,
      userId: cleanUserId,
      regionCode: parsedRegion.data,
      status: "PENDING",
      requestedAtEpochMs,
      readyAtEpochMs: null,
      expiresAtEpochMs: null,
      archiveBytes: null,
    };
    this.#exportsById.set(exportId, entry);
    this.#latestExportIdByUser.set(cleanUserId, exportId);

    try {
      if (this.#onPrepareExportHook !== undefined) {
        await this.#onPrepareExportHook(exportId);
      }
      const snapshot = await this.#loadAccountMetadata(cleanUserId);
      const readyAtEpochMs = resolveValidEpochMs(this.#nowMs);
      const expiresAtEpochMs = readyAtEpochMs + DATA_EXPORT_TTL_MS;
      entry.archiveBytes = serializeSanitizedArchive({
        exportId,
        user: snapshot.user,
        balances: snapshot.balances,
        preferences: snapshot.preferences,
        readyAtEpochMs,
        expiresAtEpochMs,
      });
      entry.status = "READY";
      entry.readyAtEpochMs = readyAtEpochMs;
      entry.expiresAtEpochMs = expiresAtEpochMs;
      return toContractRecord(entry);
    } catch (err) {
      if (entry.status === "PENDING") {
        entry.status = "FAILED";
        entry.archiveBytes = null;
      }
      throw err;
    }
  }

  async getLatestExport(userId: string): Promise<DataExportRecord | null> {
    const cleanUserId = normalizeUserId(userId);
    const exportId = this.#latestExportIdByUser.get(cleanUserId);
    if (exportId === undefined) {
      return null;
    }
    const entry = this.#exportsById.get(exportId);
    if (entry === undefined) {
      return null;
    }
    const nowEpochMs = resolveValidEpochMs(this.#nowMs);
    markExpiredIfPastDeadline(entry, nowEpochMs);
    return toContractRecord(entry);
  }

  async downloadExport(userId: string, exportId: string): Promise<Uint8Array> {
    const cleanUserId = normalizeUserId(userId);
    const cleanExportId = exportId.trim();
    const entry = this.#exportsById.get(cleanExportId);
    if (entry === undefined) {
      throw new ClientGatewayError(404, "RESOURCE_NOT_FOUND", "Data export archive not found");
    }
    if (entry.userId !== cleanUserId) {
      throw new ClientGatewayError(
        403,
        "PRIVATE_CACHE_FORBIDDEN",
        "Access to another account's personal data export is forbidden",
      );
    }
    if (entry.status === "PENDING") {
      throw new ClientGatewayError(
        409,
        "DATA_EXPORT_IN_PROGRESS",
        "Data export archive is still being prepared",
      );
    }
    const nowEpochMs = resolveValidEpochMs(this.#nowMs);
    markExpiredIfPastDeadline(entry, nowEpochMs);
    if (entry.status !== "READY" || entry.archiveBytes === null) {
      throw new ClientGatewayError(404, "RESOURCE_NOT_FOUND", "Data export archive has expired");
    }
    return new Uint8Array(entry.archiveBytes);
  }

  #assertNoPendingExport(userId: string): void {
    for (const entry of this.#exportsById.values()) {
      if (entry.userId === userId && entry.status === "PENDING") {
        throw new ClientGatewayError(
          409,
          "DATA_EXPORT_IN_PROGRESS",
          "A personal data export request is already in progress",
        );
      }
    }
  }

  async #loadAccountMetadata(userId: string): Promise<{
    readonly user: SanitizedUserRecord;
    readonly balances: readonly QuotaBalanceRecord[];
    readonly preferences: UserPreferencesRecord | null;
  }> {
    const loaded = await this.#db.withTransaction(async (tx) => {
      const user = await tx.findUserMetadataById(userId);
      const balances = await tx.listQuotaBalancesByUserId(userId);
      const preferences = await tx.findUserPreferences(userId);
      return { user, balances, preferences };
    });
    if (loaded.user === null) {
      throw new ClientGatewayError(404, "RESOURCE_NOT_FOUND", "Account not found");
    }
    if (loaded.user.status !== "ACTIVE") {
      throw new ClientGatewayError(401, "AUTH_REVOKED", "Account is not active");
    }
    return {
      user: loaded.user,
      balances: loaded.balances,
      preferences: loaded.preferences,
    };
  }
}
