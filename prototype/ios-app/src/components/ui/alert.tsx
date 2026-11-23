import { cn } from '@/lib/utils';
import { type VariantProps, cva } from 'class-variance-authority';
import type { HTMLAttributes, ReactNode } from 'react';

export const alertVariants = cva(
  'relative w-full rounded-xl border px-3.5 py-2.5 text-[13px] leading-[18px] grid grid-cols-[auto_1fr] items-start gap-x-2.5 gap-y-0.5 [&>svg]:mt-0.5 [&>svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-border bg-card text-card-foreground',
        accent: 'border-primary/30 bg-accent text-accent-foreground',
        warning:
          'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]',
        destructive:
          'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]'
      }
    },
    defaultVariants: {
      variant: 'default'
    }
  }
);

export interface AlertProps
  extends HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof alertVariants> {
  readonly children?: ReactNode;
}

export function Alert({ className, variant, ...props }: AlertProps): ReactNode {
  return (
    <div
      role={variant === 'destructive' ? 'alert' : 'status'}
      data-slot="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}

export function AlertTitle({ className, ...props }: HTMLAttributes<HTMLDivElement>): ReactNode {
  return (
    <div
      data-slot="alert-title"
      className={cn('col-start-2 font-semibold tracking-tight', className)}
      {...props}
    />
  );
}

export function AlertDescription({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>): ReactNode {
  return (
    <div
      data-slot="alert-description"
      className={cn('col-start-2 text-[12px] leading-[16px] opacity-95', className)}
      {...props}
    />
  );
}
