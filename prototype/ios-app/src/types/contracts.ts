/**
 * Canonical TypeScript contracts strictly mirroring:
 * - contracts/domain_enums.schema.json
 * - ios/SharedKit/Protocols/ServiceProtocols.swift
 * All physical quantities carry explicit unit suffixes (Ms, Sec, Min, Days, Mb, Bytes, Lufs, Dbtp).
 */

export type RegionCode = 'CN-Region' | 'Global-Region';
export type CacheDomain = 'PUBLIC' | 'PRIVATE';
export type SubscriptionTier = 'FREE' | 'PLUS' | 'PRO';

export type Tier1LanguageCode =
  | 'zh-CN'
  | 'zh-TW'
  | 'en-US'
  | 'en-GB'
  | 'ja-JP'
  | 'ko-KR'
  | 'es-ES'
  | 'fr-FR'
  | 'de-DE';

export type Tier2LanguageCode = 'pt-BR' | 'it-IT' | 'ru-RU' | 'id-ID' | 'th-TH' | 'vi-VN' | 'ar-SA';

export type TargetLanguageCode = Tier1LanguageCode | Tier2LanguageCode;
export type SourceLanguageCode = TargetLanguageCode | 'ka-GE' | 'am-ET';
export type LanguageTier = 'TIER_1' | 'TIER_2' | 'TIER_3';
export type PerPostOverride = 'AUTO' | 'TRANSLATED_ONLY' | 'ORIGINAL_AUDIO';

export type DirectorMode =
  | 'SOLO_RADIO'
  | 'ROUNDTABLE'
  | 'FIRESIDE'
  | 'RAPID_FIRE'
  | 'CROWDSOURCED_LIST';

export type DensityTier = 'BRIEF' | 'STANDARD' | 'DEEP';

export type EmotionTag =
  | 'NEUTRAL'
  | 'EMPHATIC'
  | 'SARCASTIC'
  | 'LAUGHING'
  | 'DOUBTFUL'
  | 'SOLEMN'
  | 'EXCITED'
  | 'WHISPER';

export type UnitKind = 'POST_BODY' | 'VIDEO_TRANSCRIPT' | 'COMMENT';
export type MediaOnlyType = 'NONE' | 'IMAGE';
export type VideoChapterMode = 'NONE' | 'SKIP_BGM' | 'NATIVE_TRACK' | 'LOCAL_ASR_TRANSLATE';
export type UtteranceKind =
  | 'HOST_TRANSITION'
  | 'SAME_LANG_VERBATIM'
  | 'CROSS_LANG_TRANSLATED'
  | 'MEDIA_NOTICE';
export type EarconCue = 'TUNING_WAIT' | 'TOPIC_SWITCH' | 'BOOKMARK_CONFIRM' | 'FALLBACK_ALERT';

export type OfflineFallbackReason =
  | 'CLIENT_NETWORK_DISCONNECTED'
  | 'SERVER_ALL_ROUTES_UNAVAILABLE'
  | 'MID_POST_QUOTA_EXHAUSTED_HANDOVER';

export type PlaybackSessionKind =
  | 'IDLE'
  | 'BUFFERING_TUNING_WAIT'
  | 'PLAYING_CLOUD_PRIMARY'
  | 'PLAYING_CLOUD_HEDGED_SECONDARY'
  | 'PLAYING_LOCAL_OFFLINE_FALLBACK'
  | 'PAUSED'
  | 'HALTED_INTEGRITY_VIOLATION';

/** Top-level screen. HOME holds the two home tabs; SETTINGS is a pushed full-screen page. */
export type PrimaryTabId = 'HOME' | 'SETTINGS';
export type HomeTabId = 'FEED' | 'STARRED';
export type FeedStatus = 'READY' | 'LOADING' | 'EMPTY' | 'ERROR' | 'OFFLINE';
/**
 * INPUT: bottom sheet with the link field and scan button. SCAN: full-screen camera.
 * CONFIRM: bottom sheet shown after a link passes its check, offering 加入播放列表 / 立即播放.
 */
export type AddLinkSheetMode = 'CLOSED' | 'INPUT' | 'SCAN' | 'CONFIRM';
/** Demo-only conditions the workbench can force. */
export type AddLinkIssue = 'NONE' | 'CAMERA_DENIED' | 'NOT_POST_QR';
export type LinkCheckStatus = 'IDLE' | 'CHECKING' | 'PASSED' | 'FAILED';
export type LinkCheckFailure = 'INVALID_LINK' | 'NOT_POST_QR';

