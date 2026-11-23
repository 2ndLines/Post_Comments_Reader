import { cn } from '@/lib/utils';
import { isSiteDomainAuthorized } from '@/state/store';
import type { CanonicalPostItem, PrototypeAppState } from '@/types/contracts';
import { Images, Lock } from 'lucide-react';
import type { ReactNode } from 'react';

function highlightFor(post: CanonicalPostItem, state: PrototypeAppState): string {
  return post.sourceLang !== state.targetLang
    ? (post.highlightTranslated ?? post.highlightOriginal)
    : post.highlightOriginal;
}

function PostThumb({ post }: { readonly post: CanonicalPostItem }): ReactNode {
  const firstImage = post.images[0];
  if (!firstImage) return null;
  const extraImageCount = Math.max(0, post.images.length - 1);
  return (
    <div className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-[16px] bg-secondary">
      <img
        data-slot="post-card-image"
        src={firstImage.src}
        alt={firstImage.alt}
        className="h-full w-full object-cover"
      />
      {extraImageCount > 0 ? (
        <span
          aria-label={`还有 ${extraImageCount} 张图片`}
          className="glass-chip pointer-events-none absolute right-1 bottom-1 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-micro-label font-semibold text-foreground"
        >
          <Images size={11} strokeWidth={2} aria-hidden="true" />
          <span>+{extraImageCount}</span>
        </span>
      ) : null}
    </div>
  );
}

function PostCardBody({
  post,
  state
}: {
  readonly post: CanonicalPostItem;
  readonly state: PrototypeAppState;
}): ReactNode {
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <div className="text-card-title text-foreground line-clamp-2 break-words [overflow-wrap:anywhere]">
          {post.postTitle}
        </div>
        <p className="mt-1.5 text-[13.5px] leading-[19px] text-muted-foreground line-clamp-2 break-words [overflow-wrap:anywhere]">
          {highlightFor(post, state)}
        </p>
      </div>
      <PostThumb post={post} />
    </div>
  );
}

const CARD_CLASS =
  'w-full rounded-[24px] bg-card text-left shadow-[0_1px_2px_rgba(0,0,0,0.035)] touch-manipulation transition-[transform,background-color] duration-100 ease-out cursor-pointer hover:bg-card/90 active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

/** A post the user already has (playlist, sample or starred). Tapping plays it. */
export function PostCard({
  post,
  state,
  onSelect
}: {
  readonly post: CanonicalPostItem;
  readonly state: PrototypeAppState;
  readonly onSelect: () => void;
}): ReactNode {
  const siteAuthorized =
    !post.requiresSiteCredential || isSiteDomainAuthorized(state, post.sourceDomain);
  return (
    <button
      type="button"
      data-slot="post-card"
      onClick={onSelect}
      className={cn(CARD_CLASS, 'relative overflow-hidden px-4 py-3.5')}
    >
      {post.isPresetSample ? (
        // Diagonal ribbon across the top-right corner, above the thumbnail.
        <span
          data-slot="sample-ribbon"
          className="pointer-events-none absolute top-[14px] right-[-34px] z-10 w-[124px] rotate-45 border-y border-white/85 bg-primary py-[2px] text-center text-[11px] leading-[14px] font-semibold tracking-[0.04em] text-primary-foreground shadow-[0_1px_3px_rgba(0,0,0,0.18)]"
        >
          样帖试听
        </span>
      ) : null}
      <PostCardBody post={post} state={state} />
      <div
        data-slot="post-card-footer"
        className="mt-2.5 flex items-center justify-between gap-2 text-meta-caption"
      >
        <span className="truncate font-medium text-muted-foreground">{post.platformName}</span>
        {!siteAuthorized ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-primary">
            <Lock size={12} strokeWidth={2} aria-hidden="true" />
            <span>需要登录</span>
          </span>
        ) : null}
      </div>
    </button>
  );
}

/**
 * A recommended post. Tapping the card adds it to the playlist and plays it; the text button
 * only adds it. Shows no counts, heat or rank (AGENTS.md section 2).
 */
export function FeedCard({
  post,
  state,
  onPlay,
  onAdd
}: {
  readonly post: CanonicalPostItem;
  readonly state: PrototypeAppState;
  readonly onPlay: () => void;
  readonly onAdd: () => void;
}): ReactNode {
  return (
    <div data-slot="feed-card" className="rounded-[24px] bg-card">
      <button type="button" onClick={onPlay} className={cn(CARD_CLASS, 'px-4 pt-3.5 pb-1')}>
        <PostCardBody post={post} state={state} />
      </button>
      <div className="flex items-center justify-between gap-2 pr-2 pl-4 text-meta-caption">
        <span className="truncate font-medium text-muted-foreground">{post.platformName}</span>
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex min-h-[44px] items-center rounded-lg px-2 text-[13px] font-medium text-primary touch-manipulation cursor-pointer hover:opacity-80 active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring"
        >
          加入播放列表
        </button>
      </div>
    </div>
  );
}
