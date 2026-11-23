export interface PromptLineDiffItem {
  readonly kind: "same" | "added" | "removed";
  readonly text: string;
}

export interface PromptLineDiffSummary {
  readonly added: number;
  readonly removed: number;
  readonly changed: number;
}

function buildLcsMatrix(baseLines: readonly string[], draftLines: readonly string[]): number[][] {
  const m = baseLines.length;
  const n = draftLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) {
      continue;
    }
    for (let j = n - 1; j >= 0; j -= 1) {
      row[j] =
        baseLines[i] === draftLines[j]
          ? (nextRow[j + 1] ?? 0) + 1
          : Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  return dp;
}

function dpScore(dp: readonly (readonly number[])[], rowIdx: number, colIdx: number): number {
  return dp[rowIdx]?.[colIdx] ?? 0;
}

function backtrackLineDiff(
  dp: readonly (readonly number[])[],
  baseLines: readonly string[],
  draftLines: readonly string[],
): PromptLineDiffItem[] {
  const diff: PromptLineDiffItem[] = [];
  let i = 0;
  let j = 0;
  while (i < baseLines.length && j < draftLines.length) {
    const baseLine = baseLines[i] ?? "";
    const draftLine = draftLines[j] ?? "";
    if (baseLine === draftLine) {
      diff.push({ kind: "same", text: baseLine });
      i += 1;
      j += 1;
    } else if (dpScore(dp, i + 1, j) >= dpScore(dp, i, j + 1)) {
      diff.push({ kind: "removed", text: baseLine });
      i += 1;
    } else {
      diff.push({ kind: "added", text: draftLine });
      j += 1;
    }
  }
  while (i < baseLines.length) {
    diff.push({ kind: "removed", text: baseLines[i++] ?? "" });
  }
  while (j < draftLines.length) {
    diff.push({ kind: "added", text: draftLines[j++] ?? "" });
  }
  return diff;
}

/**
 * Compute an ordered line-level diff between baselineText and draftText via LCS.
 * Preserves exact line ordering and handles duplicate blank or repeated lines cleanly.
 */
export function computePromptLineDiff(
  baselineText: string,
  draftText: string,
): PromptLineDiffItem[] {
  const baseLines = baselineText.split("\n");
  const draftLines = draftText.split("\n");
  const dp = buildLcsMatrix(baseLines, draftLines);
  return backtrackLineDiff(dp, baseLines, draftLines);
}

export function summarizePromptLineDiff(
  items: readonly PromptLineDiffItem[],
): PromptLineDiffSummary {
  let added = 0;
  let removed = 0;
  for (const item of items) {
    if (item.kind === "added") {
      added += 1;
    } else if (item.kind === "removed") {
      removed += 1;
    }
  }
  return { added, removed, changed: added + removed };
}

export function formatPromptVersionTime(tsMs?: number): string {
  if (!tsMs) {
    return "系统预置";
  }
  return new Date(tsMs).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
