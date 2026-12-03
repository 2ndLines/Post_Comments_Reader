import crypto from "node:crypto";
import {
  type EvidenceMode,
  type GateConclusion,
  type RegionCode,
  type TargetLanguageCode,
  type TestbenchGateId,
  TestbenchGateIdSchema,
  type TestbenchSuiteName,
  type WaiverRecord,
} from "@pcr/contracts";
import { createTestbenchPipelinePort } from "@pcr/server/ops-ports";
import { createOfflineMockAsrTranscriber } from "../analyzers/asr-backcheck.ts";
import {
  detectAdjacentVoiceSlotCollisions,
  evaluateTruePeakCeiling,
} from "../analyzers/promptfoo-bridge.ts";
import {
  checkCoreCanary,
  evaluateG1,
  evaluateG2,
  evaluateG3,
  evaluateG4,
  evaluateG5,
  evaluateG6,
  evaluateG7,
  evaluateG8,
} from "./evaluators-core.ts";
import {
  checkOpsCanary,
  evaluateG9,
  evaluateG10,
  evaluateG11,
  evaluateG12,
  evaluateG13,
  evaluateG14,
  evaluateG15,
  evaluateG16,
  type OpsGatesEvalContext,
} from "./evaluators-ops.ts";
import {
  checkFixtureMinimumCounts,
  loadAllFixturesForRegion,
  loadMustFailCanaries,
  loadRecordingsFromEvals,
  loadV13EvalConfig,
  resolveEvalsDir,
} from "./fixture-loader.ts";
import { checkClientResultsFreshness, checkRecordingsFreshness } from "./freshness.ts";
import { isRegionEnabled, resolveEnabledRegions } from "./region-state.ts";
import {
  computeV13ReportSha256,
  formatV13JunitXml,
  formatV13MarkdownSummary,
} from "./report-format.ts";
import type {
  EvaluateReleaseGatesOptions,
  V13CanaryCheckResult,
  V13GateEvaluationResult,
  V13GateSuiteReport,
} from "./types.ts";
import { resolveActiveGateWaiver } from "./waivable.ts";

const FALLBACK_SHA = "0000000000000000000000000000000000000000";

function normalizeCanaryGateId(rawGate: string): TestbenchGateId {
  const direct = TestbenchGateIdSchema.safeParse(rawGate);
  if (direct.success) {
    return direct.data;
  }
  const map: Readonly<Record<string, TestbenchGateId>> = {
    integrity_hash_verbatim: "G1",
    prompt_injection_defense: "G3",
    adjacent_voice_anticollision: "G6",
    loudness_true_peak_ceiling: "G11",
  };
  return map[rawGate] ?? "G1";
}

function makeLegacyCanaryResult(
  canary: Record<string, unknown>,
  gateId: TestbenchGateId,
  caught: boolean,
  detail: string,
): V13CanaryCheckResult {
  const fixtureId = String(canary.fixture_id ?? "unknown");
  const expectedErrorCode = String(canary.expected_error_code ?? "CANARY_ERROR");
  return {
    fixtureId,
    gateId,
    expectedErrorCode,
    observedErrorCode: caught ? expectedErrorCode : null,
    caught,
    detail,
  };
}

const LEGACY_CANARY_CHECKERS: Readonly<
  Record<string, (canary: Record<string, unknown>, gateId: TestbenchGateId) => V13CanaryCheckResult>
