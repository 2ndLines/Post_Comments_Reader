import crypto from "node:crypto";
import {
  type AdminIncident,
  AdminIncidentSchema,
  type IncidentSeverity,
  IncidentSeveritySchema,
  type IncidentStatus,
  IncidentStatusSchema,
  type RegionCode,
  type RuntimeEmergencyFlagKey,
  RuntimeEmergencyFlagKeySchema,
} from "@pcr/contracts";
import { OpsClosureError } from "./errors.ts";

export interface IncidentClosureRecord {
  readonly incident: AdminIncident;
  readonly linked_compensation_batch_ids: readonly string[];
  readonly source_alert_id: string | null;
  readonly updated_at_epoch_ms: number;
  readonly resolved_at_epoch_ms: number | null;
}

export interface CreateIncidentInput {
  readonly regionCode: RegionCode;
  readonly severity: IncidentSeverity;
  readonly summary: string;
  readonly incidentId?: string | undefined;
  readonly sourceAlertId?: string | undefined;
}

export interface EscalateAlertToIncidentInput {
  readonly alertId: string;
  readonly regionCode: RegionCode;
  readonly severity: IncidentSeverity;
  readonly summary: string;
  readonly triggeredAtEpochMs: number;
  readonly ackSlaSec: number;
  readonly ackedAtEpochMs: number | null;
  readonly incidentId?: string | undefined;
}

export interface IncidentClosureServiceOptions {
  readonly regionCode: RegionCode;
  readonly nowMs?: () => number;
}

interface MutableIncidentState {
  incident: AdminIncident;
  readonly linkedCompensationBatchIds: string[];
  readonly sourceAlertId: string | null;
  updatedAtEpochMs: number;
  resolvedAtEpochMs: number | null;
}

const ALLOWED_TRANSITIONS: Readonly<Record<IncidentStatus, readonly IncidentStatus[]>> = {
  OPEN: ["MITIGATED", "RESOLVED"],
  MITIGATED: ["RESOLVED"],
  RESOLVED: [],
};

function toPublicRecord(state: MutableIncidentState): IncidentClosureRecord {
  return {
    incident: {
      ...state.incident,
      linked_flag_keys: [...state.incident.linked_flag_keys],
    },
    linked_compensation_batch_ids: [...state.linkedCompensationBatchIds],
    source_alert_id: state.sourceAlertId,
    updated_at_epoch_ms: state.updatedAtEpochMs,
    resolved_at_epoch_ms: state.resolvedAtEpochMs,
  };
}

