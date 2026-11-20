import type { BffError, RegionCode, Result } from "../../domain/contracts";
import type { ReplayNoncePort } from "../../ports";

export class InMemoryReplayNonceStore implements ReplayNoncePort {
  private readonly seenNonces = new Map<string, number>();

  public async consumeNonceOnce(params: {
    readonly regionCode: RegionCode;
    readonly nonce: string;
    readonly timestampSec: number;
    readonly nowEpochMs: number;
    readonly windowSec: number;
    readonly traceId: string;
  }): Promise<Result<true, BffError>> {
    this.evictExpired(params.nowEpochMs);
    const key = `${params.regionCode}:${params.nonce}`;
    const existingExpiryMs = this.seenNonces.get(key);
    if (existingExpiryMs !== undefined && existingExpiryMs > params.nowEpochMs) {
      return {
        ok: false,
        error: {
          status: 401,
          error_code: "REPLAY_NONCE_DETECTED",
          message: "Nonce already used within active replay protection window.",
          trace_id: params.traceId,
        },
      };
    }

    const expiryMs = Math.max(
      params.nowEpochMs + params.windowSec * 1000,
      (params.timestampSec + params.windowSec) * 1000,
    );
    this.seenNonces.set(key, expiryMs);
    return { ok: true, value: true };
  }

  private evictExpired(nowEpochMs: number): void {
    if (this.seenNonces.size < 256) {
      return;
    }
    for (const [key, expiresAtMs] of this.seenNonces.entries()) {
      if (expiresAtMs <= nowEpochMs) {
        this.seenNonces.delete(key);
      }
    }
  }
}
