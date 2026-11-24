import Foundation

/// The only states the share overlay can show; copy is closed, there is no free-text field.
enum ShareOverlayState: Equatable, CaseIterable {
  case checking
  case received
  case needsAppAuthorization
  case needsSignIn

  var message: String {
    switch self {
    case .checking: return "正在处理"
    case .received: return "已收下，稍后可在 App 里收听"
    case .needsAppAuthorization: return "这篇需要在 App 里授权后才能收下"
    case .needsSignIn: return "请先在 App 里登录"
    }
  }

  var openButtonTitle: String {
    switch self {
    case .needsSignIn: return "打开 App 登录"
    default: return "在 App 中打开"
    }
  }
}

enum ShareGrabOutcome: Equatable {
  case accepted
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
