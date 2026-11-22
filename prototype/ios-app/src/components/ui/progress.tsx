import { cn } from '@/lib/utils';
import type { HTMLAttributes, ReactNode } from 'react';

export interface ProgressProps extends HTMLAttributes<HTMLDivElement> {
  readonly value: number;
  readonly indicatorClassName?: string;
}

export function Progress({
  value,
  className,
  indicatorClassName,
  ...props
}: ProgressProps): ReactNode {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      tabIndex={0}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      data-slot="progress"
      className={cn(
        'relative h-2 w-full overflow-hidden rounded-full bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        className
      )}
      {...props}
    >
      <div
        data-slot="progress-indicator"
        className={cn(
          'h-full w-full rounded-full bg-primary transition-transform duration-200 ease-out',
          indicatorClassName
        )}
        style={{ transform: `translateX(${clamped - 100}%)` }}
      />
    </div>
  );
}
