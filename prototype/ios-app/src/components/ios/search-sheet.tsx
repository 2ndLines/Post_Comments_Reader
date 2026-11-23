import { EmptyState } from '@/components/ios/empty-state';
import { PostCard } from '@/components/ios/post-card';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { PrototypeStore } from '@/state/store';
import type { CanonicalPostItem, PrototypeAppState } from '@/types/contracts';
import { Search, SearchX, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

function matches(post: CanonicalPostItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  return [post.postTitle, post.platformName, post.highlightOriginal, post.highlightTranslated ?? '']
    .join(' ')
    .toLowerCase()
    .includes(q);
}

function ResultSection({
  title,
  posts,
  state,
  store
}: Props & { readonly title: string; readonly posts: readonly CanonicalPostItem[] }): ReactNode {
  if (posts.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="px-1 text-[13px] leading-[18px] font-medium text-muted-foreground">{title}</h2>
      <div className="space-y-3">
        {posts.map((post) => (
          <PostCard
            key={post.postId}
            post={post}
            state={state}
            onSelect={() => store.playPostNow(post.postId)}
            onMore={() => store.openPostActions(post.postId, 'SEARCH')}
          />
        ))}
      </div>
    </section>
  );
}

function Results({ state, store, query }: Props & { readonly query: string }): ReactNode {
  const own = state.posts.filter((p) => !p.isPresetSample && matches(p, query));
  const recommended = [
    ...state.posts.filter((p) => p.isPresetSample),
    ...state.recommendedPosts
  ].filter((p) => matches(p, query));
  if (own.length === 0 && recommended.length === 0) {
    return (
      <EmptyState
        kind="search-no-results"
        icon={<SearchX size={24} strokeWidth={1.75} />}
        title="没有找到相关帖子"
      />
    );
  }
  return (
    <div className="space-y-5">
      <ResultSection title="播放列表与收藏" posts={own} state={state} store={store} />
      <ResultSection title="推荐" posts={recommended} state={state} store={store} />
    </div>
  );
}

/**
 * Global search sheet over the playlist, samples, starred posts and recommendations. Opened from
 * any screen; no history is kept and the query clears on close.
 */
export function SearchSheet({ state, store }: Props): ReactNode {
  const [query, setQuery] = useState('');
  const close = () => {
    setQuery('');
    store.setSearchSheetOpen(false);
  };
  return (
    <Sheet
      open={state.isSearchSheetOpen}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      detent="large"
      zIndexClass="z-50"
      aria-label="搜索"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          <SheetTitle>搜索</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            aria-label="关闭搜索"
            className="absolute right-4"
            onClick={close}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>
        <div className="shrink-0 px-4 pt-3 pb-2">
          <div className="flex h-[44px] items-center gap-2 rounded-[12px] bg-secondary px-3">
            <Search
              size={17}
              strokeWidth={1.85}
              className="text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索帖子标题或平台"
              aria-label="搜索帖子"
              className="min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>
        </div>
        <ScrollArea className="min-h-0 flex-1 px-4 pt-2 pb-10">
          {query.trim() === '' ? (
            <EmptyState kind="search-idle" title="搜索播放列表、收藏和推荐" />
          ) : (
            <Results state={state} store={store} query={query} />
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