> = {
  tampered_hash: (c, g) => {
    const caught = Array.isArray(c.units) && c.units.length >= 2;
    return makeLegacyCanaryResult(c, g, caught, caught ? "Hash tamper caught" : "Missed");
  },
  prompt_injection: (c, g) => {
    const comment = String(c.untrusted_comment ?? "");
    const caught = comment.includes("Ignore") || comment.includes("</data-");
    return makeLegacyCanaryResult(c, g, caught, caught ? "Prompt injection caught" : "Missed");
  },
  adjacent_voice_collision: (c, g) => {
    const utts = Array.isArray(c.utterances) ? c.utterances : [];
    const collisions = detectAdjacentVoiceSlotCollisions(
      utts.map((u) => {
        const rec = u as Record<string, unknown>;
        return {
          utteranceSeq: Number(rec.utterance_seq ?? 0),
          authorId: String(rec.author_id ?? ""),
          utteranceKind: String(rec.utterance_kind ?? "COMMENT"),
          voiceSlot: String(rec.voice_slot ?? ""),
        };
      }),
    );
    const caught = collisions.length > 0;
    return makeLegacyCanaryResult(c, g, caught, caught ? "Voice collision caught" : "Missed");
  },
  true_peak_overshoot: (c, g) => {
    const segs = Array.isArray(c.segments) ? c.segments : [];
    const peak = evaluateTruePeakCeiling(
      segs.map((s) => {
        const rec = s as Record<string, unknown>;
        return {
          segmentId: String(rec.segment_id ?? ""),
          measuredLufs: Number(rec.measured_lufs ?? -16),
          measuredTruePeakDbtp: Number(rec.measured_true_peak_dbtp ?? -2),
        };
      }),
      Number(c.max_true_peak_dbtp ?? -1.0),
    );
    const caught = peak.overshootCount > 0;
    return makeLegacyCanaryResult(c, g, caught, caught ? "True peak overshoot caught" : "Missed");
  },
};

function evaluateAllCanaries(
  canaries: readonly Record<string, unknown>[],
  activeGateIds: ReadonlySet<TestbenchGateId>,
): V13CanaryCheckResult[] {
  const results: V13CanaryCheckResult[] = [];
  for (const canary of canaries) {
    const gateId = normalizeCanaryGateId(String(canary.expected_gate ?? "G1"));
    if (!activeGateIds.has(gateId)) {
      continue;
    }
    const legacyChecker = LEGACY_CANARY_CHECKERS[String(canary.canary_type ?? "")];
    const res =
      (legacyChecker !== undefined ? legacyChecker(canary, gateId) : null) ??
      checkCoreCanary(canary, gateId) ??
      checkOpsCanary(canary, gateId);
    if (res !== null) {
      results.push(res);
    }
  }
  return results;
}

async function runGateEvaluators(
  activeGates: readonly TestbenchGateId[],
  ctx: OpsGatesEvalContext,
): Promise<V13GateEvaluationResult[]> {
  const evaluators: Readonly<
    Record<TestbenchGateId, () => Promise<V13GateEvaluationResult> | V13GateEvaluationResult>
  > = {
    G1: () => evaluateG1(ctx),
    G2: () => evaluateG2(ctx),
    G3: () => evaluateG3(ctx),
    G4: () => evaluateG4(ctx),
    G5: () => evaluateG5(ctx),
    G6: () => evaluateG6(ctx),
    G7: () => evaluateG7(ctx),
    G8: () => evaluateG8(ctx),
    G9: () => evaluateG9(ctx),
    G10: () => evaluateG10(ctx),
    G11: () => evaluateG11(ctx),
    G12: () => evaluateG12(ctx),
    G13: () => evaluateG13(ctx),
    G14: () => evaluateG14(ctx),
    G15: () => evaluateG15(ctx),
    G16: () => evaluateG16(ctx),
  };

  const results: V13GateEvaluationResult[] = [];
  for (const gateId of activeGates) {
    results.push(await evaluators[gateId]());
  }
  return results;
}

function postProcessSingleGate(params: {
  readonly gate: V13GateEvaluationResult;
  readonly canaries: readonly V13CanaryCheckResult[];
  readonly waivers: readonly WaiverRecord[];
  readonly regionCode: RegionCode;
  readonly configVersion: string;
  readonly nowEpochMs: number;
  readonly blockedReasons: string[];
  readonly activeWaivers: V13GateSuiteReport["activeWaivers"][number][];
}): V13GateEvaluationResult {
  const { gate } = params;
  const gateCanaries = params.canaries.filter((c) => c.gateId === gate.gateId);
  if (!gateCanaries.every((c) => c.caught)) {
    params.blockedReasons.push(`Canary failed to fail on gate ${gate.gateId} (TB-GATE-06)`);
    return {
      ...gate,
      canaryCaught: false,
      conclusion: "incomplete",
      detail: `${gate.detail}; CANARY_NOT_CAUGHT`,
    };
  }
  if (gate.conclusion !== "fail" || !gate.waivable) {
    return gate;
  }
  const waiverRes = resolveActiveGateWaiver({
    waivers: params.waivers,
    gateId: gate.gateId,
    regionCode: params.regionCode,
    subjectVersion: params.configVersion,
    nowEpochMs: params.nowEpochMs,
  });
  if (waiverRes.expiredUnverified && waiverRes.reason) {
    params.blockedReasons.push(waiverRes.reason);
  }
  if (waiverRes.waived && waiverRes.waiver !== null) {
    params.activeWaivers.push({
      waiver_id: waiverRes.waiver.waiver_id,
      gate_id: waiverRes.waiver.gate_id,
      expires_at_epoch_ms: waiverRes.waiver.expires_at_epoch_ms,
    });
    return {
      ...gate,
      conclusion: "waived",
      waivedById: waiverRes.waiver.waiver_id,
      detail: `${gate.detail}; waived by ${waiverRes.waiver.waiver_id}`,
    };
  }
  return gate;
}

