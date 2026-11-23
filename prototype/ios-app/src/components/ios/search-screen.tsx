import { EmptyState } from '@/components/ios/empty-state';
import { PostCard } from '@/components/ios/post-card';
import { SettingsPage } from '@/components/ios/settings-frame';
import type { PrototypeStore } from '@/state/store';
import type { CanonicalPostItem, PrototypeAppState } from '@/types/contracts';
import { Search, SearchX } from 'lucide-react';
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
      {own.length > 0 ? (
        <section className="space-y-2">
          <h2 className="px-1 text-[13px] font-medium text-muted-foreground">播放列表与收藏</h2>
          <div className="space-y-3">
            {own.map((post) => (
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
      ) : null}
      {recommended.length > 0 ? (
        <section className="space-y-2">
          <h2 className="px-1 text-[13px] font-medium text-muted-foreground">推荐</h2>
          <div className="space-y-3">
            {recommended.map((post) => (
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
      ) : null}
    </div>
  );
}

/** In-app search over the playlist, samples, starred posts and recommendations. No history is kept. */
export function SearchScreen({ state, store }: Props): ReactNode {
  const [query, setQuery] = useState('');
  return (
    <SettingsPage title="搜索" store={store} onBack={() => store.goHome()} backLabel="返回首页">
      <div className="flex h-[44px] items-center gap-2 rounded-[12px] bg-secondary px-3">
        <Search size={17} strokeWidth={1.85} className="text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索帖子标题或平台"
          aria-label="搜索帖子"
          className="min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      {query.trim() === '' ? (
        <EmptyState kind="search-idle" title="搜索播放列表、收藏和推荐" />
      ) : (
        <Results state={state} store={store} query={query} />
      )}
    </SettingsPage>
  );
}
