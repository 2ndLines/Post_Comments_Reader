import { EmptyState } from '@/components/ios/empty-state';
import { SpeakingWave } from '@/components/ios/now-playing-sheets';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/separator';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { type PrototypeStore, getPlaylistPosts } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import { ListMusic, X } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

/** The play order behind next and previous, opened from the player toolbar. */
export function PlaylistSheet({ state, store }: Props): ReactNode {
  const playlist = getPlaylistPosts(state);
  return (
    <Sheet
      open={state.isPlaylistSheetOpen}
      onOpenChange={(open) => store.setPlaylistSheetOpen(open)}
      zIndexClass="z-40"
      aria-label="播放列表"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          <SheetTitle>播放列表</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            className="absolute right-4"
            aria-label="关闭播放列表"
            onClick={() => store.setPlaylistSheetOpen(false)}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1 px-4 pt-3 pb-8">
          {playlist.length === 0 ? (
            <EmptyState
              kind="playlist-empty"
              icon={<ListMusic size={24} strokeWidth={1.75} />}
              title="播放列表是空的"
              actionLabel="添加帖子链接"
              onAction={() => store.openAddLinkSheet()}
            />
          ) : (
            <div className="overflow-hidden rounded-[24px] bg-card">
              {playlist.map((post, idx) => {
                const isCurrent = post.postId === state.activePostId;
                return (
                  <div key={post.postId}>
                    {idx > 0 ? <div className="ml-4 h-px bg-border" aria-hidden="true" /> : null}
                    <button
                      type="button"
                      data-slot="playlist-item"
                      aria-current={isCurrent ? 'true' : undefined}
                      onClick={() => {
                        store.setPlaylistSheetOpen(false);
                        store.selectPostForPlayback(post.postId, true);
                      }}
                      className="flex min-h-[60px] w-full items-center gap-3 px-4 py-2.5 text-left touch-manipulation cursor-pointer transition-colors hover:bg-secondary/45 active:bg-secondary/65 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            'block truncate text-[15px] leading-[20px]',
                            isCurrent ? 'font-semibold text-primary' : 'text-foreground'
                          )}
                        >
                          {post.postTitle}
                        </span>
                        <span className="mt-0.5 block text-[12px] text-muted-foreground">
                          {post.platformName}
                        </span>
                      </span>
                      {isCurrent ? <SpeakingWave /> : null}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
