import { EmptyState } from '@/components/ios/empty-state';
import { SpeakingWave } from '@/components/ios/now-playing-sheets';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  useSheetDetent
} from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { type PrototypeStore, getPlaylistPosts } from '@/state/store';
import type { CanonicalPostItem, PrototypeAppState } from '@/types/contracts';
import { ListMusic, Play, X } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

/** First image or video poster, else the platform's initial on a neutral tile. */
function PlaylistArtwork({ post }: { readonly post: CanonicalPostItem }): ReactNode {
  const first = post.images[0];
  return (
    <span className="relative inline-flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[12px] bg-secondary text-[17px] leading-[22px] font-semibold text-muted-foreground">
      {first ? (
        <img src={first.src} alt="" className="h-full w-full object-cover" />
      ) : (
        (Array.from(post.platformName.trim())[0]?.toUpperCase() ?? '#')
      )}
      {first?.videoDurationSec !== undefined ? (
        <span
          aria-hidden="true"
          className="absolute inset-0 m-auto inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/45 text-white"
        >
          <Play size={10} strokeWidth={2.4} fill="currentColor" className="translate-x-[0.5px]" />
        </span>
      ) : null}
    </span>
  );
}

function PlaylistRow({
  post,
  isCurrent,
  hasDivider,
  onPlay
}: {
  readonly post: CanonicalPostItem;
  readonly isCurrent: boolean;
  readonly hasDivider: boolean;
  readonly onPlay: () => void;
}): ReactNode {
  return (
    <>
      {hasDivider ? <div className="ml-[76px] h-px bg-border" aria-hidden="true" /> : null}
      <button
        type="button"
        data-slot="playlist-item"
        aria-current={isCurrent ? 'true' : undefined}
        onClick={onPlay}
        className={cn(
          'flex min-h-[72px] w-full items-center gap-3 px-4 py-3 text-left touch-manipulation cursor-pointer transition-colors duration-100 ease-out active:bg-secondary/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
          isCurrent ? 'bg-primary/[0.07]' : 'hover:bg-secondary/45'
        )}
      >
        <PlaylistArtwork post={post} />
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              'block text-[15px] leading-[20px] line-clamp-2 break-words [overflow-wrap:anywhere]',
              isCurrent ? 'font-semibold text-primary' : 'font-medium text-foreground'
            )}
          >
            {post.postTitle}
          </span>
          <span className="mt-0.5 block truncate text-[12px] leading-[16px] text-muted-foreground">
            {post.platformName}
          </span>
        </span>
        {isCurrent ? <SpeakingWave /> : null}
      </button>
    </>
  );
}

function PlaylistBody({ state, store }: Props): ReactNode {
  const { expand, hiddenBottomPx } = useSheetDetent();
  const playlist = getPlaylistPosts(state);
  return (
    // Scrolling the list at half height expands the sheet first, as on iOS. The bottom padding
    // matches the part below the screen, so even a short list can scroll there.
    <ScrollArea
      className="min-h-0 flex-1 px-4 pt-3"
      style={{ paddingBottom: 40 + hiddenBottomPx }}
      onScroll={(e) => {
        if (e.currentTarget.scrollTop > 4) expand();
      }}
      onWheel={(e) => {
        if (e.deltaY > 0) expand();
      }}
    >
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
          {playlist.map((post, idx) => (
            <PlaylistRow
              key={post.postId}
              post={post}
              isCurrent={post.postId === state.activePostId}
              hasDivider={idx > 0}
              onPlay={() => {
                store.setPlaylistSheetOpen(false);
                store.selectPostForPlayback(post.postId, true);
              }}
            />
          ))}
        </div>
      )}
    </ScrollArea>
  );
}

/**
 * The play order behind next and previous, opened from the player toolbar. Opens at half the
 * screen; drag the grabber or header up, or scroll the list, to show it full height.
 */
export function PlaylistSheet({ state, store }: Props): ReactNode {
  return (
    <Sheet
      open={state.isPlaylistSheetOpen}
      onOpenChange={(open) => store.setPlaylistSheetOpen(open)}
      detent="medium-large"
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
        <PlaylistBody state={state} store={store} />
      </SheetContent>
    </Sheet>
  );
}
