import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import type { PrototypeStore } from '@/state/store';
import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';

export function SettingsPage({
  title,
  store,
  bottom,
  onBack,
  backLabel = '返回设置',
  children
}: {
  readonly title: string;
  readonly store: PrototypeStore;
  /** Actions pinned to the bottom of the page, outside the scrolling content. */
  readonly bottom?: ReactNode;
  /** Defaults to the settings root. Pages outside settings pass their own. */
  readonly onBack?: () => void;
  readonly backLabel?: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div data-slot="settings-subpage" className="settings-push flex min-h-0 flex-1 flex-col">
      <ScrollArea
        className={cn('min-h-0 flex-1 px-4 pt-[54px] space-y-5', bottom ? 'pb-4' : 'pb-[56px]')}
      >
        <div className="relative flex min-h-[44px] items-center justify-center">
          <Button
            variant="glass"
            size="icon"
            aria-label={backLabel}
            onClick={onBack ?? (() => store.setSettingsPage('ROOT'))}
            className="absolute left-0"
          >
            <ChevronLeft size={20} strokeWidth={1.85} />
          </Button>
          <h1 className="text-section-title text-foreground">{title}</h1>
        </div>
        {children}
      </ScrollArea>
      {bottom ? <div className="shrink-0 px-4 pt-2 pb-[34px]">{bottom}</div> : null}
    </div>
  );
}
