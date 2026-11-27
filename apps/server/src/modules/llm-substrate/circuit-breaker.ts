import type { CallerSource } from "@pcr/contracts";

export type PipelineCallerSource =
  | CallerSource
  | "prod_client"
  | "prod_warmup"
  | "workbench_inspect"
  | "workbench_e2e"
  | "workbench_prompt_compare";

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions {
  readonly cbFailThreshold?: number;
  readonly cbCoolMs?: number;
  readonly nowMs?: () => number;
}

export interface CircuitSnapshot {
  readonly state: CircuitState;
  readonly failureCount: number;
  readonly openedAtMs: number | null;
}

interface MutableCircuitEntry {
  state: CircuitState;
  failureCount: number;
  openedAtMs: number | null;
}

export const DEFAULT_CB_FAIL_THRESHOLD = 3;
export const DEFAULT_CB_COOL_MS = 30_000;

export function isProductionCallerSource(callerSource: PipelineCallerSource): boolean {
  return (
    callerSource === "client_stream_plan" ||
    callerSource === "client_stream_tts" ||
    callerSource === "prod_client" ||
    callerSource === "prod_warmup"
  );
}

export function isWorkbenchCallerSource(callerSource: PipelineCallerSource): boolean {
  return callerSource.startsWith("workbench_");
}

function makeBreakerKey(callerSource: PipelineCallerSource, providerId: string): string {
  return `${callerSource}::${providerId}`;
}

export class LlmCircuitBreaker {
  private readonly cbFailThreshold: number;
  private readonly cbCoolMs: number;
  private readonly nowMs: () => number;
  private readonly entries = new Map<string, MutableCircuitEntry>();

  constructor(options: CircuitBreakerOptions = {}) {
    this.cbFailThreshold = Math.max(1, options.cbFailThreshold ?? DEFAULT_CB_FAIL_THRESHOLD);
    this.cbCoolMs = Math.max(100, options.cbCoolMs ?? DEFAULT_CB_COOL_MS);
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private getOrCreate(callerSource: PipelineCallerSource, providerId: string): MutableCircuitEntry {
    const key = makeBreakerKey(callerSource, providerId);
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created: MutableCircuitEntry = {
      state: "CLOSED",
      failureCount: 0,
      openedAtMs: null,
    };
    this.entries.set(key, created);
    return created;
  }

  private refreshOpenEntry(entry: MutableCircuitEntry): void {
    if (entry.state !== "OPEN" || entry.openedAtMs === null) {
      return;
    }
    if (this.nowMs() - entry.openedAtMs >= this.cbCoolMs) {
      entry.state = "HALF_OPEN";
    }
  }

  canExecute(callerSource: PipelineCallerSource, providerId: string): boolean {
    const entry = this.getOrCreate(callerSource, providerId);
    this.refreshOpenEntry(entry);
    return entry.state !== "OPEN";
  }

  recordSuccess(callerSource: PipelineCallerSource, providerId: string): void {
    const entry = this.getOrCreate(callerSource, providerId);
    entry.state = "CLOSED";
    entry.failureCount = 0;
    entry.openedAtMs = null;
  }

  recordFailure(callerSource: PipelineCallerSource, providerId: string): void {
    const entry = this.getOrCreate(callerSource, providerId);
    if (entry.state === "HALF_OPEN") {
      entry.state = "OPEN";
      entry.openedAtMs = this.nowMs();
      return;
    }
    entry.failureCount += 1;
    if (entry.failureCount >= this.cbFailThreshold) {
      entry.state = "OPEN";
      entry.openedAtMs = this.nowMs();
    }
  }

  getState(callerSource: PipelineCallerSource, providerId: string): CircuitSnapshot {
    const entry = this.getOrCreate(callerSource, providerId);
    this.refreshOpenEntry(entry);
    return {
      state: entry.state,
      failureCount: entry.failureCount,
      openedAtMs: entry.openedAtMs,
    };
  }

  reset(): void {
    this.entries.clear();
  }
}
