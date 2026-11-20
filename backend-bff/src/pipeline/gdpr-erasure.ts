import type { RegionCode } from "../domain/contracts";
import type {
  DualDomainAudioCachePort,
  ObservabilityPort,
  QuotaLedgerPort,
  ResumeSessionPort,
} from "../ports";

export interface GdprErasureResult {
  readonly erased: true;
  readonly wiped_ledger_entries: number;
  readonly wiped_sessions: number;
  readonly wiped_private_slices: number;
  readonly trace_id: string;
}

export class GdprErasureService {
  constructor(
    private readonly quotaLedger: QuotaLedgerPort,
    private readonly resumeSessions: ResumeSessionPort,
    private readonly audioCache: DualDomainAudioCachePort,
    private readonly observability: ObservabilityPort,
    private readonly nowEpochMs: () => number,
  ) {}

  public async eraseAccount(params: {
    readonly userId: string;
    readonly accountScopeHash: string;
    readonly regionCode: RegionCode;
    readonly traceId: string;
  }): Promise<GdprErasureResult> {
    const wipedLedger = await this.quotaLedger.eraseUserLedger(params.userId);
    const wipedSessions = await this.resumeSessions.eraseSessionsForAccount(
      params.accountScopeHash,
    );
    const wipedSlices = await this.audioCache.eraseAllPrivateSlicesForAccount(
      params.accountScopeHash,
    );

    this.observability.incrementCounter("gdpr_erasures_total");
    this.observability.emitLog({
      timestamp_ms: this.nowEpochMs(),
      trace_id: params.traceId,
      region_code: params.regionCode,
      ephemeral_task_id: null,
      event_type: "gdpr_account_erasure",
      status_code: 200,
    });

    return {
      erased: true,
      wiped_ledger_entries: wipedLedger,
      wiped_sessions: wipedSessions,
      wiped_private_slices: wipedSlices,
      trace_id: params.traceId,
    };
  }
}
