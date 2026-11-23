import { AddLinkSheet, LinkConfirmSheet } from '@/components/ios/add-link-sheet';
import { AuthGate } from '@/components/ios/auth-gate';
import { AddLinkFab, HomeScreen } from '@/components/ios/home-screen';
import { NotificationsSheet } from '@/components/ios/notifications-sheet';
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
import { SearchSheet } from '@/components/ios/search-sheet';
import { SettingsScreen } from '@/components/ios/settings-screens';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { type PrototypeStore, getActivePost, getAdjacentPostId } from '@/state/store';
import type { PrototypeAppState } from '@/types/contracts';
import { BatteryFull, LoaderCircle, Pause, Play, Signal, SkipForward, Wifi } from 'lucide-react';
import { type ReactNode, useRef } from 'react';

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
  if (!state.isAuthenticated) return <AuthGate state={state} store={store} />;
  switch (state.activeTab) {
    case 'SETTINGS':
      return <SettingsScreen state={state} store={store} />;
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
        <SearchSheet state={state} store={store} />
        <NotificationsSheet state={state} store={store} />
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
