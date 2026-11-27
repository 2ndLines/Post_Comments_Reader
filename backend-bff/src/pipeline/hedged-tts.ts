import type { Result } from "../domain/contracts";
import type { ObservabilityPort, TtsProviderPort, TtsSynthesisChunk } from "../ports";

export interface HedgedTtsConfig {
  readonly t_hedge_ms: number;
  readonly t_tts_timeout_ms: number;
  readonly failureThreshold: number;
  readonly cooldownMs: number;
}

export interface HedgedSynthesisOutcome {
  readonly chunk: TtsSynthesisChunk;
  readonly route: "PRIMARY" | "SECONDARY_HEDGED" | "SECONDARY_CIRCUIT_OPEN";
  readonly hedgedTriggered: boolean;
  readonly switchLatencyMs: number;
  readonly providerUsed: string;
  readonly voiceUsed: string;
}

export interface ResolvedTargetVoiceIdentity {
  readonly providerId: string;
  readonly resolvedVoiceId: string;
}

export interface TtsSynthesizeInput {
  readonly ephemeralTaskId: string;
  readonly text: string;
  readonly targetLang: string;
  readonly voiceSlot: string;
  readonly emotion: string;
}

interface ProviderCircuitState {
  consecutiveFailures: number;
  openUntilEpochMs: number;
}

interface AttemptResult {
  readonly ok: boolean;
  readonly chunk?: TtsSynthesisChunk;
  readonly completedAtMs: number;
}

export class HedgedTtsGateway {
  private readonly primaryCircuit: ProviderCircuitState = {
    consecutiveFailures: 0,
    openUntilEpochMs: 0,
  };
  private readonly secondaryCircuit: ProviderCircuitState = {
    consecutiveFailures: 0,
    openUntilEpochMs: 0,
  };
  private totalTtsRequests = 0;
  private totalHedgedSwitches = 0;

  constructor(
    private readonly primary: TtsProviderPort,
    private readonly secondary: TtsProviderPort,
    private readonly config: HedgedTtsConfig,
    private readonly observability: ObservabilityPort,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  public get primaryProviderName(): string {
    return this.primary.providerName;
  }

  public async resolveTargetVoiceIdentity(params: {
    readonly targetLang: string;
    readonly voiceSlot: string;
  }): Promise<ResolvedTargetVoiceIdentity> {
    const primaryOpen = this.isCircuitOpen(this.primaryCircuit, this.nowEpochMs());
    const activeProvider = primaryOpen ? this.secondary : this.primary;
    return this.resolveProviderVoiceIdentity(activeProvider, params);
  }

  private async resolveProviderVoiceIdentity(
    provider: TtsProviderPort,
    params: { readonly targetLang: string; readonly voiceSlot: string },
  ): Promise<ResolvedTargetVoiceIdentity> {
    const resolvedVoiceId = provider.resolveVoiceId
      ? await provider.resolveVoiceId(params)
      : params.voiceSlot;
    const providerId =
      typeof provider.providerName === "string" && provider.providerName.trim().length > 0
        ? provider.providerName.trim()
        : "unknown-tts-provider";
    return {
      providerId,
      resolvedVoiceId,
    };
  }

  public async synthesize(
    input: TtsSynthesizeInput,
  ): Promise<Result<HedgedSynthesisOutcome, "SERVER_TTS_UNAVAILABLE_FALLBACK">> {
    this.totalTtsRequests += 1;
    this.observability.incrementCounter("tts_requests_total");

    const nowMs = this.nowEpochMs();
    const primaryOpen = this.isCircuitOpen(this.primaryCircuit, nowMs);
    const secondaryOpen = this.isCircuitOpen(this.secondaryCircuit, nowMs);

    if (primaryOpen && secondaryOpen) {
      return this.failAllRoutes();
    }
    if (primaryOpen) {
      return this.runSecondaryOnly(input, "SECONDARY_CIRCUIT_OPEN");
    }
    return this.runPrimaryWithHedge(input, secondaryOpen);
  }

  private isCircuitOpen(state: ProviderCircuitState, nowMs: number): boolean {
    return state.openUntilEpochMs > nowMs;
  }

  private recordSuccess(state: ProviderCircuitState): void {
    state.consecutiveFailures = 0;
    state.openUntilEpochMs = 0;
  }

  private recordFailure(state: ProviderCircuitState): void {
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures >= this.config.failureThreshold) {
      state.openUntilEpochMs = this.nowEpochMs() + this.config.cooldownMs;
    }
  }

  private updateFailoverRate(): void {
    if (this.totalTtsRequests > 0) {
      this.observability.setGauge(
        "pal_hedged_failover_rate",
        this.totalHedgedSwitches / this.totalTtsRequests,
      );
    }
  }

  private failAllRoutes(): Result<never, "SERVER_TTS_UNAVAILABLE_FALLBACK"> {
    this.observability.incrementCounter("offline_fallback_vouchers_total");
    this.updateFailoverRate();
    return { ok: false, error: "SERVER_TTS_UNAVAILABLE_FALLBACK" };
  }

  private async runAttempt(
    provider: TtsProviderPort,
    state: ProviderCircuitState,
    input: TtsSynthesizeInput,
    signal: AbortSignal,
  ): Promise<AttemptResult> {
    try {
      const chunk = await provider.synthesizeUtterance({
        ...input,
        signal,
      });
      this.recordSuccess(state);
      return { ok: true, chunk, completedAtMs: this.nowEpochMs() };
    } catch {
      if (!signal.aborted) {
        this.recordFailure(state);
      }
      return { ok: false, completedAtMs: this.nowEpochMs() };
    }
  }

