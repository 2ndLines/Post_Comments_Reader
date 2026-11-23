import { type VariantProps, cva } from "class-variance-authority";
import { cn } from "cn";
import { Slot } from "radix-ui";
import type * as React from "react";

const badgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-[0.006em] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "border-signal/25 bg-signal-soft text-signal",
        secondary: "border-transparent bg-paper-2 text-ink-2",
        destructive: "border-bad/25 bg-bad-soft text-bad",
        outline: "border-rule-2 bg-surface/70 text-ink-2",
        cool: "border-cool/25 bg-cool-soft text-cool",
        ok: "border-ok/25 bg-ok-soft text-ok",
        warn: "border-warn/25 bg-warn-soft text-warn",
        ghost: "border-transparent bg-transparent text-ink-muted",
        link: "border-transparent text-signal underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span";

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