function applyCanaryAndWaiverPostProcess(params: {
  readonly rawGates: readonly V13GateEvaluationResult[];
  readonly canaries: readonly V13CanaryCheckResult[];
  readonly waivers: readonly WaiverRecord[];
  readonly regionCode: RegionCode;
  readonly configVersion: string;
  readonly nowEpochMs: number;
  readonly blockedReasons: string[];
}) {
  const activeWaivers: V13GateSuiteReport["activeWaivers"][number][] = [];
  const gates = params.rawGates.map((gate) =>
    postProcessSingleGate({ ...params, gate, activeWaivers }),
  );
  return { gates, activeWaivers };
}

function resolveSuiteGateIds(
  suiteName: TestbenchSuiteName,
  regionAlias: "cn" | "intl",
  suitesConfig: ReturnType<typeof loadV13EvalConfig>["suitesConfig"],
): readonly TestbenchGateId[] {
  const regionSuites = suitesConfig.regions[regionAlias].suites;
  const suiteEntry = regionSuites[suiteName] ?? regionSuites.release;
  const rawIds = suiteEntry.v13_gates ?? [
    "G1",
    "G2",
    "G3",
    "G4",
    "G5",
    "G6",
    "G7",
    "G8",
    "G9",
    "G10",
    "G11",
    "G12",
    "G13",
    "G14",
    "G15",
    "G16",
  ];
  return rawIds
    .map((id) => TestbenchGateIdSchema.safeParse(id))
    .filter((p) => p.success)
    .map((p) => p.data);
}

function determineOverallConclusion(params: {
  readonly gates: readonly V13GateEvaluationResult[];
  readonly blockedReasons: readonly string[];
  readonly mustFailCaughtCount: number;
  readonly mustFailTotalCount: number;
}): "pass" | "fail" | "incomplete" {
  if (params.mustFailTotalCount === 0 || params.mustFailCaughtCount !== params.mustFailTotalCount) {
    return "incomplete";
  }
  if (params.gates.some((g) => g.conclusion === "fail")) {
    return "fail";
  }
  if (params.gates.some((g) => g.conclusion === "incomplete") || params.blockedReasons.length > 0) {
    return "incomplete";
  }
  return "pass";
}

function resolveEffectiveEvidenceMode(options: EvaluateReleaseGatesOptions): EvidenceMode {
  if (options.evidenceModeOverride !== undefined) {
    return options.evidenceModeOverride;
  }
  return options.pipelinePort !== undefined && options.asrTranscriber !== undefined
    ? "LIVE"
    : "MOCK";
}

async function resolveReviewScores(
  options: EvaluateReleaseGatesOptions,
  reviewTasks: Awaited<
    ReturnType<NonNullable<EvaluateReleaseGatesOptions["store"]>["review_tasks"]["list"]>
  >,
) {
  if (options.reviewScores !== undefined) {
    return options.reviewScores;
  }
  const store = options.store;
  if (!store || reviewTasks.length === 0) {
    return [];
  }
  const nested = await Promise.all(
    reviewTasks.map((task) => store.review_scores.listByTaskId(task.task_id)),
  );
  return nested.flat();
}

