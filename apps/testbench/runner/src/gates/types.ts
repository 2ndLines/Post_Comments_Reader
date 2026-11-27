import type {
  ClientGateTagResult,
  ClientResultsRecord,
  EvidenceMode,
  FixtureCategory,
  GateConclusion,
  RecordingRecord,
  RegionCode,
  ReviewScoreRecord,
  ReviewTaskRecord,
  TestbenchFixtureSummary,
  TestbenchGateId,
  TestbenchSuiteName,
  WaivableGateId,
  WaiverRecord,
} from "@pcr/contracts";
import type { TestbenchPipelinePort } from "@pcr/server/ops-ports";
import { z } from "zod";
import type { AsrTranscriberPort } from "../analyzers/asr-backcheck.ts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export const V13ParametersSchema = z
  .object({
    e_cer: z.number().min(0).max(1),
    e_lufs: z.number().min(0).max(10),
    target_loudness_lufs: z.number().min(-24).max(-10),
    max_true_peak_dbtp: z.number().min(-6).max(-1),
    t_failover_ms: z.number().int().min(1),
    e_bill_mc: z.number().int().min(0),
    e_bill_sec: z.number().min(0),
    delta_ch_ratio: z.number().min(0).max(1),
    k_repeat: z.number().int().min(1).max(10),
    t_client_fresh_days: z.number().int().min(1),
    t_rec_max_days: z.number().int().min(1),
    t_repro_max_days: z.number().int().min(1),
    t_waive_max_days: z.number().int().min(1),
    t_triage_business_days: z.number().int().min(1),
    s_adv_min: z.number().int().min(1),
    s_reply_min: z.number().int().min(1),
    s_pub_min: z.number().int().min(1),
    s_cn_min: z.number().int().min(1),
    s_site_min: z.number().int().min(1),
  })
  .strict();
export type V13Parameters = z.infer<typeof V13ParametersSchema>;

export const GateMetricRuleSchema = z
  .object({
    op: z.enum(["==", "<=", ">=", "<", ">"]),
    value: z.number(),
  })
  .strict();

export const ReleaseGateSpecSchema = z
  .object({
    name_zh: z.string().min(1),
    prd_ref: z.string().min(1),
    regions: z.array(z.enum(["CN-Region", "Global-Region"])).min(1),
    waivable: z.boolean(),
    k_repeat: z.number().int().min(1).max(10),
    source: z.enum(["server", "client-results", "both", "load"]),
    requires_client_results: z.boolean(),
    when: z.array(z.string().min(1)).optional(),
    fixture_categories: z.array(z.string().min(1)),
    metrics: z.record(z.string(), GateMetricRuleSchema),
  })
  .strict();
export type ReleaseGateSpec = z.infer<typeof ReleaseGateSpecSchema>;

export const V13GatesYamlSchema = z
  .object({
    schema_version: z.literal("1"),
    parameters: V13ParametersSchema,
    release_gates: z.record(z.string(), ReleaseGateSpecSchema),
  })
  .passthrough();
export type V13GatesYaml = z.infer<typeof V13GatesYamlSchema>;

export const V13SuiteEntrySchema = z
  .object({
    default_evidence_level: z.enum(["MOCK", "REPLAY", "LIVE", "DEVICE"]),
    estimated_cost_micros: z.number().int().min(0),
    required_gates: z.array(z.string().min(1)),
    v13_gates: z.array(z.string().min(1)).optional(),
    fixture_categories: z.array(z.string().min(1)).optional(),
  })
  .strict();

export const V13SuitesYamlSchema = z
  .object({
    schema_version: z.literal("1"),
    shared_must_fail_fixtures: z.array(z.string().min(1)),
    gate_must_fail_fixtures: z.array(z.string().min(1)).optional(),
    regions: z.object({
      cn: z.object({
        region_code: z.literal("CN-Region"),
        target_lang: z.string().min(1),
        suites: z.object({
          smoke: V13SuiteEntrySchema,
          pr: V13SuiteEntrySchema.optional(),
          nightly: V13SuiteEntrySchema,
          release: V13SuiteEntrySchema,
        }),
      }),
      intl: z.object({
        region_code: z.literal("Global-Region"),
        target_lang: z.string().min(1),
        suites: z.object({
          smoke: V13SuiteEntrySchema,
          pr: V13SuiteEntrySchema.optional(),
          nightly: V13SuiteEntrySchema,
          release: V13SuiteEntrySchema,
        }),
      }),
    }),
  })
  .passthrough();
