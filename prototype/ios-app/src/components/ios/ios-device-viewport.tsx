import { GroupedSection, ListRow } from '@/components/ios/grouped-list';
import {
  DirectorPreferencesSheet,
  HighRiskConfirmDialog,
  LockScreenOverlay,
  NowPlayingSheet,
  PlaybackOptionsSheet,
  ShareExtensionSheet,
  SiteKeychainAuthSheet
} from '@/components/ios/now-playing-sheets';
import { QuotaGateSheet } from '@/components/ios/quota-gate';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { RUNTIME_PARAMS, TARGET_LANG_OPTIONS, formatTimeMmSs } from '@/data/fixtures';
import { cn } from '@/lib/utils';
import {
  type PrototypeStore,
  getActivePost,
  getAdjacentPostId,
  getMonthlyQuotaTotalMin,
  isSiteDomainAuthorized
} from '@/state/store';
import type {
  CanonicalPostItem,
  PrimaryTabId,
  PrototypeAppState,
  TargetLanguageCode
} from '@/types/contracts';
import {
  BatteryFull,
  Bookmark,
  ClipboardPaste,
  Headphones,
  Images,
  ListMusic,
  LoaderCircle,
  Lock,
  Pause,
  Play,
  Settings,
  Signal,
  SkipForward,
  Trash2,
  Wifi
} from 'lucide-react';
import { type ReactNode, useRef } from 'react';

function AppleBrandMark(): ReactNode {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
  );
}

