import { cn } from "cn";
import type * as React from "react";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-20 w-full resize-y rounded-[8px] border border-rule-2 bg-surface px-3 py-2 text-base text-ink shadow-[inset_0_1px_1px_oklch(0%_0_0/0.03)] transition-[background-color,border-color] duration-150 placeholder:text-ink-muted hover:border-ink-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-45 read-only:cursor-default read-only:bg-paper-2 aria-invalid:border-destructive md:text-xs",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
