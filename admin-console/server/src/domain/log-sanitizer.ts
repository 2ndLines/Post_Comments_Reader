import type { RawExceptionLogSource } from "../ports/index.ts";
import {
  type RegionCode,
  type SanitizedExceptionRecord,
  SanitizedExceptionRecordSchema,
  type SanitizedLogExport,
  SanitizedLogExportSchema,
  type StackFrame,
} from "./contracts.ts";

const SAFE_MODULE_FILE_PATTERN = /^[A-Za-z0-9_./-]+$/;
const SAFE_SYMBOL_CHARS_PATTERN = /[^A-Za-z0-9_.<>:$[\]-]/g;
const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const SAFE_ERROR_CODE_PATTERN = /^[A-Z0-9_]+$/;
const SAFE_VERSION_PATTERN = /^[A-Za-z0-9_.-]+$/;

function sanitizeModuleFilePath(rawModuleFile: string): string | null {
  const withoutProtocol = rawModuleFile
    .replace(/^https?:\/\/[^/]+\/?/i, "")
    .replace(/^file:\/\/\/?/i, "");
  const queryIdx = withoutProtocol.indexOf("?");
  const withoutQuery = queryIdx >= 0 ? withoutProtocol.slice(0, queryIdx) : withoutProtocol;
  const hashIdx = withoutQuery.indexOf("#");
  const trimmedPath = (hashIdx >= 0 ? withoutQuery.slice(0, hashIdx) : withoutQuery).trim();

  if (trimmedPath.length === 0 || !SAFE_MODULE_FILE_PATTERN.test(trimmedPath)) {
    return null;
  }
  return trimmedPath;
}

function sanitizeStackFrame(rawFrame: {
  module_file: string;
  line_number: number;
  symbol_name: string;
}): StackFrame | null {
  const cleanModuleFile = sanitizeModuleFilePath(rawFrame.module_file);
  if (cleanModuleFile === null) {
    return null;
  }
  const cleanSymbol = rawFrame.symbol_name.replace(SAFE_SYMBOL_CHARS_PATTERN, "_").slice(0, 128);
  const symbolName = cleanSymbol.length > 0 ? cleanSymbol : "anonymous_fn";
  const lineNumber = Math.max(1, Math.trunc(rawFrame.line_number));

  return {
    module_file: cleanModuleFile,
    line_number: lineNumber,
    symbol_name: symbolName,
  };
}

export function sanitizeExceptionRecord(
  rawRecord: RawExceptionLogSource,
): SanitizedExceptionRecord | null {
  if (
    !SAFE_IDENTIFIER_PATTERN.test(rawRecord.event_id) ||
    !SAFE_IDENTIFIER_PATTERN.test(rawRecord.ephemeral_task_id) ||
    !SAFE_ERROR_CODE_PATTERN.test(rawRecord.error_code) ||
    !SAFE_VERSION_PATTERN.test(rawRecord.service_version)
  ) {
    return null;
  }

  const stackFrames: StackFrame[] = [];
  for (const frame of rawRecord.stack_frames.slice(0, 32)) {
    const cleanFrame = sanitizeStackFrame(frame);
    if (cleanFrame !== null) {
      stackFrames.push(cleanFrame);
    }
  }

  const candidate: SanitizedExceptionRecord = {
    event_id: rawRecord.event_id.slice(0, 64),
    occurred_at_epoch_ms: Math.max(0, Math.trunc(rawRecord.occurred_at_epoch_ms)),
    region_code: rawRecord.region_code,
    service_name: rawRecord.service_name,
    service_version: rawRecord.service_version.slice(0, 32),
    ephemeral_task_id: rawRecord.ephemeral_task_id.slice(0, 64),
    error_code: rawRecord.error_code,
    status_code: Math.min(599, Math.max(100, Math.trunc(rawRecord.status_code))),
    elapsed_ms: Math.max(0, Math.trunc(rawRecord.elapsed_ms)),
    stack_frames: stackFrames,
  };

  const verified = SanitizedExceptionRecordSchema.safeParse(candidate);
  return verified.success ? verified.data : null;
}

export function sanitizeExceptionRecords(
  rawRecords: readonly RawExceptionLogSource[],
): SanitizedExceptionRecord[] {
  const sanitizedList: SanitizedExceptionRecord[] = [];
  for (const rawItem of rawRecords) {
    const cleanItem = sanitizeExceptionRecord(rawItem);
    if (cleanItem !== null) {
      sanitizedList.push(cleanItem);
    }
  }
  return sanitizedList;
}

export interface BuildSanitizedExportParams {
  exportId: string;
  regionCode: RegionCode;
  exportedAtEpochMs: number;
  exportedByAdminId: string;
  rawRecords: readonly RawExceptionLogSource[];
  logExportMaxCount: number;
  logExportMaxBytes: number;
}

export type SanitizedExportResult =
  | { ok: true; envelope: SanitizedLogExport }
  | { ok: false; errorCode: "EXPORT_LIMIT_EXCEEDED"; message: string };

function computeStableEnvelopeWithByteSize(
  baseEnvelope: Omit<SanitizedLogExport, "payload_size_bytes">,
): SanitizedLogExport {
  let estimatedBytes = Buffer.byteLength(
    JSON.stringify({ ...baseEnvelope, payload_size_bytes: 0 }),
    "utf8",
  );
  let candidate: SanitizedLogExport = {
    ...baseEnvelope,
    payload_size_bytes: estimatedBytes,
  };
  estimatedBytes = Buffer.byteLength(JSON.stringify(candidate), "utf8");
  candidate = {
    ...baseEnvelope,
    payload_size_bytes: estimatedBytes,
  };
  return candidate;
}

export function buildSanitizedLogExport(params: BuildSanitizedExportParams): SanitizedExportResult {
  const records = sanitizeExceptionRecords(params.rawRecords);
  if (records.length > params.logExportMaxCount) {
    return {
      ok: false,
      errorCode: "EXPORT_LIMIT_EXCEEDED",
      message: `Export record count ${records.length} exceeds max limit ${params.logExportMaxCount}`,
    };
  }

  const envelope = computeStableEnvelopeWithByteSize({
    export_id: params.exportId,
    region_code: params.regionCode,
    exported_at_epoch_ms: params.exportedAtEpochMs,
    exported_by_admin_id: params.exportedByAdminId,
    record_count: records.length,
    records,
  });

  if (envelope.payload_size_bytes > params.logExportMaxBytes) {
    return {
      ok: false,
      errorCode: "EXPORT_LIMIT_EXCEEDED",
      message: `Export payload size ${envelope.payload_size_bytes} bytes exceeds max limit ${params.logExportMaxBytes} bytes`,
    };
  }

  const validatedEnvelope = SanitizedLogExportSchema.parse(envelope);
  return { ok: true, envelope: validatedEnvelope };
}
