import crypto from "node:crypto";
import {
  type RegionCode,
  TestbenchGateIdSchema,
  WAIVABLE_GATE_IDS,
  type WaivableGateId,
  WaivableGateIdSchema,
  WaiverCreateRequestSchema,
  type WaiverRecord,
  type WaiverStatus,
} from "@pcr/contracts";
import type { TestbenchStorePorts } from "../store/ports.ts";

export const MAX_WAIVER_TTL_HOURS = 168;
const HOURS_TO_MS = 3600 * 1000;
const WAIVABLE_SET: ReadonlySet<string> = new Set(WAIVABLE_GATE_IDS);

export class WaiverPolicyError extends Error {
  readonly statusCode: 400 | 403 | 404 | 409;
  readonly errorCode: string;

  constructor(statusCode: 400 | 403 | 404 | 409, errorCode: string, message: string) {
    super(message);
    this.name = "WaiverPolicyError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface WaiverEffectiveView extends WaiverRecord {
  readonly effective_status: WaiverStatus | "expired_unverified";
  readonly blocks_new_release: boolean;
}

export interface ReleaseWaiverGateStatus {
  readonly release_blocked: boolean;
  readonly active_waivers: readonly WaiverEffectiveView[];
  readonly expired_unverified_waivers: readonly WaiverEffectiveView[];
  readonly block_reasons: readonly string[];
}

export function assertGateIsWaivable(rawGateId: unknown): WaivableGateId {
  const gateParsed = TestbenchGateIdSchema.safeParse(rawGateId);
  if (gateParsed.success && !WAIVABLE_SET.has(gateParsed.data)) {
    throw new WaiverPolicyError(
      400,
      "WAIVER_FORBIDDEN_GATE",
      `Gate ${gateParsed.data} is strictly non-waivable; only ${WAIVABLE_GATE_IDS.join(", ")} may be waived`,
    );
  }
  const waivableParsed = WaivableGateIdSchema.safeParse(rawGateId);
  if (!waivableParsed.success) {
    throw new WaiverPolicyError(
      400,
      "INVALID_PAYLOAD",
      `Invalid gate_id for waiver request: ${String(rawGateId ?? "")}`,
    );
  }
  return waivableParsed.data;
}

export function resolveWaiverEffectiveView(
  waiver: WaiverRecord,
  nowEpochMs: number,
): WaiverEffectiveView {
  if (!Number.isSafeInteger(nowEpochMs) || nowEpochMs < 0) {
    throw new RangeError("nowEpochMs must be a non-negative safe integer");
  }
  const isPastExpiry = nowEpochMs >= waiver.expires_at_epoch_ms;
  if (waiver.status === "retest_passed") {
    return { ...waiver, effective_status: "retest_passed", blocks_new_release: false };
  }
  if (waiver.status === "retest_failed") {
    return { ...waiver, effective_status: "retest_failed", blocks_new_release: true };
  }
  if (waiver.status === "expired" || (waiver.status === "approved" && isPastExpiry)) {
    return { ...waiver, effective_status: "expired_unverified", blocks_new_release: true };
  }
  return { ...waiver, effective_status: waiver.status, blocks_new_release: false };
}

export async function createControlledWaiver(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly rawPayload: unknown;
  readonly actorId: string;
}): Promise<WaiverRecord> {
  if (
    typeof params.rawPayload === "object" &&
    params.rawPayload !== null &&
    !Array.isArray(params.rawPayload)
  ) {
    const rec = params.rawPayload as Record<string, unknown>;
    assertGateIsWaivable(rec.gate_id);
  }

  const validated = WaiverCreateRequestSchema.safeParse(params.rawPayload);
  if (!validated.success) {
    const issue = validated.error.issues[0]?.message ?? "Invalid waiver request payload";
    throw new WaiverPolicyError(400, "INVALID_PAYLOAD", issue);
  }

  const req = validated.data;
  if (
    !Number.isSafeInteger(req.ttl_hours) ||
    req.ttl_hours < 1 ||
    req.ttl_hours > MAX_WAIVER_TTL_HOURS
  ) {
    throw new WaiverPolicyError(
      400,
      "WAIVER_TTL_EXCEEDED",
      `Waiver ttl_hours must be between 1 and ${MAX_WAIVER_TTL_HOURS} hours (7 days)`,
    );
  }

  const nowEpochMs = params.nowMs();
  if (!Number.isSafeInteger(nowEpochMs) || nowEpochMs < 0) {
    throw new RangeError("Clock nowMs() must return a non-negative safe integer");
  }

  const record: WaiverRecord = {
    waiver_id: `wv_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
    gate_id: req.gate_id,
    subject_version: req.subject_version,
    region_code: req.region_code,
    status: "pending",
    reason: req.reason,
    impact_assessment: req.impact_assessment,
    remediation_plan: req.remediation_plan,
    requested_by: params.actorId || req.requested_by,
    approved_by: null,
    retest_run_id: null,
    retest_passed: null,
    created_at_epoch_ms: nowEpochMs,
    expires_at_epoch_ms: nowEpochMs + req.ttl_hours * HOURS_TO_MS,
  };

  return params.store.waivers.create(record);
}

export async function decideControlledWaiver(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly waiverId: string;
  readonly decision: "approve" | "reject";
  readonly approverId: string;
}): Promise<WaiverRecord> {
  const existing = await params.store.waivers.getById(params.waiverId);
  if (existing === null) {
    throw new WaiverPolicyError(404, "RESOURCE_NOT_FOUND", "Waiver not found");
  }
  if (existing.status !== "pending") {
    throw new WaiverPolicyError(
      409,
      "WAIVER_ALREADY_DECIDED",
      `Waiver ${existing.waiver_id} is in status ${existing.status}`,
    );
  }
  const nowEpochMs = params.nowMs();
  if (nowEpochMs >= existing.expires_at_epoch_ms) {
    await params.store.waivers.update(existing.waiver_id, { status: "expired" });
    throw new WaiverPolicyError(
      409,
      "WAIVER_EXPIRED",
      `Waiver ${existing.waiver_id} expired before approval`,
    );
  }

  const nextStatus: WaiverStatus = params.decision === "approve" ? "approved" : "rejected";
  const updated = await params.store.waivers.update(existing.waiver_id, {
    status: nextStatus,
    approved_by: params.approverId,
  });
  if (updated === null) {
    throw new WaiverPolicyError(404, "RESOURCE_NOT_FOUND", "Waiver not found");
  }
  return updated;
}

export async function recordWaiverRetest(params: {
  readonly store: TestbenchStorePorts;
  readonly waiverId: string;
  readonly retestRunId: string;
  readonly retestPassed: boolean;
}): Promise<WaiverRecord> {
  const existing = await params.store.waivers.getById(params.waiverId);
  if (existing === null) {
    throw new WaiverPolicyError(404, "RESOURCE_NOT_FOUND", "Waiver not found");
  }
  const updated = await params.store.waivers.update(params.waiverId, {
    retest_run_id: params.retestRunId,
    retest_passed: params.retestPassed,
    status: params.retestPassed ? "retest_passed" : "retest_failed",
  });
  if (updated === null) {
    throw new WaiverPolicyError(404, "RESOURCE_NOT_FOUND", "Waiver not found");
  }
  return updated;
}

export async function evaluateReleaseWaivers(params: {
  readonly store: TestbenchStorePorts;
  readonly nowMs: () => number;
  readonly regionCode: RegionCode;
  readonly subjectVersion?: string;
}): Promise<ReleaseWaiverGateStatus> {
  const nowEpochMs = params.nowMs();
  const waivers = await params.store.waivers.list({ regionCode: params.regionCode });
  const scoped = waivers.filter((item) =>
    params.subjectVersion ? item.subject_version === params.subjectVersion : true,
  );
  const views = scoped.map((item) => resolveWaiverEffectiveView(item, nowEpochMs));
  const activeWaivers = views.filter((view) => view.effective_status === "approved");
  const expiredUnverified = views.filter((view) => view.blocks_new_release);
  const blockReasons = expiredUnverified.map(
    (view) =>
      `Waiver ${view.waiver_id} (${view.gate_id}) for ${view.subject_version} is ${view.effective_status}`,
  );
  return {
    release_blocked: expiredUnverified.length > 0,
    active_waivers: activeWaivers,
    expired_unverified_waivers: expiredUnverified,
    block_reasons: blockReasons,
  };
}