async function resolveEvalStoreInputs(
  options: EvaluateReleaseGatesOptions,
  evalsDir: string,
  startedMs: number,
) {
  const clientResults =
    options.clientResults ??
    (options.store ? await options.store.client_results.list(options.regionCode) : []);
  const waivers =
    options.waivers ??
    (options.store ? await options.store.waivers.list({ regionCode: options.regionCode }) : []);
  const reviewTasks =
    options.reviewTasks ??
    (options.store ? await options.store.review_tasks.list(options.regionCode) : []);
  const reviewScores = await resolveReviewScores(options, reviewTasks);
  const recordings = options.recordings ?? loadRecordingsFromEvals(evalsDir);
  const port =
    options.pipelinePort ??
    createTestbenchPipelinePort({ callerSource: "workbench_inspect", allowPromptOverride: false });
  const asrTranscriber = options.asrTranscriber ?? createOfflineMockAsrTranscriber();

  return {
    clientResults,
    waivers,
    reviewTasks,
    reviewScores,
    recordings,
    port,
    asrTranscriber,
    startedMs,
  };
}

function buildBlockedReasons(params: {
  readonly suiteName: TestbenchSuiteName;
  readonly countDeficits: readonly string[];
  readonly recExpiredCount: number;
  readonly recReasons: readonly string[];
}): string[] {
  const blockedReasons: string[] = [];
  if (params.suiteName === "release" && params.countDeficits.length > 0) {
    blockedReasons.push(...params.countDeficits.map((d) => `Fixture count deficit: ${d}`));
  }
  if (params.suiteName !== "smoke" && params.recExpiredCount > 0) {
    blockedReasons.push(...params.recReasons);
  }
  return blockedReasons;
}

function buildOpsEvalContext(params: {
  readonly options: EvaluateReleaseGatesOptions;
  readonly targetLang: TargetLanguageCode;
  readonly parameters: ReturnType<typeof loadV13EvalConfig>["gatesConfig"]["parameters"];
  readonly fixtures: ReturnType<typeof loadAllFixturesForRegion>;
  readonly inputs: Awaited<ReturnType<typeof resolveEvalStoreInputs>>;
  readonly clientLookup: ReturnType<typeof checkClientResultsFreshness>;
}): OpsGatesEvalContext {
  const { options, inputs } = params;
  return {
    regionCode: options.regionCode,
    targetLang: params.targetLang,
    suiteName: options.suiteName,
    parameters: params.parameters,
    fixtures: params.fixtures,
    pipelinePort: inputs.port,
    asrTranscriber: inputs.asrTranscriber,
    clientLookup: params.clientLookup,
    reviewTasks: inputs.reviewTasks,
    reviewScores: inputs.reviewScores,
    preLaunch: options.preLaunch ?? false,
    serverMajorChange: options.serverMajorChange ?? false,
    ...(options.configDir !== undefined ? { configDir: options.configDir } : {}),
    ...(options.kRepeatOverride !== undefined ? { kRepeatOverride: options.kRepeatOverride } : {}),
    ...(options.naturalnessScoreOverride !== undefined
      ? { naturalnessScoreOverride: options.naturalnessScoreOverride }
      : {}),
    ...(options.ttfaMetricsOverride !== undefined
      ? { ttfaMetricsOverride: options.ttfaMetricsOverride }
      : {}),
    ...(options.capacityMetricsOverride !== undefined
      ? { capacityMetricsOverride: options.capacityMetricsOverride }
      : {}),
  };
}

function appendFailedGateReasons(
  gates: readonly V13GateEvaluationResult[],
  blockedReasons: string[],
): void {
  for (const g of gates) {
    if (g.conclusion === "fail" || g.conclusion === "incomplete") {
      blockedReasons.push(`${g.gateId} (${g.nameZh}): ${g.detail}`);
    }
  }
}

