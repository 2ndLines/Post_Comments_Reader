import {
  AbExperimentProposalPayloadSchema,
  type RuntimeParams,
  RuntimeParamsSchema,
} from "./contracts.ts";

export type InvariantCheckResult<T> =
  | { ok: true; value: T }
  | { ok: false; errorCode: "SCHEMA_INVARIANT_VIOLATION"; message: string };

export interface ValidatedAbExperimentProposal {
  experiment_name: string;
  layer_key: string;
  traffic_allocation_pct: number;
  control_params: RuntimeParams;
  treatment_params: RuntimeParams;
}

function checkSelectionOrdering(selection: RuntimeParams["selection"]): string | null {
  const validOrdering =
    selection.n_brief >= 1 &&
    selection.n_brief < selection.n_min &&
    selection.n_min <= selection.n_max &&
    selection.n_max < selection.n_deep;
  if (!validOrdering) {
    return "Selection bounds must satisfy 1 <= n_brief < n_min <= n_max < n_deep";
  }
  return null;
}

function checkRerankerInvariants(reranker: RuntimeParams["reranker"]): string | null {
  if (reranker.w_u + reranker.w_d + reranker.w_s <= 0) {
    return "Reranker weights must satisfy w_u + w_d + w_s > 0";
  }
  const validTheta =
    reranker.theta_junk > 0 &&
    reranker.theta_junk < reranker.theta_brief &&
    reranker.theta_brief < 1;
  if (!validTheta) {
    return "Reranker thresholds must satisfy 0 < theta_junk < theta_brief < 1";
  }
  return null;
}

function checkSynthesisInvariants(synthesis: RuntimeParams["synthesis"]): string | null {
  if (synthesis.k_voice < 4) {
    return "Synthesis voice slots must satisfy k_voice >= 4";
  }
  if (synthesis.t_hedge_ms <= 0 || synthesis.t_hedge_ms >= synthesis.t_tts_timeout_ms) {
    return "Synthesis hedge timing must satisfy 0 < t_hedge_ms < t_tts_timeout_ms";
  }
  return null;
}

function checkClientDiskInvariants(clientLimits: RuntimeParams["client_limits"]): string | null {
  const combinedCacheAndDbBytes = clientLimits.audio_lru_max_bytes + clientLimits.db_hwm_bytes;
  if (combinedCacheAndDbBytes >= clientLimits.disk_total_max_bytes) {
    return "Client disk budget must satisfy audio_lru_max_bytes + db_hwm_bytes < disk_total_max_bytes";
  }
  return null;
}

export function validateRuntimeParamsInvariants(
  rawCandidate: unknown,
): InvariantCheckResult<RuntimeParams> {
  const parsed = RuntimeParamsSchema.safeParse(rawCandidate);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const issueSummary = firstIssue
      ? `${firstIssue.path.join(".") || "root"}: ${firstIssue.message}`
      : "Invalid runtime_params schema";
    return {
      ok: false,
      errorCode: "SCHEMA_INVARIANT_VIOLATION",
      message: `Runtime parameters failed schema check (${issueSummary})`,
    };
  }

  const candidate = parsed.data;
  const checks = [
    checkSelectionOrdering(candidate.selection),
    checkRerankerInvariants(candidate.reranker),
    checkSynthesisInvariants(candidate.synthesis),
    checkClientDiskInvariants(candidate.client_limits),
  ];

  for (const failureReason of checks) {
    if (failureReason !== null) {
      return {
        ok: false,
        errorCode: "SCHEMA_INVARIANT_VIOLATION",
        message: failureReason,
      };
    }
  }

  return { ok: true, value: candidate };
}

export function validateAbExperimentInvariants(
  rawProposal: unknown,
  activeControlParams: RuntimeParams,
  runningLayerTrafficPct: number,
  abTrafficMaxPct: number,
): InvariantCheckResult<ValidatedAbExperimentProposal> {
  const parsedProposal = AbExperimentProposalPayloadSchema.safeParse(rawProposal);
  if (!parsedProposal.success) {
    return {
      ok: false,
      errorCode: "SCHEMA_INVARIANT_VIOLATION",
      message: "A/B experiment payload failed strict schema validation",
    };
  }

  const proposal = parsedProposal.data;
  if (proposal.traffic_allocation_pct <= 0 || proposal.traffic_allocation_pct > abTrafficMaxPct) {
    return {
      ok: false,
      errorCode: "SCHEMA_INVARIANT_VIOLATION",
      message: `traffic_allocation_pct must satisfy 0 < pct <= ${abTrafficMaxPct}`,
    };
  }

  if (runningLayerTrafficPct + proposal.traffic_allocation_pct > 100) {
    return {
      ok: false,
      errorCode: "SCHEMA_INVARIANT_VIOLATION",
      message: "Total running traffic allocation in layer_key cannot exceed 100%",
    };
  }

  const controlCheck =
    proposal.control_params !== undefined
      ? validateRuntimeParamsInvariants(proposal.control_params)
      : ({ ok: true, value: activeControlParams } as const);
  if (!controlCheck.ok) {
    return controlCheck;
  }

  const treatmentCheck = validateRuntimeParamsInvariants(proposal.treatment_params);
  if (!treatmentCheck.ok) {
    return treatmentCheck;
  }

  return {
    ok: true,
    value: {
      experiment_name: proposal.experiment_name,
      layer_key: proposal.layer_key,
      traffic_allocation_pct: proposal.traffic_allocation_pct,
      control_params: controlCheck.value,
      treatment_params: treatmentCheck.value,
    },
  };
}
