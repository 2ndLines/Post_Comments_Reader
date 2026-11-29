import Foundation
import Observation
import SharedKit

enum AddLinkConfirmAction: Equatable, Sendable {
  case playNow
  case playNext
  case appendToPlaylist
}

@MainActor
@Observable
final class AddLinkViewModel {
  enum Phase: Equatable {
    case idle
    case invalid(String)
    case duplicate(String)
    case capturing(PostCaptureEntry)
    case awaitingUser(String)
    case failed(String)
    case ready(PostCaptureEntry, postId: String)
  }

  var input = "" {
    didSet {
      guard input != oldValue else { return }
      clearFailureOnEdit()
    }
  }
  var onPlayNow: (String) async -> Void = { _ in }
  private(set) var phase: Phase = .idle

  private let capturer: any PostCapturing
  private let queue: any PlaybackQueueManaging
  private let clipboard: any ClipboardReading
  private let currentPlayingPostIdProvider: @Sendable () async -> String?
  @ObservationIgnored private var watchTask: Task<Void, Never>?
  private var lastSubmittedURL: URL?

  init(
    capturer: any PostCapturing,
    queue: any PlaybackQueueManaging,
    clipboard: any ClipboardReading,
    currentPlayingPostId: @escaping @Sendable () async -> String? = { nil }
  ) {
    self.capturer = capturer
    self.queue = queue
    self.clipboard = clipboard
    self.currentPlayingPostIdProvider = currentPlayingPostId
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
    lastSubmittedURL = url
    if await isUrlInQueue(url) {
      phase = .duplicate(AddLinkCopy.alreadyInPlaylist)
      return
    }
    do {
      let entry = try await capturer.submitLink(url, origin: origin)
      await applyEntry(entry)
      watch(entryId: entry.id)
    } catch {
      phase = .invalid(Self.message(for: error))
    }
  }

  @discardableResult
  func confirmAdd(action: AddLinkConfirmAction = .appendToPlaylist) async -> Bool {
    guard case .ready(_, let postId) = phase else { return false }
    if await isPostInQueue(postId: postId, url: lastSubmittedURL) {
      phase = .duplicate(AddLinkCopy.alreadyInPlaylist)
      return false
    }
    switch action {
    case .playNow:
      let currentId = await currentPlayingPostIdProvider()
      await queue.insertAsCurrentAndShift(postId: postId, currentPostId: currentId)
      await onPlayNow(postId)
    case .playNext:
      let currentId = await currentPlayingPostIdProvider()
      await queue.insertAfterCurrent(postId: postId, currentPostId: currentId)
    case .appendToPlaylist:
      await queue.appendToQueue(postId: postId)
    }
    reset()
    return true
  }

  /// Compatibility wrapper for callers using boolean `playNow`.
  @discardableResult
  func confirmAdd(playNow: Bool) async -> Bool {
    await confirmAdd(action: playNow ? .playNow : .appendToPlaylist)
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

  /// Non-error status prompt (e.g. awaiting site login, foreground capture, or duplicate notice).
  var statusNotice: String? {
    switch phase {
    case .awaitingUser(let text), .duplicate(let text): return text
    default: return nil
    }
  }

  func reset() {
    watchTask?.cancel()
    lastSubmittedURL = nil
    input = ""
    phase = .idle
  }

  private func clearFailureOnEdit() {
    switch phase {
    case .invalid, .failed, .awaitingUser, .duplicate:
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
        await self.applyEntry(entry)
        if entry.status.isTerminal { return }
      }
    }
  }

  private func applyEntry(_ entry: PostCaptureEntry) async {
    if case .ready(let postId) = entry.status,
      await isPostInQueue(postId: postId, url: lastSubmittedURL)
    {
      phase = .duplicate(AddLinkCopy.alreadyInPlaylist)
      return
    }
    phase = Self.phase(for: entry)
  }

  private func isUrlInQueue(_ url: URL) async -> Bool {
    let target = Self.normalizedURLKey(url)
    let items = await queue.queue()
    return items.contains { item in
      guard let sourceUrl = item.sourceUrl else { return false }
      return Self.normalizedURLKey(sourceUrl) == target
    }
  }

  private func isPostInQueue(postId: String, url: URL?) async -> Bool {
    let items = await queue.queue()
    if items.contains(where: { $0.postId == postId }) { return true }
    guard let url else { return false }
    let target = Self.normalizedURLKey(url)
    return items.contains { item in
      guard let sourceUrl = item.sourceUrl else { return false }
      return Self.normalizedURLKey(sourceUrl) == target
    }
  }

  private static func normalizedURLKey(_ url: URL) -> String {
    guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
      return url.absoluteString.lowercased()
    }
    components.scheme = components.scheme?.lowercased()
    components.host = components.host?.lowercased()
    if components.path == "/" {
      components.path = ""
    } else if components.path.hasSuffix("/") {
      components.path.removeLast()
    }
    return components.string ?? url.absoluteString.lowercased()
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
