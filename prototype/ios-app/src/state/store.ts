import {
  DEMO_LINK_URL,
  INITIAL_NOTIFICATIONS,
  INITIAL_POSTS,
  INITIAL_SITE_CREDENTIALS,
  RECOMMENDED_POSTS,
  RUNTIME_PARAMS,
  platformNameForDomain
} from '../data/fixtures';
import type {
  AddLinkIssue,
  AddLinkSheetMode,
  AppPreferences,
  AppearanceMode,
  CanonicalPostItem,
  DensityTier,
  DirectorMode,
  FeedStatus,
  HighRiskDialogKind,
  HomeTabId,
  LinkCheckState,
  OfflineFallbackReason,
  PerPostOverride,
  PlaybackSessionKind,
  PostActionSource,
  PrimaryTabId,
  PrototypeAppState,
  RegionCode,
  SettingsPageId,
  ShareTriggerScenario,
  SignInMethod,
  SubscriptionTier,
  TargetLanguageCode
} from '../types/contracts';

export const IDLE_LINK_CHECK: LinkCheckState = {
  status: 'IDLE',
  url: '',
  source: 'INPUT',
  failure: null,
  previewTitle: null,
  previewPlatform: null
};

/** How long the simulated link check takes. */
export const LINK_CHECK_MS = 700;

/** What a scanned QR code holds when it is not a post link (demo). */
const NON_POST_QR_TEXT = 'WIFI:S=Office;T=WPA;;';

export function createInitialPrototypeState(): PrototypeAppState {
  return {
    theme: 'light',
    appearance: 'LIGHT',
    signInMethod: 'APPLE',
    settingsPage: 'ROOT',
    siteDetailDomain: null,
    appPrefs: {
      isEarconEnabled: true,
      isAutoPlayNextEnabled: false,
      isPrefetchWifiOnly: true,
      notifyFetchReady: true,
      notifySiteLoginExpired: true,
      notifySubscriptionReminder: true,
      notifyAnnouncements: false
    },
    browserDocument: null,
    isAuthenticated: true,
    homeRegion: 'CN-Region',
    subscriptionTier: 'PLUS',
    quotaUsedSec: 8640,
    dailyCallsUsed: 9,
    activeTab: 'HOME',
    homeTab: 'FEED',
    feedStatus: 'READY',
    recommendedPosts: [...RECOMMENDED_POSTS],
    notifications: [...INITIAL_NOTIFICATIONS],
    addLinkMode: 'CLOSED',
    addLinkIssue: 'NONE',
    clipboardHasPostLink: true,
    linkDraft: '',
    linkCheck: IDLE_LINK_CHECK,
    isPlaylistSheetOpen: false,
    isSearchSheetOpen: false,
    isNotificationsSheetOpen: false,
    playlistSampleIds: [],
    postActionTarget: null,
    pendingUnstarPostId: null,
    browserPostId: null,
    targetLang: 'zh-CN',
    passthroughLangs: ['zh-CN', 'zh-TW'],
    perPostOverride: 'AUTO',
    isLockScreenPrivacyEnabled: false,
    isNowPlayingExpanded: false,
    isPlaybackOptionsOpen: false,
    isDirectorSheetOpen: false,
    isOriginalTextShown: false,
    isSiteLoginSheetOpen: false,
    isInAppBrowserOpen: false,
    siteLoginTargetDomain: null,
    isLockScreenPreviewOpen: false,
    shareOverlayScenario: 'NONE',
    pendingShareIntent: null,
    highRiskDialog: 'NONE',
    quotaGatePostId: null,
    quotaGateExpand: true,
    playbackKind: 'PLAYING_CLOUD_PRIMARY',
    offlineFallbackReason: 'MID_POST_QUOTA_EXHAUSTED_HANDOVER',
    activePostId: INITIAL_POSTS[0].postId,
    activeUtteranceIndex: 2,
    chapterElapsedSec: 18,
    generationReadyCount: null,
    playbackRate: 1.0,
    directorPrefs: {
      mode: 'ROUNDTABLE',
      densityTier: 'STANDARD',
      isOpMustRead: true,
      isPitfallBoostEnabled: true,
      shouldFilterLowInfo: true
    },
    deepTierUpgradeNoticeVisible: false,
    lastEarconBanner: null,
    audioCacheUsedMb: 38,
    totalDiskUsedMb: 126,
    posts: [...INITIAL_POSTS],
    // Sites are not preset: one appears after the user signs in to it on the site's own page.
    siteCredentials: []
  };
}

export function getActivePost(state: PrototypeAppState): CanonicalPostItem {
  return (
    state.posts.find((p) => p.postId === state.activePostId) ?? state.posts[0] ?? INITIAL_POSTS[0]
  );
}

/** What "destroy the local key and cache" leaves behind: only the preset samples, no site logins. */
function localDataWipePatch(): Partial<PrototypeAppState> {
  return {
    posts: INITIAL_POSTS.filter((p) => p.isPresetSample),
    playlistSampleIds: [],
    recommendedPosts: [...RECOMMENDED_POSTS],
    notifications: [],
    siteCredentials: [],
    audioCacheUsedMb: 0,
    totalDiskUsedMb: 0
  };
}

const LINK_PATTERN = /^https?:\/\/[^\s/]+\.[^\s/]+(\/\S*)?$/i;

export function isPostLink(raw: string): boolean {
  return LINK_PATTERN.test(raw.trim());
}

/** A post fetched from a pasted or scanned link. Same demo content, real domain from the link. */
function buildLinkPost(postId: string, url: string): CanonicalPostItem {
  const domain = new URL(url.trim()).hostname.replace(/^www\./, '');
  const original =
    'Explicit single-shot paste avoids background clipboard polling prompts on iOS 16 and newer.';
  const translated = '单次点击粘贴避免了后台轮询剪贴板在 iOS 16 及更新系统上引发的反复弹窗干扰。';
  return {
    postId,
    sourceUrl: url.trim(),
    sourceDomain: domain,
    platformName: platformNameForDomain(domain),
    postTitle: '内核异步音频环形缓冲延迟调优纪要',
    highlightOriginal: original,
    highlightTranslated: translated,
    images: [],
    isPresetSample: false,
    requiresSiteCredential: false,
    sourceLang: 'en-US',
    languageTier: 'TIER_1',
    cacheDomain: 'PUBLIC',
    videoChapterMode: 'NONE',
    isStarred: false,
    utterances: [
      {
        utteranceId: `${postId}-u1`,
        unitId: `${postId}-body`,
        chapterId: 'chap-link-1',
        chapterTitle: '原帖正文',
        utteranceKind: 'CROSS_LANG_TRANSLATED',
        unitKind: 'POST_BODY',
        speakerSlotLabel: '原帖作者',
        authorRoleTag: 'OP',
        authorId: 'link_author',
        isAnonymous: false,
        emotionTag: 'NEUTRAL',
        mediaOnlyType: 'NONE',
        isReplyIndented: false,
        lineageDegraded: false,
        startOffsetSec: 0,
        durationSec: 49,
        cleanSourceText: original,
        translatedText: translated,
        textSha256Preview: '91ab4402...cc0183fa'
      }
    ]
  };
}

