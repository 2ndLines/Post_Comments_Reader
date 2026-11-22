import { cn } from '@/lib/utils';
import type { ReactNode } from 'react';

export interface SwitchProps {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly id?: string;
  readonly 'aria-label'?: string;
  readonly className?: string;
}

export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  id,
  'aria-label': ariaLabel,
  className
}: SwitchProps): ReactNode {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      data-slot="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onCheckedChange(!checked);
      }}
      className={cn(
        'group inline-flex min-h-[44px] min-w-[51px] shrink-0 items-center justify-end touch-manipulation cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
        className
      )}
    >
      <span
        className={cn(
          'inline-flex h-[31px] w-[51px] items-center rounded-full border border-transparent p-[2px] transition-colors duration-180 ease-out',
          checked ? 'bg-[var(--switch-on)]' : 'bg-[var(--segment-track)]'
        )}
      >
        <span
          className={cn(
            'pointer-events-none block h-[27px] w-[27px] rounded-full bg-white shadow-sm transition-[transform,width] duration-180 ease-out group-active:w-[31px]',
            checked ? 'translate-x-[20px] group-active:translate-x-[16px]' : 'translate-x-0'
          )}
        />
      </span>
    </button>
  );
}
