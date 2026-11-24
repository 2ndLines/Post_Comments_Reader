import Combine
import Foundation
import SharedKit

/// Foreground prefetch sizes come from runtime configuration, never from constants in this layer.
struct PrefetchParameters: Equatable {
  let prefetchPostCount: Int
  let commentLimitPerPost: Int
}

/// Guides site-gated posts through login and resumes them; talks to capture only through `PostCapturing`.
@MainActor
final class SiteGatedCaptureCoordinator {
  var onNeedsSiteLogin: (String) -> Void = { _ in }

  private let capturer: any PostCapturing
  private let queue: any PlaybackQueueManaging
  private var requestedDomains: Set<String> = []
  private var resumedCaptureIds: Set<String> = []
  private var waitingIdsByDomain: [String: Set<String>] = [:]
  private var updatesTask: Task<Void, Never>?
  private var playbackSubscription: AnyCancellable?

  init(capturer: any PostCapturing, queue: any PlaybackQueueManaging) {
    self.capturer = capturer
    self.queue = queue
  }

  deinit { updatesTask?.cancel() }

  func start() {
    updatesTask?.cancel()
    let updates = capturer.captureUpdates()
    updatesTask = Task { [weak self] in
      for await entries in updates {
        guard let self else { return }
        await self.handle(entries)
      }
    }
  }

  func handle(_ entries: [PostCaptureEntry]) async {
    for entry in entries {
      switch entry.status {
      case .awaitingSiteLogin(let domain):
        waitingIdsByDomain[domain, default: []].insert(entry.id)
        if requestedDomains.insert(domain).inserted { onNeedsSiteLogin(domain) }
      case .ready(let postId):
        if resumedCaptureIds.remove(entry.id) != nil { await queue.appendToQueue(postId: postId) }
      default:
        break
      }
    }
  }

  /// Login finished: continue every capture that was waiting on this site; the user adds nothing again.
  func siteLoginStored(domain: String) async {
    requestedDomains.remove(domain)
    resumedCaptureIds.formUnion(waitingIdsByDomain.removeValue(forKey: domain) ?? [])
    await capturer.resumeAfterSiteLogin(domain: domain)
  }

  /// Login dismissed: the post stays waiting, nothing half-captured is queued, and a later try can ask again.
  func siteLoginAbandoned(domain: String) {
    requestedDomains.remove(domain)
  }

  func foregroundScreenChanged(isActive: Bool) async {
    await capturer.setForegroundScreenActive(isActive)
    if !isActive { await capturer.handleDidEnterBackground() }
  }

  /// Tells capture whether audio is playing; only then may it prefetch while the app is in the background.
  func observePlayback(isPlaying: AnyPublisher<Bool, Never>) {
    playbackSubscription = isPlaying.removeDuplicates().sink { [weak self] value in
      guard let self else { return }
      Task { await self.backgroundAudioChanged(isPlaying: value) }
    }
  }

  func backgroundAudioChanged(isPlaying: Bool) async {
    await capturer.setBackgroundAudioPlaybackActive(isPlaying)
  }
}