/** The playlist: every post the user added. Samples sit in 推荐 until the user queues one. */
export function getPlaylistPosts(state: PrototypeAppState): readonly CanonicalPostItem[] {
  return state.posts.filter((p) => !p.isPresetSample || state.playlistSampleIds.includes(p.postId));
}

export function isInPlaylist(state: PrototypeAppState, postId: string): boolean {
  return getPlaylistPosts(state).some((p) => p.postId === postId);
}

/** A post the user has or a recommendation, by id. */
export function findAnyPost(
  state: PrototypeAppState,
  postId: string
): CanonicalPostItem | undefined {
  return (
    state.posts.find((p) => p.postId === postId) ??
    state.recommendedPosts.find((p) => p.postId === postId)
  );
}

export function resolveAppearanceTheme(appearance: AppearanceMode): 'light' | 'dark' {
  if (appearance === 'LIGHT') return 'light';
  if (appearance === 'DARK') return 'dark';
  const prefersDark =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  return prefersDark ? 'dark' : 'light';
}

export function getMonthlyQuotaTotalMin(tier: SubscriptionTier): number {
  switch (tier) {
    case 'FREE':
      return RUNTIME_PARAMS.quotaFreeMin;
    case 'PLUS':
      return RUNTIME_PARAMS.quotaPlusMin;
    case 'PRO':
      return RUNTIME_PARAMS.quotaProMin;
  }
}

/** How many utterances of the active post are ready to play. Equals the total once streaming is done. */
export function getReadyUtteranceCount(state: PrototypeAppState): number {
  const total = getActivePost(state).utterances.length;
  if (state.generationReadyCount === null) return total;
  return Math.max(1, Math.min(total, state.generationReadyCount));
}

export function isScriptGenerating(state: PrototypeAppState): boolean {
  return getReadyUtteranceCount(state) < getActivePost(state).utterances.length;
}

/** End of the ready content in seconds. The real total is unknown while generating. */
export function getReadySec(state: PrototypeAppState): number {
  const last = getActivePost(state).utterances[getReadyUtteranceCount(state) - 1];
  return last ? last.startOffsetSec + last.durationSec : 0;
}

/** The playhead sits at the end of the last utterance. */
export function isPostFinished(state: PrototypeAppState): boolean {
  const post = getActivePost(state);
  const last = post.utterances.length - 1;
  const utt = post.utterances[last];
  return (
    !isScriptGenerating(state) &&
    Boolean(utt) &&
    state.activeUtteranceIndex === last &&
    state.chapterElapsedSec >= (utt?.durationSec ?? 0)
  );
}

export function isQuotaExhausted(state: PrototypeAppState): boolean {
  return state.quotaUsedSec >= getMonthlyQuotaTotalMin(state.subscriptionTier) * 60;
}

/** Demo rule: no offline language pack exists for a source language outside the target and passthrough set. */
export function canReadWithLocalVoice(state: PrototypeAppState, post: CanonicalPostItem): boolean {
  return (
    post.sourceLang === state.targetLang ||
    state.passthroughLangs.includes(post.sourceLang as TargetLanguageCode)
  );
}

export const TIER_RANK: Readonly<Record<SubscriptionTier, number>> = { FREE: 0, PLUS: 1, PRO: 2 };

export function getNextTier(tier: SubscriptionTier): SubscriptionTier | null {
  return tier === 'FREE' ? 'PLUS' : tier === 'PLUS' ? 'PRO' : null;
}

const DEMO_USED_SEC_BY_TIER: Readonly<Record<SubscriptionTier, number>> = {
  FREE: 1200,
  PLUS: 8640,
  PRO: 8640
};

export function isSiteDomainAuthorized(state: PrototypeAppState, domain: string): boolean {
  // A site the user never signed in to is not in the list, so it counts as signed out.
  return state.siteCredentials.find((c) => c.domain === domain)?.isAuthorizedInKeychain ?? false;
}

/**
 * Next and previous walk the playlist. From a post outside it (a sample), next starts the
 * playlist and previous has nowhere to go.
 */
export function getAdjacentPostId(state: PrototypeAppState, direction: 1 | -1): string | null {
  const playlist = getPlaylistPosts(state);
  const currentIdx = playlist.findIndex((p) => p.postId === state.activePostId);
  if (currentIdx < 0) return direction === 1 ? (playlist[0]?.postId ?? null) : null;
  return playlist[currentIdx + direction]?.postId ?? null;
}

export class PrototypeStore {
  private state: PrototypeAppState;
  private readonly listeners = new Set<(s: PrototypeAppState) => void>();

  constructor(initial?: PrototypeAppState) {
    this.state = initial ?? createInitialPrototypeState();
  }

  getState(): PrototypeAppState {
    return this.state;
  }

