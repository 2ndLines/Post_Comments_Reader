import { GroupedSection, ListRow } from '@/components/ios/grouped-list';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  useSheetDragHandle
} from '@/components/ui/sheet';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DENSITY_TIER_LABELS,
  DIRECTOR_MODE_LABELS,
  PLAYBACK_RATES,
  formatPlaybackRate,
  formatTimeMmSs,
  platformNameForDomain
} from '@/data/fixtures';
import { cn } from '@/lib/utils';
import {
  type PrototypeStore,
  findAnyPost,
  getActivePost,
  getAdjacentPostId,
  getReadySec,
  getReadyUtteranceCount
} from '@/state/store';
import type {
  CanonicalPostItem,
  DensityTier,
  DirectorMode,
  PerPostOverride,
  PrototypeAppState,
  UtteranceNode
} from '@/types/contracts';
import {
  Check,
  ChevronDown,
  EyeOff,
  FastForward,
  Headphones,
  Image as ImageIcon,
  KeyRound,
  LoaderCircle,
  Lock,
  Pause,
  Play,
  Rewind,
  ShieldAlert,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  TriangleAlert,
  X
} from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

function PlaybackStatusAlert({ state }: { readonly state: PrototypeAppState }): ReactNode {
  switch (state.playbackKind) {
    case 'PLAYING_LOCAL_OFFLINE_FALLBACK': {
      const msg =
        state.offlineFallbackReason === 'MID_POST_QUOTA_EXHAUSTED_HANDOVER'
          ? '本月合成时长已用完，本篇改用本机语音朗读'
          : '当前无网络，正在用本机语音朗读已下载内容';
      return (
        <div className="px-4 pt-1.5 pb-2">
          <Alert variant="warning">
            <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
            <AlertDescription className="col-start-2">{msg}</AlertDescription>
          </Alert>
        </div>
      );
    }
    case 'BUFFERING_TUNING_WAIT':
      return (
        <output className="flex items-center gap-2 px-5 pt-1 pb-2 text-meta-caption text-muted-foreground">
          <LoaderCircle size={14} strokeWidth={2} className="animate-spin text-primary" />
          <span>正在准备，马上开始</span>
        </output>
      );
    case 'HALTED_INTEGRITY_VIOLATION':
      return (
        <div className="px-4 pt-1.5 pb-2">
          <Alert variant="destructive">
            <ShieldAlert size={16} strokeWidth={1.75} aria-hidden="true" />
            <AlertTitle>内容校验未通过，已停止播放</AlertTitle>
            <AlertDescription>
              收到的内容与原帖不一致，为避免播放被改动的内容，本次播放已中止。
            </AlertDescription>
          </Alert>
        </div>
      );
    default:
      return null;
  }
}

function speakerDisplayName(utt: UtteranceNode): string {
  if (utt.authorId === null) return utt.speakerSlotLabel;
  return utt.isAnonymous ? '匿名用户' : utt.authorId;
}

export function SpeakingWave(): ReactNode {
  return (
    <span
      data-slot="speaking-indicator"
      role="img"
      aria-label="正在说话"
      className="flex h-[13px] w-[14px] items-center justify-between"
    >
      <span className="speaking-bar" />
      <span className="speaking-bar" />
      <span className="speaking-bar" />
      <span className="speaking-bar" />
    </span>
  );
}

const TRANSCRIPT_CARD =
  'block w-full rounded-[24px] bg-card text-left shadow-[0_1px_2px_rgba(0,0,0,0.035)] touch-manipulation transition-[box-shadow,opacity] duration-150 ease-out cursor-pointer active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

function activeRing(isActive: boolean): string {
  return isActive ? 'ring-[1.5px] ring-inset ring-primary/45' : '';
}

function SpeakerLabel({
  utt,
  isActive,
  isSpeaking
}: {
  readonly utt: UtteranceNode;
  readonly isActive: boolean;
  readonly isSpeaking: boolean;
}): ReactNode {
  return (
    <div
      className={cn(
        'flex items-center gap-1.5 text-[13px] leading-[18px] font-medium',
        isActive ? 'text-primary' : 'text-muted-foreground'
      )}
    >
      <span>{speakerDisplayName(utt)}</span>
      {isSpeaking ? <SpeakingWave /> : null}
    </div>
  );
}

