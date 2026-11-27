import type {
  BaselineRecord,
  BudgetLedgerEntry,
  BudgetOverrideRecord,
  ClientResultsRecord,
  FailureRecord,
  QualEfficiencyRecord,
  ReconciliationReport,
  RecordingRecord,
  RegionCode,
  ReviewScoreRecord,
  ReviewTaskRecord,
  SamplePackRecord,
  SignedGateAttestationV1Record,
  TestbenchAuditEntry,
  TestbenchGateResultRecord,
  TestbenchRunArtifactRecord,
  TestbenchRunRecord,
  TestbenchRunStepRecord,
  TestbenchSuiteRunRecord,
  TestbenchVendorCallRecord,
  ThresholdRecord,
  WaiverRecord,
} from "@pcr/contracts";
import type { RetentionCleanupReport, TestbenchStorePorts } from "./ports.ts";

export interface InMemoryStoreOptions {
  readonly nowMs?: () => number;
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function assertValidEpochMs(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Expected non-negative safe integer epoch ms (received ${String(value)})`);
  }
  return value;
}

function purgeMapCollectingKeys<T>(
  map: Map<string, T>,
  getExpiryMs: (item: T) => number,
  nowEpochMs: number,
): string[] {
  const purgedKeys: string[] = [];
  for (const [key, value] of map.entries()) {
    if (getExpiryMs(value) <= nowEpochMs) {
      map.delete(key);
      purgedKeys.push(key);
    }
  }
  return purgedKeys;
}

function purgeMapByExpiry<T>(
  map: Map<string, T>,
  getExpiryMs: (item: T) => number,
  nowEpochMs: number,
): number {
  return purgeMapCollectingKeys(map, getExpiryMs, nowEpochMs).length;
}

function purgeArrayByPredicate<T>(list: T[], shouldPurge: (item: T) => boolean): number {
  let purged = 0;
  for (let idx = list.length - 1; idx >= 0; idx -= 1) {
    const item = list[idx];
    if (item !== undefined && shouldPurge(item)) {
      list.splice(idx, 1);
      purged += 1;
    }
  }
  return purged;
}

function purgeArrayByExpiry<T>(
  list: T[],
  getExpiryMs: (item: T) => number,
  nowEpochMs: number,
): number {
  return purgeArrayByPredicate(list, (item) => getExpiryMs(item) <= nowEpochMs);
}

function applyLimit<T>(items: readonly T[], limit: number | undefined): readonly T[] {
  if (limit === undefined || !Number.isSafeInteger(limit) || limit < 0) {
    return items;
  }
  return items.slice(0, limit);
}

function matchesAttestationFilter(
  rec: SignedGateAttestationV1Record,
  filter?: {
    readonly commit?: string;
    readonly build?: string;
    readonly config?: string;
    readonly regionCode?: RegionCode;
  },
): boolean {
  if (!filter) {
    return true;
  }
  if (filter.regionCode !== undefined && rec.payload.region_code !== filter.regionCode) {
    return false;
  }
  if (filter.commit !== undefined && rec.payload.subject.commit !== filter.commit) {
    return false;
  }
  if (filter.build !== undefined && rec.payload.subject.build_number !== filter.build) {
    return false;
  }
  if (filter.config !== undefined && rec.payload.subject.version !== filter.config) {
    return false;
  }
  return true;
}

export function createInMemoryTestbenchStore(
  options: InMemoryStoreOptions = {},
): TestbenchStorePorts {
  const nowFn = options.nowMs ?? Date.now;
  const runsMap = new Map<string, TestbenchRunRecord>();
  const runStepsList: TestbenchRunStepRecord[] = [];
  const artifactsMap = new Map<string, TestbenchRunArtifactRecord>();
  const suiteRunsMap = new Map<string, TestbenchSuiteRunRecord>();
  const gateResultsList: TestbenchGateResultRecord[] = [];
  const vendorCallsList: TestbenchVendorCallRecord[] = [];
  const failuresMap = new Map<string, FailureRecord>();
  const waiversMap = new Map<string, WaiverRecord>();
  const baselinesMap = new Map<string, BaselineRecord>();
  const recordingsMap = new Map<string, RecordingRecord>();
  const reviewTasksMap = new Map<string, ReviewTaskRecord>();
  const reviewScoresList: ReviewScoreRecord[] = [];
  const thresholdsMap = new Map<string, ThresholdRecord>();
  const auditList: TestbenchAuditEntry[] = [];
  const clientResultsList: ClientResultsRecord[] = [];
  const attestationsMap = new Map<string, SignedGateAttestationV1Record>();
  const budgetLedgerList: BudgetLedgerEntry[] = [];
  const budgetOverridesMap = new Map<string, BudgetOverrideRecord>();
  const samplePacksMap = new Map<string, SamplePackRecord>();
  const reconciliationsList: ReconciliationReport[] = [];
  const qualList: QualEfficiencyRecord[] = [];

  return {
    runs: {
      async create(record) {
        runsMap.set(record.run_id, record);
        return record;
      },
      async getById(runId) {
        return runsMap.get(runId) ?? null;
      },
      async list(filter) {
        const all = [...runsMap.values()].filter((r) =>
          filter?.regionCode ? r.region_code === filter.regionCode : true,
        );
        return applyLimit(all.reverse(), filter?.limit);
      },
    },

    run_steps: {
      async append(step) {
        runStepsList.push(step);
        return step;
      },
      async listByRunId(runId) {
        return runStepsList.filter((s) => s.run_id === runId);
      },
      async getByRunAndStep(runId, stepName) {
        return runStepsList.find((s) => s.run_id === runId && s.step_name === stepName) ?? null;
      },
    },

    run_artifacts: {
      async put(artifact) {
        artifactsMap.set(`${artifact.run_id}:${artifact.artifact_key}`, artifact);
        return artifact;
      },
      async getByRunAndKey(runId, artifactKey) {
        return artifactsMap.get(`${runId}:${artifactKey}`) ?? null;
      },
      async listByRunId(runId) {
        return [...artifactsMap.values()].filter((a) => a.run_id === runId);
      },
      async listExpiredObjectKeys(nowEpochMs = nowFn()) {
        const safeNow = assertValidEpochMs(nowEpochMs);
        const expiredRunIds = new Set(
          [...runsMap.values()]
            .filter((r) => r.retention_expires_at_epoch_ms <= safeNow)
            .map((r) => r.run_id),
        );
        return [...artifactsMap.values()]
          .filter((a) => a.expires_at_epoch_ms <= safeNow || expiredRunIds.has(a.run_id))
          .map((a) => a.object_key);
      },
    },

    suite_runs: {
      async create(record) {
        suiteRunsMap.set(record.suite_run_id, record);
        return record;
      },
      async getById(suiteRunId) {
        return suiteRunsMap.get(suiteRunId) ?? null;
      },
      async list(filter) {
        const all = [...suiteRunsMap.values()].filter((s) =>
          filter?.regionCode ? s.region_code === filter.regionCode : true,
        );
        return applyLimit(all.reverse(), filter?.limit);
      },
      async update(suiteRunId, patch) {
        const existing = suiteRunsMap.get(suiteRunId);
        if (!existing) {
          return null;
        }
        const updated = { ...existing, ...patch };
        suiteRunsMap.set(suiteRunId, updated);
        return updated;
      },
    },

    gate_results: {
      async appendMany(records) {
        gateResultsList.push(...records);
      },
      async listBySuiteRunId(suiteRunId) {
        return gateResultsList.filter((g) => g.suite_run_id === suiteRunId);
      },
      async listByRegion(regionCode) {
        return gateResultsList.filter((g) => g.region_code === regionCode);
      },
    },

    vendor_calls: {
      async append(record) {
        vendorCallsList.push(record);
        return record;
      },
      async listByRunId(runId) {
        return vendorCallsList.filter((c) => c.run_id === runId);
      },
    },

    failures: {
      async create(record) {
        failuresMap.set(record.failure_id, record);
        return record;
      },
      async getById(failureId) {
        return failuresMap.get(failureId) ?? null;
      },
      async list(filter) {
        return [...failuresMap.values()].filter((f) => {
          if (filter?.regionCode && f.region_code !== filter.regionCode) {
            return false;
          }
          if (filter?.gateId && f.gate_id !== filter.gateId) {
            return false;
          }
          return true;
        });
      },
      async update(failureId, patch) {
        const existing = failuresMap.get(failureId);
        if (!existing) {
          return null;
        }
        const updated = { ...existing, ...patch };
        failuresMap.set(failureId, updated);
        return updated;
      },
    },

    waivers: {
      async create(record) {
        waiversMap.set(record.waiver_id, record);
        return record;
      },
      async getById(waiverId) {
        return waiversMap.get(waiverId) ?? null;
      },
      async list(filter) {
        return [...waiversMap.values()].filter((w) =>
          filter?.regionCode ? w.region_code === filter.regionCode : true,
        );
      },
      async update(waiverId, patch) {
        const existing = waiversMap.get(waiverId);
        if (!existing) {
          return null;
        }
        const updated = { ...existing, ...patch };
        waiversMap.set(waiverId, updated);
        return updated;
      },
    },

    baselines: {
      async upsert(record) {
        if (record.active) {
          for (const [key, item] of baselinesMap.entries()) {
            if (item.region_code === record.region_code && item.active) {
              baselinesMap.set(key, { ...item, active: false });
            }
          }
        }
        baselinesMap.set(record.baseline_id, record);
        return record;
      },
      async getActiveByRegion(regionCode) {
        return (
          [...baselinesMap.values()].find((b) => b.region_code === regionCode && b.active) ?? null
        );
      },
      async list(regionCode) {
        return [...baselinesMap.values()].filter((b) =>
          regionCode ? b.region_code === regionCode : true,
        );
      },
    },

    recordings: {
      async upsert(record) {
        recordingsMap.set(record.recording_id, record);
        return record;
      },
      async getById(recordingId) {
        return recordingsMap.get(recordingId) ?? null;
      },
      async list(regionCode) {
        return [...recordingsMap.values()].filter((r) =>
          regionCode ? r.region_code === regionCode : true,
        );
      },
    },

    review_tasks: {
      async create(record) {
        reviewTasksMap.set(record.task_id, record);
        return record;
      },
      async getById(taskId) {
        return reviewTasksMap.get(taskId) ?? null;
      },
      async list(regionCode) {
        return [...reviewTasksMap.values()].filter((t) =>
          regionCode ? t.region_code === regionCode : true,
        );
      },
      async update(taskId, patch) {
        const existing = reviewTasksMap.get(taskId);
        if (!existing) {
          return null;
        }
        const updated = { ...existing, ...patch };
        reviewTasksMap.set(taskId, updated);
        return updated;
      },
    },

    review_scores: {
      async append(record) {
        reviewScoresList.push(record);
        return record;
      },
      async listByTaskId(taskId) {
        return reviewScoresList.filter((s) => s.task_id === taskId);
      },
    },

    thresholds: {
      async upsert(record) {
        thresholdsMap.set(record.threshold_id, record);
        return record;
      },
      async getById(thresholdId) {
        return thresholdsMap.get(thresholdId) ?? null;
      },
      async list(regionCode) {
        return [...thresholdsMap.values()].filter((t) =>
          regionCode ? t.region_code === regionCode : true,
        );
      },
    },

    tb_audit: {
      async append(entry) {
        auditList.push(entry);
        return entry;
      },
      async list(filter) {
        const filtered = auditList.filter((a) =>
          filter?.regionCode ? a.region_code === filter.regionCode : true,
        );
        return applyLimit([...filtered].reverse(), filter?.limit);
      },
    },

    client_results: {
      async append(record) {
        clientResultsList.push(record);
        return record;
      },
      async getLatestByRegion(regionCode) {
        const matches = clientResultsList.filter((c) => c.region_code === regionCode);
        return matches[matches.length - 1] ?? null;
      },
      async list(regionCode) {
        return clientResultsList.filter((c) => (regionCode ? c.region_code === regionCode : true));
      },
    },

    attestations: {
      async save(record) {
        attestationsMap.set(record.attestation_id, record);
        return record;
      },
      async getById(attestationId) {
        return attestationsMap.get(attestationId) ?? null;
      },
      async query(filter) {
        return [...attestationsMap.values()].filter((rec) => matchesAttestationFilter(rec, filter));
      },
    },

    budget_ledger: {
      async append(entry) {
        budgetLedgerList.push(entry);
        return entry;
      },
      async list(regionCode) {
        return budgetLedgerList.filter((e) => (regionCode ? e.region_code === regionCode : true));
      },
    },

    budget_overrides: {
      async create(record) {
        budgetOverridesMap.set(record.override_id, record);
        return record;
      },
      async listActive(regionCode, nowEpochMs = nowFn()) {
        return [...budgetOverridesMap.values()].filter(
          (o) =>
            o.region_code === regionCode &&
            o.status === "active" &&
            o.expires_at_epoch_ms > nowEpochMs,
        );
      },
      async list(regionCode) {
        return [...budgetOverridesMap.values()].filter((o) =>
          regionCode ? o.region_code === regionCode : true,
        );
      },
    },

    sample_packs: {
      async save(record) {
        samplePacksMap.set(record.pack_id, record);
        return record;
      },
      async getById(packId) {
        return samplePacksMap.get(packId) ?? null;
      },
      async list(regionCode) {
        return [...samplePacksMap.values()].filter((s) =>
          regionCode ? s.region_code === regionCode : true,
        );
      },
    },

    reconciliations: {
      async append(report) {
        reconciliationsList.push(report);
        return report;
      },
      async list(regionCode) {
        return reconciliationsList.filter((r) =>
          regionCode ? r.region_code === regionCode : true,
        );
      },
    },

    qual_efficiency: {
      async append(record) {
        qualList.push(record);
        return record;
      },
      async list(regionCode) {
        return qualList.filter((q) => (regionCode ? q.region_code === regionCode : true));
      },
    },

    async purgeExpired(nowEpochMs = nowFn()): Promise<RetentionCleanupReport> {
      const safeNow = assertValidEpochMs(nowEpochMs);
      const purgedRunIds = new Set(
        purgeMapCollectingKeys(runsMap, (r) => r.retention_expires_at_epoch_ms, safeNow),
      );
      const purgedRunsCount = purgedRunIds.size;
      const purgedArtifactsCount = purgeMapByExpiry(
        artifactsMap,
        (a) => (purgedRunIds.has(a.run_id) ? safeNow : a.expires_at_epoch_ms),
        safeNow,
      );
      const purgedSuiteRunIds = new Set(
        purgeMapCollectingKeys(suiteRunsMap, (s) => s.retention_expires_at_epoch_ms, safeNow),
      );
      const purgedSuiteRunsCount = purgedSuiteRunIds.size;
      const cutoffThirtyDays = safeNow - THIRTY_DAYS_MS;
      purgeArrayByPredicate(runStepsList, (s) => purgedRunIds.has(s.run_id));
      purgeArrayByPredicate(
        vendorCallsList,
        (v) => purgedRunIds.has(v.run_id) || v.recorded_at_epoch_ms <= cutoffThirtyDays,
      );
      purgeArrayByPredicate(
        budgetLedgerList,
        (b) =>
          purgedRunIds.has(b.run_id) ||
          (b.suite_run_id !== null && purgedSuiteRunIds.has(b.suite_run_id)) ||
          b.recorded_at_epoch_ms <= cutoffThirtyDays,
      );
      const purgedGateResultsCount = purgeArrayByExpiry(
        gateResultsList,
        (g) => g.retention_expires_at_epoch_ms,
        safeNow,
      );
      const purgedAttestationsCount = purgeMapByExpiry(
        attestationsMap,
        (a) => a.retention_expires_at_epoch_ms,
        safeNow,
      );
      const purgedAuditEntriesCount = purgeArrayByExpiry(
        auditList,
        (a) => a.retention_expires_at_epoch_ms,
        safeNow,
      );
      const purgedRecordingsCount = purgeMapByExpiry(
        recordingsMap,
        (r) => r.expires_at_epoch_ms,
        safeNow,
      );
      const purgedClientResultsCount = purgeArrayByExpiry(
        clientResultsList,
        (c) => c.expires_at_epoch_ms,
        safeNow,
      );

      return {
        purgedRunsCount,
        purgedArtifactsCount,
        purgedSuiteRunsCount,
        purgedGateResultsCount,
        purgedAttestationsCount,
        purgedAuditEntriesCount,
        purgedRecordingsCount,
        purgedClientResultsCount,
        executedAtEpochMs: safeNow,
      };
    },
    async close() {},
  };
}
