import { type VariantProps, cva } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../lib/cn.ts";

export const badgeVariants = cva(
  "inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors",
  {
    variants: {
      variant: {
        default: "border-signal/25 bg-signal-soft text-signal",
        secondary: "border-transparent bg-paper-2 text-ink-2",
        destructive: "border-bad/25 bg-bad-soft text-bad",
        outline: "border-rule-2 bg-surface text-ink-2",
        cool: "border-cool/25 bg-cool-soft text-cool",
        ok: "border-ok/25 bg-ok-soft text-ok",
        warn: "border-warn/25 bg-warn-soft text-warn",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>["variant"]>;

export type BadgeProps = React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>;

export function Badge({ className, variant = "default", ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}
