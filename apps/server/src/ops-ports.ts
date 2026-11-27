import {
  type CacheDomain,
  type OverrideRejectedReason,
  type RegionCode,
  type TargetLanguageCode,
  TargetLanguageCodeSchema,
} from "@pcr/contracts";
import type {
  EditorialDirectorPrefs,
  EditorialLanguagePrefs,
  EditorialUnit,
  LocalPromptOverride,
} from "./modules/editorial/index.ts";
import type { LlmCircuitBreaker } from "./modules/llm-substrate/index.ts";
import type { PlannedStreamUtterance } from "./modules/stream-coordinator/index.ts";
import {
  type ConvergedPipelineDeps,
  ConvergedPipelineEngine,
  type ConvergedPipelineInput,
  type ConvergedPipelineResult,
  type PipelineHooks,
  PipelinePolicyError,
} from "./pipeline.ts";

export type ProductionCallerSource = "prod_client" | "prod_warmup";

export type WorkbenchCallerSource =
  | "workbench_inspect"
  | "workbench_e2e"
  | "workbench_prompt_compare"
  | "workbench_clean"
  | "workbench_translate"
  | "workbench_script_gen"
  | "workbench_prompt_evolve"
  | "workbench_tts_batch"
  | "workbench_tts_audition";

const ALLOWED_PRODUCTION_CALLER_SOURCES: ReadonlySet<string> = new Set([
  "prod_client",
  "prod_warmup",
]);

const WORKBENCH_CALLER_SOURCE_MAP: Readonly<Record<WorkbenchCallerSource, true>> = {
  workbench_inspect: true,
  workbench_e2e: true,
  workbench_prompt_compare: true,
  workbench_clean: true,
  workbench_translate: true,
  workbench_script_gen: true,
  workbench_prompt_evolve: true,
  workbench_tts_batch: true,
  workbench_tts_audition: true,
};

export const ALLOWED_WORKBENCH_CALLER_SOURCES: ReadonlySet<string> = new Set(
  Object.keys(WORKBENCH_CALLER_SOURCE_MAP),
);

export interface ProductionOrchestrationRequest {
  readonly ephemeralTaskId: string;
  readonly regionCode: RegionCode;
  readonly postId: string;
  readonly cacheDomain: CacheDomain;
  readonly accountScopeHash?: string | null;
  readonly languagePrefs: EditorialLanguagePrefs;
  readonly directorPrefs: EditorialDirectorPrefs;
  readonly units: readonly EditorialUnit[];
  readonly signal?: AbortSignal;
}

export interface ProductionStreamPlan {
  readonly status: "READY" | "BLOCKED" | "ABORTED";
  readonly blockedReason: string | null;
  readonly detectedSourceLang: string;
  readonly effectiveTargetLang: TargetLanguageCode;
  readonly needTranslation: boolean;
  readonly overrideRejectedReason: OverrideRejectedReason | null;
  readonly plannedUtterances: readonly PlannedStreamUtterance[];
}

export interface ProductionOrchestrationPort {
  readonly callerSource: ProductionCallerSource;
  orchestrate(request: ProductionOrchestrationRequest): Promise<ConvergedPipelineResult>;
  planForStream(request: ProductionOrchestrationRequest): Promise<ProductionStreamPlan>;
  getCircuitBreaker(): LlmCircuitBreaker;
}

export interface ProductionOrchestrationPortOptions {
  readonly callerSource?: ProductionCallerSource;
  readonly engine?: ConvergedPipelineEngine;
  readonly pipelineDeps?: ConvergedPipelineDeps;
}

export interface TestbenchPipelineRunRequest {
  readonly ephemeralTaskId: string;
  readonly regionCode: RegionCode;
  readonly postId: string;
  readonly cacheDomain: CacheDomain;
  readonly accountScopeHash?: string | null;
  readonly languagePrefs: EditorialLanguagePrefs;
  readonly directorPrefs: EditorialDirectorPrefs;
  readonly units: readonly EditorialUnit[];
  readonly signal?: AbortSignal;
  readonly hooks?: PipelineHooks;
  readonly localPromptOverride?: LocalPromptOverride;
}

export interface TestbenchPipelinePort {
  readonly callerSource: WorkbenchCallerSource;
  readonly allowPromptOverride: boolean;
  run(request: TestbenchPipelineRunRequest): Promise<ConvergedPipelineResult>;
  getCircuitBreaker(): LlmCircuitBreaker;
}

export interface TestbenchPipelinePortOptions {
  readonly callerSource: WorkbenchCallerSource;
  readonly allowPromptOverride?: boolean;
  readonly engine?: ConvergedPipelineEngine;
  readonly pipelineDeps?: ConvergedPipelineDeps;
}

function buildSanitizedPipelineInput(
  callerSource: ProductionCallerSource | WorkbenchCallerSource,
  request: ProductionOrchestrationRequest,
): ConvergedPipelineInput {
  return {
    ephemeralTaskId: request.ephemeralTaskId,
    callerSource,
    regionCode: request.regionCode,
    postId: request.postId,
    cacheDomain: request.cacheDomain,
    ...(request.accountScopeHash !== undefined
      ? { accountScopeHash: request.accountScopeHash }
      : {}),
    languagePrefs: {
      targetLang: request.languagePrefs.targetLang,
      passthroughLangs: [...request.languagePrefs.passthroughLangs],
      perPostOverride: request.languagePrefs.perPostOverride,
    },
    directorPrefs: {
      playbackStyle: request.directorPrefs.playbackStyle,
      densityTier: request.directorPrefs.densityTier,
      opMustRead: request.directorPrefs.opMustRead,
      pitfallBoost: request.directorPrefs.pitfallBoost,
      filterLowInfo: request.directorPrefs.filterLowInfo,
    },
    units: request.units.map((u) => ({ ...u })),
    ...(request.signal !== undefined ? { signal: request.signal } : {}),
  };
}