function PostBodyBlock({
  utt,
  idx,
  isActive,
  isSpeaking,
  mainText,
  sourceText,
  onSelect,
  onOpenOriginal,
  registerRef
}: {
  readonly utt: UtteranceNode;
  readonly idx: number;
  readonly isActive: boolean;
  readonly isSpeaking: boolean;
  readonly mainText: string;
  readonly sourceText: string | null;
  readonly onSelect: (index: number) => void;
  readonly onOpenOriginal: () => void;
  readonly registerRef: (index: number, el: HTMLButtonElement | null) => void;
}): ReactNode {
  const authorName = speakerDisplayName(utt);
  const initial = utt.isAnonymous ? '匿' : (Array.from(authorName)[0]?.toUpperCase() ?? '#');
  const [isExpanded, setIsExpanded] = useState(false);
  const [isLong, setIsLong] = useState(false);
  const textRef = useRef<HTMLSpanElement | null>(null);

  // Measured after every render while collapsed: long when the text overflows the clamp.
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || isExpanded) return;
    setIsLong(el.scrollHeight > el.clientHeight + 1);
  });

  const isClamped = isLong && !isExpanded;
  return (
    <div
      data-slot="post-body"
      className={cn(
        'relative rounded-[24px] bg-card shadow-[0_1px_2px_rgba(0,0,0,0.035)]',
        activeRing(isActive)
      )}
    >
      <button
        ref={(el) => registerRef(idx, el)}
        data-active={isActive ? 'true' : 'false'}
        type="button"
        onClick={() => onSelect(idx)}
        className={cn(
          'block w-full rounded-[24px] px-4 pt-3.5 text-left touch-manipulation transition-opacity duration-150 ease-out cursor-pointer active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          isLong ? 'pb-1' : 'pb-4'
        )}
      >
        <span className="flex items-center gap-2.5 pr-[88px]">
          <span
            aria-hidden="true"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary text-[13px] leading-[18px] font-semibold text-foreground"
          >
            {initial}
          </span>
          <span
            className={cn(
              'truncate text-[15px] leading-[20px] font-semibold',
              isActive ? 'text-primary' : 'text-foreground'
            )}
          >
            {authorName}
          </span>
          {isSpeaking ? <SpeakingWave /> : null}
        </span>
        {/* Collapsed to five lines with a fade; the original text shows only when expanded. */}
        <span
          ref={textRef}
          data-slot="post-body-text"
          data-collapsed={isClamped ? 'true' : 'false'}
          className={cn(
            'mt-3 block break-words [overflow-wrap:anywhere]',
            !isExpanded && 'max-h-[135px] overflow-hidden',
            isClamped && '[mask-image:linear-gradient(to_bottom,black_70%,transparent)]'
          )}
        >
          <span className="block text-[17px] leading-[27px] text-foreground">{mainText}</span>
          {sourceText ? (
            <span className="mt-2.5 block text-[14px] leading-[20px] text-muted-foreground">
              {sourceText}
            </span>
          ) : null}
        </span>
      </button>
      {isLong ? (
        <button
          type="button"
          data-slot="post-body-toggle"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded((v) => !v)}
          className="mb-1 ml-2 inline-flex min-h-[44px] items-center gap-0.5 rounded-full px-2 text-[14px] leading-[20px] font-medium text-primary touch-manipulation cursor-pointer active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {isExpanded ? '收起' : '展开全文'}
          <ChevronDown
            size={16}
            strokeWidth={2}
            aria-hidden="true"
            className={cn('transition-transform duration-200 ease-out', isExpanded && 'rotate-180')}
          />
        </button>
      ) : null}
      <button
        type="button"
        onClick={onOpenOriginal}
        className="absolute top-3 right-3 inline-flex h-8 items-center rounded-full bg-primary/10 px-3 text-[13px] leading-[18px] font-medium text-primary touch-manipulation transition-opacity cursor-pointer hover:opacity-80 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        查看原帖
      </button>
    </div>
  );
}

function TranscriptLineItem({
  utt,
  idx,
  isActive,
  isSpeaking,
  perPostOverride,
  isOriginalTextShown,
  isPostBody,
  onSelect,
  onOpenOriginal,
  registerRef
}: {
  readonly utt: UtteranceNode;
  readonly idx: number;
  readonly isActive: boolean;
  readonly isSpeaking: boolean;
  readonly perPostOverride: PerPostOverride;
  readonly isOriginalTextShown: boolean;
  readonly isPostBody: boolean;
  readonly onSelect: (index: number) => void;
  readonly onOpenOriginal: () => void;
  readonly registerRef: (index: number, el: HTMLButtonElement | null) => void;
}): ReactNode {
  const isImageOnly = utt.mediaOnlyType === 'IMAGE' || utt.utteranceKind === 'MEDIA_NOTICE';

  if (isImageOnly) {
    return (
      <div className={cn(utt.isReplyIndented && 'ml-5')}>
        <button
          ref={(el) => registerRef(idx, el)}
          data-active={isActive ? 'true' : 'false'}
          type="button"
          onClick={() => onSelect(idx)}
          className={cn(TRANSCRIPT_CARD, 'px-4 py-3', activeRing(isActive))}
        >
          <SpeakerLabel utt={utt} isActive={isActive} isSpeaking={isSpeaking} />
          <div
            className={cn(
              'mt-1.5 inline-flex items-center gap-1.5',
              isActive ? 'text-transcript-active text-foreground' : 'text-transcript-idle'
            )}
          >
            <ImageIcon size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>图片评论，未附文字</span>
          </div>
        </button>
      </div>
    );
  }

  const showTranslationPrimary =
    Boolean(utt.translatedText) && perPostOverride !== 'ORIGINAL_AUDIO';
  const mainText = showTranslationPrimary
    ? (utt.translatedText ?? utt.cleanSourceText)
    : utt.cleanSourceText;
  const shouldShowSourceBelow = showTranslationPrimary && isOriginalTextShown;

  if (isPostBody) {
    return (
      <PostBodyBlock
        utt={utt}
        idx={idx}
        isActive={isActive}
        isSpeaking={isSpeaking}
        mainText={mainText}
        sourceText={shouldShowSourceBelow ? utt.cleanSourceText : null}
        onSelect={onSelect}
        onOpenOriginal={onOpenOriginal}
        registerRef={registerRef}
      />
    );
  }

  const lineButton = (
    <button
      ref={(el) => registerRef(idx, el)}
      data-active={isActive ? 'true' : 'false'}
      type="button"
      onClick={() => onSelect(idx)}
      className={cn(TRANSCRIPT_CARD, 'px-4 py-3', activeRing(isActive))}
    >
      <SpeakerLabel utt={utt} isActive={isActive} isSpeaking={isSpeaking} />
      <p
        className={cn(
          'mt-1.5 break-words [overflow-wrap:anywhere]',
          isActive ? 'text-transcript-active text-foreground' : 'text-transcript-idle'
        )}
      >
        {mainText}
      </p>
      {shouldShowSourceBelow ? (
        <p className="mt-1.5 break-words [overflow-wrap:anywhere] text-[14px] leading-[20px] text-muted-foreground">
          {utt.cleanSourceText}
        </p>
      ) : null}
    </button>
  );

  return <div className={cn(utt.isReplyIndented && 'ml-5')}>{lineButton}</div>;
}

