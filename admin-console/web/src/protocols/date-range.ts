export interface IsoDateRange {
  readonly startDate: string;
  readonly endDate: string;
}

export function buildRecentDateRange(
  daysBack: number,
  nowEpochMs: number = Date.now(),
): IsoDateRange {
  const safeDays = Math.max(1, Math.trunc(daysBack));
  const endDate = new Date(nowEpochMs).toISOString().slice(0, 10);
  const startDate = new Date(nowEpochMs - (safeDays - 1) * 86_400_000).toISOString().slice(0, 10);
  return {
    startDate,
    endDate,
  };
}
