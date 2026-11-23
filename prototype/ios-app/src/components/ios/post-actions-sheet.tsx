import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { type PrototypeStore, findAnyPost, isInPlaylist } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import { ExternalLink, ListEnd, ListStart, Play, Trash2, X } from 'lucide-react';
import type { ReactNode } from 'react';

interface Props {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}

const ROW_CLASS =
  'flex min-h-[52px] w-full items-center gap-3 px-4 text-left text-[16px] leading-[22px] touch-manipulation cursor-pointer transition-colors duration-100 ease-out hover:bg-secondary/45 active:bg-secondary/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent';

function ActionRow({
  icon,
  label,
  onClick,
  disabled = false,
  isDestructive = false,
  hasDivider = false
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly isDestructive?: boolean;
  readonly hasDivider?: boolean;
}): ReactNode {
  return (
    <>
      {hasDivider ? <div className="ml-12 h-px bg-border" aria-hidden="true" /> : null}
      <button
        type="button"
        data-slot="post-action"
        disabled={disabled}
        onClick={onClick}
        className={cn(ROW_CLASS, isDestructive ? 'text-destructive' : 'text-foreground')}
      >
        <span aria-hidden="true" className="inline-flex w-5 shrink-0 justify-center">
          {icon}
        </span>
        <span>{label}</span>
      </button>
    </>
  );
}

/** The card's 更多 sheet. 删除 appears only for a card in 收藏. */
export function PostActionsSheet({ state, store }: Props): ReactNode {
  const target = state.postActionTarget;
  const post = target ? findAnyPost(state, target.postId) : undefined;
  const queued = post ? isInPlaylist(state, post.postId) : false;
  const iconProps = { size: 19, strokeWidth: 1.85 } as const;

  return (
    <Sheet
      open={Boolean(post)}
      onOpenChange={(open) => {
        if (!open) store.closePostActions();
      }}
      zIndexClass="z-[56]"
      aria-label="帖子操作"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          <SheetTitle className="truncate px-14">{post?.postTitle ?? ''}</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            aria-label="关闭帖子操作"
            className="absolute right-4"
            onClick={() => store.closePostActions()}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>
        {post ? (
          <div data-slot="post-actions" className="space-y-3 px-4 pt-4 pb-10">
            <div className="overflow-hidden rounded-[24px] bg-card">
              <ActionRow
                icon={<ListEnd {...iconProps} />}
                label={queued ? '已在播放列表' : '加入播放列表'}
                disabled={queued}
                onClick={() => store.queuePost(post.postId, 'END')}
              />
              <ActionRow
                hasDivider
                icon={<ListStart {...iconProps} />}
                label="接下来播放"
                onClick={() => store.queuePost(post.postId, 'NEXT')}
              />
              <ActionRow
                hasDivider
                icon={<ExternalLink {...iconProps} />}
                label="查看原文"
                onClick={() => store.openPostSource(post.postId)}
              />
              <ActionRow
                hasDivider
                icon={<Play {...iconProps} />}
                label="立即播放"
                onClick={() => store.playPostNow(post.postId)}
              />
            </div>
            {target?.source === 'STARRED' ? (
              <div className="overflow-hidden rounded-[24px] bg-card">
                <ActionRow
                  isDestructive
                  icon={<Trash2 {...iconProps} />}
                  label="删除"
                  onClick={() => store.requestUnstar(post.postId)}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/** Asked before 删除 removes a post from 收藏. The post stays in the playlist. */
export function UnstarConfirmDialog({ state, store }: Props): ReactNode {
  if (!state.pendingUnstarPostId) return null;
  return (
    <div className="absolute inset-0 z-[57]">
      <AlertDialog open aria-label="从收藏中删除">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-center">从收藏中删除这篇帖子？</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              variant="destructiveSolid"
              size="lg"
              className="w-full"
              onClick={() => store.confirmUnstar()}
            >
              删除
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => store.cancelUnstar()}>
              取消
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
