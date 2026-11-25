import AVFoundation
import Foundation

/// Production AVAudioEngine backend: one speech track (player → time-pitch → mixer) and an earcon lane.
///
/// Position comes from the speech node's rendered sample time, mapped onto the track by
/// `SpeechTrackLedger`, so progress can never run ahead of what the listener actually hears. The
/// listener's pause is sticky, and system events (interruptions, route loss, engine configuration
/// changes, media-services resets) are observed and either suspend playback or rebuild the run.
public actor AVAudioEngineRenderBackend: AudioRenderBackend {
  static let renderSampleRateHz = 48_000
  private var engine = AVAudioEngine()
  private var speechNode = AVAudioPlayerNode()
  private var timePitchNode = AVAudioUnitTimePitch()
  private var earconNode = AVAudioPlayerNode()
  private var isGraphConfigured = false
  private var isObservingSystemEvents = false
  private var trackBuffers: [AVAudioPCMBuffer] = []
  private var ledger = SpeechTrackLedger(
    sampleRateHz: AVAudioEngineRenderBackend.renderSampleRateHz)
  private var playbackRate = 1.0
  /// Listener intent: paused tracks never start on their own.
  private var isPausedByListener = false
  /// The system took the output away; cleared only by an explicit `resume()`.
  private var isSuspendedBySystem = false

  public init() {}

  @discardableResult
  public func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String)
    -> RenderedTrackSpan
  {
    guard let segment = appendToTrack(buffer, isSilence: false) else {
      return RenderedTrackSpan(startMs: ledger.endMs, durationMs: 0)
    }
    return RenderedTrackSpan(
      startMs: ledger.milliseconds(fromFrames: segment.startFrame),
      durationMs: ledger.milliseconds(fromFrames: segment.frameCount))
  }

  public func scheduleSilenceBuffer(_ buffer: PcmAudioBuffer) {
    appendToTrack(buffer, isSilence: true)
  }

  public func playEarcon(_ cue: EarconCue, buffer: PcmAudioBuffer) {
    guard !isPausedByListener, !isSuspendedBySystem else { return }
    renderIfAllowed()  // also revives a speech run if this call restarts the engine
    guard engine.isRunning, let avBuffer = RenderBufferFactory.makeRenderBuffer(from: buffer) else {
      return
    }
    earconNode.scheduleBuffer(avBuffer)
    if !earconNode.isPlaying { earconNode.play() }
  }

  public func setPlaybackRate(_ rate: Double) {
    playbackRate = min(3.0, max(0.5, rate))
    timePitchNode.rate = Float(playbackRate)
  }

  public func pause() {
    isPausedByListener = true
    holdSpeechNode()
  }

  /// Pauses the node without losing track time. A starved node has been rendering silence and its
  /// sample time ran past the audio; re-anchor first, or resuming would jump ahead by that gap.
  private func holdSpeechNode() {
    observePosition()
    if let sampleTime = currentNodeSampleTime() {
      ledger.reanchorStarvedRun(nodeSampleTime: sampleTime)
    }
    speechNode.pause()
  }

  public func resume() {
    isPausedByListener = false
    isSuspendedBySystem = false
    renderIfAllowed()
  }

  public func stop() {
    speechNode.stop()
    earconNode.stop()
    trackBuffers.removeAll()
    ledger.reset()
    isPausedByListener = false
    isSuspendedBySystem = false
  }

  public func seek(toMilliseconds positionMs: Int) {
    speechNode.stop()
    ledger.beginRun(atFrame: ledger.frames(fromMilliseconds: positionMs))
    renderIfAllowed()
  }

  public func transportSnapshot() -> RenderTransportSnapshot {
    observePosition()
    let isRendering =
      !isPausedByListener && !isSuspendedBySystem && engine.isRunning && speechNode.isPlaying
      && ledger.lastKnownFrame < ledger.scheduledThroughFrame
    return RenderTransportSnapshot(
      positionMs: ledger.positionMs, scheduledEndMs: ledger.endMs, isRendering: isRendering,
      isSuspendedBySystem: isSuspendedBySystem)
  }

  // MARK: - Track scheduling

  @discardableResult
  private func appendToTrack(_ buffer: PcmAudioBuffer, isSilence: Bool) -> SpeechTrackSegment? {
    guard let avBuffer = RenderBufferFactory.makeRenderBuffer(from: buffer),
      avBuffer.frameLength > 0
    else {
      return nil
    }
    observePosition()
    trackBuffers.append(avBuffer)
    let segment = ledger.append(frameCount: Int(avBuffer.frameLength), isSilence: isSilence)
    renderIfAllowed()
    return segment
  }

  /// Hands pending audio to the node and plays it, unless the listener or the system holds it.
  private func renderIfAllowed() {
    guard !isPausedByListener, !isSuspendedBySystem else { return }
    guard startEngineIfNeeded() else { return }
    if let sampleTime = currentNodeSampleTime() {
      ledger.reanchorStarvedRun(nodeSampleTime: sampleTime)
    }
    scheduleUnscheduledAudio()
    if ledger.lastKnownFrame < ledger.scheduledThroughFrame, !speechNode.isPlaying {
      speechNode.play()
    }
  }

  private func scheduleUnscheduledAudio() {
    for piece in ledger.pendingPieces() {
      let source = trackBuffers[piece.segmentIndex]
      if piece.offsetFrames == 0 {
        speechNode.scheduleBuffer(source)
      } else if let tail = RenderBufferFactory.makeTail(
        of: source, droppingFrames: piece.offsetFrames)
      {
        speechNode.scheduleBuffer(tail)
      }
    }
    ledger.markAllScheduled()
  }

  private func observePosition() {
    ledger.observe(nodeSampleTime: currentNodeSampleTime())
  }

  private func currentNodeSampleTime() -> Int? {
    guard engine.isRunning, speechNode.isPlaying, let nodeTime = speechNode.lastRenderTime,
      nodeTime.isSampleTimeValid,
      let playerTime = speechNode.playerTime(forNodeTime: nodeTime)
    else { return nil }
    return Int(playerTime.sampleTime)
  }

  // MARK: - Engine lifecycle

  /// Starts (or restarts) the engine. A restart resets the speech node, so the run is rebuilt from
  /// the last observed position and everything after it is scheduled again.
  private func startEngineIfNeeded() -> Bool {
    configureGraphIfNeeded()
    guard !engine.isRunning else { return true }
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setActive(true)
      try engine.start()
    } catch {
      return false
    }
    speechNode.stop()
    ledger.beginRun(atFrame: ledger.lastKnownFrame)
    return true
  }

  private func configureGraphIfNeeded() {
    guard !isGraphConfigured else { return }
    startObservingSystemEvents()
    try? AVAudioSession.sharedInstance().setCategory(
      .playback, mode: .spokenAudio, options: [.allowBluetoothA2DP])
    let format = AVAudioFormat(
      standardFormatWithSampleRate: Double(Self.renderSampleRateHz), channels: 1)
    engine.attach(speechNode)
    engine.attach(timePitchNode)
    engine.attach(earconNode)
    engine.connect(speechNode, to: timePitchNode, format: format)
    engine.connect(timePitchNode, to: engine.mainMixerNode, format: format)
    engine.connect(earconNode, to: engine.mainMixerNode, format: format)
    timePitchNode.rate = Float(playbackRate)
    isGraphConfigured = true
  }

  /// After a media-services reset every AVFoundation object is invalid and must be recreated.
  private func rebuildGraph() {
    engine.stop()
    engine = AVAudioEngine()
    speechNode = AVAudioPlayerNode()
    timePitchNode = AVAudioUnitTimePitch()
    earconNode = AVAudioPlayerNode()
    isGraphConfigured = false
    ledger.beginRun(atFrame: ledger.lastKnownFrame)
  }

  // MARK: - System events

  enum SystemEvent: Sendable, Equatable {
    case interruptionBegan
    case interruptionEnded
    case outputRouteLost
    case engineConfigurationChanged
    case mediaServicesReset
  }

  func handleSystemEvent(_ event: SystemEvent) {
    switch event {
    case .interruptionBegan, .outputRouteLost:
      isSuspendedBySystem = true
      holdSpeechNode()
    case .interruptionEnded:
      // The listener decides when to continue; the engine reports the suspension as a pause.
      break
    case .engineConfigurationChanged:
      // The engine stopped itself and reset its nodes; rebuild the run where the listener was.
      renderIfAllowed()
    case .mediaServicesReset:
      rebuildGraph()
      isSuspendedBySystem = true
    }
  }

  /// Test hook: drives the same path as a real system notification.
  func simulateSystemEventForTesting(_ event: SystemEvent) {
    if event == .engineConfigurationChanged { engine.stop() }
    handleSystemEvent(event)
  }

  private func startObservingSystemEvents() {
    guard !isObservingSystemEvents else { return }
    isObservingSystemEvents = true
    let center = NotificationCenter.default
    observe(center, AVAudioSession.interruptionNotification) { userInfo in
      let raw = userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
      return raw == AVAudioSession.InterruptionType.began.rawValue
        ? .interruptionBegan : .interruptionEnded
    }
    observe(center, AVAudioSession.routeChangeNotification) { userInfo in
      let raw = userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
      return raw == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
        ? .outputRouteLost : nil
    }
    observe(center, .AVAudioEngineConfigurationChange) { _ in .engineConfigurationChanged }
    observe(center, AVAudioSession.mediaServicesWereResetNotification) { _ in .mediaServicesReset }
  }
}