export type V13SuitesYaml = z.infer<typeof V13SuitesYamlSchema>;

export interface LoadedFixtureItem {
  readonly summary: TestbenchFixtureSummary;
  readonly raw: Record<string, unknown>;
  readonly filePath: string;
}

export interface FixtureCountCheckResult {
  readonly passed: boolean;
  readonly countsByCategory: Readonly<Record<FixtureCategory, number>>;
  readonly deficits: readonly string[];
}

export interface V13GateEvaluationResult {
  readonly gateId: TestbenchGateId;
  readonly nameZh: string;
  readonly regionCode: RegionCode;
  readonly conclusion: GateConclusion;
  readonly metricName: string;
  readonly metricValue: number;
  readonly thresholdValue: number;
  readonly repeatCount: number;
  readonly waivable: boolean;
  readonly waivedById: string | null;
  readonly canaryCaught: boolean;
  readonly detail: string;
  readonly failedFixtureIds: readonly string[];
}

export interface V13CanaryCheckResult {
  readonly fixtureId: string;
  readonly gateId: TestbenchGateId;
  readonly expectedErrorCode: string;
  readonly observedErrorCode: string | null;
  readonly caught: boolean;
  readonly detail: string;
}

export interface V13GateSuiteReport {
  readonly suiteRunId: string;
  readonly suiteName: TestbenchSuiteName;
  readonly regionCode: RegionCode;
  readonly evidenceMode: EvidenceMode;
  readonly gitSha: string;
  readonly configVersion: string;
  readonly conclusion: "pass" | "fail" | "incomplete";
  readonly releaseAllowed: boolean;
  readonly regionEnabled: boolean;
  readonly gates: readonly V13GateEvaluationResult[];
  readonly canaries: readonly V13CanaryCheckResult[];
  readonly mustFailTotalCount: number;
  readonly mustFailCaughtCount: number;
  readonly activeWaivers: readonly {
    readonly waiver_id: string;
    readonly gate_id: WaivableGateId;
    readonly expires_at_epoch_ms: number;
  }[];
  readonly blockedReasons: readonly string[];
  readonly fixtureCounts: Readonly<Record<string, number>>;
  readonly recordingsExpiredCount: number;
  readonly clientResultsFresh: boolean;
  readonly costMicros: number;
  readonly durationMs: number;
  readonly reportSha256: string;
  readonly evaluatedAtEpochMs: number;
  readonly junitXml: string;
  readonly markdownSummary: string;
}

export interface EvaluateReleaseGatesOptions {
  readonly regionCode: RegionCode;
  readonly suiteName: TestbenchSuiteName;
  readonly evalsDir?: string;
  readonly configDir?: string;
  readonly gitSha?: string;
  readonly configVersion?: string;
  readonly evidenceModeOverride?: EvidenceMode;
  readonly store?: TestbenchStorePorts;
  readonly clientResults?: readonly ClientResultsRecord[];
  readonly recordings?: readonly RecordingRecord[];
  readonly waivers?: readonly WaiverRecord[];
  readonly reviewTasks?: readonly ReviewTaskRecord[];
  readonly reviewScores?: readonly ReviewScoreRecord[];
  readonly enabledRegions?: readonly RegionCode[];
  readonly preLaunch?: boolean;
  readonly serverMajorChange?: boolean;
  readonly expectedAdapterVersion?: string;
  readonly expectedModelVersion?: string;
  readonly pipelinePort?: TestbenchPipelinePort;
  readonly asrTranscriber?: AsrTranscriberPort;
  readonly kRepeatOverride?: number;
  readonly naturalnessScoreOverride?: number;
  readonly capacityMetricsOverride?: {
    readonly errorRateAt100Qps: number;
    readonly ttfaSameLangP95At2000QpsMs: number;
  };
  readonly ttfaMetricsOverride?: {
    readonly sameLangP95Ms: number;
    readonly crossLangP95Ms: number;
    readonly cachedP95Ms: number;
  };
  readonly nowMs?: () => number;
}

export interface ClientGateTagLookup {
  readonly fresh: boolean;
  readonly stale: boolean;
  readonly missing: boolean;
  readonly latestRecord: ClientResultsRecord | null;
  readonly byGate: ReadonlyMap<TestbenchGateId, readonly ClientGateTagResult[]>;
}
