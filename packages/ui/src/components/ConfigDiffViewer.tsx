import { cn } from "../lib/cn.ts";

export type DiffLineKind = "add" | "remove" | "hunk" | "context";

export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("@@")) {
    return "hunk";
  }
  if (line.startsWith("+") && !line.startsWith("+++")) {
    return "add";
  }
  if (line.startsWith("-") && !line.startsWith("---")) {
    return "remove";
  }
  return "context";
}

function lineClassForKind(kind: DiffLineKind): string {
  if (kind === "add") {
    return "bg-ok-soft text-ok";
  }
  if (kind === "remove") {
    return "bg-bad-soft text-bad";
  }
  if (kind === "hunk") {
    return "bg-cool-soft text-cool font-medium";
  }
  return "text-ink-2";
}

export interface ConfigDiffViewerProps {
  readonly diffText: string;
  readonly checksumSha256: string;
  readonly title?: string;
  readonly localizedOnly?: boolean;
  readonly emptyMessage?: string;
  readonly maxHeightClass?: string;
  readonly className?: string;
}

export function ConfigDiffViewer({
  diffText,
  checksumSha256,
  title,
  localizedOnly = false,
  emptyMessage = "与当前基线配置相比无差异。",
  maxHeightClass = "max-h-72",
  className,
}: ConfigDiffViewerProps) {
  const trimmed = diffText.trim();
  const lines = trimmed.length > 0 ? diffText.split(/\r?\n/) : [];
  const effectiveTitle = title ?? (localizedOnly ? "统一配置差异预览" : "Unified YAML Diff");
  const digestPrefix = localizedOnly ? "摘要哈希" : "SHA-256";

  return (
    <div
      data-slot="config-diff-viewer"
      className={cn("min-w-0 rounded-lg border border-rule bg-paper", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-3 py-2 text-xs">
        <span className="font-mono font-medium text-ink">{effectiveTitle}</span>
        <span className="font-mono text-[11px] tabular-nums text-ink-muted">
          {digestPrefix} {checksumSha256.slice(0, 16)}
        </span>
      </div>

      {lines.length === 0 ? (
        <div className="px-3 py-4 text-xs text-ink-muted">{emptyMessage}</div>
      ) : (
        <div className={cn("overflow-auto font-mono text-[11px] leading-5", maxHeightClass)}>
          {lines.map((line, idx) => {
            const kind = classifyDiffLine(line);
            return (
              <div
                key={`${idx}-${kind}`}
                data-diff-line={kind}
                className={cn("px-3 py-0.5 whitespace-pre", lineClassForKind(kind))}
              >
                {line || " "}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
