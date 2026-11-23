import { LayoutGroup, motion } from "motion/react";

export interface SegmentedOption<K extends string> {
  value: K;
  label: string;
  count?: number;
}

export interface AppleSegmentedProps<K extends string> {
  layoutId: string;
  ariaLabel: string;
  value: K;
  options: ReadonlyArray<SegmentedOption<K>>;
  onValueChange: (next: K) => void;
  fullWidth?: boolean;
}

export function AppleSegmented<K extends string>({
  layoutId,
  ariaLabel,
  value,
  options,
  onValueChange,
  fullWidth = false,
}: AppleSegmentedProps<K>) {
  return (
    <LayoutGroup id={layoutId}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={`apple-segmented ${fullWidth ? "flex w-full" : ""}`}
      >
        {options.map((opt) => {
          const isActive = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onValueChange(opt.value)}
              className={`relative inline-flex min-h-8 items-center justify-center gap-1.5 rounded-[7px] px-3 py-1 text-xs font-medium whitespace-nowrap transition-[transform,color] duration-[90ms] ease-[var(--ease-press)] active:scale-[0.98] ${
                fullWidth ? "flex-1" : ""
              } ${isActive ? "text-ink" : "text-ink-2 hover:text-ink"}`}
            >
              {isActive && (
                <motion.span
                  layoutId={`${layoutId}-pill`}
                  initial={false}
                  transition={{ type: "spring", bounce: 0, duration: 0.25 }}
                  className="apple-segmented-pill pointer-events-none absolute inset-0 rounded-[7px]"
                />
              )}
              <span className="relative z-10">{opt.label}</span>
              {opt.count !== undefined && (
                <span
                  className={`measured relative z-10 rounded-[4px] px-1.5 py-0.5 text-[10px] leading-none ${
                    isActive ? "bg-signal-soft text-signal" : "bg-paper-3/80 text-ink-muted"
                  }`}
                >
                  {opt.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}
