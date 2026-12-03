import { FlaskConical, History, Radio, Smartphone } from "lucide-react";
import { Badge } from "@/components/ui/badge.tsx";
import { getEvidenceBadgeMeta } from "@/lib/testbench-helpers.ts";
import type { EvidenceLevel } from "@/lib/testbench-types.ts";

interface EvidenceBadgeProps {
  readonly level: EvidenceLevel;
  readonly showDescription?: boolean;
}

function EvidenceIcon({ level }: { readonly level: EvidenceLevel }) {
  if (level === "MOCK") {
    return <FlaskConical className="size-3" aria-hidden="true" />;
  }
  if (level === "REPLAY") {
    return <History className="size-3" aria-hidden="true" />;
  }
  if (level === "LIVE") {
    return <Radio className="size-3" aria-hidden="true" />;
  }
  return <Smartphone className="size-3" aria-hidden="true" />;
}

export function EvidenceBadge({ level, showDescription = false }: EvidenceBadgeProps) {
  const meta = getEvidenceBadgeMeta(level);
  return (
    <span className="inline-flex items-center gap-2">
      <Badge
        variant={meta.variant}
        data-evidence-level={meta.level}
        data-evidence-rank={meta.rank}
        title={meta.description}
      >
        <EvidenceIcon level={meta.level} />
        <span>{meta.label}</span>
      </Badge>
      {showDescription ? <span className="text-xs text-ink-muted">{meta.description}</span> : null}
    </span>
  );
}