function resolveTargetLang(rawLang: string, regionCode: RegionCode): TargetLanguageCode {
  const parsed = TargetLanguageCodeSchema.safeParse(rawLang);
  if (parsed.success) {
    return parsed.data;
  }
  return regionCode === "CN-Region" ? "zh-CN" : "en-US";
}

function assertProductionCallerSource(raw: string): ProductionCallerSource {
  if (!ALLOWED_PRODUCTION_CALLER_SOURCES.has(raw)) {
    throw new PipelinePolicyError(
      "INVALID_PRODUCTION_CALLER_SOURCE",
      `ProductionOrchestrationPort only permits prod_client or prod_warmup (received ${raw})`,
    );
  }
  return raw as ProductionCallerSource;
}

function assertWorkbenchCallerSource(raw: string): WorkbenchCallerSource {
  if (!ALLOWED_WORKBENCH_CALLER_SOURCES.has(raw)) {
    throw new PipelinePolicyError(
      "TESTBENCH_CALLER_SOURCE_INVALID",
      `TestbenchPipelinePort requires an allowlisted workbench callerSource (received ${raw})`,
    );
  }
  return raw as WorkbenchCallerSource;
}

function toProductionStreamPlan(
  result: ConvergedPipelineResult,
  request: ProductionOrchestrationRequest,
): ProductionStreamPlan {
  const meta = result.scriptPlan?.sessionMeta;
  const effectiveTargetLang = resolveTargetLang(
    meta?.effectiveTargetLang ?? request.languagePrefs.targetLang,
    request.regionCode,
  );
  const base = {
    detectedSourceLang: meta?.detectedSourceLang ?? effectiveTargetLang,
    effectiveTargetLang,
    needTranslation: meta?.needTranslation ?? false,
    overrideRejectedReason: meta?.overrideRejectedReason ?? null,
  };
  if (result.status === "BLOCKED") {
    return {
      ...base,
      status: "BLOCKED",
      blockedReason: result.blockedReason ?? "COMPLIANCE_BLOCKED",
      plannedUtterances: [],
    };
  }
  if (result.status === "ABORTED") {
    return {
      ...base,
      status: "ABORTED",
      blockedReason: result.blockedReason ?? "PIPELINE_ABORTED",
      plannedUtterances: [],
    };
  }
  return {
    ...base,
    status: "READY",
    blockedReason: null,
    plannedUtterances: result.plannedUtterances,
  };
}

export function createProductionOrchestrationPort(
  options: ProductionOrchestrationPortOptions = {},
): ProductionOrchestrationPort {
  const callerSource = assertProductionCallerSource(options.callerSource ?? "prod_client");
  const engine = options.engine ?? new ConvergedPipelineEngine(options.pipelineDeps);

  return {
    callerSource,

    async orchestrate(request: ProductionOrchestrationRequest): Promise<ConvergedPipelineResult> {
      const sanitized = buildSanitizedPipelineInput(callerSource, request);
      return engine.run(sanitized);
    },

    async planForStream(request: ProductionOrchestrationRequest): Promise<ProductionStreamPlan> {
      const sanitized = buildSanitizedPipelineInput(callerSource, request);
      const result = await engine.run(sanitized, { stopAt: "tts_sanitize" });
      return toProductionStreamPlan(result, request);
    },

    getCircuitBreaker(): LlmCircuitBreaker {
      return engine.circuitBreaker;
    },
  };
}

function buildMergedTestbenchHooks(
  hooks: PipelineHooks | undefined,
  effectiveOverride: LocalPromptOverride | undefined,
): PipelineHooks | undefined {
  if (hooks === undefined && effectiveOverride === undefined) {
    return undefined;
  }
  return {
    ...(hooks?.onStageStart !== undefined ? { onStageStart: hooks.onStageStart } : {}),
    ...(hooks?.onStageComplete !== undefined ? { onStageComplete: hooks.onStageComplete } : {}),
    ...(hooks?.stopAt !== undefined ? { stopAt: hooks.stopAt } : {}),
    ...(effectiveOverride !== undefined ? { promptOverride: effectiveOverride } : {}),
  };
}

export function createTestbenchPipelinePort(
  options: TestbenchPipelinePortOptions,
): TestbenchPipelinePort {
  const callerSource = assertWorkbenchCallerSource(options.callerSource);
  const allowPromptOverride = options.allowPromptOverride ?? false;
  const engine = options.engine ?? new ConvergedPipelineEngine(options.pipelineDeps);

  return {
    callerSource,
    allowPromptOverride,

    async run(request: TestbenchPipelineRunRequest): Promise<ConvergedPipelineResult> {
      const effectiveOverride = request.localPromptOverride ?? request.hooks?.promptOverride;
      if (effectiveOverride !== undefined && !allowPromptOverride) {
        throw new PipelinePolicyError(
          "PROMPT_OVERRIDE_FORBIDDEN",
          "Prompt override is disabled by testbench environment policy",
        );
      }

      const sanitized = buildSanitizedPipelineInput(callerSource, request);
      const mergedHooks = buildMergedTestbenchHooks(request.hooks, effectiveOverride);
      return engine.run(sanitized, mergedHooks);
    },

    getCircuitBreaker(): LlmCircuitBreaker {
      return engine.circuitBreaker;
    },
  };
}
