import { EmptyState } from '@/components/ios/empty-state';
import { PostCard } from '@/components/ios/post-card';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import type { PrototypeStore } from '@/state/store';
import type { HomeTabId, PrototypeAppState } from '@/types/contracts';
import {
  Bell,
  CloudAlert,
  Ellipsis,
  Plus,
  Search,
  Settings,
  Sparkles,
  Star,
  WifiOff
} from 'lucide-react';
import { type ReactNode, useState } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const HOME_TABS: ReadonlyArray<{ id: HomeTabId; label: string }> = [
  { id: 'FEED', label: '推荐' },
  { id: 'STARRED', label: '收藏' }
];

function MoreMenu({ store }: Pick<Props, 'store'>): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Button
        variant="glass"
        size="icon"
        aria-label="更多"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Ellipsis size={19} strokeWidth={1.85} />
      </Button>
      {open ? (
        <>
          <button
            type="button"
            aria-label="关闭更多菜单"
            className="fixed inset-0 z-30 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            role="menu"
            data-slot="more-menu"
            className="glass materialize-enter absolute top-[50px] right-0 z-40 w-[180px] overflow-hidden rounded-[16px] p-1 origin-top-right"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                store.selectTab('SETTINGS');
              }}
              className="flex min-h-[44px] w-full items-center gap-3 rounded-[12px] px-3 text-left text-[15px] text-foreground touch-manipulation cursor-pointer hover:bg-secondary/60 active:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Settings size={18} strokeWidth={1.75} aria-hidden="true" />
              <span>设置</span>
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function HomeHeader({ state, store }: Props): ReactNode {
  const hasUnread = state.notifications.some((n) => !n.isRead);
  return (
    <div className="flex items-center justify-between pt-1">
      <div role="tablist" aria-label="首页" className="flex items-baseline gap-4">
        {HOME_TABS.map((tab) => {
          const active = state.homeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => store.selectHomeTab(tab.id)}
              className={cn(
                'min-h-[44px] text-[22px] leading-[28px] font-bold tracking-tight touch-manipulation cursor-pointer transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-ring rounded-lg',
                active ? 'text-foreground' : 'text-muted-foreground/60 hover:text-muted-foreground'
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          variant="glass"
          size="icon"
          aria-label="搜索"
          onClick={() => store.setSearchSheetOpen(true)}
        >
          <Search size={19} strokeWidth={1.85} />
        </Button>
        <Button
          variant="glass"
          size="icon"
          aria-label={hasUnread ? '通知，有未读' : '通知'}
          onClick={() => store.setNotificationsSheetOpen(true)}
          className="relative"
        >
          <Bell size={19} strokeWidth={1.85} />
          {hasUnread ? (
            <span
              data-slot="unread-dot"
              aria-hidden="true"
              className="absolute top-[9px] right-[10px] h-2 w-2 rounded-full bg-destructive ring-2 ring-background"
            />
          ) : null}
        </Button>
        <MoreMenu store={store} />
      </div>
    </div>
  );
}

function FeedTab({ state, store }: Props): ReactNode {
  switch (state.feedStatus) {
    case 'LOADING':
      return <EmptyState kind="feed-loading" title="正在加载推荐" isLoading />;
    case 'ERROR':
      return (
        <EmptyState
          kind="feed-error"
          icon={<CloudAlert size={24} strokeWidth={1.75} />}
          title="推荐加载失败"
          actionLabel="重试"
          onAction={() => store.retryFeed()}
        />
      );
    case 'OFFLINE':
      return (
        <EmptyState
          kind="feed-offline"
          icon={<WifiOff size={24} strokeWidth={1.75} />}
          title="网络未连接"
          actionLabel="重试"
          onAction={() => store.retryFeed()}
        />
      );
    default:
      break;
  }
  // The preset sample leads 推荐 with its ribbon; recommendations follow.
  const feed = [...state.posts.filter((p) => p.isPresetSample), ...state.recommendedPosts];
  if (state.feedStatus === 'EMPTY' || feed.length === 0) {
    return (
      <EmptyState
        kind="feed-empty"
        icon={<Sparkles size={24} strokeWidth={1.75} />}
        title="暂时没有推荐"
        actionLabel="添加帖子链接"
        onAction={() => store.openAddLinkSheet()}
      />
    );
  }
  return (
    <div className="space-y-3">
      {feed.map((post) => (
        <PostCard
          key={post.postId}
          post={post}
          state={state}
          onSelect={() => store.playPostNow(post.postId)}
          onMore={() => store.openPostActions(post.postId, 'FEED')}
        />
      ))}
    </div>
  );
}

/** Every starred post. 更多 here also offers 删除. */
function StarredTab({ state, store }: Props): ReactNode {
  const starred = state.posts.filter((p) => p.isStarred);
  return (
    <section aria-label="我的收藏">
      {starred.length === 0 ? (
        <EmptyState
          kind="starred-empty"
          icon={<Star size={24} strokeWidth={1.75} />}
          title="还没有收藏的帖子"
        />
      ) : (
        <div className="space-y-3">
          {starred.map((post) => (
            <PostCard
              key={post.postId}
              post={post}
              state={state}
              onSelect={() => store.playPostNow(post.postId)}
              onMore={() => store.openPostActions(post.postId, 'STARRED')}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function HomeScreen({ state, store }: Props): ReactNode {
  return (
    <ScrollArea className="min-h-0 flex-1 px-4 pt-[54px] pb-[170px] space-y-4">
      <HomeHeader state={state} store={store} />
      {state.homeTab === 'FEED' ? (
        <FeedTab state={state} store={store} />
      ) : (
        <StarredTab state={state} store={store} />
      )}
    </ScrollArea>
  );
}

/** Floating add button. Sits above the mini player when one is shown. */
export function AddLinkFab({
  store,
  isAboveMiniPlayer
}: {
  readonly store: PrototypeStore;
  readonly isAboveMiniPlayer: boolean;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label="添加帖子链接"
      data-slot="add-link-fab"
      onClick={() => store.openAddLinkSheet()}
      className={cn(
        'absolute right-4 z-20 inline-flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg touch-manipulation cursor-pointer transition-transform duration-150 ease-out active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        isAboveMiniPlayer ? 'bottom-[92px]' : 'bottom-[34px]'
      )}
    >
      <Plus size={26} strokeWidth={2.2} />
    </button>
  );
}