function NowPlayingHeader({
  platformName,
  postTitle,
  onCollapse,
  onOpenOptions
}: {
  readonly platformName: string;
  readonly postTitle: string;
  readonly onCollapse: () => void;
  readonly onOpenOptions: () => void;
}): ReactNode {
  const dragHandlers = useSheetDragHandle();

  return (
    <div
      className="bg-background px-4 pt-[54px] pb-2 touch-none select-none cursor-grab active:cursor-grabbing"
      {...(dragHandlers ?? {})}
    >
      <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-border/80" aria-hidden="true" />
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="glass"
          size="icon"
          aria-label="收起播放页"
          onClick={onCollapse}
          className="shrink-0"
        >
          <ChevronDown size={20} strokeWidth={1.85} />
        </Button>

        <span className="min-w-0 truncate px-2 text-meta-caption font-medium text-muted-foreground">
          {platformName}
        </span>

        <Button
          variant="glass"
          size="icon"
          aria-label="播放选项"
          onClick={onOpenOptions}
          className="shrink-0"
        >
          <SlidersHorizontal size={19} strokeWidth={1.85} />
        </Button>
      </div>

      <h2 className="mt-3 text-[20px] leading-[25px] font-semibold tracking-[-0.012em] text-foreground line-clamp-2 break-words [overflow-wrap:anywhere]">
        {postTitle}
      </h2>
    </div>
  );
}

