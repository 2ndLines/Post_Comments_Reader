import {
  type RegionCode,
  type TestbenchGateId,
  WAIVABLE_GATE_IDS,
  type WaivableGateId,
  type WaiverRecord,
} from "@pcr/contracts";

export const WAIVABLE_GATES_SET: ReadonlySet<TestbenchGateId> = new Set(WAIVABLE_GATE_IDS);
export const MAX_WAIVER_TTL_DAYS = 7;
export const MAX_WAIVER_TTL_MS = MAX_WAIVER_TTL_DAYS * 24 * 60 * 60 * 1000;

export class WaiverForbiddenGateError extends Error {
  readonly statusCode = 400 as const;
  readonly errorCode = "WAIVER_FORBIDDEN_GATE" as const;
  readonly gateId: TestbenchGateId;

  constructor(gateId: TestbenchGateId) {
    super(
      `WAIVER_FORBIDDEN_GATE: gate ${gateId} cannot be waived; only ${WAIVABLE_GATE_IDS.join(", ")} are waivable`,
    );
    this.name = "WaiverForbiddenGateError";
    this.gateId = gateId;
  }
}

export function isGateWaivable(gateId: TestbenchGateId): gateId is WaivableGateId {
  return WAIVABLE_GATES_SET.has(gateId);
}

export function assertGateWaivable(gateId: TestbenchGateId): WaivableGateId {
  if (!isGateWaivable(gateId)) {
    throw new WaiverForbiddenGateError(gateId);
  }
  return gateId;
}

export interface WaiverResolutionResult {
  readonly waived: boolean;
  readonly waiver: WaiverRecord | null;
  readonly expiredUnverified: boolean;
  readonly reason: string | null;
}

function matchesWaiverTarget(
  waiver: WaiverRecord,
  gateId: TestbenchGateId,
  regionCode: RegionCode,
  subjectVersion?: string,
): boolean {
  if (waiver.gate_id !== gateId || waiver.region_code !== regionCode) {
    return false;
  }
  if (subjectVersion !== undefined && waiver.subject_version !== subjectVersion) {
    return false;
  }
  return true;
}

export function resolveActiveGateWaiver(params: {
  readonly waivers: readonly WaiverRecord[];
  readonly gateId: TestbenchGateId;
  readonly regionCode: RegionCode;
  readonly subjectVersion?: string;
  readonly nowEpochMs: number;
}): WaiverResolutionResult {
  if (!isGateWaivable(params.gateId)) {
    return { waived: false, waiver: null, expiredUnverified: false, reason: null };
  }
  if (!Number.isSafeInteger(params.nowEpochMs) || params.nowEpochMs < 0) {
    throw new RangeError("nowEpochMs must be a non-negative safe integer");
  }

  const matching = params.waivers.filter((w) =>
    matchesWaiverTarget(w, params.gateId, params.regionCode, params.subjectVersion),
  );
  const activeApproved = matching.find(
    (w) =>
      w.status === "approved" &&
      Number.isSafeInteger(w.expires_at_epoch_ms) &&
      w.expires_at_epoch_ms > params.nowEpochMs,
  );
  if (activeApproved !== undefined) {
    return {
      waived: true,
      waiver: activeApproved,
      expiredUnverified: false,
      reason: null,
    };
  }

  const expiredUnverified = matching.find(
    (w) =>
      (w.status === "expired" ||
        (w.status === "approved" && w.expires_at_epoch_ms <= params.nowEpochMs)) &&
      w.retest_passed !== true,
  );
  if (expiredUnverified !== undefined) {
    return {
      waived: false,
      waiver: expiredUnverified,
      expiredUnverified: true,
      reason: `Waiver ${expiredUnverified.waiver_id} for ${params.gateId} expired without passing retest`,
    };
  }

  return { waived: false, waiver: null, expiredUnverified: false, reason: null };
}
