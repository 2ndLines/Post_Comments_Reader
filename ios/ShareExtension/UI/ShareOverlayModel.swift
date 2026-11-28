import Foundation

/// The only states the share overlay can show; copy is closed, there is no free-text field.
enum ShareOverlayState: Equatable, CaseIterable {
  case checking
  case received
  case alreadyQueued
  case needsAppAuthorization
  case needsSignIn

  var title: String {
    switch self {
    case .checking: return String(localized: "正在处理")
    case .received: return String(localized: "已加入收听队列")
    case .alreadyQueued: return String(localized: "已在播放列表中")
    case .needsAppAuthorization: return String(localized: "已加入队列")
    case .needsSignIn: return String(localized: "请先登录")
    }
  }

  var message: String {
    switch self {
    case .checking: return String(localized: "正在检查链接")
    case .received: return String(localized: "内容已保存，可以随时收听。")
    case .alreadyQueued: return String(localized: "该链接已在你的播放列表中。")
    case .needsAppAuthorization: return String(localized: "这个网站需要登录，打开 App 后自动开始。")
    case .needsSignIn: return String(localized: "请先打开 App 登录，登录后会自动加入播放列表。")
    }
  }

  var dismissButtonTitle: String {
    self == .needsSignIn ? String(localized: "取消") : String(localized: "完成")
  }

  var symbol: String {
    switch self {
    case .checking: return "hourglass"
    case .received: return "checkmark"
    case .alreadyQueued: return "text.badge.checkmark"
    case .needsAppAuthorization: return "key"
    case .needsSignIn: return "exclamationmark.shield"
    }
  }
}

enum ShareGrabOutcome: Equatable {
  case accepted
  case alreadyQueued
  case needsAuthorization
  case failed
}

/// Reads whether the main app is signed in from a marker file in the shared container; no credential store or database is used.
protocol SignInMarkerReading {
  func isSignedIn() -> Bool
}

struct ShareOverlayPlan: Equatable {
  /// False while signed out: nothing is fetched and nothing is queued.
  let shouldProcessLink: Bool
  let initialState: ShareOverlayState
}

enum ShareOverlayPolicy {
  static func plan(isSignedIn: Bool) -> ShareOverlayPlan {
    isSignedIn
      ? ShareOverlayPlan(shouldProcessLink: true, initialState: .checking)
      : ShareOverlayPlan(shouldProcessLink: false, initialState: .needsSignIn)
  }

  static func state(after outcome: ShareGrabOutcome) -> ShareOverlayState {
    switch outcome {
    case .accepted: return .received
    case .alreadyQueued: return .alreadyQueued
    case .needsAuthorization, .failed: return .needsAppAuthorization
    }
  }
}

/// File-based sign-in marker in the shared container. The main app writes it, the extension reads it.
struct FileSignInMarker: SignInMarkerReading {
  static let fileName = "signed_in.marker"
  let directory: URL?

  private var fileURL: URL? { directory?.appendingPathComponent(Self.fileName) }

  func isSignedIn() -> Bool {
    guard let fileURL else { return false }
    return FileManager.default.fileExists(atPath: fileURL.path)
  }

  /// Best effort: a missing shared container simply leaves the marker unset.
  func write(isSignedIn: Bool) {
    guard let fileURL else { return }
    if isSignedIn {
      FileManager.default.createFile(atPath: fileURL.path, contents: Data())
    } else {
      try? FileManager.default.removeItem(at: fileURL)
    }
  }
}
