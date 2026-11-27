import crypto from "node:crypto";

export type BudgetTier = "run" | "suite" | "day";
export type BudgetBreachKind = BudgetTier | "invalid_cost";

export interface BudgetCapConfig {
  readonly runCapMicros: number;
  readonly suiteCapMicros: number;
  readonly dayCapMicros: number;
  readonly nowDateKey?: () => string;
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

export class BudgetGuard {
  readonly #runCapMicros: number;
  readonly #suiteCapMicros: number;
  readonly #dayCapMicros: number;
  readonly #nowDateKey: () => string;
  readonly #runUsage = new Map<string, number>();
  readonly #suiteUsage = new Map<string, number>();
  readonly #dayUsage = new Map<string, number>();
  readonly #reservations = new Map<string, ActiveReservation>();

  constructor(config: BudgetCapConfig) {
    assertValidCapMicros("runCapMicros", config.runCapMicros);
    assertValidCapMicros("suiteCapMicros", config.suiteCapMicros);
    assertValidCapMicros("dayCapMicros", config.dayCapMicros);
    this.#runCapMicros = config.runCapMicros;
    this.#suiteCapMicros = config.suiteCapMicros;
    this.#dayCapMicros = config.dayCapMicros;
    this.#nowDateKey = config.nowDateKey ?? defaultUtcDateKey;
  }

  get caps(): {
    readonly runCapMicros: number;
    readonly suiteCapMicros: number;
    readonly dayCapMicros: number;
  } {
    return {
      runCapMicros: this.#runCapMicros,
      suiteCapMicros: this.#suiteCapMicros,
      dayCapMicros: this.#dayCapMicros,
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
    const resolved = this.#resolveScope(scope);
    const runUsed = this.#runUsage.get(this.#runKey(resolved)) ?? 0;
    const suiteUsed = this.#suiteUsage.get(this.#suiteKey(resolved)) ?? 0;
    const dayUsed = this.#dayUsage.get(resolved.dayKey) ?? 0;

    return {
      scope: resolved,
      run: makeTierSnapshot(runUsed, this.#runCapMicros),
      suite: makeTierSnapshot(suiteUsed, this.#suiteCapMicros),
      day: makeTierSnapshot(dayUsed, this.#dayCapMicros),
    };
  }

  reserveOrReject(costMicros: number, scope?: BudgetScope): BudgetReservation {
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
      capMicros: this.#runCapMicros,
      scope: resolved,
    });
    assertTierWithinCap({
      tier: "suite",
      usedMicros: suiteUsed,
      costMicros,
      capMicros: this.#suiteCapMicros,
      scope: resolved,
    });
    assertTierWithinCap({
      tier: "day",
      usedMicros: dayUsed,
      costMicros,
      capMicros: this.#dayCapMicros,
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
