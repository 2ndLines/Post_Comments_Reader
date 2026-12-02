import { Tag as AntdTag, type TagProps as AntdTagProps } from "antd";
import type * as React from "react";
import { cn } from "../lib/cn.ts";

export type BadgeVariant =
  | "default"
  | "secondary"
  | "destructive"
  | "outline"
  | "cool"
  | "ok"
  | "warn";

export interface BadgeVariantsOptions {
  readonly variant?: BadgeVariant;
  readonly className?: string;
}

const BADGE_BASE_CLASSES =
  "m-0 inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors";

const BADGE_VARIANT_CLASSES: Readonly<Record<BadgeVariant, string>> = {
  default: "border-signal/25 bg-signal-soft text-signal",
  secondary: "border-transparent bg-paper-2 text-ink-2",
  destructive: "border-bad/25 bg-bad-soft text-bad",
  outline: "border-rule-2 bg-surface text-ink-2",
  cool: "border-cool/25 bg-cool-soft text-cool",
  ok: "border-ok/25 bg-ok-soft text-ok",
  warn: "border-warn/25 bg-warn-soft text-warn",
};

export function badgeVariants(options: BadgeVariantsOptions = {}): string {
  const variant = options.variant ?? "default";
  return cn(BADGE_BASE_CLASSES, BADGE_VARIANT_CLASSES[variant], options.className);
}

interface AntdTagMapping {
  readonly color?: AntdTagProps["color"];
  readonly variant: NonNullable<AntdTagProps["variant"]>;
}

const ANTD_TAG_MAP: Readonly<Record<BadgeVariant, AntdTagMapping>> = {
  default: { variant: "filled" },
  secondary: { variant: "filled" },
  destructive: { color: "error", variant: "outlined" },
  outline: { variant: "outlined" },
  cool: { color: "processing", variant: "outlined" },
  ok: { color: "success", variant: "outlined" },
  warn: { color: "warning", variant: "outlined" },
};

export interface BadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "color"> {
  readonly variant?: BadgeVariant;
}

export function Badge({ className, variant = "default", style, children, ...rest }: BadgeProps) {
  const mapping = ANTD_TAG_MAP[variant];
  return (
    <AntdTag
      data-slot="badge"
      data-variant={variant}
      variant={mapping.variant}
      {...(mapping.color !== undefined ? { color: mapping.color } : {})}
      {...(style !== undefined ? { style } : {})}
      className={cn(badgeVariants({ variant }), className)}
      {...rest}
    >
      {children}
    </AntdTag>
  );
}
