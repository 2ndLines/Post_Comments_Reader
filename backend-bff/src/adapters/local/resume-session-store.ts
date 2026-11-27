import type { Result } from "../../domain/contracts";
import type { ResumeSessionPort, ResumeSessionRecord } from "../../ports";

export class InMemoryResumeSessionStore implements ResumeSessionPort {
  private readonly sessions = new Map<string, ResumeSessionRecord>();

  public async saveSession(record: ResumeSessionRecord): Promise<void> {
    const normalized: ResumeSessionRecord = record.cloud_synthesis_terminal
      ? {
          ...record,
          cloud_synthesis_terminal: true,
          pendingItems: [],
        }
      : record;
    this.sessions.set(record.ephemeralTaskId, normalized);
  }

  public async getSessionForResume(
    ephemeralTaskId: string,
    requesterScopeHash: string,
    nowEpochMs: number,
  ): Promise<Result<ResumeSessionRecord, "PRIVATE_CACHE_FORBIDDEN" | "RESUME_SESSION_EXPIRED">> {
    const record = this.sessions.get(ephemeralTaskId);
    if (!record) {
      return { ok: false, error: "RESUME_SESSION_EXPIRED" };
    }
    if (record.ownerScopeHash !== requesterScopeHash) {
      return { ok: false, error: "PRIVATE_CACHE_FORBIDDEN" };
    }
    if (nowEpochMs > record.expiresAtEpochMs) {
      this.sessions.delete(ephemeralTaskId);
      return { ok: false, error: "RESUME_SESSION_EXPIRED" };
    }
    return { ok: true, value: record };
  }

  public async deleteSession(ephemeralTaskId: string): Promise<boolean> {
    return this.sessions.delete(ephemeralTaskId);
  }

  public async eraseSessionsForAccount(ownerScopeHash: string): Promise<number> {
    let erased = 0;
    for (const [taskId, record] of this.sessions.entries()) {
      if (record.ownerScopeHash === ownerScopeHash) {
        this.sessions.delete(taskId);
        erased += 1;
      }
    }
    return erased;
  }

  public async getSessionOwnerForTask(ephemeralTaskId: string): Promise<string | null> {
    return this.sessions.get(ephemeralTaskId)?.ownerScopeHash ?? null;
  }
}
