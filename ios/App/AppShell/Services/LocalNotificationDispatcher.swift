import Foundation
import SharedKit
import UserNotifications

/// Snapshot of user notification category preferences extracted safely for cross-actor gating.
struct NotificationCategoryPreferences: Sendable, Equatable {
  let notifyFetchReady: Bool
  let notifySiteLoginExpired: Bool
  let notifySubscriptionReminder: Bool
  let notifyAnnouncements: Bool

  init(
    notifyFetchReady: Bool = true,
    notifySiteLoginExpired: Bool = true,
    notifySubscriptionReminder: Bool = true,
    notifyAnnouncements: Bool = false
  ) {
    self.notifyFetchReady = notifyFetchReady
    self.notifySiteLoginExpired = notifySiteLoginExpired
    self.notifySubscriptionReminder = notifySubscriptionReminder
    self.notifyAnnouncements = notifyAnnouncements
  }

  init(from settings: SettingsPreferences) {
    self.notifyFetchReady = settings.notifyFetchReady
    self.notifySiteLoginExpired = settings.notifySiteLoginExpired
    self.notifySubscriptionReminder = settings.notifySubscriptionReminder
    self.notifyAnnouncements = settings.notifyAnnouncements
  }

  func isEnabled(for kind: AppNoticeKind) -> Bool {
    switch kind {
    case .postReady: return notifyFetchReady
    case .siteLoginExpired: return notifySiteLoginExpired
    case .quotaLow, .quotaExhausted: return notifySubscriptionReminder
    }
  }
}

enum NotificationAuthorizationState: Sendable, Equatable {
  case authorized
  case provisional
  case ephemeral
  case denied
  case notDetermined

  var isDispatchAllowed: Bool {
    switch self {
    case .authorized, .provisional, .ephemeral: return true
    case .denied, .notDetermined: return false
    }
  }
}

struct SanitizedNotificationPayload: Sendable, Equatable {
  let identifier: String
  let title: String
  let body: String
  let categoryIdentifier: String
  let userInfo: [String: String]
}

protocol UserNotificationScheduling: Sendable {
  func authorizationState() async -> NotificationAuthorizationState
  func schedule(_ payload: SanitizedNotificationPayload) async
}

protocol LocalNotificationDispatching: Sendable {
  func dispatch(notice: AppNotice) async
}

final class SystemUserNotificationClient: UserNotificationScheduling {
  func authorizationState() async -> NotificationAuthorizationState {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    switch settings.authorizationStatus {
    case .authorized: return .authorized
    case .provisional: return .provisional
    case .ephemeral: return .ephemeral
    case .denied: return .denied
    case .notDetermined: return .notDetermined
    @unknown default: return .notDetermined
    }
  }

  func schedule(_ payload: SanitizedNotificationPayload) async {
    let content = UNMutableNotificationContent()
    content.title = payload.title
    content.body = payload.body
    content.sound = .default
    content.categoryIdentifier = payload.categoryIdentifier
    content.userInfo = payload.userInfo
    let request = UNNotificationRequest(
      identifier: payload.identifier,
      content: content,
      trigger: nil
    )
    try? await UNUserNotificationCenter.current().add(request)
  }
}

/// Dispatches sanitized local system notifications gated on OS authorization and category preferences.
final class SystemLocalNotificationDispatcher: LocalNotificationDispatching {
  private let client: any UserNotificationScheduling
  private let preferenceReader: @Sendable () async -> NotificationCategoryPreferences

  init(
    client: any UserNotificationScheduling = SystemUserNotificationClient(),
    preferenceReader: @escaping @Sendable () async -> NotificationCategoryPreferences = {
      NotificationCategoryPreferences()
    }
  ) {
    self.client = client
    self.preferenceReader = preferenceReader
  }

  func dispatch(notice: AppNotice) async {
    let preferences = await preferenceReader()
    guard preferences.isEnabled(for: notice.kind) else { return }
    let authState = await client.authorizationState()
    guard authState.isDispatchAllowed else { return }
    let payload = Self.makeSanitizedPayload(for: notice)
    await client.schedule(payload)
  }

  static func makeSanitizedPayload(for notice: AppNotice) -> SanitizedNotificationPayload {
    let title: String
    let body: String
    switch notice.kind {
    case .postReady:
      title = String(appLocalized: "内容已准备好")
      body = String(appLocalized: "帖子已准备好，可以收听。")
    case .siteLoginExpired:
      title = String(appLocalized: "站点登录已失效")
      if let host = sanitizedDomain(notice.relatedDomain) {
        body = String(appLocalized: "\(host) 的登录已失效，请打开 App 重新登录。")
      } else {
        body = String(appLocalized: "站点登录已失效，请打开 App 重新登录。")
      }
    case .quotaLow:
      title = String(appLocalized: "可用额度提醒")
      body = String(appLocalized: "本期可用时长不多了，可前往订阅管理查看。")
    case .quotaExhausted:
      title = String(appLocalized: "可用额度已用完")
      body = String(appLocalized: "本期可用时长已用完，可前往订阅管理查看或使用本机朗读。")
    }
    return SanitizedNotificationPayload(
      identifier: "pcr.notice.\(notice.id)",
      title: title,
      body: body,
      categoryIdentifier: notice.kind.rawValue,
      userInfo: [
        "notice_id": notice.id,
        "notice_kind": notice.kind.rawValue,
      ]
    )
  }

  private static func sanitizedDomain(_ raw: String?) -> String? {
    guard let raw else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= 64, trimmed.contains(".") else { return nil }
    let allowed = CharacterSet(
      charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-")
    guard trimmed.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { return nil }
    return trimmed
  }
}