export function NowPlayingSheet({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const wasExpandedRef = useRef(false);

  const post = getActivePost(state);
  const currentUtt = post.utterances[state.activeUtteranceIndex] ?? post.utterances[0];
  const isHalted = state.playbackKind === 'HALTED_INTEGRITY_VIOLATION';
  const isBuffering = state.playbackKind === 'BUFFERING_TUNING_WAIT';
  const isPlaying =
    state.playbackKind === 'PLAYING_CLOUD_PRIMARY' ||
    state.playbackKind === 'PLAYING_CLOUD_HEDGED_SECONDARY' ||
    state.playbackKind === 'PLAYING_LOCAL_OFFLINE_FALLBACK';

  const currentAbsSec = (currentUtt?.startOffsetSec ?? 0) + state.chapterElapsedSec;
  const readyCount = getReadyUtteranceCount(state);
  const isGenerating = readyCount < post.utterances.length;
  const readySec = getReadySec(state);
  const remainingSec = Math.max(0, readySec - currentAbsSec);
  const hasCrossLangUtterances = post.utterances.some(
    (u) => u.utteranceKind === 'CROSS_LANG_TRANSLATED' && Boolean(u.translatedText)
  );
  const isOriginalModeLocked = state.perPostOverride === 'ORIGINAL_AUDIO';
  const prevPostId = getAdjacentPostId(state, -1);
  const nextPostId = getAdjacentPostId(state, 1);

  const showStatusAlert =
    state.playbackKind === 'HALTED_INTEGRITY_VIOLATION' ||
    state.playbackKind === 'PLAYING_LOCAL_OFFLINE_FALLBACK';

  useEffect(() => {
    if (!state.isNowPlayingExpanded) {
      wasExpandedRef.current = false;
      return;
    }
    const justOpened = !wasExpandedRef.current;
    wasExpandedRef.current = true;
    const activeEl = itemRefs.current.get(state.activeUtteranceIndex);
    if (!activeEl || typeof activeEl.scrollIntoView !== 'function') return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    activeEl.scrollIntoView({
      block: 'center',
      behavior: justOpened || showStatusAlert || prefersReduced ? 'auto' : 'smooth'
    });
  }, [state.activeUtteranceIndex, state.isNowPlayingExpanded, showStatusAlert]);

  const registerRef = (idx: number, el: HTMLButtonElement | null): void => {
    if (el) {
      itemRefs.current.set(idx, el);
    } else {
      itemRefs.current.delete(idx);
    }
  };

  const isStackedSheetOpen =
    state.isPlaybackOptionsOpen ||
    state.isDirectorSheetOpen ||
    state.isSiteLoginSheetOpen ||
    state.isInAppBrowserOpen;
  const postBodyIdx = post.utterances.findIndex(
    (u) =>
      u.authorRoleTag === 'OP' && (u.unitKind === 'POST_BODY' || u.unitKind === 'VIDEO_TRANSCRIPT')
  );

  return (
    <Sheet
      open={state.isNowPlayingExpanded}
      onOpenChange={(open) => store.setNowPlayingExpanded(open)}
      variant="full"
      isRecessed={isStackedSheetOpen}
      zIndexClass="z-30"
      aria-label="全屏播控与原文译文对照抽屉"
    >
      <NowPlayingHeader
        platformName={post.platformName}
        postTitle={post.postTitle}
        onCollapse={() => store.setNowPlayingExpanded(false)}
        onOpenOptions={() => store.setPlaybackOptionsOpen(true)}
      />

      <PlaybackStatusAlert state={state} />

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className="scroll-edge-top pointer-events-none absolute inset-x-0 top-0 z-10 h-6"
          aria-hidden="true"
        />
        <ScrollArea className="min-h-0 flex-1 bg-background px-4 pt-3 pb-6 space-y-2.5">
          {post.utterances.slice(0, readyCount).map((utt, idx) => {
            const prevChapterId = idx > 0 ? post.utterances[idx - 1]?.chapterId : '';
            const showHeader = utt.chapterId !== prevChapterId;
            return (
              <div key={utt.utteranceId}>
                {showHeader ? (
                  <div className="px-1 pt-2 pb-2.5 text-[13px] leading-[18px] font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">
                    {utt.chapterTitle}
                  </div>
                ) : null}
                <TranscriptLineItem
                  utt={utt}
                  idx={idx}
                  isActive={
                    idx === state.activeUtteranceIndex && state.chapterElapsedSec < utt.durationSec
                  }
                  isSpeaking={idx === state.activeUtteranceIndex && isPlaying}
                  perPostOverride={state.perPostOverride}
                  isOriginalTextShown={state.isOriginalTextShown}
                  isPostBody={idx === postBodyIdx}
                  onSelect={(index) => store.selectUtteranceIndex(index)}
                  onOpenOriginal={() => store.openInAppBrowser()}
                  registerRef={registerRef}
                />
              </div>
            );
          })}
          {isGenerating ? (
            <output className="flex items-center gap-2 py-3 text-meta-caption text-muted-foreground">
              <LoaderCircle size={14} strokeWidth={2} className="animate-spin text-primary" />
              <span>正在生成后续评论</span>
            </output>
          ) : null}
        </ScrollArea>
        <div
          className="scroll-edge-bottom pointer-events-none absolute inset-x-0 bottom-0 z-10 h-7"
          aria-hidden="true"
        />
      </div>

      <div className="bg-background px-3 pt-1 pb-[22px]">
        <div
          data-slot="player-controls"
          className="rounded-[24px] bg-card px-4 pt-2 pb-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.035)]"
        >
          <Slider
            aria-label="全帖音频播放进度滑轨"
            valueSec={currentAbsSec}
            maxSec={readySec}
            isOpenEnded={isGenerating}
            disabled={isHalted}
            onSeekSec={(sec) => store.seekToAbsolutePostSec(sec)}
          />
          <div className="-mt-1 flex items-center justify-between text-meta-caption tabular-nums text-muted-foreground">
            <span>{formatTimeMmSs(currentAbsSec)}</span>
            <span>
              {isGenerating
                ? `已准备 ${readyCount} 段`
                : remainingSec > 0
                  ? `-${formatTimeMmSs(remainingSec)}`
                  : formatTimeMmSs(readySec)}
            </span>
          </div>

          <div className="mt-1.5 flex items-center justify-between">
            <Button
              variant="ghost"
              size="icon"
              disabled={!prevPostId}
              aria-label="上一篇"
              onClick={() => store.skipToAdjacentPost(-1)}
            >
              <SkipBack size={20} strokeWidth={1.85} />
            </Button>

            <Button
              variant="ghost"
              size="icon"
              disabled={isHalted}
              aria-label="三击切换上一章或倒退 15 秒"
              onClick={() => store.previousOrRewindByGuard()}
            >
              <Rewind size={22} strokeWidth={1.85} />
            </Button>

            <button
              type="button"
              disabled={isHalted}
              aria-label={isBuffering ? '正在准备，点击暂停' : isPlaying ? '暂停播放' : '继续播放'}
              onClick={() => store.togglePlayPause()}
              className="inline-flex h-16 w-16 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-[0_4px_14px_rgba(0,122,255,0.28)] touch-manipulation transition-transform duration-100 ease-out cursor-pointer hover:opacity-92 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-45"
            >
              {isBuffering ? (
                <LoaderCircle size={28} strokeWidth={2.2} className="animate-spin" />
              ) : isPlaying ? (
                <Pause size={28} fill="currentColor" strokeWidth={1.5} />
              ) : (
                <Play
                  size={28}
                  fill="currentColor"
                  strokeWidth={1.5}
                  className="translate-x-[2px]"
                />
              )}
            </button>

            <Button
              variant="ghost"
              size="icon"
              disabled={isHalted}
              aria-label="切换下一段落"
              onClick={() => store.nextChapterOrUtterance()}
            >
              <FastForward size={22} strokeWidth={1.85} />
            </Button>

            <Button
              variant="ghost"
              size="icon"
              disabled={!nextPostId}
              aria-label="下一篇"
              onClick={() => store.skipToAdjacentPost(1)}
            >
              <SkipForward size={20} strokeWidth={1.85} />
            </Button>
          </div>

          <div
            data-slot="player-toolbar"
            className="mt-1.5 flex items-center justify-between border-t border-border/70 pt-1"
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label="切换播放倍速"
              onClick={() => store.cyclePlaybackRate()}
              className="min-w-[56px] flex-1 tabular-nums text-muted-foreground"
            >
              {formatPlaybackRate(state.playbackRate)}
            </Button>

            {hasCrossLangUtterances ? (
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={state.isOriginalTextShown}
                aria-label="显示原文"
                disabled={isOriginalModeLocked}
                onClick={() => store.setOriginalTextShown(!state.isOriginalTextShown)}
                className={cn(
                  'flex-1',
                  state.isOriginalTextShown && !isOriginalModeLocked
                    ? 'text-primary'
                    : 'text-muted-foreground'
                )}
              >
                {isOriginalModeLocked ? '当前为原文朗读' : '翻译'}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={post.isStarred}
              aria-label={post.isStarred ? '取消收藏' : '收藏这篇帖子'}
              onClick={() => store.toggleStarActivePost()}
              className={cn('flex-1', post.isStarred ? 'text-primary' : 'text-muted-foreground')}
            >
              {post.isStarred ? '已收藏' : '收藏'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label="打开播放列表"
              onClick={() => store.setPlaylistSheetOpen(true)}
              className="flex-1 text-muted-foreground"
            >
              播放列表
            </Button>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

export function PlaybackOptionsSheet({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const post = getActivePost(state);
  const isTier3Source = post.languageTier === 'TIER_3';

  return (
    <Sheet
      open={state.isPlaybackOptionsOpen}
      onOpenChange={(open) => store.setPlaybackOptionsOpen(open)}
      zIndexClass="z-40"
      aria-label="播放选项"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          <SheetTitle>播放选项</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            className="absolute right-4"
            aria-label="关闭播放选项"
            onClick={() => store.setPlaybackOptionsOpen(false)}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1 px-4 pt-4 pb-7 space-y-5">
          <GroupedSection
            title="朗读方式"
            {...(isTier3Source ? { footer: '该帖语种暂不支持原文朗读，已自动转为译文播报。' } : {})}
          >
            <div className="p-2">
              <Tabs
                value={state.perPostOverride}
                onValueChange={(val) => store.setPerPostOverride(val as PerPostOverride)}
              >
                <TabsList className="grid-cols-3">
                  <TabsTrigger value="AUTO">自动</TabsTrigger>
                  <TabsTrigger value="TRANSLATED_ONLY">译文</TabsTrigger>
                  <TabsTrigger value="ORIGINAL_AUDIO" disabled={isTier3Source}>
                    原文
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
          </GroupedSection>

          <GroupedSection title="播放倍速">
            <div className="p-2">
              <Tabs
                value={String(state.playbackRate)}
                onValueChange={(val) =>
                  store.setPlaybackRate(Number(val) as PrototypeAppState['playbackRate'])
                }
              >
                <TabsList className="grid-cols-4">
                  {PLAYBACK_RATES.map((rate) => (
                    <TabsTrigger key={rate} value={String(rate)}>
                      {formatPlaybackRate(rate)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>
          </GroupedSection>

          <GroupedSection>
            <ListRow
              label="编导偏好"
              value={DIRECTOR_MODE_LABELS[state.directorPrefs.mode].title}
              onClick={() => store.setDirectorSheetOpen(true)}
            />
          </GroupedSection>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

export function DirectorPreferencesSheet({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const modes: readonly DirectorMode[] = [
    'SOLO_RADIO',
    'ROUNDTABLE',
    'FIRESIDE',
    'RAPID_FIRE',
    'CROWDSOURCED_LIST'
  ];
  const switches: ReadonlyArray<{
    field: 'isOpMustRead' | 'isPitfallBoostEnabled' | 'shouldFilterLowInfo';
    label: string;
    checked: boolean;
  }> = [
    {
      field: 'isOpMustRead',
      label: '必读原帖作者回复',
      checked: state.directorPrefs.isOpMustRead
    },
    {
      field: 'isPitfallBoostEnabled',
      label: '实测避坑与反转加权',
      checked: state.directorPrefs.isPitfallBoostEnabled
    },
    {
      field: 'shouldFilterLowInfo',
      label: '过滤无意义重复短句',
      checked: state.directorPrefs.shouldFilterLowInfo
    }
  ];

  return (
    <Sheet
      open={state.isDirectorSheetOpen}
      onOpenChange={(open) => store.setDirectorSheetOpen(open)}
      zIndexClass="z-40"
      aria-label="编导偏好"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="relative flex items-center justify-center bg-background">
          <SheetTitle>编导偏好</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            className="absolute right-4"
            aria-label="关闭编导偏好"
            onClick={() => store.setDirectorSheetOpen(false)}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1 px-4 pt-4 pb-7 space-y-5">
          <GroupedSection title="内容详略">
            <div className="p-2 space-y-2">
              <Tabs
                value={state.directorPrefs.densityTier}
                onValueChange={(val) => store.setDensityTier(val as DensityTier)}
              >
                <TabsList className="grid-cols-3">
                  <TabsTrigger value="BRIEF">{DENSITY_TIER_LABELS.BRIEF.title}</TabsTrigger>
                  <TabsTrigger value="STANDARD">{DENSITY_TIER_LABELS.STANDARD.title}</TabsTrigger>
                  <TabsTrigger value="DEEP" className="gap-1">
                    <span>{DENSITY_TIER_LABELS.DEEP.title}</span>
                    {state.subscriptionTier !== 'PRO' ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-secondary px-1.5 py-0.5 text-[11px] leading-[14px] font-semibold text-muted-foreground">
                        <Lock size={10} strokeWidth={1.75} aria-hidden="true" />
                        <span>PRO</span>
                      </span>
                    ) : null}
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              {state.deepTierUpgradeNoticeVisible ? (
                <Alert variant="warning">
                  <Lock size={15} strokeWidth={1.75} aria-hidden="true" />
                  <AlertDescription className="col-start-2">深度档位需要 PRO 方案</AlertDescription>
                </Alert>
              ) : null}
            </div>
          </GroupedSection>

          <GroupedSection title="播报风格">
            {modes.map((m) => {
              const meta = DIRECTOR_MODE_LABELS[m];
              const selected = state.directorPrefs.mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => store.setDirectorMode(m)}
                  className="flex min-h-[54px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left touch-manipulation transition-colors cursor-pointer hover:bg-secondary/45 active:bg-secondary/65 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                >
                  <div className="min-w-0">
                    <div className="text-[15px] leading-[20px] font-medium text-foreground">
                      {meta.title}
                    </div>
                    <div className="mt-0.5 text-[12px] leading-[16px] text-muted-foreground">
                      {meta.summary}
                    </div>
                  </div>
                  {selected ? (
                    <Check size={17} strokeWidth={2.2} className="shrink-0 text-primary" />
                  ) : null}
                </button>
              );
            })}
          </GroupedSection>

          <GroupedSection title="选取偏好">
            {switches.map((sw) => (
              <ListRow
                key={sw.field}
                label={sw.label}
                trailing={
                  <Switch
                    checked={sw.checked}
                    aria-label={sw.label}
                    onCheckedChange={() => store.toggleDirectorBoolean(sw.field)}
                  />
                }
              />
            ))}
          </GroupedSection>
        </ScrollArea>

        <SheetFooter className="space-y-2">
          <Button
            size="lg"
            className="w-full"
            onClick={() => store.applyDirectorPrefsAndRegenerate()}
          >
            应用并重新生成
          </Button>
          <p className="text-center text-[12px] text-muted-foreground">
            重新生成会按新任务计算时长。
          </p>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function ShareExtensionSheet({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const isOpen = state.shareOverlayScenario !== 'NONE';
  const isUnauth = !state.isAuthenticated;
  const isAuthDeferred = state.shareOverlayScenario === 'AUTH_SITE_DEFERRED';

  let iconNode: ReactNode;
  let iconStyleClass: string;
  let titleText: string;
  let bodyText: string;
  let primaryLabel: string;
  let secondaryLabel: string;

  if (isUnauth) {
    iconStyleClass = 'bg-[var(--status-danger-bg)] text-[var(--status-danger-fg)]';
    iconNode = <ShieldAlert size={20} strokeWidth={1.75} aria-hidden="true" />;
    titleText = '请先登录';
    bodyText = '登录后才能把帖子加入收听队列。';
    primaryLabel = '打开 App 登录';
    secondaryLabel = '取消';
  } else if (isAuthDeferred) {
    iconStyleClass = 'bg-[var(--status-private-bg)] text-[var(--status-private-fg)]';
    iconNode = <KeyRound size={20} strokeWidth={1.75} aria-hidden="true" />;
    titleText = '已加入队列';
    bodyText = '这个网站需要登录，请在 App 中完成登录后收听。';
    primaryLabel = '打开 App';
    secondaryLabel = '完成';
  } else {
    iconStyleClass = 'bg-[var(--status-verified-bg)] text-[var(--status-verified-fg)]';
    iconNode = <Check size={20} strokeWidth={2} aria-hidden="true" />;
    titleText = '已加入收听队列';
    bodyText = '内容已保存，可以随时收听。';
    primaryLabel = '立即收听';
    secondaryLabel = '完成';
  }

  return (
    <Sheet
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) store.dismissShareOverlay();
      }}
      zIndexClass="z-50"
      aria-label="分享扩展面板"
    >
      <SheetContent className="px-5 pb-[42px] pt-2 text-center space-y-4">
        <div className="pt-2 flex flex-col items-center space-y-2.5">
          <div
            className={cn(
              'inline-flex h-10 w-10 items-center justify-center rounded-full',
              iconStyleClass
            )}
          >
            {iconNode}
          </div>
          <h3 className="text-section-title text-foreground">{titleText}</h3>
          <p className="text-[14px] leading-[20px] text-muted-foreground">{bodyText}</p>
        </div>

        <div className="space-y-2">
          <Button size="lg" className="w-full" onClick={() => store.openMainAppFromShareOverlay()}>
            {primaryLabel}
          </Button>
          <Button variant="ghost" className="w-full" onClick={() => store.dismissShareOverlay()}>
            {secondaryLabel}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Stand-in for the site's own sign-in page as it loads in the in-app browser. */
function SiteLoginPage({
  domain,
  onSignIn
}: {
  readonly domain: string;
  readonly onSignIn: () => void;
}): ReactNode {
  const fieldClass =
    'h-11 w-full rounded-[10px] border border-border bg-background px-3 text-[16px] text-foreground outline-none placeholder:text-muted-foreground focus:border-primary';
  return (
    <ScrollArea className="min-h-0 flex-1 bg-card px-6 pt-12 pb-10">
      <form
        data-slot="site-login-page"
        className="mx-auto max-w-[300px] space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          onSignIn();
        }}
      >
        <div className="space-y-1 text-center">
          <div className="text-[22px] leading-[28px] font-bold text-foreground">
            {platformNameForDomain(domain)}
          </div>
          <div className="break-all text-[14px] leading-[20px] text-muted-foreground">
            登录到 {domain}
          </div>
        </div>
        <div className="space-y-3">
          <input
            type="text"
            autoComplete="off"
            aria-label="用户名或邮箱"
            placeholder="用户名或邮箱"
            className={fieldClass}
          />
          <input
            type="password"
            autoComplete="off"
            aria-label="密码"
            placeholder="密码"
            className={fieldClass}
          />
        </div>
        <button
          type="submit"
          className="h-11 w-full rounded-[10px] bg-primary text-[16px] font-semibold text-primary-foreground touch-manipulation cursor-pointer active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          登录
        </button>
      </form>
    </ScrollArea>
  );
}

/**
 * Site sign-in happens on the site's official page inside the in-app browser. When the page
 * signs in, the session stays in this device's keychain; nothing is uploaded.
 */
export function SiteKeychainAuthSheet({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const domain = state.siteLoginTargetDomain;
  return (
    <Sheet
      open={state.isSiteLoginSheetOpen && Boolean(domain)}
      onOpenChange={(next) => {
        if (!next) store.closeSiteAuthorizationSheet();
      }}
      variant="full"
      zIndexClass="z-40"
      aria-label="站点登录"
    >
      <InAppBrowserHeader host={domain ?? ''} onClose={() => store.closeSiteAuthorizationSheet()} />
      {domain ? (
        <SiteLoginPage
          domain={domain}
          onSignIn={() => store.completeSiteAuthorizationInKeychain()}
        />
      ) : null}
    </Sheet>
  );
}

export function LockScreenOverlay({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const post = getActivePost(state);
  const currentUtt = post.utterances[state.activeUtteranceIndex] ?? post.utterances[0];
  const masked = state.isLockScreenPrivacyEnabled;
  const displayTitle = masked ? '音频内容播放中' : post.postTitle;
  const displaySub = masked
    ? '隐私防窥模式已启用'
    : `${post.platformName} · ${currentUtt?.speakerSlotLabel ?? ''}`;
  const isHalted = state.playbackKind === 'HALTED_INTEGRITY_VIOLATION';
  const isPlaying = state.playbackKind !== 'PAUSED' && !isHalted;

  return (
    <section
      aria-label="iOS 锁屏与车载媒体防窥预览"
      className="absolute inset-0 z-40 flex flex-col justify-between px-4 pt-[68px] pb-[36px] text-white"
      style={{ background: 'linear-gradient(180deg, #151922 0%, #0d1016 100%)' }}
    >
      <div className="text-center">
        <div className="text-[13px] font-medium text-white/70">锁屏预览</div>
        <div className="mt-1 text-lock-clock tabular-nums">09:41</div>
      </div>

      <div className="space-y-3">
        <div className="rounded-[28px] border border-white/18 bg-white/12 p-4 backdrop-blur-xl shadow-lg space-y-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white">
              {masked ? (
                <EyeOff size={16} strokeWidth={1.75} />
              ) : (
                <Headphones size={16} strokeWidth={1.75} />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[16px] leading-[22px] font-semibold text-white line-clamp-2 break-words [overflow-wrap:anywhere]">
                {displayTitle}
              </div>
              <div className="mt-0.5 text-[13px] text-white/75 truncate">{displaySub}</div>
            </div>
          </div>

          <div className="flex items-center justify-around gap-2 pt-1">
            <button
              type="button"
              disabled={isHalted}
              aria-label="模拟耳机三击切换上一章或倒退 15 秒"
              onClick={() => store.previousOrRewindByGuard()}
              className="inline-flex min-h-[48px] min-w-[48px] items-center justify-center rounded-full bg-white/15 text-white touch-manipulation transition-[transform,background-color] duration-100 ease-out cursor-pointer hover:bg-white/24 active:scale-[0.93] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:pointer-events-none disabled:opacity-40"
            >
              <SkipBack size={20} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              disabled={isHalted}
              aria-label="模拟耳机单击暂停或继续播放"
              onClick={() => store.togglePlayPause()}
              className="inline-flex min-h-[54px] min-w-[54px] items-center justify-center rounded-full bg-white text-[#111315] touch-manipulation transition-[transform,opacity] duration-100 ease-out cursor-pointer hover:opacity-92 active:scale-[0.93] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:pointer-events-none disabled:opacity-40"
            >
              {isPlaying ? (
                <Pause size={22} strokeWidth={2} />
              ) : (
                <Play size={22} strokeWidth={2} className="translate-x-[1px]" />
              )}
            </button>
            <button
              type="button"
              disabled={isHalted}
              aria-label="模拟耳机双击切换下一章"
              onClick={() => store.nextChapterOrUtterance()}
              className="inline-flex min-h-[48px] min-w-[48px] items-center justify-center rounded-full bg-white/15 text-white touch-manipulation transition-[transform,background-color] duration-100 ease-out cursor-pointer hover:bg-white/24 active:scale-[0.93] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:pointer-events-none disabled:opacity-40"
            >
              <SkipForward size={20} strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <div className="flex min-h-[52px] items-center justify-between rounded-[24px] border border-white/18 bg-white/12 px-4 backdrop-blur-xl">
          <span className="text-[14px] font-medium text-white">锁屏隐私模式</span>
          <Switch
            checked={masked}
            aria-label="锁屏隐私模式"
            onCheckedChange={(checked) => store.setLockScreenPrivacyEnabled(checked)}
          />
        </div>

        <Button
          size="lg"
          onClick={() => store.setLockScreenPreviewOpen(false)}
          className="w-full bg-white text-[#141517] hover:bg-white/92"
        >
          返回 App
        </Button>
      </div>
    </section>
  );
}

const HIGH_RISK_COPY: Readonly<
  Record<
    'CRYPTO_WIPE_LOCAL' | 'ACCOUNT_ERASURE' | 'SIGN_OUT' | 'REVOKE_ALL_SITES',
    {
      title: string;
      body: string;
      action: string;
    }
  >
> = {
  CRYPTO_WIPE_LOCAL: {
    title: '清除本机数据',
    body: '将删除本机缓存、已下载的帖子和站点登录信息，无法恢复。',
    action: '清除'
  },
  ACCOUNT_ERASURE: {
    title: '注销账号',
    body: '将删除云端账户、时长记录和本机全部数据，无法恢复。',
    action: '注销账号'
  },
  SIGN_OUT: {
    title: '退出登录',
    body: '将清除本机缓存、已下载的帖子和站点登录信息，并销毁本机加密密钥。云端账号和时长记录会保留。',
    action: '退出登录'
  },
  REVOKE_ALL_SITES: {
    title: '清除站点登录信息',
    body: '将删除本机保存的全部站点登录信息，需要登录的帖子要重新登录后才能收听。',
    action: '清除'
  }
};

export function HighRiskConfirmDialog({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const isOpen = state.highRiskDialog !== 'NONE';
  const copy =
    state.highRiskDialog === 'NONE'
      ? HIGH_RISK_COPY.CRYPTO_WIPE_LOCAL
      : HIGH_RISK_COPY[state.highRiskDialog];
  const { title, body } = copy;

  return (
    <AlertDialog open={isOpen} aria-label={title}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            variant="destructiveSolid"
            size="lg"
            className="w-full"
            onClick={() => store.confirmHighRiskAction()}
          >
            {copy.action}
          </Button>
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => store.openHighRiskDialog('NONE')}
          >
            取消
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function InAppBrowserHeader({
  host,
  onClose
}: {
  readonly host: string;
  readonly onClose: () => void;
}): ReactNode {
  const dragHandlers = useSheetDragHandle();
  return (
    <div
      className="flex items-center gap-2 border-b border-border/60 bg-background px-3 pt-[54px] pb-2 touch-none select-none"
      {...(dragHandlers ?? {})}
    >
      <Button variant="glass" size="icon" aria-label="关闭内置浏览器" onClick={onClose}>
        <X size={18} strokeWidth={1.75} />
      </Button>
      <div className="flex min-h-[40px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full bg-secondary px-3 text-[13px] font-medium text-foreground">
        <Lock
          size={12}
          strokeWidth={2}
          aria-hidden="true"
          className="shrink-0 text-muted-foreground"
        />
        <span className="truncate">{host}</span>
      </div>
      <div className="w-[44px] shrink-0" aria-hidden="true" />
    </div>
  );
}

function InAppBrowserPage({ post }: { readonly post: CanonicalPostItem }): ReactNode {
  const authorId = post.utterances.find((u) => u.authorRoleTag === 'OP')?.authorId;
  return (
    <ScrollArea className="min-h-0 flex-1 bg-card px-5 pt-5 pb-10 space-y-4">
      <div className="text-meta-caption font-medium text-muted-foreground">{post.platformName}</div>
      <h2 className="text-section-title text-foreground break-words [overflow-wrap:anywhere]">
        {post.postTitle}
      </h2>
      {authorId ? <div className="text-[13px] text-muted-foreground">{authorId}</div> : null}
      <div className="space-y-2.5" aria-hidden="true">
        <div className="h-3 w-full rounded-full bg-secondary" />
        <div className="h-3 w-[92%] rounded-full bg-secondary" />
        <div className="h-3 w-[96%] rounded-full bg-secondary" />
        <div className="h-3 w-[64%] rounded-full bg-secondary" />
      </div>
      <p className="break-all font-mono-metric text-[12px] leading-[16px] text-muted-foreground">
        {post.sourceUrl}
      </p>
      {post.requiresSiteCredential ? (
        <p className="text-[13px] leading-[18px] text-muted-foreground">
          已使用本机保存的站点登录信息打开此页。
        </p>
      ) : null}
    </ScrollArea>
  );
}

function InAppBrowserDocumentPage({
  document
}: {
  readonly document: { readonly title: string; readonly url: string };
}): ReactNode {
  return (
    <ScrollArea className="min-h-0 flex-1 bg-card px-5 pt-5 pb-10 space-y-4">
      <h2 className="text-section-title text-foreground break-words [overflow-wrap:anywhere]">
        {document.title}
      </h2>
      <p className="text-[14px] leading-[20px] text-muted-foreground">
        这是占位页面，正式文本由法务提供后在此显示。
      </p>
      <div className="space-y-2.5" aria-hidden="true">
        <div className="h-3 w-full rounded-full bg-secondary" />
        <div className="h-3 w-[94%] rounded-full bg-secondary" />
        <div className="h-3 w-[88%] rounded-full bg-secondary" />
        <div className="h-3 w-[60%] rounded-full bg-secondary" />
      </div>
      <p className="break-all font-mono-metric text-[12px] leading-[16px] text-muted-foreground">
        {document.url}
      </p>
    </ScrollArea>
  );
}

function hostOf(url: string, fallback: string): string {
  try {
    return new URL(url).host;
  } catch {
    return fallback;
  }
}

export function InAppBrowserSheet({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  // 查看原文 on a card opens that post; the player's 原文 opens the playing one.
  const post =
    (state.browserPostId ? findAnyPost(state, state.browserPostId) : undefined) ??
    getActivePost(state);
  const doc = state.browserDocument;
  const host = doc ? hostOf(doc.url, 'example.com') : hostOf(post.sourceUrl, post.sourceDomain);

  return (
    <Sheet
      open={state.isInAppBrowserOpen}
      onOpenChange={(open) => {
        if (!open) store.closeInAppBrowser();
      }}
      variant="full"
      zIndexClass="z-40"
      aria-label="内置浏览器"
    >
      <InAppBrowserHeader host={host} onClose={() => store.closeInAppBrowser()} />
      {doc ? <InAppBrowserDocumentPage document={doc} /> : <InAppBrowserPage post={post} />}
    </Sheet>
  );
}
