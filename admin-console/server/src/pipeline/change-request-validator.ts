import {
  type AdminErrorCode,
  type AdminGovernanceConfig,
  CloudDegradeProposalPayloadSchema,
  ProviderRoutingProposalPayloadSchema,
  QuotaCompensationPayloadSchema,
  type RegionCode,
  StaticSamplePostProposalPayloadSchema,
  type SubmitChangeRequestPayload,
} from "../domain/contracts.ts";
import {
  validateAbExperimentInvariants,
  validateRuntimeParamsInvariants,
} from "../domain/invariants.ts";
import type { GoldenEvalGatePort, GovernanceStorePort } from "../ports/index.ts";

export interface ValidatedChangeProposal {
  beforePayload: Record<string, unknown>;
  afterPayload: Record<string, unknown>;
  schemaCheckPassed: boolean;
  goldenGatePassed: boolean;
}

export type ChangeProposalGateResult =
  | { ok: true; proposal: ValidatedChangeProposal }
  | { ok: false; errorCode: AdminErrorCode; message: string };

function validateRuntimeParamsProposal(
  regionCode: RegionCode,
  afterPayload: Record<string, unknown>,
  store: GovernanceStorePort,
  goldenGate: GoldenEvalGatePort,
): ChangeProposalGateResult {
  const invariantRes = validateRuntimeParamsInvariants(afterPayload);
  if (!invariantRes.ok) {
    return invariantRes;
  }

  const gateRes = goldenGate.evaluateCandidateParams(regionCode, invariantRes.value);
  if (!gateRes.passed) {
    return {
      ok: false,
      errorCode: "GOLDEN_GATE_REJECTED",
      message: `Golden Evaluation Gate rejected candidate parameters (${gateRes.reason ?? "regression"})`,
    };
  }

  const activeView = store.getActiveRuntimeParamsView(regionCode);
  return {
    ok: true,
    proposal: {
      beforePayload: { ...activeView.activeParams },
      afterPayload: { ...invariantRes.value },
      schemaCheckPassed: true,
      goldenGatePassed: true,
    },
  };
}

function validateAbExperimentProposal(
  regionCode: RegionCode,
  afterPayload: Record<string, unknown>,
  config: AdminGovernanceConfig,
  store: GovernanceStorePort,
  goldenGate: GoldenEvalGatePort,
): ChangeProposalGateResult {
  const activeView = store.getActiveRuntimeParamsView(regionCode);
  const layerKey = typeof afterPayload.layer_key === "string" ? afterPayload.layer_key : "";
  const runningPct =
    layerKey.length > 0 ? store.getRunningLayerTrafficPct(regionCode, layerKey) : 0;

  const invariantRes = validateAbExperimentInvariants(
    afterPayload,
    activeView.activeParams,
    runningPct,
    config.abTrafficMaxPct,
  );
  if (!invariantRes.ok) {
    return invariantRes;
  }

  const gateRes = goldenGate.evaluateCandidateParams(
    regionCode,
    invariantRes.value.treatment_params,
  );
  if (!gateRes.passed) {
    return {
      ok: false,
      errorCode: "GOLDEN_GATE_REJECTED",
      message: `Golden Evaluation Gate rejected experiment treatment_params (${gateRes.reason ?? "regression"})`,
    };
  }

  return {
    ok: true,
    proposal: {
      beforePayload: { active_control_params: activeView.activeParams },
      afterPayload: { ...invariantRes.value },
      schemaCheckPassed: true,
      goldenGatePassed: true,
    },
  };
}

function validateQuotaCompensationProposal(
  afterPayload: Record<string, unknown>,
  config: AdminGovernanceConfig,
): ChangeProposalGateResult {
  const rawSec = afterPayload.compensation_standard_sec;
  if (typeof rawSec === "number" && rawSec > config.compensationMaxSec) {
    return {
      ok: false,
      errorCode: "COMPENSATION_CAP_EXCEEDED",
      message: `Requested compensation ${rawSec} sec exceeds cap ${config.compensationMaxSec} sec`,
    };
  }

  const parsed = QuotaCompensationPayloadSchema.safeParse(afterPayload);
  if (!parsed.success) {
    return {
      ok: false,
      errorCode: "SCHEMA_INVARIANT_VIOLATION",
      message: "Invalid quota compensation payload",
    };
  }

  return {
    ok: true,
    proposal: {
      beforePayload: { masked_account_id: parsed.data.masked_account_id },
      afterPayload: parsed.data,
      schemaCheckPassed: true,
      goldenGatePassed: false,
    },
  };
}

function validateOperationalProposal(
  requestKind: "PROVIDER_ROUTING" | "CLOUD_DEGRADE_SWITCH" | "STATIC_SAMPLE_POST",
  afterPayload: Record<string, unknown>,
): ChangeProposalGateResult {
  const schemaMap = {
    PROVIDER_ROUTING: ProviderRoutingProposalPayloadSchema,
    CLOUD_DEGRADE_SWITCH: CloudDegradeProposalPayloadSchema,
    STATIC_SAMPLE_POST: StaticSamplePostProposalPayloadSchema,
  } as const;

  const parsed = schemaMap[requestKind].safeParse(afterPayload);
  if (!parsed.success) {
    return {
      ok: false,
      errorCode: "SCHEMA_INVARIANT_VIOLATION",
      message: `Invalid ${requestKind} proposal payload`,
    };
  }

  return {
    ok: true,
    proposal: {
      beforePayload: {},
      afterPayload: parsed.data,
      schemaCheckPassed: true,
      goldenGatePassed: false,
    },
  };
}

export function evaluateChangeRequestProposal(
  regionCode: RegionCode,
  payload: SubmitChangeRequestPayload,
  config: AdminGovernanceConfig,
  store: GovernanceStorePort,
  goldenGate: GoldenEvalGatePort,
): ChangeProposalGateResult {
  switch (payload.request_kind) {
    case "RUNTIME_PARAMS":
      return validateRuntimeParamsProposal(regionCode, payload.after_payload, store, goldenGate);
    case "AB_EXPERIMENT":
      return validateAbExperimentProposal(
        regionCode,
        payload.after_payload,
        config,
        store,
        goldenGate,
      );
    case "QUOTA_COMPENSATION":
      return validateQuotaCompensationProposal(payload.after_payload, config);
    case "PROVIDER_ROUTING":
    case "CLOUD_DEGRADE_SWITCH":
    case "STATIC_SAMPLE_POST":
      return validateOperationalProposal(payload.request_kind, payload.after_payload);
  }
}
