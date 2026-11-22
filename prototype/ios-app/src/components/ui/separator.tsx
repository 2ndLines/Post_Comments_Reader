import { cn } from '@/lib/utils';
import type { HTMLAttributes, ReactNode } from 'react';

export function Separator({
  className,
  orientation = 'horizontal',
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  readonly orientation?: 'horizontal' | 'vertical';
}): ReactNode {
  return (
    <div
      aria-hidden="true"
      data-slot="separator"
      className={cn(
        'shrink-0 bg-border',
        orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
        className
      )}
      {...props}
    />
  );
}

export function ScrollArea({ className, ...props }: HTMLAttributes<HTMLDivElement>): ReactNode {
  return (
    <div
      data-slot="scroll-area"
      className={cn('overflow-y-auto ios-scroll-area', className)}
      {...props}
    />
  );
}
