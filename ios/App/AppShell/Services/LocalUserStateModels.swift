import Foundation
import SharedKit

/// Persisted recommended feed, account/captured post cards, and favorites list.
struct PersistedLibrarySnapshot: Codable, Sendable, Equatable {
  var recommendedCards: [PostCardModel] = []
  var accountCards: [PostCardModel] = []
  var capturedCards: [PostCardModel] = []
  var favoritePostIds: [String] = []
  var updatedAtEpochMs: Int64 = 0
}

/// Persisted playback queue order, offline-displayable cards, and explicit removals.
struct PersistedQueueSnapshot: Codable, Sendable, Equatable {
  var orderedPostIds: [String] = []
  var cachedCards: [PostCardModel] = []
  var removedPostIds: [String] = []
  var updatedAtEpochMs: Int64 = 0
}

/// Persisted local user settings and listening preferences.
struct PersistedUserPreferences: Codable, Sendable, Equatable {
  var appearanceRaw: String
  var targetLanguageCode: String
  var passthroughLanguageCodes: [String]
  var defaultRate: Double
  var isAutoPlayNextEnabled: Bool
  var notifyFetchReady: Bool
  var notifySiteLoginExpired: Bool
  var notifySubscriptionReminder: Bool
  var notifyAnnouncements: Bool
  var isPrefetchWifiOnly: Bool
  var isLockScreenPrivacyEnabled: Bool
  var directorPreferences: DirectorPreferences?
  var readingModeRaw: String?

  init(
    from settings: SettingsPreferences,
    directorPreferences: DirectorPreferences? = nil,
    readingModeRaw: String? = nil
  ) {
    self.appearanceRaw = settings.appearance.rawValue
    self.targetLanguageCode = settings.targetLanguageCode
    self.passthroughLanguageCodes = settings.passthroughLanguageCodes.sorted()
    self.defaultRate = settings.defaultRate
    self.isAutoPlayNextEnabled = settings.isAutoPlayNextEnabled
    self.notifyFetchReady = settings.notifyFetchReady
    self.notifySiteLoginExpired = settings.notifySiteLoginExpired
    self.notifySubscriptionReminder = settings.notifySubscriptionReminder
    self.notifyAnnouncements = settings.notifyAnnouncements
    self.isPrefetchWifiOnly = settings.isPrefetchWifiOnly
    self.isLockScreenPrivacyEnabled = settings.isLockScreenPrivacyEnabled
    self.directorPreferences = directorPreferences
    self.readingModeRaw = readingModeRaw
  }

  func toSettingsPreferences() -> SettingsPreferences {
    var prefs = SettingsPreferences()
    prefs.appearance = AppearanceMode(rawValue: appearanceRaw) ?? .light
    prefs.targetLanguageCode = targetLanguageCode
    prefs.passthroughLanguageCodes = Set(passthroughLanguageCodes)
    prefs.defaultRate = defaultRate
    prefs.isAutoPlayNextEnabled = isAutoPlayNextEnabled
    prefs.notifyFetchReady = notifyFetchReady
    prefs.notifySiteLoginExpired = notifySiteLoginExpired
    prefs.notifySubscriptionReminder = notifySubscriptionReminder
    prefs.notifyAnnouncements = notifyAnnouncements
    prefs.isPrefetchWifiOnly = isPrefetchWifiOnly
    prefs.isLockScreenPrivacyEnabled = isLockScreenPrivacyEnabled
    return prefs
  }
}

/// Account-scoped encrypted local user state envelope.
/// Current playback cursor (postId + subtitle number) lives strictly on-device and never uploads.
struct PersistedLocalUserState: Codable, Sendable, Equatable {
  var schemaVersion: Int = 2
  var library = PersistedLibrarySnapshot()
  var queue = PersistedQueueSnapshot()
  var preferences: PersistedUserPreferences?
  var notices: [AppNotice] = []
  var currentPlayback: PlaybackPositionRecord?
}

struct ActivatedLocalUserState: Sendable, Equatable {
  let preferences: PersistedUserPreferences?
  let currentPlayback: PlaybackPositionRecord?
}