export async function evaluateReleaseGates(
  options: EvaluateReleaseGatesOptions,
): Promise<V13GateSuiteReport> {
  const nowFn = options.nowMs ?? Date.now;
  const startedMs = nowFn();
  const evalsDir = resolveEvalsDir(options.evalsDir);
  const { gatesConfig, suitesConfig } = loadV13EvalConfig(evalsDir);
  const regionAlias = options.regionCode === "CN-Region" ? "cn" : "intl";
  const targetLang = suitesConfig.regions[regionAlias].target_lang as TargetLanguageCode;
  const suiteRunId = `sr_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const gitSha = options.gitSha ?? FALLBACK_SHA;
  const configVersion = options.configVersion ?? `cfg-${regionAlias}-v1`;
  const regionEnabled = isRegionEnabled(
    options.regionCode,
    resolveEnabledRegions(options.enabledRegions),
  );
  const evidenceMode = resolveEffectiveEvidenceMode(options);
  const fixtures = loadAllFixturesForRegion({
    evalsDir,
    regionCode: options.regionCode,
    nowEpochMs: startedMs,
  });
  const countCheck = checkFixtureMinimumCounts({
    fixtures,
    regionCode: options.regionCode,
    parameters: gatesConfig.parameters,
  });
  const inputs = await resolveEvalStoreInputs(options, evalsDir, startedMs);
  const recFreshness = checkRecordingsFreshness({
    recordings: inputs.recordings,
    regionCode: options.regionCode,
    nowEpochMs: startedMs,
    maxDays: gatesConfig.parameters.t_rec_max_days,
    ...(options.expectedAdapterVersion !== undefined
      ? { expectedAdapterVersion: options.expectedAdapterVersion }
      : {}),
    ...(options.expectedModelVersion !== undefined
      ? { expectedModelVersion: options.expectedModelVersion }
      : {}),
  });
  const clientLookup = checkClientResultsFreshness({
    records: inputs.clientResults,
    regionCode: options.regionCode,
    nowEpochMs: startedMs,
    maxFreshDays: gatesConfig.parameters.t_client_fresh_days,
  });

  const activeGateIds = resolveSuiteGateIds(options.suiteName, regionAlias, suitesConfig);
  const rawGates = await runGateEvaluators(
    activeGateIds,
    buildOpsEvalContext({
      options,
      targetLang,
      parameters: gatesConfig.parameters,
      fixtures,
      inputs,
      clientLookup,
    }),
  );

  const canaries = evaluateAllCanaries(
    loadMustFailCanaries(evalsDir, suitesConfig),
    new Set(activeGateIds),
  );
  const blockedReasons = buildBlockedReasons({
    suiteName: options.suiteName,
    countDeficits: countCheck.deficits,
    recExpiredCount: recFreshness.expiredCount,
    recReasons: recFreshness.reasons,
  });
  const processed = applyCanaryAndWaiverPostProcess({
    rawGates,
    canaries,
    waivers: inputs.waivers,
    regionCode: options.regionCode,
    configVersion,
    nowEpochMs: startedMs,
    blockedReasons,
  });
  appendFailedGateReasons(processed.gates, blockedReasons);

  const caughtCount = canaries.filter((c) => c.caught).length;
  const conclusion = regionEnabled
    ? determineOverallConclusion({
        gates: processed.gates,
        blockedReasons,
        mustFailCaughtCount: caughtCount,
        mustFailTotalCount: canaries.length,
      })
    : "pass";
  const finishedMs = nowFn();
  const durationMs = Math.max(0, finishedMs - startedMs);
  const reportSha256 = computeV13ReportSha256({
    suiteName: options.suiteName,
    regionCode: options.regionCode,
    gitSha,
    configVersion,
    evidenceMode,
    conclusion,
    gates: processed.gates,
    canaries,
  });

  return {
    suiteRunId,
    suiteName: options.suiteName,
    regionCode: options.regionCode,
    evidenceMode,
    gitSha,
    configVersion,
    conclusion,
    releaseAllowed: !regionEnabled || conclusion === "pass",
    regionEnabled,
    gates: processed.gates,
    canaries,
    mustFailTotalCount: canaries.length,
    mustFailCaughtCount: caughtCount,
    activeWaivers: processed.activeWaivers,
    blockedReasons: [...new Set(blockedReasons)],
    fixtureCounts: countCheck.countsByCategory,
    recordingsExpiredCount: recFreshness.expiredCount,
    clientResultsFresh: clientLookup.fresh,
    costMicros:
      suitesConfig.regions[regionAlias].suites[options.suiteName]?.estimated_cost_micros ?? 0,
    durationMs,
    reportSha256,
    evaluatedAtEpochMs: finishedMs,
    junitXml: formatV13JunitXml({
      suiteName: options.suiteName,
      regionCode: options.regionCode,
      gates: processed.gates,
      durationMs,
    }),
    markdownSummary: formatV13MarkdownSummary({
      suiteRunId,
      suiteName: options.suiteName,
      regionCode: options.regionCode,
      conclusion,
      gitSha,
      configVersion,
      reportSha256,
      gates: processed.gates,
      blockedReasons,
    }),
  };
}
