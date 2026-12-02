import { Button as AntdButton, type ButtonProps as AntdButtonProps } from "antd";
import type * as React from "react";
import { cn } from "../lib/cn.ts";

export type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive";
export type ButtonSize = "default" | "sm" | "lg";

export interface ButtonVariantsOptions {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly className?: string;
}

const BUTTON_BASE_CLASSES =
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[8px] font-medium whitespace-nowrap transition-[transform,background-color,border-color,color,opacity] duration-[90ms] select-none active:scale-[0.98]";

const BUTTON_VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  default: "border-transparent bg-primary text-primary-foreground",
  outline: "border-rule-2 bg-surface text-ink",
  secondary: "border-transparent bg-paper-2 text-ink",
  ghost: "border-transparent bg-transparent text-ink-2",
  destructive: "border-bad/25 bg-bad-soft text-bad",
};

const BUTTON_SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  default: "h-8 px-3.5 text-xs",
  sm: "h-7 px-2.5 text-[11px]",
  lg: "h-9 px-4 text-sm",
};

export function buttonVariants(options: ButtonVariantsOptions = {}): string {
  const variant = options.variant ?? "default";
  const size = options.size ?? "default";
  return cn(
    BUTTON_BASE_CLASSES,
    BUTTON_VARIANT_CLASSES[variant],
    BUTTON_SIZE_CLASSES[size],
    options.className,
  );
}

interface AntdButtonMapping {
  readonly color: NonNullable<AntdButtonProps["color"]>;
  readonly variant: NonNullable<AntdButtonProps["variant"]>;
}

const ANTD_VARIANT_MAP: Readonly<Record<ButtonVariant, AntdButtonMapping>> = {
  default: { color: "primary", variant: "solid" },
  outline: { color: "default", variant: "outlined" },
  secondary: { color: "default", variant: "filled" },
  ghost: { color: "default", variant: "text" },
  destructive: { color: "danger", variant: "filled" },
};

const ANTD_SIZE_MAP: Readonly<Record<ButtonSize, "small" | "medium" | "large">> = {
  sm: "small",
  default: "medium",
  lg: "large",
};

export interface ButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "color" | "type"> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly type?: "button" | "submit" | "reset";
  readonly loading?: AntdButtonProps["loading"];
  readonly icon?: React.ReactNode;
  readonly iconPlacement?: AntdButtonProps["iconPlacement"];
  readonly block?: boolean;
}

export function Button({
  className,
  variant = "default",
  size = "default",
  type = "button",
  loading,
  icon,
  iconPlacement,
  block,
  style,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const antdVariant = ANTD_VARIANT_MAP[variant];
  const antdSize = ANTD_SIZE_MAP[size];

  return (
    <AntdButton
      data-slot="button"
      data-variant={variant}
      data-size={size}
      htmlType={type}
      color={antdVariant.color}
      variant={antdVariant.variant}
      size={antdSize}
      className={cn(buttonVariants({ variant, size }), className)}
      {...(loading !== undefined ? { loading } : {})}
      {...(icon !== undefined ? { icon } : {})}
      {...(iconPlacement !== undefined ? { iconPlacement } : {})}
      {...(block !== undefined ? { block } : {})}
      {...(style !== undefined ? { style } : {})}
      {...(onClick !== undefined
        ? {
            onClick: (event: React.MouseEvent<HTMLElement>) => {
              onClick(event as React.MouseEvent<HTMLButtonElement>);
            },
          }
        : {})}
      {...(rest as Omit<
        AntdButtonProps,
        "color" | "variant" | "size" | "htmlType" | "onClick" | "style"
      >)}
    >
      {children}
    </AntdButton>
  );
}