  subscribe(listener: (s: PrototypeAppState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private commit(patch: Partial<PrototypeAppState>): void {
    const switchesPost = 'activePostId' in patch && !('generationReadyCount' in patch);
    this.state = {
      ...this.state,
      ...(switchesPost ? { generationReadyCount: null } : {}),
      ...patch
    };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  toggleTheme(): void {
    this.setAppearance(this.state.theme === 'light' ? 'DARK' : 'LIGHT');
  }

  setAppearance(appearance: AppearanceMode): void {
    this.commit({ appearance, theme: resolveAppearanceTheme(appearance) });
  }

  /** Called when the system colour scheme changes while appearance follows the system. */
  syncSystemTheme(): void {
    if (this.state.appearance !== 'SYSTEM') return;
    const theme = resolveAppearanceTheme('SYSTEM');
    if (theme !== this.state.theme) this.commit({ theme });
  }

  setAppPreference<K extends keyof AppPreferences>(key: K, value: AppPreferences[K]): void {
    this.commit({ appPrefs: { ...this.state.appPrefs, [key]: value } });
  }

  setSettingsPage(page: SettingsPageId): void {
    this.commit({ settingsPage: page });
  }

  /** Pushes one site's page from 隐私与安全. */
  openSiteDetail(domain: string): void {
    this.commit({ settingsPage: 'SITE', siteDetailDomain: domain });
  }

  togglePassthroughLanguage(lang: TargetLanguageCode): void {
    const has = this.state.passthroughLangs.includes(lang);
    this.commit({
      passthroughLangs: has
        ? this.state.passthroughLangs.filter((l) => l !== lang)
        : [...this.state.passthroughLangs, lang]
    });
  }

  /** Stub for rows that hand off to the iOS Settings app or the App Store. */
  openSystemHandoffForDemo(label: string): void {
    this.commit({ lastEarconBanner: `已打开${label}` });
  }

  clearAudioCache(): void {
    this.commit({
      totalDiskUsedMb: Math.max(0, this.state.totalDiskUsedMb - this.state.audioCacheUsedMb),
      audioCacheUsedMb: 0,
      lastEarconBanner: '已清除音频缓存'
    });
  }

  setHomeRegionForDemo(region: RegionCode): void {
    this.commit({ homeRegion: region });
  }

  setSubscriptionTierForDemo(tier: SubscriptionTier): void {
    const nextPrefs =
      tier !== 'PRO' && this.state.directorPrefs.densityTier === 'DEEP'
        ? { ...this.state.directorPrefs, densityTier: 'STANDARD' as const }
        : this.state.directorPrefs;
    this.commit({
      subscriptionTier: tier,
      quotaUsedSec: DEMO_USED_SEC_BY_TIER[tier],
      directorPrefs: nextPrefs,
      deepTierUpgradeNoticeVisible: false,
      quotaGatePostId: null
    });
  }

  setQuotaExhaustedForDemo(exhausted: boolean): void {
    const tier = this.state.subscriptionTier;
    this.commit({
      quotaUsedSec: exhausted ? getMonthlyQuotaTotalMin(tier) * 60 : DEMO_USED_SEC_BY_TIER[tier],
      quotaGatePostId: null
    });
  }

  /** Stub: moves up to the given tier (default: the next one) and starts a fresh month of usage. */
  upgradeTierForDemo(target?: SubscriptionTier): void {
    const next = target ?? getNextTier(this.state.subscriptionTier);
    if (!next || TIER_RANK[next] <= TIER_RANK[this.state.subscriptionTier]) return;
    const pending = this.state.quotaGatePostId;
    const expand = this.state.quotaGateExpand;
    this.commit({
      subscriptionTier: next,
      quotaUsedSec: DEMO_USED_SEC_BY_TIER[next],
      quotaGatePostId: null,
      lastEarconBanner: `已升级为 ${next}`
    });
    if (pending) this.selectPostForPlayback(pending, expand);
  }

  dismissQuotaGate(): void {
    this.commit({ quotaGatePostId: null });
  }

  resolveQuotaGateWithLocalVoice(): void {
    const id = this.state.quotaGatePostId;
    if (!id) return;
    this.commit({ quotaGatePostId: null });
    this.playWithLocalVoice(id, this.state.quotaGateExpand);
  }

  /**
   * Single choke point for starting a post while the monthly synthesis time is used up.
   * Preset samples are exempt (zero quota cost). Returns true when the request was held for the gate sheet.
   */
  private applyQuotaGate(postId: string, expand: boolean): boolean {
    const target = this.state.posts.find((p) => p.postId === postId);
    if (!target || target.isPresetSample || !isQuotaExhausted(this.state)) return false;
    this.commit({ quotaGatePostId: postId, quotaGateExpand: expand });
    return true;
  }

  private playWithLocalVoice(postId: string, expand: boolean): void {
    const target = this.state.posts.find((p) => p.postId === postId);
    if (!target || !canReadWithLocalVoice(this.state, target)) return;
    this.commit({
      activePostId: postId,
      activeUtteranceIndex: 0,
      chapterElapsedSec: 0,
      playbackKind: 'PLAYING_LOCAL_OFFLINE_FALLBACK',
      offlineFallbackReason: 'MID_POST_QUOTA_EXHAUSTED_HANDOVER',
      isNowPlayingExpanded: expand,
      lastEarconBanner: null
    });
  }

  clearEarconBanner(): void {
    if (this.state.lastEarconBanner !== null) {
      this.commit({ lastEarconBanner: null });
    }
  }

  enterUnauthenticatedGate(): void {
    this.commit({
      isAuthenticated: false,
      isNowPlayingExpanded: false,
      isPlaybackOptionsOpen: false,
      isDirectorSheetOpen: false,
      isSiteLoginSheetOpen: false,
      isInAppBrowserOpen: false,
      isLockScreenPreviewOpen: false,
      browserDocument: null,
      settingsPage: 'ROOT',
      shareOverlayScenario: 'NONE',
      pendingShareIntent: null,
      highRiskDialog: 'NONE',
      addLinkMode: 'CLOSED',
      addLinkIssue: 'NONE',
      linkDraft: '',
      linkCheck: IDLE_LINK_CHECK,
      isPlaylistSheetOpen: false,
      isSearchSheetOpen: false,
      isNotificationsSheetOpen: false,
      postActionTarget: null,
      pendingUnstarPostId: null
    });
  }

  completeSignIn(method: SignInMethod = 'APPLE'): void {
    const pending = this.state.pendingShareIntent;
    let nextPosts = this.state.posts;
    let nextBanner: string | null = null;

    if (pending) {
      const recoveredId = `post-recovered-${nextPosts.length + 1}`;
      const isSameLang = pending.sourceLang === 'zh-CN' || pending.sourceLang === 'zh-TW';
      const recoveredItem: CanonicalPostItem = {
        postId: recoveredId,
        sourceUrl: `https://${pending.sourceDomain}/t/shared-link`,
        sourceDomain: pending.sourceDomain,
        platformName: platformNameForDomain(pending.sourceDomain),
        postTitle: pending.postTitle,
        highlightOriginal:
          'Deferred share link verified and fetched only after full account sign-in completed.',
        ...(isSameLang
          ? {}
          : { highlightTranslated: '该分享链接已在完成登录后通过校验并加入收听队列。' }),
        images: [],
        isPresetSample: false,
        requiresSiteCredential: pending.requiresSiteCredential,
        sourceLang: pending.sourceLang,
        languageTier: pending.languageTier,
        cacheDomain: pending.requiresSiteCredential ? 'PRIVATE' : 'PUBLIC',
        videoChapterMode: 'NONE',
        isStarred: false,
        utterances: [
          {
            utteranceId: `${recoveredId}-u1`,
            unitId: `${recoveredId}-body`,
            chapterId: 'chap-rec-1',
            chapterTitle: '原帖正文',
            utteranceKind: isSameLang ? 'SAME_LANG_VERBATIM' : 'CROSS_LANG_TRANSLATED',
            unitKind: 'POST_BODY',
            speakerSlotLabel: '原帖作者',
            authorRoleTag: 'OP',
            authorId: 'link_author',
            isAnonymous: false,
            emotionTag: 'NEUTRAL',
            mediaOnlyType: 'NONE',
            isReplyIndented: false,
            lineageDegraded: false,
            startOffsetSec: 0,
            durationSec: 54,
            cleanSourceText:
              'Deferred share link verified and fetched only after full account sign-in completed.',
            ...(isSameLang
              ? {}
              : { translatedText: '该分享链接已在完成登录后通过校验并加入收听队列。' }),
            textSha256Preview: '59ac02e1...8812d0f4'
          }
        ]
      };
      nextPosts = [recoveredItem, ...nextPosts];
      nextBanner = '已登录，分享的帖子已加入队列';
    }

    this.commit({
      isAuthenticated: true,
      signInMethod: method,
      settingsPage: 'ROOT',
      activeTab: 'HOME',
      homeTab: 'FEED',
      shareOverlayScenario: 'NONE',
      pendingShareIntent: null,
      posts: nextPosts,
      lastEarconBanner: nextBanner
    });
  }

  discardPendingShareIntent(): void {
    this.commit({
      pendingShareIntent: null,
      shareOverlayScenario: 'NONE'
    });
  }

  triggerShareSheetScenario(scenario: ShareTriggerScenario): void {
    if (scenario === 'NONE') {
      this.commit({ shareOverlayScenario: 'NONE' });
      return;
    }

    if (!this.state.isAuthenticated) {
      this.commit({
        shareOverlayScenario: scenario,
        pendingShareIntent: {
          sourceDomain: scenario === 'AUTH_SITE_DEFERRED' ? 'linux.do' : 'arstechnica.com',
          postTitle:
            scenario === 'AUTH_SITE_DEFERRED'
              ? '未登录触发的私有社区硬件测评帖'
              : '未登录触发的海外文件系统延迟评测长帖',
          requiresSiteCredential: scenario === 'AUTH_SITE_DEFERRED',
          sourceLang: scenario === 'AUTH_SITE_DEFERRED' ? 'zh-CN' : 'en-US',
          languageTier: 'TIER_1'
        }
      });
      return;
    }

    const newId = `post-share-${this.state.posts.length + 1}`;
    const isAuthSite = scenario === 'AUTH_SITE_DEFERRED';
    const domain = isAuthSite ? 'linux.do' : 'lobste.rs';
    const newPost: CanonicalPostItem = {
      postId: newId,
      sourceUrl: `https://${domain}/t/shared-link`,
      sourceDomain: domain,
      platformName: platformNameForDomain(domain),
      postTitle: isAuthSite ? '容器网络排障实录' : '现代编译器增量链接内存开销对比',
      highlightOriginal: isAuthSite
        ? '进入主应用并校验本机站点凭证后，已提取完整正文与评论。'
        : 'Incremental linking cuts memory spikes when symbol tables are partitioned cleanly.',
      ...(isAuthSite
        ? {}
        : { highlightTranslated: '对符号表执行分区后，增量链接可显著削减编译期内存峰值。' }),
      images: [],
      isPresetSample: false,
      requiresSiteCredential: isAuthSite,
      sourceLang: isAuthSite ? 'zh-CN' : 'en-US',
      languageTier: 'TIER_1',
      cacheDomain: isAuthSite ? 'PRIVATE' : 'PUBLIC',
      videoChapterMode: 'NONE',
      isStarred: false,
      utterances: [
        {
          utteranceId: `${newId}-u1`,
          unitId: `${newId}-body`,
          chapterId: 'chap-sh-1',
          chapterTitle: '原帖正文',
          utteranceKind: isAuthSite ? 'SAME_LANG_VERBATIM' : 'CROSS_LANG_TRANSLATED',
          unitKind: 'POST_BODY',
          speakerSlotLabel: '原帖作者',
          authorRoleTag: 'OP',
          authorId: 'link_author',
          isAnonymous: false,
          emotionTag: 'NEUTRAL',
          mediaOnlyType: 'NONE',
          isReplyIndented: false,
          lineageDegraded: false,
          startOffsetSec: 0,
          durationSec: 50,
          cleanSourceText: isAuthSite
            ? '进入主应用并校验本机站点凭证后，已提取完整正文与评论。'
            : 'Incremental linking cuts memory spikes when symbol tables are partitioned cleanly.',
          ...(isAuthSite
            ? {}
            : { translatedText: '对符号表执行分区后，增量链接可显著削减编译期内存峰值。' }),
          textSha256Preview: '12df8890...45cc9102'
        }
      ]
    };

    this.commit({
      shareOverlayScenario: scenario,
      posts: [newPost, ...this.state.posts]
    });
  }

  openMainAppFromShareOverlay(): void {
    if (!this.state.isAuthenticated) {
      this.commit({
        shareOverlayScenario: 'NONE'
      });
      return;
    }

    const newest = this.state.posts[0];
    const canAutoPlay = !isQuotaExhausted(this.state) || Boolean(newest?.isPresetSample);
    this.commit({
      shareOverlayScenario: 'NONE',
      activeTab: 'HOME',
      ...(newest && canAutoPlay
        ? { activePostId: newest.postId, activeUtteranceIndex: 0, chapterElapsedSec: 0 }
        : {})
    });
  }

  dismissShareOverlay(): void {
    if (!this.state.isAuthenticated) {
      this.commit({
        shareOverlayScenario: 'NONE',
        pendingShareIntent: null
      });
      return;
    }
    this.commit({ shareOverlayScenario: 'NONE' });
  }

  pasteClipboardLinkExplicitly(): void {
    if (!this.state.isAuthenticated) return;
    const pastedId = `post-paste-${this.state.posts.length + 1}`;
    const pastedPost: CanonicalPostItem = {
      postId: pastedId,
      sourceUrl: 'https://lwn.net/Articles/pasted-link',
      sourceDomain: 'lwn.net',
      platformName: platformNameForDomain('lwn.net'),
      postTitle: '内核异步音频环形缓冲延迟调优纪要',
      highlightOriginal:
        'Explicit single-shot paste avoids background clipboard polling prompts on iOS 16 and newer.',
      highlightTranslated:
        '单次点击粘贴避免了后台轮询剪贴板在 iOS 16 及更新系统上引发的反复弹窗干扰。',
      images: [],
      isPresetSample: false,
      requiresSiteCredential: false,
      sourceLang: 'en-US',
      languageTier: 'TIER_1',
      cacheDomain: 'PUBLIC',
      videoChapterMode: 'NONE',
      isStarred: false,
      utterances: [
        {
          utteranceId: `${pastedId}-u1`,
          unitId: `${pastedId}-body`,
          chapterId: 'chap-p-1',
          chapterTitle: '原帖正文',
          utteranceKind: 'CROSS_LANG_TRANSLATED',
          unitKind: 'POST_BODY',
          speakerSlotLabel: '原帖作者',
          authorRoleTag: 'OP',
          authorId: 'link_author',
          isAnonymous: false,
          emotionTag: 'NEUTRAL',
          mediaOnlyType: 'NONE',
          isReplyIndented: false,
          lineageDegraded: false,
          startOffsetSec: 0,
          durationSec: 49,
          cleanSourceText:
            'Explicit single-shot paste avoids background clipboard polling prompts on iOS 16 and newer.',
          translatedText:
            '单次点击粘贴避免了后台轮询剪贴板在 iOS 16 及更新系统上引发的反复弹窗干扰。',
          textSha256Preview: '91ab4402...cc0183fa'
        }
      ]
    };
    if (isQuotaExhausted(this.state)) {
      this.commit({ posts: [pastedPost, ...this.state.posts], lastEarconBanner: '已加入收听队列' });
      return;
    }
    this.commit({
      posts: [pastedPost, ...this.state.posts],
      activePostId: pastedId,
      activeUtteranceIndex: 0,
      chapterElapsedSec: 0,
      playbackKind: 'PLAYING_CLOUD_PRIMARY',
      lastEarconBanner: '已加入收听队列'
    });
  }

  /** Opens a top-level screen. Settings always opens at its root page. */
  selectTab(tab: PrimaryTabId): void {
    this.commit({
      activeTab: tab,
      deepTierUpgradeNoticeVisible: false,
      ...(tab === 'SETTINGS' ? { settingsPage: 'ROOT' as const } : {})
    });
  }

  /** Back to the home tabs. */
  goHome(): void {
    this.commit({ activeTab: 'HOME', settingsPage: 'ROOT' });
  }

  setSearchSheetOpen(open: boolean): void {
    this.commit({ isSearchSheetOpen: open });
  }

  /** Items stay unread while the sheet is open; closing it marks everything as read. */
  setNotificationsSheetOpen(open: boolean): void {
    this.commit({
      isNotificationsSheetOpen: open,
      ...(open
        ? {}
        : { notifications: this.state.notifications.map((n) => ({ ...n, isRead: true })) })
    });
  }

  selectHomeTab(tab: HomeTabId): void {
    this.commit({ activeTab: 'HOME', homeTab: tab });
  }

  /**
   * Moves a recommended post to the end of the playlist. Playing it goes through
   * selectPostForPlayback, so the quota and site-login gates still apply.
   */
  addRecommendedToPlaylist(postId: string, shouldPlay: boolean): void {
    const target = this.state.recommendedPosts.find((p) => p.postId === postId);
    if (!target) return;
    this.commit({
      recommendedPosts: this.state.recommendedPosts.filter((p) => p.postId !== postId),
      posts: [...this.state.posts, target],
      lastEarconBanner: shouldPlay ? null : '已加入播放列表'
    });
    if (shouldPlay) this.selectPostForPlayback(postId, true);
  }

  setFeedStatusForDemo(status: FeedStatus): void {
    this.commit({
      feedStatus: status,
      ...(status === 'READY' && this.state.recommendedPosts.length === 0
        ? {
            recommendedPosts: [...RECOMMENDED_POSTS].filter(
              (r) => !this.state.posts.some((p) => p.postId === r.postId)
            )
          }
        : {})
    });
  }

  retryFeed(): void {
    this.commit({ feedStatus: 'READY' });
  }

  openNotification(notificationId: string): void {
    const item = this.state.notifications.find((n) => n.notificationId === notificationId);
    if (!item) return;
    // Close the sheet first so the player or login sheet it routes to is not hidden under it.
    this.setNotificationsSheetOpen(false);
    if (item.kind === 'FETCH_READY' && item.postId) {
      this.selectPostForPlayback(item.postId, true);
    } else if (item.kind === 'SITE_LOGIN_EXPIRED' && item.domain) {
      this.openSiteAuthorizationSheet(item.domain);
    } else if (item.kind === 'SUBSCRIPTION') {
      this.commit({ activeTab: 'SETTINGS', settingsPage: 'SUBSCRIPTION' });
    }
  }

  clearNotificationsForDemo(): void {
    this.commit({ notifications: [] });
  }

  openAddLinkSheet(): void {
    this.clearLinkCheckTimer();
    this.commit({
      addLinkMode: 'INPUT',
      addLinkIssue: 'NONE',
      linkDraft: '',
      linkCheck: IDLE_LINK_CHECK
    });
  }

  /**
   * Switches between the input sheet, the full-screen scanner and the confirm sheet. Any switch
   * drops the pending check; closing also discards the draft.
   */
  setAddLinkMode(mode: AddLinkSheetMode): void {
    this.clearLinkCheckTimer();
    this.commit({
      addLinkMode: mode,
      linkCheck: mode === 'CONFIRM' ? this.state.linkCheck : IDLE_LINK_CHECK,
      ...(mode === 'CLOSED' ? { linkDraft: '', addLinkIssue: 'NONE' as const } : {})
    });
  }

  /** Workbench: forces a denied camera or a QR code that is not a post link. */
  setAddLinkIssueForDemo(issue: AddLinkIssue): void {
    this.clearLinkCheckTimer();
    this.commit({ addLinkMode: 'SCAN', addLinkIssue: issue, linkCheck: IDLE_LINK_CHECK });
  }

  /** Workbench: whether the clipboard holds a post link, which decides if 粘贴 is offered. */
  setClipboardHasPostLinkForDemo(hasLink: boolean): void {
    this.commit({ clipboardHasPostLink: hasLink });
  }

  /** Editing the field drops the last result, so the failure line clears and 添加 returns. */
  setLinkDraft(text: string): void {
    this.clearLinkCheckTimer();
    this.commit({ linkDraft: text, linkCheck: IDLE_LINK_CHECK });
  }

  /** One explicit read of the clipboard; fills the field and checks it. Returns false when empty. */
  pasteLinkFromClipboard(): boolean {
    if (!this.state.clipboardHasPostLink) return false;
    this.commit({ linkDraft: DEMO_LINK_URL });
    this.checkLink(DEMO_LINK_URL, 'INPUT');
    return true;
  }

  /** 添加: checks what the user typed. */
  submitLinkDraft(): void {
    if (this.state.linkDraft.trim() === '') return;
    this.checkLink(this.state.linkDraft, 'INPUT');
  }

  /** 重新扫描 after a failed scan. */
  rescanQr(): void {
    this.clearLinkCheckTimer();
    this.commit({ linkCheck: IDLE_LINK_CHECK });
  }

  /**
   * Checks a link before it can be added. A malformed link fails at once; a well-formed one
   * resolves after LINK_CHECK_MS, then the input sheet or scanner closes and the confirm sheet
   * opens with the post's title and platform.
   */
  checkLink(rawUrl: string, source: 'INPUT' | 'SCAN'): void {
    this.clearLinkCheckTimer();
    const url = rawUrl.trim();
    if (!isPostLink(url)) {
      this.commit({
        linkCheck: { ...IDLE_LINK_CHECK, status: 'FAILED', url, source, failure: 'INVALID_LINK' }
      });
      return;
    }
    this.commit({ linkCheck: { ...IDLE_LINK_CHECK, status: 'CHECKING', url, source } });
    this.linkCheckTimerId = setTimeout(() => {
      this.linkCheckTimerId = null;
      const current = this.state.linkCheck;
      if (current.status !== 'CHECKING' || current.url !== url) return;
      const preview = buildLinkPost('preview', url);
      this.commit({
        addLinkMode: 'CONFIRM',
        linkCheck: {
          ...current,
          status: 'PASSED',
          previewTitle: preview.postTitle,
          previewPlatform: preview.platformName
        }
      });
    }, LINK_CHECK_MS);
  }

  /** The camera recognised a code. The scanner stays open while what it holds is checked. */
  completeQrScanForDemo(): void {
    if (this.state.addLinkIssue === 'CAMERA_DENIED') return;
    this.clearLinkCheckTimer();
    if (this.state.addLinkIssue === 'NOT_POST_QR') {
      this.commit({
        addLinkMode: 'SCAN',
        linkCheck: {
          ...IDLE_LINK_CHECK,
          status: 'FAILED',
          url: NON_POST_QR_TEXT,
          source: 'SCAN',
          failure: 'NOT_POST_QR'
        }
      });
      return;
    }
    this.commit({ addLinkMode: 'SCAN' });
    this.checkLink(DEMO_LINK_URL, 'SCAN');
  }

  /**
   * Acts on the confirm sheet. 加入播放列表 only adds to the playlist; 立即播放 adds it and starts it
   * through selectPostForPlayback, so the quota and site-login gates still apply.
   */
  confirmCheckedLink(shouldPlay: boolean): void {
    const check = this.state.linkCheck;
    if (check.status !== 'PASSED') return;
    const postId = `post-link-${this.state.posts.length + 1}`;
    this.commit({
      posts: [...this.state.posts, buildLinkPost(postId, check.url)],
      addLinkMode: 'CLOSED',
      addLinkIssue: 'NONE',
      linkDraft: '',
      linkCheck: IDLE_LINK_CHECK,
      lastEarconBanner: shouldPlay ? null : '已加入播放列表'
    });
    if (shouldPlay) this.selectPostForPlayback(postId, true);
  }

  private linkCheckTimerId: ReturnType<typeof setTimeout> | null = null;

  private clearLinkCheckTimer(): void {
    if (this.linkCheckTimerId !== null) {
      clearTimeout(this.linkCheckTimerId);
      this.linkCheckTimerId = null;
    }
  }

  /** Workbench: empties the playlist; the sample stays and becomes the active post. */
  clearPlaylistForDemo(): void {
    const samples = this.state.posts.filter((p) => p.isPresetSample);
    this.commit({
      posts: samples,
      playlistSampleIds: [],
      activePostId: samples[0]?.postId ?? this.state.activePostId,
      activeUtteranceIndex: 0,
      chapterElapsedSec: 0
    });
  }

  setPlaylistSheetOpen(open: boolean): void {
    this.commit({ isPlaylistSheetOpen: open });
  }

  openPostActions(postId: string, source: PostActionSource): void {
    this.commit({ postActionTarget: { postId, source } });
  }

  closePostActions(): void {
    this.commit({ postActionTarget: null });
  }

  /**
   * 加入播放列表 (END) or 接下来播放 (NEXT). A recommendation moves out of 推荐; a sample joins the
   * playlist but keeps its place in 推荐. NEXT goes right after the playing post, or first when the
   * playing post is outside the playlist. END on a post already queued changes nothing.
   */
  queuePost(postId: string, placement: 'END' | 'NEXT'): void {
    const state = this.state;
    const target = findAnyPost(state, postId);
    if (!target) return;
    if (placement === 'END' && isInPlaylist(state, postId)) {
      this.commit({ postActionTarget: null, lastEarconBanner: '已在播放列表' });
      return;
    }
    const sampleIds =
      target.isPresetSample && !state.playlistSampleIds.includes(postId)
        ? [...state.playlistSampleIds, postId]
        : state.playlistSampleIds;
    const rest = state.posts.filter((p) => p.postId !== postId);
    let insertAt = rest.length;
    if (placement === 'NEXT') {
      const restPlaylist = rest.filter((p) => !p.isPresetSample || sampleIds.includes(p.postId));
      const activeIdx = restPlaylist.findIndex((p) => p.postId === state.activePostId);
      const anchor = activeIdx >= 0 ? restPlaylist[activeIdx + 1] : restPlaylist[0];
      insertAt = anchor ? rest.indexOf(anchor) : rest.length;
    }
    this.commit({
      posts: [...rest.slice(0, insertAt), target, ...rest.slice(insertAt)],
      recommendedPosts: state.recommendedPosts.filter((p) => p.postId !== postId),
      playlistSampleIds: sampleIds,
      postActionTarget: null,
      lastEarconBanner: placement === 'NEXT' ? '将在下一篇播放' : '已加入播放列表'
    });
  }

  /** 立即播放 and a tap on a card. A recommendation joins the end of the playlist first. */
  playPostNow(postId: string): void {
    this.commit({ postActionTarget: null, isSearchSheetOpen: false });
    if (this.state.recommendedPosts.some((p) => p.postId === postId)) {
      this.addRecommendedToPlaylist(postId, true);
      return;
    }
    this.selectPostForPlayback(postId, true);
  }

  /** 查看原文: opens that card's post in the in-app browser, not the playing one. */
  openPostSource(postId: string): void {
    if (!findAnyPost(this.state, postId)) return;
    this.commit({
      postActionTarget: null,
      isSearchSheetOpen: false,
      isInAppBrowserOpen: true,
      browserDocument: null,
      browserPostId: postId
    });
  }

  /** 删除 in 收藏 asks first; confirming only removes the star. */
  requestUnstar(postId: string): void {
    this.commit({ postActionTarget: null, pendingUnstarPostId: postId });
  }

  cancelUnstar(): void {
    this.commit({ pendingUnstarPostId: null });
  }

  confirmUnstar(): void {
    const postId = this.state.pendingUnstarPostId;
    if (!postId) return;
    this.commit({
      pendingUnstarPostId: null,
      posts: this.state.posts.map((p) => (p.postId === postId ? { ...p, isStarred: false } : p)),
      lastEarconBanner: '已从收藏删除'
    });
  }

  selectPostForPlayback(postId: string, expandSheet: boolean): void {
    const target = this.state.posts.find((p) => p.postId === postId);
    if (!target) return;

    if (target.requiresSiteCredential && !isSiteDomainAuthorized(this.state, target.sourceDomain)) {
      this.commit({
        isSiteLoginSheetOpen: true,
        siteLoginTargetDomain: target.sourceDomain
      });
      return;
    }

    if (this.applyQuotaGate(postId, expandSheet)) return;

    const safeOverride: PerPostOverride =
      target.languageTier === 'TIER_3' && this.state.perPostOverride === 'ORIGINAL_AUDIO'
        ? 'TRANSLATED_ONLY'
        : this.state.perPostOverride;

    this.commit({
      activePostId: postId,
      activeUtteranceIndex: 0,
      chapterElapsedSec: 6,
      perPostOverride: safeOverride,
      playbackKind: 'PLAYING_CLOUD_PRIMARY',
      isNowPlayingExpanded: expandSheet,
      lastEarconBanner: null
    });
  }

  skipToAdjacentPost(direction: 1 | -1): void {
    const nextId = getAdjacentPostId(this.state, direction);
    if (!nextId) return;
    this.selectPostForPlayback(nextId, this.state.isNowPlayingExpanded);
  }

  setOriginalTextShown(shown: boolean): void {
    this.commit({ isOriginalTextShown: shown });
  }

  setNowPlayingExpanded(expanded: boolean): void {
    this.commit({
      isNowPlayingExpanded: expanded,
      ...(expanded
        ? {}
        : { isDirectorSheetOpen: false, isPlaybackOptionsOpen: false, isInAppBrowserOpen: false })
    });
  }

  setPlaybackOptionsOpen(open: boolean): void {
    this.commit({ isPlaybackOptionsOpen: open });
  }

  togglePlayPause(): void {
    if (this.state.playbackKind === 'HALTED_INTEGRITY_VIOLATION') {
      return;
    }
    if (isPostFinished(this.state) && this.state.playbackKind === 'PAUSED') {
      this.commit({
        activeUtteranceIndex: 0,
        chapterElapsedSec: 0,
        playbackKind: 'PLAYING_CLOUD_PRIMARY'
      });
      return;
    }
    const nextKind: PlaybackSessionKind =
      this.state.playbackKind === 'PAUSED' ? 'PLAYING_CLOUD_PRIMARY' : 'PAUSED';
    this.commit({ playbackKind: nextKind });
  }

  selectUtteranceIndex(idx: number): void {
    if (idx < 0 || idx >= getReadyUtteranceCount(this.state)) return;
    this.commit({
      activeUtteranceIndex: idx,
      chapterElapsedSec: 8,
      ...(this.state.playbackKind === 'HALTED_INTEGRITY_VIOLATION'
        ? {}
        : { playbackKind: 'PLAYING_CLOUD_PRIMARY' })
    });
  }

  nextChapterOrUtterance(): void {
    if (this.state.playbackKind === 'HALTED_INTEGRITY_VIOLATION') return;
    const nextIdx = Math.min(
      getReadyUtteranceCount(this.state) - 1,
      this.state.activeUtteranceIndex + 1
    );
    this.commit({
      activeUtteranceIndex: nextIdx,
      chapterElapsedSec: 0
    });
  }

  previousOrRewindByGuard(): void {
    if (this.state.playbackKind === 'HALTED_INTEGRITY_VIOLATION') return;
    if (this.state.chapterElapsedSec <= RUNTIME_PARAMS.tPrevGuardSec) {
      const prevIdx = Math.max(0, this.state.activeUtteranceIndex - 1);
      this.commit({
        activeUtteranceIndex: prevIdx,
        chapterElapsedSec: 0
      });
    } else {
      const rewoundSec = Math.max(0, this.state.chapterElapsedSec - RUNTIME_PARAMS.rewindStepSec);
      this.commit({
        chapterElapsedSec: rewoundSec
      });
    }
  }

  setChapterElapsedSecForTest(sec: number): void {
    this.commit({ chapterElapsedSec: Math.max(0, sec) });
  }

  seekToAbsolutePostSec(targetAbsSec: number): void {
    if (this.state.playbackKind === 'HALTED_INTEGRITY_VIOLATION') return;
    const post = getActivePost(this.state);
    const clampedSec = Math.max(0, Math.min(getReadySec(this.state), targetAbsSec));
    const readyCount = getReadyUtteranceCount(this.state);
    let nextIdx = 0;
    post.utterances.slice(0, readyCount).forEach((u, idx) => {
      if (clampedSec >= u.startOffsetSec) {
        nextIdx = idx;
      }
    });
    const matched = post.utterances[nextIdx];
    const inUttSec = matched ? Math.max(0, clampedSec - matched.startOffsetSec) : 0;
    this.commit({
      activeUtteranceIndex: nextIdx,
      chapterElapsedSec: inUttSec
    });
  }

  advancePlaybackTickSec(deltaSec: number): void {
    const activeKinds: ReadonlyArray<PlaybackSessionKind> = [
      'PLAYING_CLOUD_PRIMARY',
      'PLAYING_CLOUD_HEDGED_SECONDARY',
      'PLAYING_LOCAL_OFFLINE_FALLBACK'
    ];
    if (!this.state.isAuthenticated || !activeKinds.includes(this.state.playbackKind)) {
      return;
    }
    const post = getActivePost(this.state);
    const currentUtt = post.utterances[this.state.activeUtteranceIndex];
    if (!currentUtt) return;

    // Round first: reaching the last second counts as finished, so no blank frame sits between lines.
    const nextInUtt = Math.round(this.state.chapterElapsedSec + deltaSec);
    if (nextInUtt < currentUtt.durationSec) {
      this.commit({ chapterElapsedSec: nextInUtt });
    } else if (this.state.activeUtteranceIndex + 1 < getReadyUtteranceCount(this.state)) {
      this.commit({
        activeUtteranceIndex: this.state.activeUtteranceIndex + 1,
        chapterElapsedSec: 0
      });
    } else if (isScriptGenerating(this.state)) {
      // Caught up with the stream: wait for the next utterance instead of ending.
      this.commit({
        playbackKind: 'BUFFERING_TUNING_WAIT',
        chapterElapsedSec: currentUtt.durationSec
      });
    } else if (this.state.appPrefs.isAutoPlayNextEnabled && getAdjacentPostId(this.state, 1)) {
      this.skipToAdjacentPost(1);
    } else {
      this.commit({ playbackKind: 'PAUSED', chapterElapsedSec: currentUtt.durationSec });
    }
  }

  /** Demo: show the script arriving piece by piece. */
  startStreamingDemo(): void {
    const total = getActivePost(this.state).utterances.length;
    this.commit({
      isAuthenticated: true,
      isNowPlayingExpanded: true,
      generationReadyCount: Math.max(1, Math.min(3, total - 1)),
      activeUtteranceIndex: 0,
      chapterElapsedSec: 0,
      playbackKind: 'PLAYING_CLOUD_PRIMARY'
    });
  }

  finishStreamingDemo(): void {
    this.commit({ generationReadyCount: null });
  }

  /** One more utterance finished synthesis. Resumes playback if it was waiting for exactly this one. */
  markNextUtteranceReady(): void {
    if (!isScriptGenerating(this.state)) return;
    const post = getActivePost(this.state);
    const nextCount = getReadyUtteranceCount(this.state) + 1;
    const current = post.utterances[this.state.activeUtteranceIndex];
    const wasWaiting =
      this.state.playbackKind === 'BUFFERING_TUNING_WAIT' &&
      Boolean(current) &&
      this.state.chapterElapsedSec >= (current?.durationSec ?? 0) &&
      this.state.activeUtteranceIndex + 1 < nextCount;
    this.commit({
      generationReadyCount: nextCount >= post.utterances.length ? null : nextCount,
      ...(wasWaiting
        ? {
            activeUtteranceIndex: this.state.activeUtteranceIndex + 1,
            chapterElapsedSec: 0,
            playbackKind: 'PLAYING_CLOUD_PRIMARY' as const
          }
        : {})
    });
  }

  setPlaybackRate(rate: PrototypeAppState['playbackRate']): void {
    this.commit({ playbackRate: rate });
  }

  openInAppBrowser(): void {
    this.commit({
      isInAppBrowserOpen: true,
      isPlaybackOptionsOpen: false,
      browserDocument: null,
      browserPostId: null
    });
  }

  openDocumentInAppBrowser(document: { title: string; url: string }): void {
    this.commit({ isInAppBrowserOpen: true, browserDocument: document });
  }

  closeInAppBrowser(): void {
    this.commit({ isInAppBrowserOpen: false });
  }

  cyclePlaybackRate(): void {
    const rates: ReadonlyArray<1.0 | 1.25 | 1.5 | 2.0> = [1.0, 1.25, 1.5, 2.0];
    const currentIdx = rates.indexOf(this.state.playbackRate);
    const nextRate = rates[(currentIdx + 1) % rates.length] ?? 1.0;
    this.commit({
      playbackRate: nextRate
    });
  }

  setPerPostOverride(override: PerPostOverride): void {
    const post = getActivePost(this.state);
    if (post.languageTier === 'TIER_3' && override === 'ORIGINAL_AUDIO') {
      return;
    }
    this.commit({ perPostOverride: override });
  }

  toggleStarActivePost(): void {
    const post = getActivePost(this.state);
    const updated = this.state.posts.map((p) =>
      p.postId === post.postId ? { ...p, isStarred: !p.isStarred } : p
    );
    this.commit({ posts: updated });
  }

  setDirectorSheetOpen(open: boolean): void {
    this.commit({
      isDirectorSheetOpen: open,
      deepTierUpgradeNoticeVisible: false,
      ...(open ? { isPlaybackOptionsOpen: false } : {})
    });
  }

  setDirectorMode(mode: DirectorMode): void {
    this.commit({
      directorPrefs: { ...this.state.directorPrefs, mode }
    });
  }

  setDensityTier(tier: DensityTier): void {
    if (tier === 'DEEP' && this.state.subscriptionTier !== 'PRO') {
      this.commit({ deepTierUpgradeNoticeVisible: true });
      return;
    }
    this.commit({
      directorPrefs: { ...this.state.directorPrefs, densityTier: tier },
      deepTierUpgradeNoticeVisible: false
    });
  }

  toggleDirectorBoolean(
    field: 'isOpMustRead' | 'isPitfallBoostEnabled' | 'shouldFilterLowInfo'
  ): void {
    this.commit({
      directorPrefs: {
        ...this.state.directorPrefs,
        [field]: !this.state.directorPrefs[field]
      }
    });
  }

  applyDirectorPrefsAndRegenerate(): void {
    this.commit({
      isDirectorSheetOpen: false,
      dailyCallsUsed: Math.min(RUNTIME_PARAMS.rDailyFupLimit, this.state.dailyCallsUsed + 1),
      playbackKind: 'PLAYING_CLOUD_PRIMARY',
      lastEarconBanner: '已应用编导偏好'
    });
  }

  setPlaybackSimulationState(
    kind: PlaybackSessionKind,
    fallbackReason?: OfflineFallbackReason
  ): void {
    this.commit({
      isAuthenticated: true,
      isNowPlayingExpanded: true,
      playbackKind: kind,
      ...(fallbackReason ? { offlineFallbackReason: fallbackReason } : {})
    });
  }

  setLockScreenPrivacyEnabled(enabled: boolean): void {
    this.commit({ isLockScreenPrivacyEnabled: enabled });
  }

  setLockScreenPreviewOpen(open: boolean): void {
    this.commit({ isLockScreenPreviewOpen: open });
  }

  setTargetLanguage(lang: TargetLanguageCode): void {
    this.commit({ targetLang: lang });
  }

  openSiteAuthorizationSheet(domain: string): void {
    this.commit({
      isSiteLoginSheetOpen: true,
      siteLoginTargetDomain: domain
    });
  }

  completeSiteAuthorizationInKeychain(): void {
    const domain = this.state.siteLoginTargetDomain;
    if (!domain) return;
    // Signing in adds the site to the list, or renews an expired one already there.
    const exists = this.state.siteCredentials.some((c) => c.domain === domain);
    const updatedCreds = exists
      ? this.state.siteCredentials.map((c) =>
          c.domain === domain ? { ...c, isAuthorizedInKeychain: true } : c
        )
      : [
          ...this.state.siteCredentials,
          { domain, displayLabel: domain, isAuthorizedInKeychain: true }
        ];
    this.commit({
      siteCredentials: updatedCreds,
      isSiteLoginSheetOpen: false,
      siteLoginTargetDomain: null,
      lastEarconBanner: `已保存 ${domain} 登录信息`
    });
  }

  /** 退出站点登录: clears the session and removes the site; its page goes back to 隐私与安全. */
  revokeSiteCredential(domain: string): void {
    const onItsPage = this.state.settingsPage === 'SITE' && this.state.siteDetailDomain === domain;
    this.commit({
      siteCredentials: this.state.siteCredentials.filter((c) => c.domain !== domain),
      ...(onItsPage ? { settingsPage: 'SECURITY' as const, siteDetailDomain: null } : {}),
      lastEarconBanner: `已清除 ${domain} 登录信息`
    });
  }

  /** Workbench: fills the list with demo sites (one signed in, one expired), or empties it. */
  setDemoSitesForDemo(hasSites: boolean): void {
    this.commit({ siteCredentials: hasSites ? [...INITIAL_SITE_CREDENTIALS] : [] });
  }

  closeSiteAuthorizationSheet(): void {
    this.commit({ isSiteLoginSheetOpen: false, siteLoginTargetDomain: null });
  }

  openHighRiskDialog(kind: HighRiskDialogKind): void {
    this.commit({ highRiskDialog: kind });
  }

  confirmHighRiskAction(): void {
    const dialog = this.state.highRiskDialog;
    if (dialog === 'CRYPTO_WIPE_LOCAL') {
      this.commit({
        highRiskDialog: 'NONE',
        audioCacheUsedMb: 0,
        totalDiskUsedMb: 4,
        posts: INITIAL_POSTS.filter((p) => p.isPresetSample),
        playlistSampleIds: [],
        recommendedPosts: [...RECOMMENDED_POSTS],
        notifications: [],
        activePostId: INITIAL_POSTS[0].postId,
        activeUtteranceIndex: 0,
        siteCredentials: [],
        lastEarconBanner: '本机数据已清除'
      });
      return;
    }

    if (dialog === 'REVOKE_ALL_SITES') {
      this.commit({
        highRiskDialog: 'NONE',
        siteCredentials: [],
        lastEarconBanner: '已清除全部站点登录信息'
      });
      return;
    }

    if (dialog === 'SIGN_OUT') {
      // Local key and cache are destroyed; the cloud account, tier and usage stay.
      const resetState = createInitialPrototypeState();
      this.commit({
        ...resetState,
        theme: this.state.theme,
        appearance: this.state.appearance,
        homeRegion: this.state.homeRegion,
        subscriptionTier: this.state.subscriptionTier,
        quotaUsedSec: this.state.quotaUsedSec,
        dailyCallsUsed: this.state.dailyCallsUsed,
        ...localDataWipePatch(),
        isAuthenticated: false,
        highRiskDialog: 'NONE',
        lastEarconBanner: '已退出登录'
      });
      return;
    }

    if (dialog === 'ACCOUNT_ERASURE') {
      const resetState = createInitialPrototypeState();
      this.commit({
        ...resetState,
        theme: this.state.theme,
        appearance: this.state.appearance,
        homeRegion: this.state.homeRegion,
        ...localDataWipePatch(),
        isAuthenticated: false,
        highRiskDialog: 'NONE',
        lastEarconBanner: '账号已注销'
      });
    }
  }
}
