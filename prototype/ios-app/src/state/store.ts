import {
  INITIAL_BOOKMARKS,
  INITIAL_POSTS,
  INITIAL_SITE_CREDENTIALS,
  RUNTIME_PARAMS,
  formatTimeMmSs,
  platformNameForDomain
} from '../data/fixtures';
import type {
  CanonicalPostItem,
  DensityTier,
  DirectorMode,
  HighRiskDialogKind,
  OfflineFallbackReason,
  PerPostOverride,
  PlaybackSessionKind,
  PrimaryTabId,
  PrototypeAppState,
  RegionCode,
  ShareTriggerScenario,
  SubscriptionTier,
  TargetLanguageCode
} from '../types/contracts';

export function createInitialPrototypeState(): PrototypeAppState {
  return {
    theme: 'light',
    isAuthenticated: true,
    homeRegion: 'CN-Region',
    subscriptionTier: 'PLUS',
    quotaUsedSec: 8640,
    dailyCallsUsed: 9,
    activeTab: 'QUEUE',
    bookmarkSegment: 'TIMESTAMPS',
    targetLang: 'zh-CN',
    passthroughLangs: ['zh-CN', 'zh-TW'],
    perPostOverride: 'AUTO',
    isLockScreenPrivacyEnabled: false,
    isNowPlayingExpanded: false,
    isPlaybackOptionsOpen: false,
    isDirectorSheetOpen: false,
    isOriginalTextShown: false,
    isSiteLoginSheetOpen: false,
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
    bookmarks: [...INITIAL_BOOKMARKS],
    siteCredentials: [...INITIAL_SITE_CREDENTIALS]
  };
}

