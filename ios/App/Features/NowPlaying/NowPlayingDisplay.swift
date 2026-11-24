import SharedKit

/// What the player screen shows for one core playback state; one place maps all six branches.
struct NowPlayingDisplay: Equatable {
  enum Banner: Equatable {
    case none
    case offlineNetwork
    case offlineServer
    case quotaHandover
    case integrityHalted

    var message: String? {
      switch self {
      case .none: return nil
      case .offlineNetwork: return NowPlayingCopy.offlineNetwork
      case .offlineServer: return NowPlayingCopy.offlineServer
      case .quotaHandover: return NowPlayingCopy.quotaHandover
      case .integrityHalted: return NowPlayingCopy.integrityHalted
      }
    }
  }

  let postId: String?
  let statusText: String
  let isPlaying: Bool
  let isBuffering: Bool
  let isPaused: Bool
  let controlsEnabled: Bool
  let banner: Banner
  let elapsedMs: Int

  /// Whether everything but the playback position matches, so a position tick is not a screen change.
  func isEqualIgnoringElapsed(to other: NowPlayingDisplay) -> Bool {
    postId == other.postId && statusText == other.statusText && isPlaying == other.isPlaying
      && isBuffering == other.isBuffering && isPaused == other.isPaused
      && controlsEnabled == other.controlsEnabled && banner == other.banner
  }

  static let idle = NowPlayingDisplay(
    postId: nil, statusText: NowPlayingCopy.idle, isPlaying: false, isBuffering: false,
    isPaused: false, controlsEnabled: false, banner: .none, elapsedMs: 0)

  init(
    postId: String?, statusText: String, isPlaying: Bool, isBuffering: Bool, isPaused: Bool,
    controlsEnabled: Bool, banner: Banner, elapsedMs: Int
  ) {
    self.postId = postId
    self.statusText = statusText
    self.isPlaying = isPlaying
    self.isBuffering = isBuffering
    self.isPaused = isPaused
    self.controlsEnabled = controlsEnabled
    self.banner = banner
    self.elapsedMs = elapsedMs
  }

  init(state: PlaybackSessionState) {
    switch state {
    case .idle:
      self = .idle
    case .buffering(let postId):
      self.init(
        postId: postId, statusText: NowPlayingCopy.buffering, isPlaying: false, isBuffering: true,
        isPaused: false, controlsEnabled: true, banner: .none, elapsedMs: 0)
    case .playingCloudPrimary(let postId, _, let elapsedMs):
      self.init(
        postId: postId, statusText: NowPlayingCopy.playing, isPlaying: true, isBuffering: false,
        isPaused: false, controlsEnabled: true, banner: .none, elapsedMs: elapsedMs)
    case .playingCloudHedgedSecondary(let postId, _, let elapsedMs):
      self.init(
        postId: postId, statusText: NowPlayingCopy.hedged, isPlaying: true, isBuffering: false,
        isPaused: false, controlsEnabled: true, banner: .none, elapsedMs: elapsedMs)
    case .playingLocalOfflineFallback(let postId, let reason):
      self.init(
        postId: postId, statusText: NowPlayingCopy.offlineFallback, isPlaying: true,
        isBuffering: false, isPaused: false, controlsEnabled: true,
        banner: Banner(reason: reason), elapsedMs: 0)
    case .paused(let postId, _, let elapsedMs):
      self.init(
        postId: postId, statusText: NowPlayingCopy.paused, isPlaying: false, isBuffering: false,
        isPaused: true, controlsEnabled: true, banner: .none, elapsedMs: elapsedMs)
    case .haltedIntegrityViolation(let postId, _):
      self.init(
        postId: postId, statusText: NowPlayingCopy.integrityHalted, isPlaying: false,
        isBuffering: false, isPaused: false, controlsEnabled: false, banner: .integrityHalted,
        elapsedMs: 0)
    }
  }
}

extension NowPlayingDisplay.Banner {
  init(reason: OfflineFallbackReason) {
    switch reason {
    case .clientNetworkDisconnected: self = .offlineNetwork
    case .serverAllRoutesUnavailable: self = .offlineServer
    case .midPostQuotaExhaustedHandover: self = .quotaHandover
    }
  }
}
