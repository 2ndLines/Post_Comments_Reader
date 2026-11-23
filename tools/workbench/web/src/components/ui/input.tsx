import { cn } from "cn";
import type * as React from "react";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-[8px] border border-rule-2 bg-surface px-3 py-1.5 text-base text-ink shadow-[inset_0_1px_1px_oklch(0%_0_0/0.03)] transition-[background-color,border-color] duration-150 file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-xs file:font-medium file:text-ink placeholder:text-ink-muted hover:border-ink-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 read-only:cursor-default read-only:bg-paper-2 aria-invalid:border-destructive md:text-xs",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
