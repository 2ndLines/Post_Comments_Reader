import { X } from "lucide-react";
import type * as React from "react";
import { cn } from "../lib/cn.ts";
import { Button } from "../primitives/button.tsx";

export interface DetailDrawerProps {
  readonly open: boolean;
  readonly title: string;
  readonly subtitle?: string;
  readonly onClose: () => void;
  readonly children?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly className?: string;
}

export function DetailDrawer({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  className,
}: DetailDrawerProps) {
  if (!open) {
    return null;
  }

  return (
    <dialog
      open
      data-slot="detail-drawer"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 m-0 flex h-full w-full max-w-none justify-end border-0 bg-black/45 p-0 backdrop-blur-[2px]"
    >
      <div
        className={cn(
          "flex h-full w-full max-w-xl min-w-0 flex-col border-l border-rule bg-surface text-ink shadow-2xl",
          className,
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-rule px-5 py-4">
          <div className="min-w-0 space-y-1">
            <h3 className="truncate font-heading text-base font-semibold text-ink">{title}</h3>
            {subtitle ? <p className="text-xs text-ink-muted">{subtitle}</p> : null}
          </div>
          <Button
            size="sm"
            variant="ghost"
            aria-label="关闭详情抽屉"
            onClick={onClose}
            className="shrink-0"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>

        {footer ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-rule px-5 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </dialog>
  );
}