  private async runSecondaryOnly(
    input: TtsSynthesizeInput,
    route: "SECONDARY_HEDGED" | "SECONDARY_CIRCUIT_OPEN",
  ): Promise<Result<HedgedSynthesisOutcome, "SERVER_TTS_UNAVAILABLE_FALLBACK">> {
    const startMs = this.nowEpochMs();
    const controller = new AbortController();
    const attempt = await this.runAttempt(
      this.secondary,
      this.secondaryCircuit,
      input,
      controller.signal,
    );
    if (attempt.ok && attempt.chunk) {
      const switchLatencyMs = Math.max(0, attempt.completedAtMs - startMs);
      this.totalHedgedSwitches += 1;
      this.observability.incrementCounter("hedged_failover_switches_total");
      this.observability.recordHistogram("hedged_failover_switch_ms", switchLatencyMs);
      this.updateFailoverRate();
      const voiceIdentity = await this.resolveProviderVoiceIdentity(this.secondary, {
        targetLang: input.targetLang,
        voiceSlot: input.voiceSlot,
      });
      return {
        ok: true,
        value: {
          chunk: attempt.chunk,
          route,
          hedgedTriggered: true,
          switchLatencyMs,
          providerUsed: voiceIdentity.providerId,
          voiceUsed: voiceIdentity.resolvedVoiceId,
        },
      };
    }
    return this.failAllRoutes();
  }

  private async runPrimaryWithHedge(
    input: TtsSynthesizeInput,
    secondaryOpen: boolean,
  ): Promise<Result<HedgedSynthesisOutcome, "SERVER_TTS_UNAVAILABLE_FALLBACK">> {
    const primaryController = new AbortController();
    const secondaryController = new AbortController();
    let secondaryPromise: Promise<AttemptResult> | null = null;
    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

    const launchSecondary = () => {
      if (!secondaryPromise && !secondaryOpen) {
        secondaryPromise = this.runAttempt(
          this.secondary,
          this.secondaryCircuit,
          input,
          secondaryController.signal,
        );
      }
    };

    const primaryPromise = this.runAttempt(
      this.primary,
      this.primaryCircuit,
      input,
      primaryController.signal,
    );

    const timeoutPromise = new Promise<"TIMEOUT">((resolve) => {
      timeoutTimer = setTimeout(() => resolve("TIMEOUT"), this.config.t_tts_timeout_ms);
    });

    if (!secondaryOpen) {
      hedgeTimer = setTimeout(launchSecondary, this.config.t_hedge_ms);
    }

    try {
      const raceOutcome = await Promise.race([
        primaryPromise.then((res) => ({ kind: "PRIMARY" as const, res })),
        timeoutPromise.then(() => ({ kind: "TIMEOUT" as const })),
      ]);

      if (raceOutcome.kind === "PRIMARY" && raceOutcome.res.ok && raceOutcome.res.chunk) {
        secondaryController.abort();
        this.updateFailoverRate();
        const voiceIdentity = await this.resolveProviderVoiceIdentity(this.primary, {
          targetLang: input.targetLang,
          voiceSlot: input.voiceSlot,
        });
        return {
          ok: true,
          value: {
            chunk: raceOutcome.res.chunk,
            route: "PRIMARY",
            hedgedTriggered: secondaryPromise !== null,
            switchLatencyMs: 0,
            providerUsed: voiceIdentity.providerId,
            voiceUsed: voiceIdentity.resolvedVoiceId,
          },
        };
      }

      const failureAtMs =
        raceOutcome.kind === "PRIMARY" ? raceOutcome.res.completedAtMs : this.nowEpochMs();
      if (raceOutcome.kind === "TIMEOUT") {
        primaryController.abort();
        this.recordFailure(this.primaryCircuit);
      }
      if (secondaryOpen) {
        return this.failAllRoutes();
      }
      launchSecondary();
      const secondaryRes = secondaryPromise
        ? await secondaryPromise
        : { ok: false, completedAtMs: this.nowEpochMs() };
      return this.resolveSecondaryResult(secondaryRes, failureAtMs, input);
    } finally {
      if (hedgeTimer !== undefined) {
        clearTimeout(hedgeTimer);
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
    }
  }

  private async resolveSecondaryResult(
    secondaryRes: AttemptResult,
    primaryFailureAtMs: number,
    input: TtsSynthesizeInput,
  ): Promise<Result<HedgedSynthesisOutcome, "SERVER_TTS_UNAVAILABLE_FALLBACK">> {
    if (!secondaryRes.ok || !secondaryRes.chunk) {
      return this.failAllRoutes();
    }
    const switchLatencyMs = Math.max(0, secondaryRes.completedAtMs - primaryFailureAtMs);
    this.totalHedgedSwitches += 1;
    this.observability.incrementCounter("hedged_failover_switches_total");
    this.observability.recordHistogram("hedged_failover_switch_ms", switchLatencyMs);
    this.updateFailoverRate();
    const voiceIdentity = await this.resolveProviderVoiceIdentity(this.secondary, {
      targetLang: input.targetLang,
      voiceSlot: input.voiceSlot,
    });
    return {
      ok: true,
      value: {
        chunk: secondaryRes.chunk,
        route: "SECONDARY_HEDGED",
        hedgedTriggered: true,
        switchLatencyMs,
        providerUsed: voiceIdentity.providerId,
        voiceUsed: voiceIdentity.resolvedVoiceId,
      },
    };
  }
}