/** Result of checking a typed, pasted or scanned link before it can be added. */
export interface LinkCheckState {
  readonly status: LinkCheckStatus;
  readonly url: string;
  readonly source: 'INPUT' | 'SCAN';
  readonly failure: LinkCheckFailure | null;
  readonly previewTitle: string | null;
  readonly previewPlatform: string | null;
}
export type AppNotificationKind = 'FETCH_READY' | 'SITE_LOGIN_EXPIRED' | 'SUBSCRIPTION';

export interface AppNotification {
  readonly notificationId: string;
  readonly kind: AppNotificationKind;
  readonly title: string;
  readonly timeLabel: string;
  readonly isRead: boolean;
  readonly postId?: string;
  readonly domain?: string;
}
export type ShareTriggerScenario = 'NONE' | 'PUBLIC_DIRECT_OK' | 'AUTH_SITE_DEFERRED';
export type HighRiskDialogKind =
  | 'NONE'
  | 'CRYPTO_WIPE_LOCAL'
  | 'ACCOUNT_ERASURE'
  | 'SIGN_OUT'
  | 'REVOKE_ALL_SITES';

export type SettingsPageId =
  | 'ROOT'
  | 'ACCOUNT'
  | 'PLAYBACK'
  | 'NOTIFICATIONS'
  | 'APPEARANCE'
  | 'STORAGE'
  | 'SECURITY'
  /** One signed-in site, pushed from 隐私与安全; which site is `siteDetailDomain`. */
  | 'SITE'
  | 'SUBSCRIPTION'
  | 'HELP'
  | 'ABOUT';

export type AppearanceMode = 'SYSTEM' | 'LIGHT' | 'DARK';
export type SignInMethod = 'APPLE' | 'EMAIL';

export interface AppPreferences {
  readonly isEarconEnabled: boolean;
  readonly isAutoPlayNextEnabled: boolean;
  readonly isPrefetchWifiOnly: boolean;
  readonly notifyFetchReady: boolean;
  readonly notifySiteLoginExpired: boolean;
  readonly notifySubscriptionReminder: boolean;
  readonly notifyAnnouncements: boolean;
}

export interface BrowserDocument {
  readonly title: string;
  readonly url: string;
}

export interface RuntimeDisplayParams {
  readonly nBriefCount: number;
  readonly nMinCount: number;
  readonly nMaxCount: number;
  readonly nDeepCount: number;
  readonly nPrePostsCount: number;
  readonly cBatchCommentsCount: number;
  readonly tPrevGuardSec: number;
  readonly rewindStepSec: number;
  readonly tPrivTtlMin: number;
  readonly mBgRamMaxMb: number;
  readonly audioCacheMaxMb: number;
  readonly dTotalMaxMb: number;
  readonly retentionUnstarredDays: number;
  readonly rDailyFupLimit: number;
  readonly loudnessTargetLufs: number;
  readonly truePeakLimitDbtp: number;
  readonly speakerSwitchPauseMs: number;
  readonly topicSwitchPauseMs: number;
  readonly narrativePauseMs: number;
  readonly quotaFreeMin: number;
  readonly quotaPlusMin: number;
  readonly quotaProMin: number;
}

export interface DirectorPreferences {
  readonly mode: DirectorMode;
  readonly densityTier: DensityTier;
  readonly isOpMustRead: boolean;
  readonly isPitfallBoostEnabled: boolean;
  readonly shouldFilterLowInfo: boolean;
}

export interface UtteranceNode {
  readonly utteranceId: string;
  readonly unitId: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly utteranceKind: UtteranceKind;
  readonly unitKind: UnitKind;
  readonly speakerSlotLabel: string;
  readonly authorRoleTag:
    | 'HOST'
    | 'OP'
    | 'COMMENTER_A'
    | 'COMMENTER_B'
    | 'COMMENTER_C'
    | 'COMMENTER_D';
  readonly authorId: string | null;
  readonly isAnonymous: boolean;
  readonly emotionTag: EmotionTag;
  readonly mediaOnlyType: MediaOnlyType;
  readonly isReplyIndented: boolean;
  readonly lineageDegraded: boolean;
  readonly startOffsetSec: number;
  readonly durationSec: number;
  readonly cleanSourceText: string;
  readonly translatedText?: string;
  readonly textSha256Preview: string;
}

export interface PostImage {
  readonly imageId: string;
  readonly src: string;
  readonly alt: string;
  /** Prototype only: set when this image is a video poster; the card shows a play mark and length. */
  readonly videoDurationSec?: number;
}

/** Where a card's 更多 sheet was opened. 删除 is offered only from 收藏. */
export type PostActionSource = 'FEED' | 'STARRED' | 'SEARCH';

export interface PostActionTarget {
  readonly postId: string;
  readonly source: PostActionSource;
}