export function getActivePost(state: PrototypeAppState): CanonicalPostItem {
  return (
    state.posts.find((p) => p.postId === state.activePostId) ?? state.posts[0] ?? INITIAL_POSTS[0]
  );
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

export function getNextTier(tier: SubscriptionTier): SubscriptionTier | null {
  return tier === 'FREE' ? 'PLUS' : tier === 'PLUS' ? 'PRO' : null;
}

const DEMO_USED_SEC_BY_TIER: Readonly<Record<SubscriptionTier, number>> = {
  FREE: 1200,
  PLUS: 8640,
  PRO: 8640
};

export function isSiteDomainAuthorized(state: PrototypeAppState, domain: string): boolean {
  const found = state.siteCredentials.find((c) => c.domain === domain);
  return found ? found.isAuthorizedInKeychain : true;
}

export function getAdjacentPostId(state: PrototypeAppState, direction: 1 | -1): string | null {
  const currentIdx = state.posts.findIndex((p) => p.postId === state.activePostId);
  if (currentIdx < 0) return null;
  const candidate = state.posts[currentIdx + direction];
  return candidate ? candidate.postId : null;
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
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  toggleTheme(): void {
    this.commit({ theme: this.state.theme === 'light' ? 'dark' : 'light' });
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

  /** Stub: moves to the next tier and starts a fresh month of usage. */
  upgradeTierForDemo(): void {
    const next = getNextTier(this.state.subscriptionTier);
    if (!next) return;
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
      isLockScreenPreviewOpen: false,
      shareOverlayScenario: 'NONE',
      pendingShareIntent: null,
      highRiskDialog: 'NONE'
    });
  }

  completeSignIn(): void {
    const pending = this.state.pendingShareIntent;
    let nextPosts = this.state.posts;
    let nextBanner: string | null = null;

    if (pending) {
      const recoveredId = `post-recovered-${nextPosts.length + 1}`;
      const isSameLang = pending.sourceLang === 'zh-CN' || pending.sourceLang === 'zh-TW';
      const recoveredItem: CanonicalPostItem = {
        postId: recoveredId,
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
        totalDurationSec: 215,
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
      activeTab: 'QUEUE',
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
      totalDurationSec: 228,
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
      activeTab: 'QUEUE',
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
      totalDurationSec: 264,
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

  selectTab(tab: PrimaryTabId): void {
    this.commit({ activeTab: tab, deepTierUpgradeNoticeVisible: false });
  }

  setBookmarkSegment(segment: 'TIMESTAMPS' | 'STARRED_POSTS'): void {
    this.commit({ bookmarkSegment: segment });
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
      ...(expanded ? {} : { isDirectorSheetOpen: false, isPlaybackOptionsOpen: false })
    });
  }

  setPlaybackOptionsOpen(open: boolean): void {
    this.commit({ isPlaybackOptionsOpen: open });
  }

  togglePlayPause(): void {
    if (this.state.playbackKind === 'HALTED_INTEGRITY_VIOLATION') {
      return;
    }
    const nextKind: PlaybackSessionKind =
      this.state.playbackKind === 'PAUSED' ? 'PLAYING_CLOUD_PRIMARY' : 'PAUSED';
    this.commit({ playbackKind: nextKind });
  }

  selectUtteranceIndex(idx: number): void {
    const post = getActivePost(this.state);
    if (idx < 0 || idx >= post.utterances.length) return;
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
    const post = getActivePost(this.state);
    const nextIdx = Math.min(post.utterances.length - 1, this.state.activeUtteranceIndex + 1);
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
    const clampedSec = Math.max(0, Math.min(post.totalDurationSec, targetAbsSec));
    let nextIdx = 0;
    post.utterances.forEach((u, idx) => {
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

    const nextInUtt = this.state.chapterElapsedSec + deltaSec;
    if (nextInUtt < currentUtt.durationSec) {
      this.commit({ chapterElapsedSec: Math.round(nextInUtt) });
    } else if (this.state.activeUtteranceIndex + 1 < post.utterances.length) {
      this.commit({
        activeUtteranceIndex: this.state.activeUtteranceIndex + 1,
        chapterElapsedSec: 0
      });
    } else {
      this.commit({ playbackKind: 'PAUSED' });
    }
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

  addBookmarkAtCurrentPosition(): void {
    const post = getActivePost(this.state);
    const utt = post.utterances[this.state.activeUtteranceIndex] ?? post.utterances[0];
    if (!utt) return;

    const absSec = utt.startOffsetSec + this.state.chapterElapsedSec;
    const newBookmark = {
      bookmarkId: `bm-${this.state.bookmarks.length + 1}-${absSec}`,
      postId: post.postId,
      postTitle: post.postTitle,
      chapterTitle: utt.chapterTitle,
      speakerSlotLabel: utt.speakerSlotLabel,
      excerptText: utt.translatedText ?? utt.cleanSourceText,
      positionSec: absSec,
      createdLabel: `已记录于 ${formatTimeMmSs(absSec)}`
    };

    this.commit({
      bookmarks: [newBookmark, ...this.state.bookmarks],
      lastEarconBanner: `已添加书签 ${formatTimeMmSs(absSec)}`
    });
  }

  jumpToBookmark(bookmarkId: string): void {
    const bm = this.state.bookmarks.find((item) => item.bookmarkId === bookmarkId);
    if (!bm) return;
    const targetPost = this.state.posts.find((p) => p.postId === bm.postId);
    if (!targetPost) return;
    if (this.applyQuotaGate(targetPost.postId, true)) return;

    let matchIdx = 0;
    targetPost.utterances.forEach((u, idx) => {
      if (bm.positionSec >= u.startOffsetSec) {
        matchIdx = idx;
      }
    });
    const matchedUtt = targetPost.utterances[matchIdx];
    const offsetInUtt = matchedUtt ? Math.max(0, bm.positionSec - matchedUtt.startOffsetSec) : 0;

    this.commit({
      activePostId: targetPost.postId,
      activeUtteranceIndex: matchIdx,
      chapterElapsedSec: offsetInUtt,
      playbackKind: 'PLAYING_CLOUD_PRIMARY',
      isNowPlayingExpanded: true
    });
  }

  deleteBookmark(bookmarkId: string): void {
    this.commit({
      bookmarks: this.state.bookmarks.filter((b) => b.bookmarkId !== bookmarkId)
    });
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
      lastEarconBanner: '已应用导播偏好'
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
    const updatedCreds = this.state.siteCredentials.map((c) =>
      c.domain === domain ? { ...c, isAuthorizedInKeychain: true } : c
    );
    this.commit({
      siteCredentials: updatedCreds,
      isSiteLoginSheetOpen: false,
      siteLoginTargetDomain: null,
      lastEarconBanner: `已保存 ${domain} 登录信息`
    });
  }

  revokeSiteCredential(domain: string): void {
    const updatedCreds = this.state.siteCredentials.map((c) =>
      c.domain === domain ? { ...c, isAuthorizedInKeychain: false } : c
    );
    this.commit({
      siteCredentials: updatedCreds,
      lastEarconBanner: `已清除 ${domain} 登录信息`
    });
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
      const wipedCreds = this.state.siteCredentials.map((c) => ({
        ...c,
        isAuthorizedInKeychain: false
      }));
      this.commit({
        highRiskDialog: 'NONE',
        audioCacheUsedMb: 0,
        totalDiskUsedMb: 4,
        bookmarks: [],
        posts: INITIAL_POSTS.filter((p) => p.isPresetSample),
        activePostId: INITIAL_POSTS[0].postId,
        activeUtteranceIndex: 0,
        siteCredentials: wipedCreds,
        lastEarconBanner: '本机数据已清除'
      });
      return;
    }

    if (dialog === 'ACCOUNT_ERASURE') {
      const resetState = createInitialPrototypeState();
      this.commit({
        ...resetState,
        theme: this.state.theme,
        homeRegion: this.state.homeRegion,
        isAuthenticated: false,
        audioCacheUsedMb: 0,
        totalDiskUsedMb: 0,
        bookmarks: [],
        highRiskDialog: 'NONE',
        lastEarconBanner: '账号已注销'
      });
    }
  }
}
