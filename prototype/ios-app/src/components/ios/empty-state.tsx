import { Button } from '@/components/ui/button';
import { LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';

/**
 * Shared empty, loading and error layout. One line of copy, an optional action.
 * `kind` is exposed as data-state so tests and reviewers can tell the states apart.
 */
export function EmptyState({
  kind,
  icon,
  title,
  actionLabel,
  onAction,
  isLoading = false
}: {
  readonly kind: string;
  readonly icon?: ReactNode;
  readonly title: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly isLoading?: boolean;
}): ReactNode {
  return (
    <div
      data-slot="empty-state"
      data-state={kind}
      className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center"
    >
      {isLoading ? (
        <LoaderCircle
          size={26}
          strokeWidth={2}
          className="animate-spin text-muted-foreground"
          aria-hidden="true"
        />
      ) : icon ? (
        <span
          aria-hidden="true"
          className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-secondary text-muted-foreground"
        >
          {icon}
        </span>
      ) : null}
      <p className="text-[15px] leading-[22px] text-muted-foreground">{title}</p>
      {actionLabel && onAction ? (
        <Button variant="secondary" size="sm" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
    </div>
  );
}
