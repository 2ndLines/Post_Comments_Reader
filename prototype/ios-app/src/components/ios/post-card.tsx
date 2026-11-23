import { cn } from '@/lib/utils';
import { isSiteDomainAuthorized } from '@/state/store';
import type { CanonicalPostItem, PrototypeAppState } from '@/types/contracts';
import { Ellipsis, Images, Lock, Play } from 'lucide-react';
import type { ReactNode } from 'react';

function highlightFor(post: CanonicalPostItem, state: PrototypeAppState): string {
  return post.sourceLang !== state.targetLang
    ? (post.highlightTranslated ?? post.highlightOriginal)
    : post.highlightOriginal;
}

function formatDurationSec(totalSec: number): string {
  const min = Math.floor(totalSec / 60);
  const sec = Math.floor(totalSec % 60);
  return `${min}:${String(sec).padStart(2, '0')}`;
}

/** First image or video poster, to the right of the summary. Extra images collapse into +N. */
function PostMedia({ post }: { readonly post: CanonicalPostItem }): ReactNode {
  const first = post.images[0];
  if (!first) return null;
  const isVideo = first.videoDurationSec !== undefined;
  const extraImageCount = Math.max(0, post.images.length - 1);
  return (
    <div className="relative h-[60px] w-[80px] shrink-0 overflow-hidden rounded-[12px] bg-secondary">
      <img
        data-slot={isVideo ? 'post-card-video' : 'post-card-image'}
        src={first.src}
        alt={first.alt}
        className="h-full w-full object-cover"
      />
      {isVideo ? (
        <>
          <span
            aria-hidden="true"
            className="absolute inset-0 m-auto inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/45 text-white"
          >
            <Play size={13} strokeWidth={2.4} fill="currentColor" className="translate-x-[1px]" />
          </span>
          <span
            aria-label={`视频 ${formatDurationSec(first.videoDurationSec ?? 0)}`}
            className="absolute right-1 bottom-1 rounded-full bg-black/55 px-1.5 text-[11px] leading-[14px] font-semibold tabular-nums text-white"
          >
            {formatDurationSec(first.videoDurationSec ?? 0)}
          </span>
        </>
      ) : extraImageCount > 0 ? (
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

/**
 * The one post card used in 推荐, 收藏 and search. Title on top; summary below with the image or
 * video on its right; platform and a horizontal 更多 button in the footer. Tapping the card plays
 * it. Shows no counts, heat or rank (AGENTS.md section 2).
 */
export function PostCard({
  post,
  state,
  onSelect,
  onMore
}: {
  readonly post: CanonicalPostItem;
  readonly state: PrototypeAppState;
  readonly onSelect: () => void;
  readonly onMore?: () => void;
}): ReactNode {
  const siteAuthorized =
    !post.requiresSiteCredential || isSiteDomainAuthorized(state, post.sourceDomain);
  return (
    <div
      data-slot="post-card"
      className="relative overflow-hidden rounded-[24px] bg-card shadow-[0_1px_2px_rgba(0,0,0,0.035)]"
    >
      {post.isPresetSample ? (
        // Diagonal ribbon across the top-right corner.
        <span
          data-slot="sample-ribbon"
          className="pointer-events-none absolute top-[14px] right-[-34px] z-10 w-[124px] rotate-45 border-y border-white/85 bg-primary py-[2px] text-center text-[11px] leading-[14px] font-semibold tracking-[0.04em] text-primary-foreground shadow-[0_1px_3px_rgba(0,0,0,0.18)]"
        >
          样帖试听
        </span>
      ) : null}
      <button
        type="button"
        onClick={onSelect}
        className="block w-full px-4 pt-3.5 pb-1 text-left touch-manipulation cursor-pointer transition-colors duration-100 ease-out active:bg-secondary/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <div
          className={cn(
            'text-card-title text-foreground line-clamp-2 break-words [overflow-wrap:anywhere]',
            post.isPresetSample && 'pr-9'
          )}
        >
          {post.postTitle}
        </div>
        <div className="mt-1.5 flex items-start gap-3">
          <p className="min-w-0 flex-1 text-[14px] leading-[20px] text-muted-foreground line-clamp-3 break-words [overflow-wrap:anywhere]">
            {highlightFor(post, state)}
          </p>
          <PostMedia post={post} />
        </div>
      </button>
      <div
        data-slot="post-card-footer"
        className="flex min-h-[44px] items-center justify-between gap-2 pr-1.5 pl-4 text-meta-caption"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-muted-foreground">{post.platformName}</span>
          {siteAuthorized ? null : (
            <span className="inline-flex shrink-0 items-center gap-1 font-medium text-primary">
              <Lock size={12} strokeWidth={2} aria-hidden="true" />
              <span>需要登录</span>
            </span>
          )}
        </span>
        {onMore ? (
          <button
            type="button"
            data-slot="post-card-more"
            aria-label="更多操作"
            onClick={onMore}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground touch-manipulation cursor-pointer transition-[transform,background-color] duration-100 ease-out hover:bg-secondary/60 active:scale-[0.94] active:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Ellipsis size={20} strokeWidth={1.85} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
