import crypto from "node:crypto";
import {
  type ClientComplaintItem,
  ClientComplaintItemSchema,
  ClientComplaintSubmitRequestSchema,
  type ClientComplaintsListResponse,
  ClientComplaintsListResponseSchema,
  type ComplianceComplaintStatus as ClientComplianceComplaintStatus,
  type ComplianceComplaintCategory,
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

export interface SubmitClientComplaintInput {
  readonly userId: string;
  readonly category: ComplianceComplaintCategory;
  readonly taskId?: string | undefined;
  readonly description?: string | undefined;
  readonly contentSha256?: string | undefined;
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

interface ClientComplaintMetadata {
  ownerUserId: string | null;
  readonly category: ComplianceComplaintCategory;
  readonly taskId: string | null;
  inReview: boolean;
  resolutionSummary: string | null;
  updatedAtEpochMs: number;
}

function resolutionSummaryForAction(action: ComplianceResolutionAction): string {
  if (action === "TAKEDOWN_PUBLIC_CACHE") {
    return "已核实并下架相关公共缓存内容。";
  }
  return "经核查未发现违规，投诉已办结。";
}

function mapInternalStatusToClientStatus(
  record: CnComplianceComplaintRecord,
  meta: ClientComplaintMetadata,
): ClientComplianceComplaintStatus {
  if (record.status === "RESOLVED") {
    return "RESOLVED";
  }
  return meta.inReview ? "IN_REVIEW" : "RECEIVED";
}

function resolveClientContentHash(
  providedHash: string | undefined,
  complaintId: string,
  taskId: string | null,
): string {
  const trimmed = providedHash?.trim().toLowerCase();
  if (trimmed && Sha256HexSchema.safeParse(trimmed).success) {
    return trimmed;
  }
  const seed = taskId ? `cn-complaint-task:${taskId}` : `cn-complaint:${complaintId}`;
  return crypto.createHash("sha256").update(seed, "utf8").digest("hex");
}

export class CnComplianceComplaintsService {
  readonly #regionCode: RegionCode;
  readonly #cacheDenylistService: PublicCacheDenylistService;
  readonly #nowMs: () => number;
  readonly #complaints = new Map<string, CnComplianceComplaintRecord>();
  readonly #clientMeta = new Map<string, ClientComplaintMetadata>();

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

  submitClientComplaint(input: SubmitClientComplaintInput): ClientComplaintItem {
    this.#assertClientCnRegionOnly();
    const userId = input.userId.trim();
    if (userId.length === 0) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Complaint submitter identity is required");
    }
    const parsed = ClientComplaintSubmitRequestSchema.safeParse({
      category: input.category,
      ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
    });
    if (!parsed.success) {
      throw new OpsClosureError(400, "INVALID_PAYLOAD", "Invalid complaint submission payload");
    }

    const complaintId = `cmp_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
    const taskId = parsed.data.task_id ?? null;
    const nowEpochMs = this.#nowMs();
    const contentSha256 = resolveClientContentHash(input.contentSha256, complaintId, taskId);

    const record: CnComplianceComplaintRecord = {
      complaint_id: complaintId,
      record_id: complaintId,
      region_code: "CN-Region",
      category: parsed.data.category,
      content_sha256: contentSha256,
      status: "OPEN",
      decision: "QUEUED_FOR_REVIEW",
      resolution_action: null,
      resolved_by_admin_id: null,
      resolved_at_epoch_ms: null,
      created_at_epoch_ms: nowEpochMs,
    };
    this.#complaints.set(complaintId, record);
    const meta: ClientComplaintMetadata = {
      ownerUserId: userId,
      category: parsed.data.category,
      taskId,
      inReview: false,
      resolutionSummary: null,
      updatedAtEpochMs: nowEpochMs,
    };
    this.#clientMeta.set(complaintId, meta);
    return this.#toClientComplaintItem(record, meta);
  }

  listClientComplaints(userId: string): ClientComplaintsListResponse {
    this.#assertClientCnRegionOnly();
    const normalizedUserId = userId.trim();
    const items: ClientComplaintItem[] = [];
    for (const [complaintId, meta] of this.#clientMeta.entries()) {
      if (meta.ownerUserId !== normalizedUserId) {
        continue;
      }
      const record = this.#complaints.get(complaintId);
      if (!record) {
        continue;
      }
      items.push(this.#toClientComplaintItem(record, meta));
    }
    items.sort(
      (a, b) =>
        b.submitted_at_epoch_ms - a.submitted_at_epoch_ms ||
        b.complaint_id.localeCompare(a.complaint_id),
    );
    return ClientComplaintsListResponseSchema.parse({ items });
  }

  markComplaintInReview(complaintId: string): ClientComplaintItem {
    this.#assertCnRegionOnly();
    const record = this.#complaints.get(complaintId);
    const meta = this.#clientMeta.get(complaintId);
    if (!record || !meta) {
      throw new OpsClosureError(
        404,
        "RESOURCE_NOT_FOUND",
        `Compliance complaint ${complaintId} not found`,
      );
    }
    if (record.status !== "OPEN") {
      throw new OpsClosureError(
        409,
        "REVISION_CONFLICT",
        `Compliance complaint ${complaintId} is already ${record.status}`,
      );
    }
    meta.inReview = true;
    meta.updatedAtEpochMs = this.#nowMs();
    return this.#toClientComplaintItem(record, meta);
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

    const resolvedAtEpochMs = this.#nowMs();
    const updated: CnComplianceComplaintRecord = {
      ...existing,
      status: "RESOLVED",
      decision: input.resolutionAction,
      resolution_action: input.resolutionAction,
      resolved_by_admin_id: input.resolvedByAdminId,
      resolved_at_epoch_ms: resolvedAtEpochMs,
    };
    this.#complaints.set(existing.complaint_id, updated);

    const meta = this.#clientMeta.get(existing.complaint_id);
    if (meta) {
      meta.inReview = false;
      meta.resolutionSummary = resolutionSummaryForAction(input.resolutionAction);
      meta.updatedAtEpochMs = resolvedAtEpochMs;
    }

    return { complaint: { ...updated }, denylistEntry };
  }

  anonymizeForErasedAccount(userId: string): number {
    const normalizedUserId = userId.trim();
    if (normalizedUserId.length === 0) {
      return 0;
    }
    let anonymized = 0;
    for (const meta of this.#clientMeta.values()) {
      if (meta.ownerUserId === normalizedUserId) {
        meta.ownerUserId = null;
        anonymized += 1;
      }
    }
    return anonymized;
  }

  #toClientComplaintItem(
    record: CnComplianceComplaintRecord,
    meta: ClientComplaintMetadata,
  ): ClientComplaintItem {
    return ClientComplaintItemSchema.parse({
      complaint_id: record.complaint_id,
      category: meta.category,
      task_id: meta.taskId,
      status: mapInternalStatusToClientStatus(record, meta),
      resolution_summary: meta.resolutionSummary,
      submitted_at_epoch_ms: record.created_at_epoch_ms,
      updated_at_epoch_ms: meta.updatedAtEpochMs,
    });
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

  #assertClientCnRegionOnly(): void {
    if (this.#regionCode !== "CN-Region") {
      throw new OpsClosureError(
        403,
        "COMPLAINT_NOT_SUPPORTED_IN_REGION",
        "Compliance complaints are available in CN-Region only",
      );
    }
  }
}
