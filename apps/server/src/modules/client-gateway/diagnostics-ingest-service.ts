import {
  type ClientDiagnosticEventItem,
  ClientDiagnosticsBatchRequestSchema,
  type ClientDiagnosticsBatchResponse,
  ClientDiagnosticsBatchResponseSchema,
  type DiagnosticEventKind,
  type RegionCode,
  RegionCodeSchema,
} from "@pcr/contracts";
import { ClientGatewayError } from "./types.ts";

const MAX_DISTINCT_RESULT_CODES_PER_REGION = 200;

const FORBIDDEN_DIAGNOSTIC_MARKERS = [
  "http://",
  "https://",
  "cookie",
  "bearer ",
  "@",
  "\n",
  "\r",
] as const;

type ProgressBucketKey = "25" | "50" | "75" | "100";
type PlaybackSourceKey = "CLOUD_TTS" | "LOCAL_TTS";

export interface DiagnosticsRegionMetricsSnapshot {
  readonly regionCode: RegionCode;
  readonly totalEvents: number;
  readonly countsByKind: Readonly<Record<DiagnosticEventKind, number>>;
  readonly countsByResultCode: Readonly<Record<string, number>>;
  readonly countsByPlaybackSource: Readonly<Record<PlaybackSourceKey, number>>;
  readonly countsByProgressBucket: Readonly<Record<ProgressBucketKey, number>>;
  readonly totalCaptureDurationMs: number;
  readonly captureDurationSamples: number;
}

interface MutableRegionMetrics {
  totalEvents: number;
  countsByKind: Record<DiagnosticEventKind, number>;
  countsByResultCode: Map<string, number>;
  countsByPlaybackSource: Record<PlaybackSourceKey, number>;
  countsByProgressBucket: Record<ProgressBucketKey, number>;
  totalCaptureDurationMs: number;
  captureDurationSamples: number;
}

function createEmptyRegionMetrics(): MutableRegionMetrics {
  return {
    totalEvents: 0,
    countsByKind: {
      CAPTURE_RESULT: 0,
      INTEGRITY_RESULT: 0,
      PLAYBACK_PROGRESS: 0,
      FALLBACK: 0,
    },
    countsByResultCode: new Map<string, number>(),
    countsByPlaybackSource: {
      CLOUD_TTS: 0,
      LOCAL_TTS: 0,
    },
    countsByProgressBucket: {
      "25": 0,
      "50": 0,
      "75": 0,
      "100": 0,
    },
    totalCaptureDurationMs: 0,
    captureDurationSamples: 0,
  };
}

function containsForbiddenContentMarker(value: string): boolean {
  const lowered = value.toLowerCase();
  for (const marker of FORBIDDEN_DIAGNOSTIC_MARKERS) {
    if (lowered.includes(marker)) {
      return true;
    }
  }
  return false;
}

function assertSafeOptionalNonNegativeInt(value: number | undefined, fieldName: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new ClientGatewayError(400, "INVALID_PAYLOAD", `Invalid ${fieldName} value`);
  }
}

function assertSafeEventTokens(event: ClientDiagnosticEventItem): void {
  const candidates: readonly (string | undefined)[] = [
    event.event_id,
    event.result_code,
    event.site_rule_id,
    event.ephemeral_task_id,
  ];
  for (const token of candidates) {
    if (token !== undefined && containsForbiddenContentMarker(token)) {
      throw new ClientGatewayError(
        400,
        "INVALID_PAYLOAD",
        "Diagnostic event contains forbidden content markers",
      );
    }
  }
}

function assertSafeEventContent(event: ClientDiagnosticEventItem): void {
  assertSafeEventTokens(event);
  assertSafeOptionalNonNegativeInt(event.occurred_at_epoch_ms, "occurred_at_epoch_ms");
  assertSafeOptionalNonNegativeInt(event.duration_ms, "duration_ms");
  assertSafeOptionalNonNegativeInt(event.unit_seq, "unit_seq");
}

