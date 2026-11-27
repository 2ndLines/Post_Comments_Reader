import crypto from "node:crypto";
import {
  type PublicCacheDenylistEntry,
  type PublicCacheDenylistReason,
  type RegionCode,
  Sha256HexSchema,
} from "@pcr/contracts";
import type { PublicCacheDenylistService } from "./cache-denylist.ts";
import { OpsClosureError } from "./errors.ts";

export type ComplianceComplaintStatus = "OPEN" | "RESOLVED";
export type ComplianceResolutionAction = "TAKEDOWN_PUBLIC_CACHE" | "DISMISSED_NO_VIOLATION";

export interface CnComplianceComplaintRecord {
  readonly complaint_id: string;
  readonly record_id: string;
  readonly region_code: "CN-Region";
  readonly category: string;
  readonly content_sha256: string;
  readonly status: ComplianceComplaintStatus;
  readonly decision: string;
  readonly resolution_action: ComplianceResolutionAction | null;
  readonly resolved_by_admin_id: string | null;
  readonly resolved_at_epoch_ms: number | null;
  readonly created_at_epoch_ms: number;
}

export interface SubmitCnComplaintInput {
  readonly complaintId?: string | undefined;
  readonly category: string;
  readonly contentSha256: string;
  readonly createdAtEpochMs?: number | undefined;
}

export interface ResolveCnComplaintInput {
  readonly complaintId: string;
  readonly resolutionAction: ComplianceResolutionAction;
  readonly resolvedByAdminId: string;
  readonly denylistReasonCode?: PublicCacheDenylistReason | undefined;
}

export interface ResolveCnComplaintOutcome {
  readonly complaint: CnComplianceComplaintRecord;
  readonly denylistEntry: PublicCacheDenylistEntry | null;
}

export interface CnComplianceComplaintsServiceOptions {
  readonly regionCode: RegionCode;
  readonly cacheDenylistService: PublicCacheDenylistService;
  readonly initialComplaints?: readonly SubmitCnComplaintInput[];
  readonly nowMs?: () => number;
}

export class CnComplianceComplaintsService {
  readonly #regionCode: RegionCode;
  readonly #cacheDenylistService: PublicCacheDenylistService;
  readonly #nowMs: () => number;
  readonly #complaints = new Map<string, CnComplianceComplaintRecord>();

  constructor(options: CnComplianceComplaintsServiceOptions) {
    this.#regionCode = options.regionCode;
    this.#cacheDenylistService = options.cacheDenylistService;
    this.#nowMs = options.nowMs ?? (() => Date.now());

    if (this.#regionCode === "CN-Region") {
      for (const item of options.initialComplaints ?? []) {
        this.submitComplaint(item);
      }
    }
  }

  submitComplaint(input: SubmitCnComplaintInput): CnComplianceComplaintRecord {
    this.#assertCnRegionOnly();
    const normalizedHash = input.contentSha256.trim().toLowerCase();
    if (!Sha256HexSchema.safeParse(normalizedHash).success) {
      throw new OpsClosureError(
        400,
        "INVALID_PAYLOAD",
        "Complaint content_sha256 must be a valid SHA-256 hex digest",
      );
    }
    const category = input.category.trim();
    if (category.length === 0 || category.length > 128) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Complaint category is invalid");
    }
    const complaintId =
      input.complaintId?.trim() || `cmp_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
    if (this.#complaints.has(complaintId)) {
      throw new OpsClosureError(
        409,
        "REVISION_CONFLICT",
        `Complaint ${complaintId} already exists`,
      );
    }
    const record: CnComplianceComplaintRecord = {
      complaint_id: complaintId,
      record_id: complaintId,
      region_code: "CN-Region",
      category,
      content_sha256: normalizedHash,
      status: "OPEN",
      decision: "QUEUED_FOR_REVIEW",
      resolution_action: null,
      resolved_by_admin_id: null,
      resolved_at_epoch_ms: null,
      created_at_epoch_ms: input.createdAtEpochMs ?? this.#nowMs(),
    };
    this.#complaints.set(complaintId, record);
    return { ...record };
  }

  listComplaints(): readonly CnComplianceComplaintRecord[] {
    this.#assertCnRegionOnly();
    return Array.from(this.#complaints.values(), (row) => ({ ...row })).sort(
      (a, b) => b.created_at_epoch_ms - a.created_at_epoch_ms,
    );
  }

  async resolveComplaint(input: ResolveCnComplaintInput): Promise<ResolveCnComplaintOutcome> {
    this.#assertCnRegionOnly();
    const existing = this.#complaints.get(input.complaintId);
    if (!existing) {
      throw new OpsClosureError(
        404,
        "RESOURCE_NOT_FOUND",
        `Compliance complaint ${input.complaintId} not found`,
      );
    }
    if (existing.status !== "OPEN") {
      throw new OpsClosureError(
        409,
        "REVISION_CONFLICT",
        `Compliance complaint ${input.complaintId} is already ${existing.status}`,
      );
    }

    let denylistEntry: PublicCacheDenylistEntry | null = null;
    if (input.resolutionAction === "TAKEDOWN_PUBLIC_CACHE") {
      const outcome = await this.#cacheDenylistService.addEntry({
        region_code: "CN-Region",
        content_sha256: existing.content_sha256,
        reason_code: input.denylistReasonCode ?? "COMPLIANCE_TAKEDOWN",
      });
      denylistEntry = outcome.entry;
    }

    const updated: CnComplianceComplaintRecord = {
      ...existing,
      status: "RESOLVED",
      decision: input.resolutionAction,
      resolution_action: input.resolutionAction,
      resolved_by_admin_id: input.resolvedByAdminId,
      resolved_at_epoch_ms: this.#nowMs(),
    };
    this.#complaints.set(existing.complaint_id, updated);
    return { complaint: { ...updated }, denylistEntry };
  }

  #assertCnRegionOnly(): void {
    if (this.#regionCode !== "CN-Region") {
      throw new OpsClosureError(
        403,
        "ADMIN_REGION_MISMATCH",
        "CN compliance complaints queue is strictly restricted to CN-Region",
      );
    }
  }
}
