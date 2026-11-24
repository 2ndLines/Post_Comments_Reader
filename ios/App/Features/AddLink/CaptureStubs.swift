import Foundation
import SharedKit
import UIKit

/// Development stand-in for the capture service; real fetching arrives with the ingest tickets.
actor StubPostCapturer: PostCapturing {
  private var entries: [PostCaptureEntry] = []
  private var continuations: [UUID: AsyncStream<[PostCaptureEntry]>.Continuation] = [:]

  func submitLink(_ url: URL, origin: LinkOrigin) async throws(LinkRejection) -> PostCaptureEntry {
    guard let host = url.host, !host.isEmpty else { throw .invalidLink }
    if host == "localhost" || host.hasPrefix("127.") || host.hasPrefix("192.168.") {
      throw .blockedAddress
    }
    let entry = PostCaptureEntry(
      id: UUID().uuidString, sourceDomain: host, title: nil, status: .fetching)
    entries.append(entry)
    let done = PostCaptureEntry(
      id: entry.id, sourceDomain: host, title: "示例帖子标题", status: .ready(postId: entry.id))
    Task { [weak self] in
      try? await Task.sleep(nanoseconds: 500_000_000)
      await self?.finish(done)
    }
    return entry
  }

  private func finish(_ entry: PostCaptureEntry) {
    entries = entries.map { $0.id == entry.id ? entry : $0 }
    for continuation in continuations.values { continuation.yield(entries) }
  }

  func currentCaptures() async -> [PostCaptureEntry] { entries }

  nonisolated func captureUpdates() -> AsyncStream<[PostCaptureEntry]> {
    let (stream, continuation) = AsyncStream<[PostCaptureEntry]>.makeStream()
    Task { await self.setContinuation(continuation) }
    return stream
  }

  private func setContinuation(_ value: AsyncStream<[PostCaptureEntry]>.Continuation) {
    continuations[UUID()] = value
  }

  func resumeAfterSiteLogin(domain: String) async {}
  func abandon(captureId: String) async { entries.removeAll { $0.id == captureId } }
  func setForegroundScreenActive(_ isActive: Bool) async {}
  func setBackgroundAudioPlaybackActive(_ isActive: Bool) async {}
  func handleDidEnterBackground() async {}
}

struct SystemClipboard: ClipboardReading {
  func readText() -> String? { UIPasteboard.general.string }
}
