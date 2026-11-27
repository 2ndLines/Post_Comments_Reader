import crypto from "node:crypto";

export type BudgetTier = "run" | "suite" | "day";
export type BudgetBreachKind = BudgetTier | "invalid_cost";

export const MAX_BUDGET_OVERRIDE_TTL_HOURS = 168;
const HOURS_TO_MS = 3600 * 1000;

export interface BudgetCapConfig {
  readonly runCapMicros: number;
  readonly suiteCapMicros: number;
  readonly dayCapMicros: number;
  readonly nowDateKey?: () => string;
  readonly nowMs?: () => number;
}

export interface BudgetOverrideParams {
  readonly overrideId?: string;
  readonly runCapMicros: number;
  readonly suiteCapMicros: number;
  readonly dayCapMicros: number;
  readonly ttlHours: number;
  readonly reason: string;
  readonly approvedBy: string;
  readonly requestedBy?: string;
  readonly nowEpochMs?: number;
}

export interface ActiveBudgetOverride {
  readonly overrideId: string;
  readonly runCapMicros: number;
  readonly suiteCapMicros: number;
  readonly dayCapMicros: number;
  readonly ttlHours: number;
  readonly reason: string;
  readonly approvedBy: string;
  readonly requestedBy: string;
  readonly createdAtEpochMs: number;
  readonly expiresAtEpochMs: number;
}

export interface BudgetScope {
  readonly runId?: string;
  readonly suiteId?: string;
  readonly dayKey?: string;
}

export interface ResolvedBudgetScope {
  readonly runId: string;
  readonly suiteId: string;
  readonly dayKey: string;
}

export interface BudgetTierSnapshot {
  readonly usedMicros: number;
  readonly capMicros: number;
  readonly remainingMicros: number;
}

export interface BudgetSnapshot {
  readonly scope: ResolvedBudgetScope;
  readonly run: BudgetTierSnapshot;
  readonly suite: BudgetTierSnapshot;
  readonly day: BudgetTierSnapshot;
}

export interface BudgetReservation {
  readonly reservationId: string;
  readonly costMicros: number;
  readonly scope: ResolvedBudgetScope;
  readonly snapshot: BudgetSnapshot;
}

export class BudgetExceededError extends Error {
  readonly statusCode = 429 as const;
  readonly errorCode = "TESTBENCH_BUDGET_EXCEEDED" as const;
  readonly breachedTier: BudgetBreachKind;
  readonly requestedMicros: number;
  readonly usedMicros: number;
  readonly capMicros: number;
  readonly scope: ResolvedBudgetScope;

  constructor(params: {
    readonly breachedTier: BudgetBreachKind;
    readonly requestedMicros: number;
    readonly usedMicros: number;
    readonly capMicros: number;
    readonly scope: ResolvedBudgetScope;
    readonly message: string;
  }) {
    super(params.message);
    this.name = "BudgetExceededError";
    this.breachedTier = params.breachedTier;
    this.requestedMicros = params.requestedMicros;
    this.usedMicros = params.usedMicros;
    this.capMicros = params.capMicros;
    this.scope = params.scope;
  }
}

interface ActiveReservation {
  readonly reservationId: string;
  readonly costMicros: number;
  readonly scope: ResolvedBudgetScope;
}

function defaultUtcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function assertValidCapMicros(label: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer in micros`);
  }
}

function assertValidCostMicros(costMicros: number, scope: ResolvedBudgetScope): void {
  if (!Number.isSafeInteger(costMicros) || costMicros < 0) {
    throw new BudgetExceededError({
      breachedTier: "invalid_cost",
      requestedMicros: costMicros,
      usedMicros: 0,
      capMicros: 0,
      scope,
      message: `TESTBENCH_BUDGET_EXCEEDED: costMicros must be a non-negative safe integer (received ${String(costMicros)})`,
    });
  }
}

function assertTierWithinCap(params: {
  readonly tier: BudgetTier;
  readonly usedMicros: number;
  readonly costMicros: number;
  readonly capMicros: number;
  readonly scope: ResolvedBudgetScope;
}): void {
  const projected = params.usedMicros + params.costMicros;
  if (!Number.isSafeInteger(projected) || projected > params.capMicros) {
    throw new BudgetExceededError({
      breachedTier: params.tier,
      requestedMicros: params.costMicros,
      usedMicros: params.usedMicros,
      capMicros: params.capMicros,
      scope: params.scope,
      message: `TESTBENCH_BUDGET_EXCEEDED: ${params.tier} cap breached (${params.usedMicros} + ${params.costMicros} > ${params.capMicros} micros)`,
    });
  }
}

function makeTierSnapshot(usedMicros: number, capMicros: number): BudgetTierSnapshot {
  return {
    usedMicros,
    capMicros,
    remainingMicros: Math.max(0, capMicros - usedMicros),
  };
}

function validateOverrideParams(params: BudgetOverrideParams, nowEpochMs: number): void {
  assertValidCapMicros("runCapMicros", params.runCapMicros);
  assertValidCapMicros("suiteCapMicros", params.suiteCapMicros);
  assertValidCapMicros("dayCapMicros", params.dayCapMicros);
  if (params.runCapMicros > params.suiteCapMicros || params.suiteCapMicros > params.dayCapMicros) {
    throw new RangeError("Budget override caps must satisfy run <= suite <= day");
  }
  if (
    !Number.isSafeInteger(params.ttlHours) ||
    params.ttlHours < 1 ||
    params.ttlHours > MAX_BUDGET_OVERRIDE_TTL_HOURS
  ) {
    throw new RangeError(
      `Budget override ttlHours must be an integer between 1 and ${MAX_BUDGET_OVERRIDE_TTL_HOURS}`,
    );
  }
  if (!Number.isSafeInteger(nowEpochMs) || nowEpochMs < 0) {
    throw new RangeError("nowEpochMs must be a non-negative safe integer");
  }
  if (params.reason.trim().length < 4 || params.approvedBy.trim().length === 0) {
    throw new RangeError("Budget override requires non-empty reason (>=4 chars) and approvedBy");
  }
}

export class BudgetGuard {
  readonly #baseRunCapMicros: number;
  readonly #baseSuiteCapMicros: number;
  readonly #baseDayCapMicros: number;
  readonly #nowDateKey: () => string;
  readonly #nowMs: () => number;
  readonly #runUsage = new Map<string, number>();
  readonly #suiteUsage = new Map<string, number>();
  readonly #dayUsage = new Map<string, number>();
  readonly #reservations = new Map<string, ActiveReservation>();
  #activeOverride: ActiveBudgetOverride | null = null;
  #lastRevertedOverride: ActiveBudgetOverride | null = null;

  constructor(config: BudgetCapConfig) {
    assertValidCapMicros("runCapMicros", config.runCapMicros);
    assertValidCapMicros("suiteCapMicros", config.suiteCapMicros);
    assertValidCapMicros("dayCapMicros", config.dayCapMicros);
    this.#baseRunCapMicros = config.runCapMicros;
    this.#baseSuiteCapMicros = config.suiteCapMicros;
    this.#baseDayCapMicros = config.dayCapMicros;
    this.#nowDateKey = config.nowDateKey ?? defaultUtcDateKey;
    this.#nowMs = config.nowMs ?? Date.now;
  }

  #pruneExpiredOverride(): void {
    if (this.#activeOverride === null) {
      return;
    }
    if (this.#nowMs() >= this.#activeOverride.expiresAtEpochMs) {
      this.#lastRevertedOverride = this.#activeOverride;
      this.#activeOverride = null;
    }
  }

  get caps(): {
    readonly runCapMicros: number;
    readonly suiteCapMicros: number;
    readonly dayCapMicros: number;
  } {
    this.#pruneExpiredOverride();
    if (this.#activeOverride !== null) {
      return {
        runCapMicros: this.#activeOverride.runCapMicros,
        suiteCapMicros: this.#activeOverride.suiteCapMicros,
        dayCapMicros: this.#activeOverride.dayCapMicros,
      };
    }
    return {
      runCapMicros: this.#baseRunCapMicros,
      suiteCapMicros: this.#baseSuiteCapMicros,
      dayCapMicros: this.#baseDayCapMicros,
    };
  }

  applyTemporaryOverride(params: BudgetOverrideParams): ActiveBudgetOverride {
    const nowEpochMs = params.nowEpochMs ?? this.#nowMs();
    validateOverrideParams(params, nowEpochMs);
    const created: ActiveBudgetOverride = {
      overrideId:
        params.overrideId?.trim() || `bov_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`,
      runCapMicros: params.runCapMicros,
      suiteCapMicros: params.suiteCapMicros,
      dayCapMicros: params.dayCapMicros,
      ttlHours: params.ttlHours,
      reason: params.reason.trim(),
      approvedBy: params.approvedBy.trim(),
      requestedBy: params.requestedBy?.trim() || params.approvedBy.trim(),
      createdAtEpochMs: nowEpochMs,
      expiresAtEpochMs: nowEpochMs + params.ttlHours * HOURS_TO_MS,
    };
    this.#activeOverride = created;
    this.#lastRevertedOverride = null;
    return created;
  }

  revokeOverride(): boolean {
    if (this.#activeOverride === null) {
      return false;
    }
    this.#lastRevertedOverride = this.#activeOverride;
    this.#activeOverride = null;
    return true;
  }

  getOverrideStatus(): {
    readonly activeOverride: ActiveBudgetOverride | null;
    readonly lastRevertedOverride: ActiveBudgetOverride | null;
  } {
    this.#pruneExpiredOverride();
    return {
      activeOverride: this.#activeOverride,
      lastRevertedOverride: this.#lastRevertedOverride,
    };
  }

  #resolveScope(scope?: BudgetScope): ResolvedBudgetScope {
    const dayKey = scope?.dayKey?.trim() || this.#nowDateKey();
    const suiteId = scope?.suiteId?.trim() || "default_suite";
    const runId = scope?.runId?.trim() || "default_run";
    return { runId, suiteId, dayKey };
  }

  #runKey(scope: ResolvedBudgetScope): string {
    return JSON.stringify([scope.dayKey, scope.suiteId, scope.runId]);
  }

  #suiteKey(scope: ResolvedBudgetScope): string {
    return JSON.stringify([scope.dayKey, scope.suiteId]);
  }

  getSnapshot(scope?: BudgetScope): BudgetSnapshot {
    const effective = this.caps;
    const resolved = this.#resolveScope(scope);
    const runUsed = this.#runUsage.get(this.#runKey(resolved)) ?? 0;
    const suiteUsed = this.#suiteUsage.get(this.#suiteKey(resolved)) ?? 0;
    const dayUsed = this.#dayUsage.get(resolved.dayKey) ?? 0;

    return {
      scope: resolved,
      run: makeTierSnapshot(runUsed, effective.runCapMicros),
      suite: makeTierSnapshot(suiteUsed, effective.suiteCapMicros),
      day: makeTierSnapshot(dayUsed, effective.dayCapMicros),
    };
  }

  reserveOrReject(costMicros: number, scope?: BudgetScope): BudgetReservation {
    const effective = this.caps;
    const resolved = this.#resolveScope(scope);
    assertValidCostMicros(costMicros, resolved);

    const runKey = this.#runKey(resolved);
    const suiteKey = this.#suiteKey(resolved);
    const runUsed = this.#runUsage.get(runKey) ?? 0;
    const suiteUsed = this.#suiteUsage.get(suiteKey) ?? 0;
    const dayUsed = this.#dayUsage.get(resolved.dayKey) ?? 0;

    // Validate all three tiers before mutating any balance map (atomic rejection).
    assertTierWithinCap({
      tier: "run",
      usedMicros: runUsed,
      costMicros,
      capMicros: effective.runCapMicros,
      scope: resolved,
    });
    assertTierWithinCap({
      tier: "suite",
      usedMicros: suiteUsed,
      costMicros,
      capMicros: effective.suiteCapMicros,
      scope: resolved,
    });
    assertTierWithinCap({
      tier: "day",
      usedMicros: dayUsed,
      costMicros,
      capMicros: effective.dayCapMicros,
      scope: resolved,
    });

    this.#runUsage.set(runKey, runUsed + costMicros);
    this.#suiteUsage.set(suiteKey, suiteUsed + costMicros);
    this.#dayUsage.set(resolved.dayKey, dayUsed + costMicros);

    const reservationId = `bgt_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    this.#reservations.set(reservationId, {
      reservationId,
      costMicros,
      scope: resolved,
    });

    return {
      reservationId,
      costMicros,
      scope: resolved,
      snapshot: this.getSnapshot(resolved),
    };
  }

  release(reservationId: string): boolean {
    const active = this.#reservations.get(reservationId);
    if (active === undefined) {
      return false;
    }
    this.#reservations.delete(reservationId);

    const runKey = this.#runKey(active.scope);
    const suiteKey = this.#suiteKey(active.scope);
    const nextRun = Math.max(0, (this.#runUsage.get(runKey) ?? 0) - active.costMicros);
    const nextSuite = Math.max(0, (this.#suiteUsage.get(suiteKey) ?? 0) - active.costMicros);
    const nextDay = Math.max(0, (this.#dayUsage.get(active.scope.dayKey) ?? 0) - active.costMicros);

    this.#runUsage.set(runKey, nextRun);
    this.#suiteUsage.set(suiteKey, nextSuite);
    this.#dayUsage.set(active.scope.dayKey, nextDay);
    return true;
  }
}
