import { cn } from '@/lib/utils';
import { type VariantProps, cva } from 'class-variance-authority';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-[14px] font-semibold touch-manipulation transition-[transform,opacity,background-color,color] duration-100 ease-out cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:opacity-92',
        secondary: 'bg-secondary text-secondary-foreground hover:opacity-88',
        outline:
          'border border-border bg-card text-card-foreground shadow-2xs hover:bg-secondary/70',
        ghost: 'text-foreground hover:bg-secondary/80',
        glass: 'glass-chip text-foreground hover:opacity-90',
        accentSoft: 'bg-accent text-accent-foreground hover:opacity-90',
        destructive:
          'border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)] hover:opacity-90',
        destructiveSolid: 'bg-destructive text-destructive-foreground shadow-xs hover:opacity-92'
      },
      size: {
        default: 'min-h-[44px] px-4 py-2',
        sm: 'min-h-[44px] rounded-full px-3.5 text-[13px]',
        lg: 'min-h-[50px] rounded-full px-5 text-[15px]',
        icon: 'min-h-[44px] min-w-[44px] rounded-full p-0',
        iconRound: 'min-h-[48px] min-w-[48px] rounded-full p-0',
        iconHero: 'min-h-[56px] min-w-[56px] rounded-full p-0 shadow-sm'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  readonly children?: ReactNode;
}

export function Button({
  className,
  variant,
  size,
  type = 'button',
  ...props
}: ButtonProps): ReactNode {
  return (
    <button
      type={type}
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}