function AuthGateScreen({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  return (
    <div className="flex flex-1 flex-col justify-between px-6 pt-[94px] pb-[38px]">
      <div className="space-y-4">
        <div className="inline-flex h-16 w-16 items-center justify-center rounded-[22px] bg-primary text-primary-foreground shadow-sm">
          <Headphones size={30} strokeWidth={1.75} aria-hidden="true" />
        </div>

        <div>
          <h1 className="text-[26px] leading-[32px] font-bold tracking-tight text-foreground">
            Post&amp;Comments Reader
          </h1>
          <p className="mt-1.5 text-[15px] leading-[22px] text-muted-foreground">
            把帖子和评论变成可以收听的音频
          </p>
        </div>

        {state.pendingShareIntent ? (
          <div className="rounded-[24px] bg-card p-4 space-y-1.5 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
            <div className="text-[14px] font-semibold text-foreground">待加入的分享链接</div>
            <div className="truncate text-[13px] text-muted-foreground">
              {state.pendingShareIntent.sourceDomain}
            </div>
            <button
              type="button"
              onClick={() => store.discardPendingShareIntent()}
              className="-ml-1 inline-flex min-h-[44px] items-center rounded-lg px-1 text-[13px] font-medium text-primary touch-manipulation transition-opacity cursor-pointer hover:opacity-80 active:opacity-65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              放弃这个链接
            </button>
          </div>
        ) : null}
      </div>

      <div className="space-y-2.5">
        <Button
          size="lg"
          onClick={() => store.completeSignIn()}
          className="w-full bg-[#141517] text-white dark:bg-white dark:text-[#141517] hover:opacity-92"
        >
          <AppleBrandMark />
          <span>通过 Apple 登录</span>
        </Button>

        <Button
          variant="outline"
          size="lg"
          onClick={() => store.completeSignIn()}
          className="w-full"
        >
          使用邮箱验证码登录
        </Button>

        <p className="pt-1 text-center text-[12px] leading-[17px] text-muted-foreground">
          登录后同步你的收听队列与时长额度。
        </p>
      </div>
    </div>
  );
}

function PostCard({
  post,
  state,
  store
}: {
  readonly post: CanonicalPostItem;
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const siteAuthorized =
    !post.requiresSiteCredential || isSiteDomainAuthorized(state, post.sourceDomain);
  const mins = Math.max(1, Math.round(post.totalDurationSec / 60));
  const isCrossLang = post.sourceLang !== state.targetLang;
  const highlightText = isCrossLang
    ? (post.highlightTranslated ?? post.highlightOriginal)
    : post.highlightOriginal;
  const firstImage = post.images[0];
  const extraImageCount = Math.max(0, post.images.length - 1);

  return (
    <button
      type="button"
      data-slot="post-card"
      onClick={() => store.selectPostForPlayback(post.postId, true)}
      className="w-full rounded-[24px] bg-card px-4 py-3.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.035)] touch-manipulation transition-[transform,background-color] duration-100 ease-out cursor-pointer hover:bg-card/90 active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-card-title text-foreground line-clamp-2 break-words [overflow-wrap:anywhere]">
            {post.postTitle}
          </div>

          <p className="mt-1.5 text-[13.5px] leading-[19px] text-muted-foreground line-clamp-2 break-words [overflow-wrap:anywhere]">
            {highlightText}
          </p>
        </div>

        {firstImage ? (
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
        ) : null}
      </div>

      <div
        data-slot="post-card-footer"
        className="mt-2.5 flex items-center justify-between gap-2 text-meta-caption"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-muted-foreground">
          <span className="truncate">{post.platformName}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0 tabular-nums">{mins} 分钟</span>
        </span>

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

function QueueScreen({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const samplePosts = state.posts.filter((p) => p.isPresetSample);
  const queuedPosts = state.posts.filter((p) => !p.isPresetSample);
  return (
    <ScrollArea className="min-h-0 flex-1 px-4 pt-[58px] pb-[176px] space-y-5">
      <div className="flex items-center justify-between pt-1">
        <h1 className="text-large-title text-foreground">收听</h1>
        <Button
          variant="glass"
          size="icon"
          aria-label="粘贴帖子链接"
          onClick={() => store.pasteClipboardLinkExplicitly()}
          className="h-[44px] w-[44px]"
        >
          <ClipboardPaste size={19} strokeWidth={1.75} />
        </Button>
      </div>

      {state.posts.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 px-4 py-12 text-center">
          <p className="text-[14px] text-muted-foreground">暂无待播帖子</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => store.pasteClipboardLinkExplicitly()}
          >
            <ClipboardPaste size={16} strokeWidth={1.75} />
            <span>粘贴帖子链接</span>
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          {samplePosts.length > 0 ? (
            <section className="space-y-2">
              <h2 className="px-1 text-[13px] leading-[18px] font-medium text-muted-foreground">
                体验样帖
              </h2>
              <div className="space-y-3">
                {samplePosts.map((post) => (
                  <PostCard key={post.postId} post={post} state={state} store={store} />
                ))}
              </div>
            </section>
          ) : null}

          {queuedPosts.length > 0 ? (
            <section className="space-y-2">
              <h2 className="px-1 text-[13px] leading-[18px] font-medium text-muted-foreground">
                播放列表
              </h2>
              <div className="space-y-3">
                {queuedPosts.map((post) => (
                  <PostCard key={post.postId} post={post} state={state} store={store} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </ScrollArea>
  );
}

function BookmarksScreen({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const starredPosts = state.posts.filter((p) => p.isStarred);

  return (
    <ScrollArea className="min-h-0 flex-1 px-4 pt-[58px] pb-[176px] space-y-4">
      <div className="pt-1">
        <h1 className="text-large-title text-foreground">书签</h1>
      </div>

      <Tabs
        value={state.bookmarkSegment}
        onValueChange={(val) => store.setBookmarkSegment(val as 'TIMESTAMPS' | 'STARRED_POSTS')}
      >
        <TabsList className="grid-cols-2">
          <TabsTrigger value="TIMESTAMPS">书签</TabsTrigger>
          <TabsTrigger value="STARRED_POSTS">收藏</TabsTrigger>
        </TabsList>

        <TabsContent value="TIMESTAMPS" className="pt-2">
          {state.bookmarks.length === 0 ? (
            <p className="py-10 text-center text-[14px] text-muted-foreground">暂无书签</p>
          ) : (
            <GroupedSection>
              {state.bookmarks.map((bm) => (
                <div key={bm.bookmarkId} className="flex min-h-[64px] items-center gap-2 pr-2">
                  <button
                    type="button"
                    onClick={() => store.jumpToBookmark(bm.bookmarkId)}
                    className="flex min-w-0 flex-1 items-start gap-3 py-3 pl-4 text-left touch-manipulation transition-colors cursor-pointer hover:bg-secondary/45 active:bg-secondary/65 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                  >
                    <span className="mt-0.5 shrink-0 font-mono-metric text-[13px] font-semibold text-primary">
                      {formatTimeMmSs(bm.positionSec)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] leading-[20px] text-foreground line-clamp-2 break-words [overflow-wrap:anywhere]">
                        {bm.excerptText}
                      </div>
                      <div className="mt-0.5 truncate text-[12px] text-muted-foreground">
                        {bm.postTitle}
                      </div>
                    </div>
                  </button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="删除书签"
                    onClick={() => store.deleteBookmark(bm.bookmarkId)}
                    className="shrink-0 text-muted-foreground"
                  >
                    <Trash2 size={17} strokeWidth={1.75} />
                  </Button>
                </div>
              ))}
            </GroupedSection>
          )}
        </TabsContent>

        <TabsContent value="STARRED_POSTS" className="pt-2">
          {starredPosts.length === 0 ? (
            <p className="py-10 text-center text-[14px] text-muted-foreground">暂无收藏</p>
          ) : (
            <div className="space-y-3">
              {starredPosts.map((post) => (
                <PostCard key={post.postId} post={post} state={state} store={store} />
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </ScrollArea>
  );
}

function SettingsScreen({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const totalQuotaMin = getMonthlyQuotaTotalMin(state.subscriptionTier);
  const usedQuotaMin = Math.round(state.quotaUsedSec / 60);
  const quotaPct = Math.min(100, Math.round((usedQuotaMin / Math.max(1, totalQuotaMin)) * 100));

  return (
    <ScrollArea className="min-h-0 flex-1 px-4 pt-[58px] pb-[176px] space-y-5">
      <div className="pt-1">
        <h1 className="text-large-title text-foreground">设置</h1>
      </div>

      <GroupedSection title="账户" footer="倍速播放不额外计时，本地缓存复听不计时。">
        <ListRow label="订阅方案" value={state.subscriptionTier} />
        <ListRow label="本月合成时长" value={`${usedQuotaMin} / ${totalQuotaMin} 分钟`}>
          <Progress value={quotaPct} aria-label="本月合成时长进度" className="mt-2 h-1" />
        </ListRow>
      </GroupedSection>

      <GroupedSection title="播放" footer="开启后锁屏与车载屏幕不显示帖子标题和内容。">
        <ListRow
          label="播报语言"
          trailing={
            <select
              aria-label="播报语言"
              value={state.targetLang}
              onChange={(e) => store.setTargetLanguage(e.target.value as TargetLanguageCode)}
              className="min-h-[44px] cursor-pointer rounded-lg bg-transparent px-1 text-right text-[15px] font-medium text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {TARGET_LANG_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          }
        />
        <ListRow
          label="锁屏隐私模式"
          trailing={
            <Switch
              checked={state.isLockScreenPrivacyEnabled}
              aria-label="锁屏隐私模式"
              onCheckedChange={(checked) => store.setLockScreenPrivacyEnabled(checked)}
            />
          }
        />
        <ListRow label="预览锁屏效果" onClick={() => store.setLockScreenPreviewOpen(true)} />
      </GroupedSection>

      <GroupedSection title="站点登录" footer="登录信息只保存在本机钥匙串，不会上传。">
        {state.siteCredentials.map((cred) => (
          <ListRow
            key={cred.domain}
            label={cred.domain}
            trailing={
              cred.isAuthorizedInKeychain ? (
                <div className="flex items-center gap-1.5">
                  <span className="text-[13px] text-muted-foreground">已登录</span>
                  <button
                    type="button"
                    onClick={() => store.revokeSiteCredential(cred.domain)}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg px-2 text-[13px] font-medium text-primary touch-manipulation transition-opacity cursor-pointer hover:opacity-80 active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    退出
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => store.openSiteAuthorizationSheet(cred.domain)}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg px-2 text-[14px] font-medium text-primary touch-manipulation transition-opacity cursor-pointer hover:opacity-80 active:opacity-65 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  登录
                </button>
              )
            }
          />
        ))}
      </GroupedSection>

      <GroupedSection title="存储">
        <ListRow
          label="本地缓存"
          value={`${state.audioCacheUsedMb} / ${RUNTIME_PARAMS.audioCacheMaxMb} MB`}
        />
      </GroupedSection>

      <GroupedSection>
        <ListRow
          label="清除本机数据"
          destructive
          onClick={() => store.openHighRiskDialog('CRYPTO_WIPE_LOCAL')}
        />
        <ListRow
          label="注销账号"
          destructive
          onClick={() => store.openHighRiskDialog('ACCOUNT_ERASURE')}
        />
      </GroupedSection>
    </ScrollArea>
  );
}

function MiniPlayerBar({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const post = getActivePost(state);
  const currentUtt = post.utterances[state.activeUtteranceIndex] ?? post.utterances[0];
  const isHalted = state.playbackKind === 'HALTED_INTEGRITY_VIOLATION';
  const isBuffering = state.playbackKind === 'BUFFERING_TUNING_WAIT';
  const isPlaying =
    state.playbackKind === 'PLAYING_CLOUD_PRIMARY' ||
    state.playbackKind === 'PLAYING_CLOUD_HEDGED_SECONDARY' ||
    state.playbackKind === 'PLAYING_LOCAL_OFFLINE_FALLBACK';
  const nextPostId = getAdjacentPostId(state, 1);
  const swipeStartYRef = useRef<number | null>(null);

  return (
    <div className="glass absolute inset-x-3 bottom-[92px] z-20 flex h-[56px] items-center gap-2 rounded-full pl-3.5 pr-1.5">
      <button
        type="button"
        onClick={() => store.setNowPlayingExpanded(true)}
        onPointerDown={(e) => {
          swipeStartYRef.current = e.clientY;
        }}
        onPointerMove={(e) => {
          if (swipeStartYRef.current === null) return;
          if (swipeStartYRef.current - e.clientY >= 24) {
            swipeStartYRef.current = null;
            if (typeof e.currentTarget.setPointerCapture === 'function') {
              e.currentTarget.setPointerCapture(e.pointerId);
            }
            store.setNowPlayingExpanded(true);
          }
        }}
        onPointerUp={() => {
          swipeStartYRef.current = null;
        }}
        onPointerCancel={() => {
          swipeStartYRef.current = null;
        }}
        className="flex min-w-0 flex-1 items-center gap-2.5 py-1 text-left touch-none transition-transform duration-100 ease-out active:scale-[0.985] cursor-pointer focus-visible:outline-2 focus-visible:outline-ring rounded-full"
      >
        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-[13px] font-bold text-primary">
          {Array.from(post.platformName.trim())[0]?.toUpperCase() ?? '#'}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] leading-[18px] font-semibold text-foreground">
            {post.postTitle}
          </div>
          <div className="truncate text-micro-label text-muted-foreground">
            {isBuffering
              ? '正在准备'
              : isHalted
                ? '内容校验未通过'
                : (currentUtt?.speakerSlotLabel ?? '')}
          </div>
        </div>
      </button>

      <div className="flex shrink-0 items-center">
        <Button
          variant="ghost"
          size="icon"
          disabled={isHalted}
          aria-label={isBuffering ? '正在准备，点击暂停' : isPlaying ? '暂停播放' : '继续播放'}
          onClick={() => store.togglePlayPause()}
          className="h-[44px] w-[44px] rounded-full"
        >
          {isBuffering ? (
            <LoaderCircle size={19} strokeWidth={2} className="animate-spin text-primary" />
          ) : isPlaying ? (
            <Pause size={19} strokeWidth={2} />
          ) : (
            <Play size={19} strokeWidth={2} className="translate-x-[0.5px]" />
          )}
        </Button>

        <Button
          variant="ghost"
          size="icon"
          disabled={!nextPostId}
          aria-label="下一篇"
          onClick={() => store.skipToAdjacentPost(1)}
          className="h-[44px] w-[44px] rounded-full"
        >
          <SkipForward size={18} strokeWidth={1.85} />
        </Button>
      </div>
    </div>
  );
}

function BottomTabBar({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  const tabs: ReadonlyArray<{ id: PrimaryTabId; label: string; icon: ReactNode }> = [
    { id: 'QUEUE', label: '收听', icon: <ListMusic size={20} strokeWidth={1.75} /> },
    { id: 'BOOKMARKS', label: '书签', icon: <Bookmark size={20} strokeWidth={1.75} /> },
    { id: 'SETTINGS', label: '设置', icon: <Settings size={20} strokeWidth={1.75} /> }
  ];

  return (
    <nav
      aria-label="主底部导航"
      className="glass absolute inset-x-4 bottom-[22px] z-20 grid h-[62px] grid-cols-3 items-center rounded-full p-1"
    >
      {tabs.map((tab) => {
        const active = state.activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={active ? 'page' : undefined}
            onClick={() => store.selectTab(tab.id)}
            className={cn(
              'flex h-[52px] flex-col items-center justify-center gap-0.5 rounded-full text-micro-label font-semibold touch-manipulation transition-[transform,background-color,color] duration-120 ease-out active:scale-[0.95] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              active
                ? 'bg-[var(--tab-selected-bg)] text-primary'
                : 'text-foreground/75 hover:text-foreground'
            )}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

function IosStatusBarHeader({
  isLockScreen = false
}: {
  readonly isLockScreen?: boolean;
}): ReactNode {
  return (
    <header
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 z-[60] flex h-[54px] select-none items-center justify-between px-6 pt-2 text-[13px] font-semibold tabular-nums',
        isLockScreen ? 'text-white' : 'text-foreground'
      )}
    >
      <span className={cn(isLockScreen && 'invisible')}>09:41</span>
      <div className="h-[26px] w-[112px] rounded-full bg-[#0a0b0d]" aria-hidden="true" />
      <div className="flex items-center gap-1.5" aria-hidden="true">
        <Signal size={14} strokeWidth={1.75} />
        <Wifi size={14} strokeWidth={1.75} />
        <BatteryFull size={15} strokeWidth={1.75} />
      </div>
    </header>
  );
}

const DEVICE_BEZEL_CLASS =
  'relative mx-auto h-[812px] min-h-dvh w-full min-[440px]:h-[852px] min-[440px]:min-h-0 min-[440px]:w-[393px] min-[440px]:max-w-full min-[440px]:rounded-[48px] min-[440px]:border min-[440px]:border-[#353942] min-[440px]:bg-[#1c1e22] min-[440px]:p-[10px] min-[440px]:shadow-2xl';

const DEVICE_SCREEN_CLASS =
  'relative flex h-full w-full flex-col overflow-hidden bg-background text-foreground transition-colors duration-200 min-[440px]:rounded-[39px]';

export function IosDeviceViewport({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  if (state.isLockScreenPreviewOpen) {
    return (
      <div className={DEVICE_BEZEL_CLASS}>
        <div
          data-theme={state.theme}
          className={cn(DEVICE_SCREEN_CLASS, state.theme === 'dark' && 'dark')}
        >
          <IosStatusBarHeader isLockScreen />
          <LockScreenOverlay state={state} store={store} />
          <div className="pointer-events-none absolute bottom-2 left-1/2 z-[60] h-1 w-[134px] -translate-x-1/2 rounded-full bg-white/60" />
        </div>
      </div>
    );
  }

  const isBaseRecessed =
    state.isNowPlayingExpanded ||
    state.isSiteLoginSheetOpen ||
    state.shareOverlayScenario !== 'NONE' ||
    state.highRiskDialog !== 'NONE';
  const showMiniPlayer = state.isAuthenticated && state.posts.length > 0;

  return (
    <div className={DEVICE_BEZEL_CLASS}>
      <div
        data-theme={state.theme}
        className={cn(DEVICE_SCREEN_CLASS, state.theme === 'dark' && 'dark')}
      >
        <IosStatusBarHeader />

        <div
          className={cn(
            'relative flex min-h-0 flex-1 flex-col overflow-hidden fluid-scale-bg transition-[transform,opacity,border-radius] duration-300 ease-out',
            isBaseRecessed && 'scale-[0.95] translate-y-[6px] rounded-[26px] opacity-85'
          )}
        >
          {state.isAuthenticated ? (
            <div
              className="scroll-edge-top pointer-events-none absolute inset-x-0 top-0 z-10 h-[68px]"
              aria-hidden="true"
            />
          ) : null}

          {!state.isAuthenticated ? (
            <AuthGateScreen state={state} store={store} />
          ) : state.activeTab === 'QUEUE' ? (
            <QueueScreen state={state} store={store} />
          ) : state.activeTab === 'BOOKMARKS' ? (
            <BookmarksScreen state={state} store={store} />
          ) : (
            <SettingsScreen state={state} store={store} />
          )}

          {state.isAuthenticated ? (
            <div
              className={cn(
                'scroll-edge-bottom pointer-events-none absolute inset-x-0 bottom-0 z-10',
                showMiniPlayer ? 'h-[164px]' : 'h-[96px]'
              )}
              aria-hidden="true"
            />
          ) : null}

          {showMiniPlayer ? <MiniPlayerBar state={state} store={store} /> : null}
          {state.isAuthenticated ? <BottomTabBar state={state} store={store} /> : null}
        </div>

        <NowPlayingSheet state={state} store={store} />
        <PlaybackOptionsSheet state={state} store={store} />
        <DirectorPreferencesSheet state={state} store={store} />
        <SiteKeychainAuthSheet state={state} store={store} />
        <ShareExtensionSheet state={state} store={store} />
        <QuotaGateSheet state={state} store={store} />
        <HighRiskConfirmDialog state={state} store={store} />

        {state.lastEarconBanner ? (
          <div
            className={cn(
              'pointer-events-none absolute left-1/2 z-[55] -translate-x-1/2',
              state.isNowPlayingExpanded
                ? 'bottom-[200px]'
                : state.isAuthenticated
                  ? 'bottom-[160px]'
                  : 'bottom-[44px]'
            )}
          >
            <output
              aria-live="polite"
              className="glass materialize-enter inline-block whitespace-nowrap rounded-full px-4 py-2 text-[13px] font-semibold text-foreground"
            >
              {state.lastEarconBanner}
            </output>
          </div>
        ) : null}

        <div className="pointer-events-none absolute bottom-2 left-1/2 z-[60] h-1 w-[134px] -translate-x-1/2 rounded-full bg-foreground/45" />
      </div>
    </div>
  );
}