export interface CanonicalPostItem {
  readonly postId: string;
  readonly sourceUrl: string;
  readonly sourceDomain: string;
  readonly platformName: string;
  readonly postTitle: string;
  readonly highlightOriginal: string;
  readonly highlightTranslated?: string;
  readonly images: readonly PostImage[];
  readonly isPresetSample: boolean;
  readonly requiresSiteCredential: boolean;
  readonly sourceLang: SourceLanguageCode;
  readonly languageTier: LanguageTier;
  readonly cacheDomain: CacheDomain;
  readonly videoChapterMode: VideoChapterMode;
  readonly isStarred: boolean;
  readonly utterances: readonly UtteranceNode[];
}

export interface SiteCredentialRecord {
  readonly domain: string;
  readonly displayLabel: string;
  readonly isAuthorizedInKeychain: boolean;
}

export interface PendingShareIntent {
  readonly sourceDomain: string;
  readonly postTitle: string;
  readonly requiresSiteCredential: boolean;
  readonly sourceLang: SourceLanguageCode;
  readonly languageTier: LanguageTier;
}

export interface PrototypeAppState {
  readonly theme: 'light' | 'dark';
  readonly appearance: AppearanceMode;
  readonly signInMethod: SignInMethod;
  readonly settingsPage: SettingsPageId;
  readonly siteDetailDomain: string | null;
  readonly appPrefs: AppPreferences;
  readonly browserDocument: BrowserDocument | null;
  readonly isAuthenticated: boolean;
  readonly homeRegion: RegionCode;
  readonly subscriptionTier: SubscriptionTier;
  readonly quotaUsedSec: number;
  readonly dailyCallsUsed: number;
  readonly activeTab: PrimaryTabId;
  readonly homeTab: HomeTabId;
  readonly feedStatus: FeedStatus;
  /** Recommended posts not yet in the playlist. Cards never show counts, heat or rank. */
  readonly recommendedPosts: readonly CanonicalPostItem[];
  readonly notifications: readonly AppNotification[];
  readonly addLinkMode: AddLinkSheetMode;
  readonly addLinkIssue: AddLinkIssue;
  /** Whether the clipboard holds a post link. Without one the field shows no 粘贴 button. */
  readonly clipboardHasPostLink: boolean;
  /** Text in the link field. */
  readonly linkDraft: string;
  readonly linkCheck: LinkCheckState;
  readonly isPlaylistSheetOpen: boolean;
  /** Search and notifications are global bottom sheets, not pages. */
  readonly isSearchSheetOpen: boolean;
  readonly isNotificationsSheetOpen: boolean;
  /** Samples the user put in the playlist. Other samples stay out of next and previous. */
  readonly playlistSampleIds: readonly string[];
  /** The card whose 更多 sheet is open. */
  readonly postActionTarget: PostActionTarget | null;
  /** The starred post waiting for the delete confirmation. */
  readonly pendingUnstarPostId: string | null;
  /** The post 查看原文 opened in the in-app browser; null falls back to the playing post. */
  readonly browserPostId: string | null;
  readonly targetLang: TargetLanguageCode;
  readonly passthroughLangs: readonly TargetLanguageCode[];
  readonly perPostOverride: PerPostOverride;
  readonly isLockScreenPrivacyEnabled: boolean;
  readonly isNowPlayingExpanded: boolean;
  readonly isPlaybackOptionsOpen: boolean;
  readonly isDirectorSheetOpen: boolean;
  readonly isOriginalTextShown: boolean;
  readonly isSiteLoginSheetOpen: boolean;
  readonly isInAppBrowserOpen: boolean;
  readonly siteLoginTargetDomain: string | null;
  readonly isLockScreenPreviewOpen: boolean;
  readonly shareOverlayScenario: ShareTriggerScenario;
  readonly pendingShareIntent: PendingShareIntent | null;
  readonly highRiskDialog: HighRiskDialogKind;
  readonly quotaGatePostId: string | null;
  readonly quotaGateExpand: boolean;
  readonly playbackKind: PlaybackSessionKind;
  readonly offlineFallbackReason: OfflineFallbackReason;
  readonly activePostId: string;
  readonly activeUtteranceIndex: number;
  readonly chapterElapsedSec: number;
  /** null means every utterance is ready; a number means the script is still streaming in. */
  readonly generationReadyCount: number | null;
  readonly playbackRate: 1.0 | 1.25 | 1.5 | 2.0;
  readonly directorPrefs: DirectorPreferences;
  readonly deepTierUpgradeNoticeVisible: boolean;
  readonly lastEarconBanner: string | null;
  readonly audioCacheUsedMb: number;
  readonly totalDiskUsedMb: number;
  readonly posts: readonly CanonicalPostItem[];
  readonly siteCredentials: readonly SiteCredentialRecord[];
}