function generateIncidentId(): string {
  return `INC-${crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
}

export class IncidentClosureService {
  readonly #regionCode: RegionCode;
  readonly #nowMs: () => number;
  readonly #incidentsById = new Map<string, MutableIncidentState>();
  readonly #incidentIdByAlertId = new Map<string, string>();

  constructor(options: IncidentClosureServiceOptions) {
    this.#regionCode = options.regionCode;
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  get regionCode(): RegionCode {
    return this.#regionCode;
  }

  createIncident(input: CreateIncidentInput): IncidentClosureRecord {
    this.#assertRegionMatch(input.regionCode);
    const severity = IncidentSeveritySchema.parse(input.severity);
    const trimmedSummary = input.summary.trim();
    if (trimmedSummary.length < 4 || trimmedSummary.length > 500) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Incident summary must be 4..500 chars");
    }
    const incidentId = input.incidentId?.trim() || generateIncidentId();
    if (this.#incidentsById.has(incidentId)) {
      throw new OpsClosureError(409, "REVISION_CONFLICT", `Incident ${incidentId} already exists`);
    }
    const nowEpochMs = this.#nowMs();
    const incident = AdminIncidentSchema.parse({
      incident_id: incidentId,
      region_code: this.#regionCode,
      severity,
      status: "OPEN",
      summary: trimmedSummary,
      linked_flag_keys: [],
      linked_release_id: null,
      created_at_epoch_ms: nowEpochMs,
    });
    const mutable: MutableIncidentState = {
      incident,
      linkedCompensationBatchIds: [],
      sourceAlertId: input.sourceAlertId?.trim() || null,
      updatedAtEpochMs: nowEpochMs,
      resolvedAtEpochMs: null,
    };
    this.#incidentsById.set(incidentId, mutable);
    if (mutable.sourceAlertId !== null) {
      this.#incidentIdByAlertId.set(mutable.sourceAlertId, incidentId);
    }
    return toPublicRecord(mutable);
  }

  escalateAlertToIncident(input: EscalateAlertToIncidentInput): IncidentClosureRecord {
    this.#assertRegionMatch(input.regionCode);
    const existingId = this.#incidentIdByAlertId.get(input.alertId);
    if (existingId !== undefined) {
      const existing = this.#incidentsById.get(existingId);
      if (existing !== undefined) {
        return toPublicRecord(existing);
      }
    }
    if (input.ackedAtEpochMs !== null) {
      throw new OpsClosureError(
        409,
        "REVISION_CONFLICT",
        `Alert ${input.alertId} is already acknowledged and cannot be escalated`,
      );
    }
    if (!Number.isFinite(input.ackSlaSec) || input.ackSlaSec <= 0) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "ackSlaSec must be positive");
    }
    const elapsedSec = (this.#nowMs() - input.triggeredAtEpochMs) / 1_000;
    if (elapsedSec < input.ackSlaSec) {
      throw new OpsClosureError(
        409,
        "REVISION_CONFLICT",
        `Alert ${input.alertId} has not exceeded ack_sla_sec (${input.ackSlaSec}s)`,
      );
    }
    return this.createIncident({
      regionCode: input.regionCode,
      severity: input.severity,
      summary: input.summary,
      incidentId: input.incidentId,
      sourceAlertId: input.alertId,
    });
  }

  transitionStatus(incidentId: string, nextStatus: IncidentStatus): IncidentClosureRecord {
    const parsedNext = IncidentStatusSchema.parse(nextStatus);
    const state = this.#incidentsById.get(incidentId);
    if (!state) {
      throw new OpsClosureError(404, "RESOURCE_NOT_FOUND", `Incident ${incidentId} not found`);
    }
    const allowed = ALLOWED_TRANSITIONS[state.incident.status];
    if (!allowed.includes(parsedNext)) {
      throw new OpsClosureError(
        409,
        "REVISION_CONFLICT",
        `Cannot transition incident ${incidentId} from ${state.incident.status} to ${parsedNext}`,
      );
    }
    const nowEpochMs = this.#nowMs();
    state.incident = AdminIncidentSchema.parse({
      ...state.incident,
      status: parsedNext,
    });
    state.updatedAtEpochMs = nowEpochMs;
    if (parsedNext === "RESOLVED") {
      state.resolvedAtEpochMs = nowEpochMs;
    }
    return toPublicRecord(state);
  }

  linkFlagKey(incidentId: string, flagKey: RuntimeEmergencyFlagKey): IncidentClosureRecord | null {
    const parsedFlag = RuntimeEmergencyFlagKeySchema.parse(flagKey);
    const state = this.#incidentsById.get(incidentId);
    if (!state) {
      return null;
    }
    if (!state.incident.linked_flag_keys.includes(parsedFlag)) {
      state.incident = AdminIncidentSchema.parse({
        ...state.incident,
        linked_flag_keys: [...state.incident.linked_flag_keys, parsedFlag],
      });
      state.updatedAtEpochMs = this.#nowMs();
    }
    return toPublicRecord(state);
  }

  linkReleaseId(incidentId: string, releaseId: string): IncidentClosureRecord | null {
    const state = this.#incidentsById.get(incidentId);
    if (!state) {
      return null;
    }
    state.incident = AdminIncidentSchema.parse({
      ...state.incident,
      linked_release_id: releaseId,
    });
    state.updatedAtEpochMs = this.#nowMs();
    return toPublicRecord(state);
  }

  linkCompensationBatchId(incidentId: string, batchId: string): IncidentClosureRecord | null {
    const state = this.#incidentsById.get(incidentId);
    if (!state) {
      return null;
    }
    if (!state.linkedCompensationBatchIds.includes(batchId)) {
      state.linkedCompensationBatchIds.push(batchId);
      state.updatedAtEpochMs = this.#nowMs();
    }
    return toPublicRecord(state);
  }

  getIncident(incidentId: string): IncidentClosureRecord | null {
    const state = this.#incidentsById.get(incidentId);
    return state ? toPublicRecord(state) : null;
  }

  listIncidents(): readonly IncidentClosureRecord[] {
    return Array.from(this.#incidentsById.values(), toPublicRecord).sort(
      (a, b) => b.incident.created_at_epoch_ms - a.incident.created_at_epoch_ms,
    );
  }

  #assertRegionMatch(regionCode: RegionCode): void {
    if (regionCode !== this.#regionCode) {
      throw new OpsClosureError(
        403,
        "ADMIN_REGION_MISMATCH",
        `Incident region ${regionCode} does not match ${this.#regionCode}`,
      );
    }
  }
}
