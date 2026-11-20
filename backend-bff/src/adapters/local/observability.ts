import type {
  ObservabilityCounterName,
  ObservabilityHistogramName,
  ObservabilityPort,
  StructuredAuditLogEntry,
} from "../../ports";

const FORBIDDEN_LOG_KEYS = new Set([
  "user_id",
  "userId",
  "device_id",
  "deviceId",
  "clean_text",
  "cleanText",
  "translated_tts_text",
  "host_text",
  "source_url",
  "cookie",
  "authorization",
]);

export class InMemoryObservabilitySink implements ObservabilityPort {
  private readonly counters = new Map<ObservabilityCounterName, number>();
  private readonly gauges = new Map<string, number>();
  private readonly histograms = new Map<ObservabilityHistogramName, number[]>();
  private readonly logs: StructuredAuditLogEntry[] = [];

  public incrementCounter(name: ObservabilityCounterName, delta = 1): void {
    const next = (this.counters.get(name) ?? 0) + delta;
    this.counters.set(name, next);
    if (name === "public_cache_hits_total" || name === "public_cache_requests_total") {
      const reqs = this.counters.get("public_cache_requests_total") ?? 0;
      const hits = this.counters.get("public_cache_hits_total") ?? 0;
      this.gauges.set("pal_public_cache_hit_ratio", reqs > 0 ? hits / reqs : 0);
    }
  }

  public recordHistogram(name: ObservabilityHistogramName, valueMs: number): void {
    const existing = this.histograms.get(name);
    if (existing) {
      existing.push(valueMs);
      return;
    }
    this.histograms.set(name, [valueMs]);
  }

  public setGauge(
    name: "pal_public_cache_hit_ratio" | "pal_hedged_failover_rate",
    value: number,
  ): void {
    this.gauges.set(name, value);
  }

  public emitLog(entry: StructuredAuditLogEntry): void {
    for (const [key] of Object.entries(entry)) {
      if (FORBIDDEN_LOG_KEYS.has(key)) {
        this.incrementCounter("zdr_real_uid_leak_total");
        return;
      }
    }
    this.logs.push(entry);
  }

  public getCounter(name: ObservabilityCounterName): number {
    return this.counters.get(name) ?? 0;
  }

  public getGauge(name: string): number {
    return this.gauges.get(name) ?? 0;
  }

  public getHistogramSamples(name: ObservabilityHistogramName): readonly number[] {
    return this.histograms.get(name) ?? [];
  }

  public getLogs(): readonly StructuredAuditLogEntry[] {
    return this.logs;
  }
}
