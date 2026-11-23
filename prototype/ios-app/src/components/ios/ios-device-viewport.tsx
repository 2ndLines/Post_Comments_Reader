import { AddLinkSheet, LinkConfirmSheet } from '@/components/ios/add-link-sheet';
import { AddLinkFab, HomeScreen } from '@/components/ios/home-screen';
import { NotificationsScreen } from '@/components/ios/notifications-screen';
import {
  DirectorPreferencesSheet,
  HighRiskConfirmDialog,
  InAppBrowserSheet,
  LockScreenOverlay,
  NowPlayingSheet,
  PlaybackOptionsSheet,
  ShareExtensionSheet,
  SiteKeychainAuthSheet
} from '@/components/ios/now-playing-sheets';
import { PlaylistSheet } from '@/components/ios/playlist-sheet';
import { PostActionsSheet, UnstarConfirmDialog } from '@/components/ios/post-actions-sheet';
import { QrScanSheet } from '@/components/ios/qr-scan-sheet';
import { QuotaGateSheet } from '@/components/ios/quota-gate';
import { SearchScreen } from '@/components/ios/search-screen';
import { SettingsScreen } from '@/components/ios/settings-screens';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { type PrototypeStore, getActivePost, getAdjacentPostId } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import {
  BatteryFull,
  Headphones,
  LoaderCircle,
  Pause,
  Play,
  Signal,
  SkipForward,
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
          <h1 className="text-[28px] leading-[34px] font-bold tracking-tight text-foreground">
            Post&amp;Comments Reader
          </h1>
          <p className="mt-1.5 text-[15px] leading-[20px] text-muted-foreground">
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
          onClick={() => store.completeSignIn('APPLE')}
          className="w-full bg-[#141517] text-white dark:bg-white dark:text-[#141517] hover:opacity-92"
        >
          <AppleBrandMark />
          <span>通过 Apple 登录</span>
        </Button>

        <Button
          variant="outline"
          size="lg"
          onClick={() => store.completeSignIn('EMAIL')}
          className="w-full"
        >
          使用邮箱验证码登录
        </Button>

        <p className="pt-1 text-center text-[12px] leading-[16px] text-muted-foreground">
          登录后同步你的收听队列与时长额度。
        </p>
      </div>
    </div>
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
    <div className="glass absolute inset-x-3 bottom-[24px] z-20 flex h-[56px] items-center gap-2 rounded-full pl-3.5 pr-1.5">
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
          <div className="truncate text-[14px] leading-[20px] font-semibold text-foreground">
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

function PrimaryScreen({
  state,
  store
}: {
  readonly state: PrototypeAppState;
  readonly store: PrototypeStore;
}): ReactNode {
  if (!state.isAuthenticated) return <AuthGateScreen state={state} store={store} />;
  switch (state.activeTab) {
    case 'SETTINGS':
      return <SettingsScreen state={state} store={store} />;
    case 'SEARCH':
      return <SearchScreen state={state} store={store} />;
    case 'NOTIFICATIONS':
      return <NotificationsScreen state={state} store={store} />;
    default:
      return <HomeScreen state={state} store={store} />;
  }
}

function bottomEdgeHeightClass(isSecondaryPage: boolean, showMiniPlayer: boolean): string {
  if (isSecondaryPage) return 'h-[40px]';
  return showMiniPlayer ? 'h-[160px]' : 'h-[96px]';
}

function bannerBottomClass(state: PrototypeAppState, isSecondaryPage: boolean): string {
  if (state.isNowPlayingExpanded) return 'bottom-[200px]';
  return state.isAuthenticated && !isSecondaryPage ? 'bottom-[164px]' : 'bottom-[44px]';
}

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
    state.isInAppBrowserOpen ||
    state.shareOverlayScenario !== 'NONE' ||
    state.highRiskDialog !== 'NONE';
  // Every page other than home is full-screen: no mini player and no add button.
  const isSecondaryPage = state.activeTab !== 'HOME';
  const showMiniPlayer = state.isAuthenticated && state.posts.length > 0 && !isSecondaryPage;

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

          <PrimaryScreen state={state} store={store} />

          {state.isAuthenticated ? (
            <div
              className={cn(
                'scroll-edge-bottom pointer-events-none absolute inset-x-0 bottom-0 z-10',
                bottomEdgeHeightClass(isSecondaryPage, showMiniPlayer)
              )}
              aria-hidden="true"
            />
          ) : null}

          {showMiniPlayer ? <MiniPlayerBar state={state} store={store} /> : null}
          {state.isAuthenticated && !isSecondaryPage ? (
            <AddLinkFab store={store} isAboveMiniPlayer={showMiniPlayer} />
          ) : null}
        </div>

        <NowPlayingSheet state={state} store={store} />
        <PlaylistSheet state={state} store={store} />
        <AddLinkSheet state={state} store={store} />
        <QrScanSheet state={state} store={store} />
        <LinkConfirmSheet state={state} store={store} />
        <InAppBrowserSheet state={state} store={store} />
        <PlaybackOptionsSheet state={state} store={store} />
        <DirectorPreferencesSheet state={state} store={store} />
        <SiteKeychainAuthSheet state={state} store={store} />
        <ShareExtensionSheet state={state} store={store} />
        <QuotaGateSheet state={state} store={store} />
        <HighRiskConfirmDialog state={state} store={store} />
        <PostActionsSheet state={state} store={store} />
        <UnstarConfirmDialog state={state} store={store} />

        {state.lastEarconBanner ? (
          <div
            className={cn(
              'pointer-events-none absolute left-1/2 z-[55] -translate-x-1/2',
              bannerBottomClass(state, isSecondaryPage)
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
