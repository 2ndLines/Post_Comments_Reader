import { EmptyState } from '@/components/ios/empty-state';
import { SettingsPage } from '@/components/ios/settings-frame';
import { cn } from '@/lib/utils';
import type { PrototypeStore } from '@/state/store';
import type { AppNotificationKind, PrototypeAppState } from '@/types/contracts';
import { Bell, CreditCard, Headphones, KeyRound } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const KIND_ICON: Readonly<Record<AppNotificationKind, ReactNode>> = {
  FETCH_READY: <Headphones size={18} strokeWidth={1.75} />,
  SITE_LOGIN_EXPIRED: <KeyRound size={18} strokeWidth={1.75} />,
  SUBSCRIPTION: <CreditCard size={18} strokeWidth={1.75} />
};

/** In-app notification list. Items stay unread until the user leaves the page. */
export function NotificationsScreen({ state, store }: Props): ReactNode {
  return (
    <SettingsPage title="通知" store={store} onBack={() => store.goHome()} backLabel="返回首页">
      {state.notifications.length === 0 ? (
        <EmptyState
          kind="notifications-empty"
          icon={<Bell size={24} strokeWidth={1.75} />}
          title="没有新通知"
        />
      ) : (
        <div className="overflow-hidden rounded-[24px] bg-card">
          {state.notifications.map((item, idx) => (
            <div key={item.notificationId}>
              {idx > 0 ? <div className="ml-14 h-px bg-border" aria-hidden="true" /> : null}
              <button
                type="button"
                data-slot="notification-item"
                data-unread={item.isRead ? 'false' : 'true'}
                onClick={() => store.openNotification(item.notificationId)}
                className="flex min-h-[64px] w-full items-center gap-3 px-4 py-3 text-left touch-manipulation cursor-pointer transition-colors hover:bg-secondary/45 active:bg-secondary/65 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                <span
                  aria-hidden="true"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center text-foreground"
                >
                  {KIND_ICON[item.kind]}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block text-[15px] leading-[21px] text-foreground',
                      !item.isRead && 'font-semibold'
                    )}
                  >
                    {item.title}
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-[16px] text-muted-foreground">
                    {item.timeLabel}
                  </span>
                </span>
                {item.isRead ? null : (
                  <span
                    aria-label="未读"
                    role="img"
                    className="h-2 w-2 shrink-0 rounded-full bg-primary"
                  />
                )}
              </button>
            </div>
          ))}
        </div>
      )}
    </SettingsPage>
  );
}
