import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";
import { resolveTestbenchEnvPolicy } from "../env-policy.ts";
import { createInMemoryTestbenchStore } from "./memory.ts";
import { createPgTestbenchStore } from "./pg.ts";
import type { TestbenchStorePorts } from "./ports.ts";

export {
  ArtifactStorageError,
  type ArtifactStorageErrorCode,
  type LocalArtifactStore,
  type LocalArtifactStoreOptions,
  type PutArtifactObjectResult,
  type SignedArtifactDownloadToken,
  type SignedArtifactDownloadUrl,
  type VerifyArtifactTokenResult,
  createLocalArtifactStore,
  resolveArtifactContentType,
} from "./artifacts.ts";
export { type InMemoryStoreOptions, createInMemoryTestbenchStore } from "./memory.ts";
export {
  type PgTestbenchStore,
  type PgTestbenchStoreOptions,
  type TestbenchPgDb,
  createPgTestbenchStore,
} from "./pg.ts";
export type {
  AttestationRepository,
  BaselineRepository,
  BudgetLedgerRepository,
  BudgetOverrideRepository,
  ClientResultsRepository,
  FailureRepository,
  GateResultRepository,
  QualEfficiencyRepository,
  ReconciliationRepository,
  RecordingRepository,
  RetentionCleanupReport,
  ReviewScoreRepository,
  ReviewTaskRepository,
  RunArtifactRepository,
  RunRepository,
  RunStepRepository,
  SamplePackRepository,
  SuiteRunRepository,
  TbAuditRepository,
  TestbenchStorePorts,
  ThresholdRepository,
  VendorCallRepository,
  WaiverRepository,
} from "./ports.ts";
export {
  GATE_AUDIT_RETENTION_DAYS,
  GATE_AUDIT_RETENTION_MS,
  RECORDING_MAX_RETENTION_DAYS,
  RECORDING_MAX_RETENTION_MS,
  REPRO_MAX_RETENTION_DAYS,
  REPRO_MAX_RETENTION_MS,
  RUN_RETENTION_DAYS,
  RUN_RETENTION_MS,
  type RetentionCleanupOptions,
  type RetentionSchedulerHandle,
  type RetentionSchedulerOptions,
  type TestbenchRetentionJobReport,
  purgeExpiredReproFixtures,
  runRetentionCleanup,
  startRetentionCleanupScheduler,
} from "./retention.ts";
export { testbenchPgSchema, testbenchSchema } from "./schema.ts";

export type TestbenchStoreMode = "pg" | "memory";

export class TestbenchDatabaseRequiredError extends Error {
  readonly errorCode = "TESTBENCH_DATABASE_REQUIRED" as const;

  constructor(
    message = "TESTBENCH_DATABASE_REQUIRED: PCR_TESTBENCH_DATABASE_URL must be configured outside local mode",
  ) {
    super(message);
    this.name = "TestbenchDatabaseRequiredError";
  }
}

export class TestbenchEnabledRegionsError extends Error {
  readonly errorCode = "INVALID_ENABLED_REGIONS" as const;

  constructor(message: string) {
    super(message);
    this.name = "TestbenchEnabledRegionsError";
  }
}

export interface CreateTestbenchStoreFromEnvOptions {
  readonly appEnv?: string;
  readonly databaseUrl?: string;
  readonly nowMs?: () => number;
  readonly maxConnections?: number;
}

export interface ResolvedTestbenchStore {
  readonly store: TestbenchStorePorts;
  readonly storeMode: TestbenchStoreMode;
  readonly store_mode: TestbenchStoreMode;
  close(): Promise<void>;
}

const DEFAULT_ENABLED_REGIONS: readonly RegionCode[] = ["CN-Region", "Global-Region"];

/**
 * Reads `PCR_TESTBENCH_ENABLED_REGIONS` (comma-separated) with fail-closed validation.
 * Defaults to both `CN-Region` and `Global-Region` when unset or empty.
 */
export function readEnabledRegionsFromEnv(rawValue?: string): readonly RegionCode[] {
  const effectiveRaw =
    rawValue !== undefined ? rawValue : process.env.PCR_TESTBENCH_ENABLED_REGIONS;
  const trimmed = effectiveRaw?.trim() ?? "";
  if (trimmed.length === 0) {
    return [...DEFAULT_ENABLED_REGIONS];
  }
  const tokens = trimmed
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (tokens.length === 0) {
    return [...DEFAULT_ENABLED_REGIONS];
  }
  const regions: RegionCode[] = [];
  for (const token of tokens) {
    const parsed = RegionCodeSchema.safeParse(token);
    if (!parsed.success) {
      throw new TestbenchEnabledRegionsError(
        `INVALID_ENABLED_REGIONS: unsupported region "${token}" in PCR_TESTBENCH_ENABLED_REGIONS`,
      );
    }
    if (!regions.includes(parsed.data)) {
      regions.push(parsed.data);
    }
  }
  return regions;
}

/**
 * Resolves the Testbench persistence store from `PCR_TESTBENCH_DATABASE_URL` and `APP_ENV`:
 * - When `PCR_TESTBENCH_DATABASE_URL` is configured: uses PostgreSQL (`store_mode: "pg"`).
 * - When unset in `APP_ENV=local`: falls back to in-memory store (`store_mode: "memory"`).
 * - When unset in `APP_ENV=staging` (or any non-local mode): fails closed with `TESTBENCH_DATABASE_REQUIRED`.
 */
export function createTestbenchStoreFromEnv(
  options: CreateTestbenchStoreFromEnvOptions = {},
): ResolvedTestbenchStore {
  const policy = resolveTestbenchEnvPolicy(options.appEnv);
  const rawUrl =
    options.databaseUrl !== undefined
      ? options.databaseUrl
      : process.env.PCR_TESTBENCH_DATABASE_URL;
  const connectionString = rawUrl?.trim() ?? "";

  if (connectionString.length > 0) {
    const pgStore = createPgTestbenchStore({
      connectionString,
      ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
      ...(options.maxConnections !== undefined ? { maxConnections: options.maxConnections } : {}),
    });
    return {
      store: pgStore,
      storeMode: "pg",
      store_mode: "pg",
      close: () => pgStore.close(),
    };
  }

  if (policy.appEnv === "local") {
    const memStore = createInMemoryTestbenchStore(
      options.nowMs !== undefined ? { nowMs: options.nowMs } : {},
    );
    return {
      store: memStore,
      storeMode: "memory",
      store_mode: "memory",
      close: async () => {},
    };
  }

  throw new TestbenchDatabaseRequiredError(
    `TESTBENCH_DATABASE_REQUIRED: PCR_TESTBENCH_DATABASE_URL is required when APP_ENV=${policy.appEnv}`,
  );
}
