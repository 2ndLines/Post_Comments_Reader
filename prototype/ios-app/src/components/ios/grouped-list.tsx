import { cn } from '@/lib/utils';
import { ChevronRight } from 'lucide-react';
import { Children, type ReactNode, isValidElement } from 'react';

export interface GroupedSectionProps {
  readonly title?: string;
  readonly footer?: string;
  readonly children: ReactNode;
  readonly className?: string;
}

export function GroupedSection({
  title,
  footer,
  children,
  className
}: GroupedSectionProps): ReactNode {
  const items = Children.toArray(children).filter(
    (child) => child !== null && child !== undefined && typeof child !== 'boolean'
  );

  return (
    <section className={cn('space-y-1.5', className)}>
      {title ? (
        <h2 className="px-4 text-[13px] leading-[18px] font-medium text-muted-foreground">
          {title}
        </h2>
      ) : null}

      <div className="overflow-hidden rounded-[24px] bg-card text-card-foreground">
        {items.map((child, idx) => {
          const itemKey = isValidElement(child) && child.key !== null ? child.key : idx;
          return (
            <div key={itemKey}>
              {idx > 0 ? <div className="ml-4 h-px bg-border" aria-hidden="true" /> : null}
              {child}
            </div>
          );
        })}
      </div>

      {footer ? (
        <p className="px-4 text-[12px] leading-[17px] text-muted-foreground">{footer}</p>
      ) : null}
    </section>
  );
}

export interface ListRowProps {
  readonly label: string;
  readonly value?: string;
  readonly onClick?: () => void;
  readonly trailing?: ReactNode;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly leading?: ReactNode;
  readonly children?: ReactNode;
}

export function ListRow({
  label,
  value,
  onClick,
  trailing,
  destructive = false,
  disabled = false,
  ariaLabel,
  leading,
  children
}: ListRowProps): ReactNode {
  const rowContent = (
    <div className="w-full px-4 py-2.5">
      <div className="flex min-h-[28px] items-center justify-between gap-3">
        {leading}
        <span
          className={cn(
            'min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-[15px] leading-[21px] font-medium',
            destructive ? 'text-[var(--status-danger-fg)]' : 'text-foreground'
          )}
        >
          {label}
        </span>

        <div className="flex max-w-[62%] shrink-0 items-center gap-1.5">
          {value ? (
            <span className="truncate text-[14px] leading-[20px] tabular-nums text-muted-foreground">
              {value}
            </span>
          ) : null}
          {trailing}
          {onClick && !trailing ? (
            <ChevronRight
              size={17}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground/75"
              aria-hidden="true"
            />
          ) : null}
        </div>
      </div>
      {children}
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
        className="flex min-h-[52px] w-full items-center text-left touch-manipulation transition-colors cursor-pointer hover:bg-secondary/45 active:bg-secondary/65 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-45"
      >
        {rowContent}
      </button>
    );
  }

  return <div className="flex min-h-[52px] w-full items-center">{rowContent}</div>;
}
