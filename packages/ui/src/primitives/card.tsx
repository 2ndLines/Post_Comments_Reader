import { Card as AntdCard, type CardProps as AntdCardProps } from "antd";
import type * as React from "react";
import { cn } from "../lib/cn.ts";

export function Card({
  className,
  children,
  style,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const { title: _ignoredHtmlTitle, ...restDivProps } = props;
  return (
    <AntdCard
      data-slot="card"
      variant="outlined"
      styles={{ body: { padding: 0 } }}
      classNames={{
        body: "flex min-w-0 flex-col gap-4 p-5 text-sm",
      }}
      className={cn(
        "min-w-0 overflow-hidden rounded-[var(--radius-card)] border-rule bg-surface shadow-[var(--shadow-card)]",
        className,
      )}
      {...(style !== undefined ? { style } : {})}
      {...(restDivProps as Omit<
        AntdCardProps,
        "title" | "style" | "variant" | "styles" | "classNames" | "className"
      >)}
    >
      {children}
    </AntdCard>
  );
}

export function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "flex flex-wrap items-start justify-between gap-2 border-b border-rule pb-3",
        className,
      )}
      {...props}
    />
  );
}

export function CardTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return (
    <h2
      data-slot="card-title"
      className={cn("font-heading text-base font-semibold tracking-tight text-ink", className)}
      {...props}
    />
  );
}

export function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="card-description"
      className={cn("text-xs text-ink-muted", className)}
      {...props}
    />
  );
}

export function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("min-w-0", className)} {...props} />;
}

export function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex flex-wrap items-center justify-end gap-2 border-t border-rule pt-3",
        className,
      )}
      {...props}
    />
  );
}
