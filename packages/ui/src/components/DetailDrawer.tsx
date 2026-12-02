import { Drawer } from "antd";
import { X } from "lucide-react";
import type * as React from "react";
import { cn } from "../lib/cn.ts";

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
  const headerNode = (
    <div className="min-w-0 space-y-1">
      <div className="truncate font-heading text-base font-semibold text-ink">{title}</div>
      {subtitle ? <p className="m-0 text-xs font-normal text-ink-muted">{subtitle}</p> : null}
    </div>
  );

  return (
    <Drawer
      open={open}
      onClose={() => onClose()}
      title={headerNode}
      size={576}
      destroyOnHidden
      keyboard
      mask={{ closable: true }}
      aria-label={title}
      closable={{
        closeIcon: <X className="size-4" aria-hidden="true" />,
        "aria-label": "关闭详情抽屉",
      }}
      classNames={{
        section: cn("bg-surface text-ink", className),
        header: "border-b border-rule px-5 py-4",
        body: "min-w-0 overflow-y-auto px-5 py-4",
        footer: "border-t border-rule px-5 py-3",
      }}
      styles={{
        header: { padding: "16px 20px" },
        body: { padding: "16px 20px" },
        footer: { padding: "12px 20px" },
      }}
      {...(footer !== undefined
        ? {
            footer: <div className="flex flex-wrap items-center justify-end gap-2">{footer}</div>,
          }
        : {})}
    >
      <div data-slot="detail-drawer" className="min-w-0">
        {children}
      </div>
    </Drawer>
  );
}
