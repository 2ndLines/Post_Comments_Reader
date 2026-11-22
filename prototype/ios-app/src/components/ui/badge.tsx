import { cn } from '@/lib/utils';
import { type VariantProps, cva } from 'class-variance-authority';
import type { HTMLAttributes, ReactNode } from 'react';

export const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold leading-4 whitespace-nowrap shrink-0 transition-colors [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        outline: 'border-border bg-card text-foreground',
        accent: 'border-transparent bg-accent text-accent-foreground',
        verified:
          'border-[var(--status-verified-border)] bg-[var(--status-verified-bg)] text-[var(--status-verified-fg)]',
        privateDomain:
          'border-[var(--status-private-border)] bg-[var(--status-private-bg)] text-[var(--status-private-fg)]',
        warning:
          'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]',
        destructive:
          'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]'
      }
    },
    defaultVariants: {
      variant: 'secondary'
    }
  }
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  readonly children?: ReactNode;
}

export function Badge({ className, variant, ...props }: BadgeProps): ReactNode {
  return (
    <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
