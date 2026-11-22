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
import { DENSITY_TIER_LABELS, DIRECTOR_MODE_LABELS, formatTimeMmSs } from '@/data/fixtures';
import { cn } from '@/lib/utils';
import { type PrototypeStore, getActivePost, getAdjacentPostId } from '@/state/store';
import type {
  DensityTier,
  DirectorMode,
  PerPostOverride,
  PrototypeAppState,
  UtteranceNode
} from '@/types/contracts';
import {
  Bookmark,
  Check,
  ChevronDown,
  Ellipsis,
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
  Star,
  TriangleAlert,
  X
} from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';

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

function TranscriptLineItem({
  utt,
  idx,
  isActive,
  perPostOverride,
  isOriginalTextShown,
  onSelect,
  registerRef
}: {
  readonly utt: UtteranceNode;
  readonly idx: number;
  readonly isActive: boolean;
  readonly perPostOverride: PerPostOverride;
  readonly isOriginalTextShown: boolean;
  readonly onSelect: (index: number) => void;
  readonly registerRef: (index: number, el: HTMLButtonElement | null) => void;
}): ReactNode {
  const isImageOnly = utt.mediaOnlyType === 'IMAGE' || utt.utteranceKind === 'MEDIA_NOTICE';

  if (isImageOnly) {
    return (
      <div className="py-2">
        <button
          ref={(el) => registerRef(idx, el)}
          type="button"
          onClick={() => onSelect(idx)}
          className="w-full rounded-xl py-2 text-left transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <div
            className={cn(
              'text-[12px] font-medium',
              isActive ? 'text-primary' : 'text-muted-foreground'
            )}
          >
            {utt.speakerSlotLabel}
          </div>
          <div
            className={cn(
              'mt-1 inline-flex items-center gap-1.5',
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

  return (
    <div className={cn('py-2', utt.isReplyIndented && 'ml-3 border-l-2 border-border pl-3')}>
      <button
        ref={(el) => registerRef(idx, el)}
        type="button"
        onClick={() => onSelect(idx)}
        className="w-full rounded-xl py-1 text-left touch-manipulation transition-[color,opacity] duration-100 ease-out cursor-pointer active:opacity-75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <div
          className={cn(
            'text-[12px] leading-[16px] font-medium',
            isActive ? 'text-primary' : 'text-muted-foreground'
          )}
        >
          {utt.speakerSlotLabel}
        </div>
        <p
          className={cn(
            'mt-1 break-words [overflow-wrap:anywhere]',
            isActive ? 'text-transcript-active text-foreground' : 'text-transcript-idle'
          )}
        >
          {mainText}
        </p>
        {shouldShowSourceBelow ? (
          <p className="mt-1.5 break-words [overflow-wrap:anywhere] text-[14px] leading-[21px] text-muted-foreground">
            {utt.cleanSourceText}
          </p>
        ) : null}
      </button>
    </div>
  );
}

function NowPlayingHeader({
  platformName,
  postTitle,
  aiLabel,
  chapterTitle,
  onCollapse,
  onOpenOptions
}: {
  readonly platformName: string;
  readonly postTitle: string;
  readonly aiLabel: string;
  readonly chapterTitle: string | undefined;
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
          aria-label="更多播放选项"
          onClick={onOpenOptions}
          className="shrink-0"
        >
          <Ellipsis size={19} strokeWidth={1.85} />
        </Button>
      </div>

      <h2 className="mt-2.5 text-section-title text-foreground line-clamp-2 break-words [overflow-wrap:anywhere]">
        {postTitle}
      </h2>
      <div className="mt-1 text-meta-caption text-muted-foreground truncate">
        {aiLabel}
        {chapterTitle ? ` · ${chapterTitle}` : ''}
      </div>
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

  const aiLabel = state.homeRegion === 'CN-Region' ? '人工智能生成合成内容' : 'AI 合成音频';
  const currentAbsSec = (currentUtt?.startOffsetSec ?? 0) + state.chapterElapsedSec;
  const remainingSec = Math.max(0, post.totalDurationSec - currentAbsSec);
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
    state.isPlaybackOptionsOpen || state.isDirectorSheetOpen || state.isSiteLoginSheetOpen;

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
        aiLabel={aiLabel}
        chapterTitle={currentUtt?.chapterTitle}
        onCollapse={() => store.setNowPlayingExpanded(false)}
        onOpenOptions={() => store.setPlaybackOptionsOpen(true)}
      />

      {hasCrossLangUtterances ? (
        <div className="flex items-center justify-between bg-background px-4 py-1.5">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-medium text-foreground">显示原文</span>
            {isOriginalModeLocked ? (
              <span className="text-meta-caption text-muted-foreground">当前为原文朗读</span>
            ) : null}
          </div>
          <Switch
            checked={state.isOriginalTextShown}
            disabled={isOriginalModeLocked}
            aria-label="显示原文"
            onCheckedChange={(checked) => store.setOriginalTextShown(checked)}
          />
        </div>
      ) : null}

      <PlaybackStatusAlert state={state} />

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className="scroll-edge-top pointer-events-none absolute inset-x-0 top-0 z-10 h-6"
          aria-hidden="true"
        />
        <ScrollArea className="min-h-0 flex-1 bg-background px-5 pt-4 pb-8 space-y-1">
          {post.utterances.map((utt, idx) => {
            const prevChapterId = idx > 0 ? post.utterances[idx - 1]?.chapterId : '';
            const showHeader = utt.chapterId !== prevChapterId;
            return (
              <div key={utt.utteranceId}>
                {showHeader ? (
                  <div className="pt-3 pb-1 text-meta-caption font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">
                    {utt.chapterTitle}
                  </div>
                ) : null}
                <TranscriptLineItem
                  utt={utt}
                  idx={idx}
                  isActive={idx === state.activeUtteranceIndex}
                  perPostOverride={state.perPostOverride}
                  isOriginalTextShown={state.isOriginalTextShown}
                  onSelect={(index) => store.selectUtteranceIndex(index)}
                  registerRef={registerRef}
                />
              </div>
            );
          })}
        </ScrollArea>
        <div
          className="scroll-edge-bottom pointer-events-none absolute inset-x-0 bottom-0 z-10 h-7"
          aria-hidden="true"
        />
      </div>

      <div className="bg-background/90 backdrop-blur-xl px-5 pt-1 pb-[26px]">
        <Slider
          aria-label="全帖音频播放进度滑轨"
          valueSec={currentAbsSec}
          maxSec={post.totalDurationSec}
          disabled={isHalted}
          onSeekSec={(sec) => store.seekToAbsolutePostSec(sec)}
        />
        <div className="-mt-1 flex items-center justify-between text-meta-caption font-mono-metric text-muted-foreground">
          <span>{formatTimeMmSs(currentAbsSec)}</span>
          <span>-{formatTimeMmSs(remainingSec)}</span>
        </div>

        <div className="mt-2.5 flex items-center justify-between">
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
            className="inline-flex h-[70px] w-[70px] items-center justify-center rounded-full text-foreground touch-manipulation transition-[transform,background-color] duration-100 ease-out cursor-pointer hover:bg-secondary/60 active:scale-[0.92] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-45"
          >
            {isBuffering ? (
              <LoaderCircle size={34} strokeWidth={2} className="animate-spin text-primary" />
            ) : isPlaying ? (
              <Pause size={38} fill="currentColor" strokeWidth={1.5} />
            ) : (
              <Play size={38} fill="currentColor" strokeWidth={1.5} className="translate-x-[2px]" />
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

        <div className="mt-1 flex items-center justify-around px-4">
          <Button
            variant="ghost"
            size="sm"
            aria-label="切换播放倍速"
            onClick={() => store.cyclePlaybackRate()}
            className="min-w-[64px] font-mono-metric text-muted-foreground"
          >
            {state.playbackRate.toFixed(2).replace(/\.00$/, '.0')}x
          </Button>

          <Button
            variant="ghost"
            size="icon"
            aria-label="添加书签"
            onClick={() => store.addBookmarkAtCurrentPosition()}
            className="text-muted-foreground"
          >
            <Bookmark size={20} strokeWidth={1.75} />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            aria-pressed={post.isStarred}
            aria-label={post.isStarred ? '取消收藏' : '收藏这篇帖子'}
            onClick={() => store.toggleStarActivePost()}
            className={
              post.isStarred ? 'text-amber-500 dark:text-amber-400' : 'text-muted-foreground'
            }
          >
            <Star
              size={20}
              strokeWidth={1.75}
              className={post.isStarred ? 'fill-current' : undefined}
            />
          </Button>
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
  const isHalted = state.playbackKind === 'HALTED_INTEGRITY_VIOLATION';

  return (
    <Sheet
      open={state.isPlaybackOptionsOpen}
      onOpenChange={(open) => store.setPlaybackOptionsOpen(open)}
      zIndexClass="z-40"
      aria-label="播放选项"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="flex items-center justify-between bg-background">
          <SheetTitle>播放选项</SheetTitle>
          <Button
            variant="glass"
            size="icon"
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

          <GroupedSection>
            <ListRow
              label="导播偏好"
              value={DIRECTOR_MODE_LABELS[state.directorPrefs.mode].title}
              onClick={() => store.setDirectorSheetOpen(true)}
            />
          </GroupedSection>

          <GroupedSection
            title="安全信息"
            footer="同语种帖子朗读的是原帖原文，系统逐句校验，不做改写。"
          >
            <ListRow
              label="原文校验"
              trailing={
                isHalted ? (
                  <span className="text-[14px] font-medium text-[var(--status-danger-fg)]">
                    未通过
                  </span>
                ) : (
                  <span className="text-[14px] text-muted-foreground">已通过</span>
                )
              }
            />
            <ListRow label="内容来源" value={post.platformName} />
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

  const activeDensityMeta = DENSITY_TIER_LABELS[state.directorPrefs.densityTier];

  return (
    <Sheet
      open={state.isDirectorSheetOpen}
      onOpenChange={(open) => store.setDirectorSheetOpen(open)}
      zIndexClass="z-40"
      aria-label="导播偏好"
    >
      <SheetContent className="bg-background">
        <SheetHeader className="flex items-center justify-between bg-background">
          <SheetTitle>导播偏好</SheetTitle>
          <Button
            variant="glass"
            size="icon"
            aria-label="关闭导播偏好"
            onClick={() => store.setDirectorSheetOpen(false)}
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1 px-4 pt-4 pb-7 space-y-5">
          <GroupedSection title="内容详略" footer={activeDensityMeta.rangeText}>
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
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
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
                    <div className="text-[15px] leading-[21px] font-medium text-foreground">
                      {meta.title}
                    </div>
                    <div className="mt-0.5 text-[12px] leading-[17px] text-muted-foreground">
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
          <h3 className="text-[17px] leading-[24px] font-semibold text-foreground">{titleText}</h3>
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

export function SiteKeychainAuthSheet({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const open = state.isSiteLoginSheetOpen && Boolean(state.siteLoginTargetDomain);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) store.closeSiteAuthorizationSheet();
      }}
      zIndexClass="z-40"
      aria-label="站点登录"
    >
      <SheetContent className="px-4 pb-[42px] space-y-4">
        <div className="pt-1 flex items-center justify-between gap-2">
          <h3 className="min-w-0 flex-1 truncate text-[17px] leading-[24px] font-semibold text-foreground">
            登录 {state.siteLoginTargetDomain}
          </h3>
          <Button
            variant="glass"
            size="icon"
            aria-label="关闭站点登录"
            onClick={() => store.closeSiteAuthorizationSheet()}
            className="shrink-0"
          >
            <X size={18} strokeWidth={1.75} />
          </Button>
        </div>

        <p className="text-[14px] leading-[20px] text-muted-foreground">
          登录信息只保存在本机钥匙串，不会上传。
        </p>

        <div className="rounded-[20px] bg-secondary px-3.5 py-3">
          <div className="break-all font-mono-metric text-[13px] text-muted-foreground">
            https://{state.siteLoginTargetDomain}/login
          </div>
        </div>

        <Button
          size="lg"
          className="w-full"
          onClick={() => store.completeSiteAuthorizationInKeychain()}
        >
          完成登录
        </Button>
      </SheetContent>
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
            <button
              type="button"
              aria-label="锁屏书签打点控件"
              onClick={() => store.addBookmarkAtCurrentPosition()}
              className="inline-flex min-h-[48px] min-w-[48px] items-center justify-center rounded-full bg-white/15 text-white touch-manipulation transition-[transform,background-color] duration-100 ease-out cursor-pointer hover:bg-white/24 active:scale-[0.93] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <Bookmark size={18} strokeWidth={1.75} />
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

export function HighRiskConfirmDialog({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const isOpen = state.highRiskDialog !== 'NONE';
  const isAccountDelete = state.highRiskDialog === 'ACCOUNT_ERASURE';
  const title = isAccountDelete ? '注销账号' : '清除本机数据';
  const body = isAccountDelete
    ? '将删除云端账户、时长记录和本机全部数据，无法恢复。'
    : '将删除本机缓存、已下载的帖子和站点登录信息，无法恢复。';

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
            {isAccountDelete ? '注销账号' : '清除'}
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