function recordResultCodeCount(counts: Map<string, number>, resultCode: string): void {
  const existing = counts.get(resultCode);
  if (existing !== undefined) {
    counts.set(resultCode, existing + 1);
    return;
  }
  if (counts.size < MAX_DISTINCT_RESULT_CODES_PER_REGION) {
    counts.set(resultCode, 1);
    return;
  }
  counts.set("OTHER", (counts.get("OTHER") ?? 0) + 1);
}

function applyEventToMetrics(
  metrics: MutableRegionMetrics,
  event: ClientDiagnosticEventItem,
): void {
  metrics.totalEvents += 1;
  metrics.countsByKind[event.kind] += 1;
  recordResultCodeCount(metrics.countsByResultCode, event.result_code);

  if (event.playback_source !== undefined) {
    metrics.countsByPlaybackSource[event.playback_source] += 1;
  }
  if (event.progress_bucket_pct !== undefined) {
    metrics.countsByProgressBucket[event.progress_bucket_pct] += 1;
  }
  if (event.kind === "CAPTURE_RESULT" && event.duration_ms !== undefined) {
    metrics.totalCaptureDurationMs += event.duration_ms;
    metrics.captureDurationSamples += 1;
  }
}

function snapshotRegionMetrics(
  regionCode: RegionCode,
  metrics: MutableRegionMetrics,
): DiagnosticsRegionMetricsSnapshot {
  return {
    regionCode,
    totalEvents: metrics.totalEvents,
    countsByKind: { ...metrics.countsByKind },
    countsByResultCode: Object.fromEntries(metrics.countsByResultCode.entries()),
    countsByPlaybackSource: { ...metrics.countsByPlaybackSource },
    countsByProgressBucket: { ...metrics.countsByProgressBucket },
    totalCaptureDurationMs: metrics.totalCaptureDurationMs,
    captureDurationSamples: metrics.captureDurationSamples,
  };
}

/**
 * Ingests content-free whitelisted client diagnostic batches and aggregates strictly by region
 * and event kind without persisting raw event logs or user content (PRD IOS-DIAG-01..03).
 */
export class DiagnosticsIngestService {
  readonly #metricsByRegion = new Map<RegionCode, MutableRegionMetrics>();

  ingestBatch(regionCode: RegionCode, rawBody: unknown): ClientDiagnosticsBatchResponse {
    const parsedRegion = RegionCodeSchema.safeParse(regionCode);
    if (!parsedRegion.success) {
      throw new ClientGatewayError(400, "INVALID_PAYLOAD", "Invalid region code");
    }
    const parsedBatch = ClientDiagnosticsBatchRequestSchema.safeParse(rawBody);
    if (!parsedBatch.success) {
      throw new ClientGatewayError(
        400,
        "INVALID_PAYLOAD",
        "Diagnostics batch violates strict whitelist schema",
      );
    }

    const events = parsedBatch.data.events;
    for (const event of events) {
      assertSafeEventContent(event);
    }

    const bucket = this.#getOrCreateRegionMetrics(parsedRegion.data);
    for (const event of events) {
      applyEventToMetrics(bucket, event);
    }

    return ClientDiagnosticsBatchResponseSchema.parse({
      accepted_count: events.length,
    });
  }

  getAggregatedMetrics(regionCode?: RegionCode): DiagnosticsRegionMetricsSnapshot[] {
    if (regionCode !== undefined) {
      const existing = this.#metricsByRegion.get(regionCode);
      return existing !== undefined ? [snapshotRegionMetrics(regionCode, existing)] : [];
    }
    const snapshots: DiagnosticsRegionMetricsSnapshot[] = [];
    for (const [region, metrics] of this.#metricsByRegion.entries()) {
      snapshots.push(snapshotRegionMetrics(region, metrics));
    }
    return snapshots;
  }

  #getOrCreateRegionMetrics(regionCode: RegionCode): MutableRegionMetrics {
    const existing = this.#metricsByRegion.get(regionCode);
    if (existing !== undefined) {
      return existing;
    }
    const created = createEmptyRegionMetrics();
    this.#metricsByRegion.set(regionCode, created);
    return created;
  }
}
