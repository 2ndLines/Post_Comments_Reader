import { cn } from '@/lib/utils';
import type { HTMLAttributes, ReactNode } from 'react';

export interface AlertDialogProps {
  readonly open: boolean;
  readonly 'aria-label': string;
  readonly children: ReactNode;
}

export function AlertDialog({
  open,
  'aria-label': ariaLabel,
  children
}: AlertDialogProps): ReactNode {
  if (!open) return null;
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={ariaLabel}
      data-slot="alert-dialog"
      className="absolute inset-0 z-50 flex flex-col justify-end"
      style={{ backgroundColor: 'var(--sheet-backdrop)' }}
    >
      {children}
    </div>
  );
}

export function AlertDialogContent({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>): ReactNode {
  return (
    <div
      data-slot="alert-dialog-content"
      className={cn(
        'materialize-enter rounded-t-[34px] border-t border-border bg-card px-4 pt-4 pb-[34px] text-card-foreground shadow-xl space-y-3',
        className
      )}
      {...props}
    />
  );
}

export function AlertDialogHeader({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>): ReactNode {
  return <div data-slot="alert-dialog-header" className={cn('space-y-2', className)} {...props} />;
}

export function AlertDialogTitle({
  className,
  ...props
}: HTMLAttributes<HTMLHeadingElement>): ReactNode {
  return (
    <h3
      data-slot="alert-dialog-title"
      className={cn('text-[17px] leading-[24px] font-semibold text-foreground', className)}
      {...props}
    />
  );
}

export function AlertDialogDescription({
  className,
  ...props
}: HTMLAttributes<HTMLParagraphElement>): ReactNode {
  return (
    <p
      data-slot="alert-dialog-description"
      className={cn('text-[14px] leading-[21px] text-muted-foreground', className)}
      {...props}
    />
  );
}

export function AlertDialogFooter({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>): ReactNode {
  return (
    <div data-slot="alert-dialog-footer" className={cn('pt-1 space-y-2', className)} {...props} />
  );
}
