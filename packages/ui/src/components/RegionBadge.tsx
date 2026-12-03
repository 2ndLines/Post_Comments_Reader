import type { RegionCode } from "@pcr/contracts";
import { Globe, ShieldAlert } from "lucide-react";
import { REGION_LABELS } from "../i18n/glossary.zh-CN.ts";
import { cn } from "../lib/cn.ts";

export interface RegionBadgeProps {
  readonly regionCode: RegionCode;
  readonly compact?: boolean;
  readonly localizedOnly?: boolean;
  readonly className?: string;
}

export function RegionBadge({
  regionCode,
  compact = false,
  localizedOnly = false,
  className,
}: RegionBadgeProps) {
  const isCn = regionCode === "CN-Region";
  const localizedName = REGION_LABELS[regionCode];
  const label = localizedOnly
    ? localizedName
    : compact
      ? regionCode
      : isCn
        ? "CN-Region · 中国大陆隔离区"
        : "Global-Region · 海外隔离区";
  const ariaLabel = localizedOnly ? `当前运营区域：${localizedName}` : `当前运营区域 ${regionCode}`;

  return (
    <output
      data-slot="region-badge"
      data-region-code={regionCode}
      data-non-hideable="true"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold tracking-tight whitespace-nowrap select-none",
        isCn
          ? "bg-[var(--color-region-cn-bg)] text-[var(--color-region-cn-fg)]"
          : "bg-[var(--color-region-global-bg)] text-[var(--color-region-global-fg)]",
        className,
      )}
    >
      {isCn ? (
        <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <Globe className="size-3.5 shrink-0" aria-hidden="true" />
      )}
      <span>{label}</span>
    </output>
  );
}
