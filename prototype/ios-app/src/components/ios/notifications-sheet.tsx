import { EmptyState } from '@/components/ios/empty-state';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import type { PrototypeStore } from '@/state/store';
import type { AppNotification, AppNotificationKind, PrototypeAppState } from '@/types/contracts';
import { Bell, ChevronRight, CreditCard, Headphones, KeyRound, X } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const KIND_META: Readonly<Record<AppNotificationKind, { icon: ReactNode; action: string }>> = {
  FETCH_READY: { icon: <Headphones size={18} strokeWidth={1.85} />, action: '去收听' },
  SITE_LOGIN_EXPIRED: { icon: <KeyRound size={18} strokeWidth={1.85} />, action: '重新登录' },
  SUBSCRIPTION: { icon: <CreditCard size={18} strokeWidth={1.85} />, action: '查看订阅' }
};

function NotificationRow({
  item,
  hasDivider,
  onOpen
}: {
  readonly item: AppNotification;
  readonly hasDivider: boolean;
  readonly onOpen: () => void;
}): ReactNode {
  const meta = KIND_META[item.kind];
  return (
    <>
      {hasDivider ? <div className="ml-[64px] h-px bg-border" aria-hidden="true" /> : null}
      <button
        type="button"
        data-slot="notification-item"
        data-unread={item.isRead ? 'false' : 'true'}
        onClick={onOpen}
        className="flex w-full items-start gap-3 px-4 py-3.5 text-left touch-manipulation cursor-pointer transition-colors duration-100 ease-out hover:bg-secondary/45 active:bg-secondary/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span
          aria-hidden="true"
          className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground"
        >
          {meta.icon}
          {item.isRead ? null : (
            <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-card" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-start justify-between gap-3">
            <span
              className={cn(
                'min-w-0 text-[15px] leading-[20px] text-foreground line-clamp-2',
                !item.isRead && 'font-semibold'
              )}
            >
              {item.title}
            </span>
            <span className="shrink-0 pt-0.5 text-[12px] leading-[16px] tabular-nums text-muted-foreground">
              {item.timeLabel}
            </span>
          </span>
          <span className="mt-1 inline-flex items-center gap-0.5 text-[13px] leading-[18px] font-medium text-primary">
            {meta.action}
            <ChevronRight size={14} strokeWidth={2} aria-hidden="true" />
          </span>
          {item.isRead ? null : <span className="sr-only">未读</span>}
        </span>
      </button>
    </>
  );
}

function NotificationGroup({
  title,
  items,
  store
}: {
  readonly title: string;
  readonly items: readonly AppNotification[];
  readonly store: PrototypeStore;
}): ReactNode {
  if (items.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="px-1 text-[13px] leading-[18px] font-medium text-muted-foreground">{title}</h2>
      <div className="overflow-hidden rounded-[24px] bg-card">
        {items.map((item, idx) => (
          <NotificationRow
            key={item.notificationId}
            item={item}
            hasDivider={idx > 0}
            onOpen={() => store.openNotification(item.notificationId)}
          />
        ))}
      </div>
    </section>
  );
}

/** Global notifications sheet. Items stay unread while it is open; closing marks them read. */
export function NotificationsSheet({ state, store }: Props): ReactNode {
  const unread = state.notifications.filter((n) => !n.isRead);
  const earlier = state.notifications.filter((n) => n.isRead);
  return (
    <Sheet
      open={state.isNotificationsSheetOpen}
      onOpenChange={(open) => {
        if (!open) store.setNotificationsSheetOpen(false);
      }}
      detent="large"
      zIndexClass="z-50"
      aria-label="通知"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          <SheetTitle>通知</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            aria-label="关闭通知"
            className="absolute right-4"
            onClick={() => store.setNotificationsSheetOpen(false)}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1 space-y-5 px-4 pt-4 pb-10">
          {state.notifications.length === 0 ? (
            <EmptyState
              kind="notifications-empty"
              icon={<Bell size={24} strokeWidth={1.75} />}
              title="没有新通知"
            />
          ) : (
            <>
              <NotificationGroup title="新通知" items={unread} store={store} />
              <NotificationGroup title="更早" items={earlier} store={store} />
            </>
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
