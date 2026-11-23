import { type VariantProps, cva } from "class-variance-authority";
import { cn } from "cn";
import { Slot } from "radix-ui";
import type * as React from "react";

const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 items-center justify-center rounded-[8px] border text-sm font-medium whitespace-nowrap transition-[transform,background-color,border-color,color,opacity,filter] duration-[90ms] ease-[var(--ease-press)] select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:not-aria-[haspopup]:scale-[0.97] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground shadow-[0_1px_2px_oklch(0%_0_0/0.14),inset_0_1px_0_oklch(100%_0_0/0.16)] hover:brightness-105",
        outline:
          "border-rule-2 bg-surface text-ink shadow-[0_1px_2px_oklch(0%_0_0/0.04)] hover:bg-paper-2",
        secondary:
          "border-transparent bg-paper-2 text-ink hover:bg-paper-3",
        ghost:
          "border-transparent bg-transparent text-ink-2 hover:bg-paper-2 hover:text-ink",
        destructive:
          "border-bad/25 bg-bad-soft text-bad hover:bg-bad/20",
        link: "border-transparent text-signal underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 gap-2 px-4 text-sm",
        xs: "h-7 gap-1 rounded-[6px] px-2.5 text-xs after:absolute after:inset-x-0 after:-inset-y-2 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 rounded-[8px] px-3 text-xs after:absolute after:inset-x-0 after:-inset-y-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 gap-2 rounded-[8px] px-4 text-sm",
        icon: "size-9",
        "icon-xs":
          "size-7 rounded-[6px] after:absolute after:-inset-2 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 rounded-[8px] after:absolute after:-inset-1.5",
        "icon-lg": "size-10 rounded-[8px]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  type = "button",
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? undefined : type}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
