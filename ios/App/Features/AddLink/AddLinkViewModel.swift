import Foundation
import SharedKit

@MainActor
final class AddLinkViewModel: ObservableObject {
  enum Phase: Equatable {
    case idle
    case invalid(String)
    case capturing(PostCaptureEntry)
    case awaitingUser(String)
    case failed(String)
    case ready(PostCaptureEntry, postId: String)
  }

  @Published var input = "" {
    didSet {
      guard input != oldValue else { return }
      clearFailureOnEdit()
    }
  }
  var onPlayNow: (String) async -> Void = { _ in }
  @Published private(set) var phase: Phase = .idle

  private let capturer: any PostCapturing
  private let queue: any PlaybackQueueManaging
  private let clipboard: any ClipboardReading
  private var watchTask: Task<Void, Never>?

  init(
    capturer: any PostCapturing, queue: any PlaybackQueueManaging, clipboard: any ClipboardReading
  ) {
    self.capturer = capturer
    self.queue = queue
    self.clipboard = clipboard
  }

  deinit { watchTask?.cancel() }

  /// Only the paste button reads the clipboard.
  func pasteFromClipboard() {
    if let text = clipboard.readText() { input = text }
  }

  func submit(origin: LinkOrigin = .pasteButton) async {
    guard let url = Self.parse(input) else {
      phase = .invalid(AddLinkCopy.invalidLink)
      return
    }
    await submit(url: url, origin: origin)
  }

  func submit(url: URL, origin: LinkOrigin) async {
    do {
      let entry = try await capturer.submitLink(url, origin: origin)
      phase = Self.phase(for: entry)
      watch(entryId: entry.id)
    } catch {
      phase = .invalid(Self.message(for: error))
    }
  }

  /// 加入播放列表 queues the post; 立即播放 also asks the app to start it.
  func confirmAdd(playNow: Bool = false) async {
    guard case .ready(_, let postId) = phase else { return }
    await queue.appendToQueue(postId: postId)
    if playNow { await onPlayNow(postId) }
    reset()
  }

  var isChecking: Bool {
    if case .capturing = phase { return true }
    return false
  }

  /// The red-ring message under the field, if the last check failed.
  var failureMessage: String? {
    switch phase {
    case .invalid(let text), .failed(let text): return text
    default: return nil
    }
  }

  /// Non-error status prompt (e.g. awaiting site login or foreground capture).
  var statusNotice: String? {
    if case .awaitingUser(let text) = phase { return text }
    return nil
  }

  func reset() {
    watchTask?.cancel()
    input = ""
    phase = .idle
  }

  private func clearFailureOnEdit() {
    switch phase {
    case .invalid, .failed, .awaitingUser:
      phase = .idle
    default:
      break
    }
  }

  private func watch(entryId: String) {
    watchTask?.cancel()
    let updates = capturer.captureUpdates()
    watchTask = Task { [weak self] in
      for await entries in updates {
        guard let self, let entry = entries.first(where: { $0.id == entryId }) else { continue }
        self.phase = Self.phase(for: entry)
        if entry.status.isTerminal { return }
      }
    }
  }

  static func parse(_ text: String) -> URL? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(),
      scheme == "http" || scheme == "https", url.host?.isEmpty == false
    else { return nil }
    return url
  }

  private static func message(for rejection: LinkRejection) -> String {
    switch rejection {
    case .notSignedIn: return AddLinkCopy.notSignedIn
    case .invalidLink: return AddLinkCopy.invalidLink
    case .blockedAddress: return AddLinkCopy.blockedAddress
    }
  }

  private static func phase(for entry: PostCaptureEntry) -> Phase {
    switch entry.status {
    case .queued, .fetching: return .capturing(entry)
    case .awaitingSiteLogin: return .awaitingUser(AddLinkCopy.awaitingSiteLogin)
    case .awaitingForegroundCapture: return .awaitingUser(AddLinkCopy.awaitingForeground)
    case .ready(let postId): return .ready(entry, postId: postId)
    case .failed(let reason): return .failed(message(for: reason))
    }
  }

  private static func message(for reason: CaptureFailureReason) -> String {
    switch reason {
    case .fetchFailed: return AddLinkCopy.fetchFailed
    case .unsupportedSource: return AddLinkCopy.unsupportedSource
    case .siteLoginRejected: return AddLinkCopy.siteLoginRejected
    }
  }
}
