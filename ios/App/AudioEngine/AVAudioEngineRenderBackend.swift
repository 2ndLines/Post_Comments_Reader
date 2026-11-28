import AVFoundation
import Foundation

/// Production AVAudioEngine backend: one speech track (player → time-pitch → mixer) and an earcon lane.
///
/// Position comes from the speech node's rendered sample time, mapped onto the track by
/// `SpeechTrackLedger`, so progress can never run ahead of what the listener actually hears. The
/// listener's pause is sticky, and system events (interruptions, route loss, engine configuration
/// changes, media-services resets) are observed and either suspend playback or rebuild the run.
///
/// Memory stays bounded: only audio from `retainBehindMs` behind the playhead onward keeps samples;
/// older speech is released (silence is rebuilt from its length), and the owner restores speech
/// before playing it again. Together with the owner's preload window this caps resident PCM.
public actor AVAudioEngineRenderBackend: AudioRenderBackend {
  static let renderSampleRateHz = 48_000
  var engine = AVAudioEngine()
  var speechNode = AVAudioPlayerNode()
  var timePitchNode = AVAudioUnitTimePitch()
  var earconNode = AVAudioPlayerNode()
  var isGraphConfigured = false
  var isObservingSystemEvents = false
  private let retainBehindMs: Int
  /// Samples per track segment; `nil` once released (speech) or never stored (pure silence).
  private var trackBuffers: [AVAudioPCMBuffer?] = []
  var ledger = SpeechTrackLedger(sampleRateHz: AVAudioEngineRenderBackend.renderSampleRateHz)
  private var playbackRate = 1.0
  /// Listener intent: paused tracks never start on their own.
  private var isPausedByListener = false
  /// The system took the output away; cleared only by an explicit `resume()`.
  var isSuspendedBySystem = false
  var canResumeAfterInterruption = false  // ended with `shouldResume`; the owner decides
  var isSessionCategoryConfigured = false
  var isSessionActive = false
  var sessionFailureCount = 0

  public init(retainBehindMs: Int = 30_000) {
    self.retainBehindMs = max(0, retainBehindMs)
  }

  @discardableResult
  public func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String)
    -> RenderedTrackSpan
  {
    guard let segment = appendToTrack(buffer, kind: .speech) else {
      return RenderedTrackSpan(startMs: ledger.endMs, durationMs: 0)
    }
    return RenderedTrackSpan(
      startMs: ledger.milliseconds(fromFrames: segment.startFrame),
      durationMs: ledger.milliseconds(fromFrames: segment.frameCount))
  }

  public func scheduleLeadIn(_ buffer: PcmAudioBuffer, cue: EarconCue?) {
    appendToTrack(buffer, kind: cue.map { .cueLeadIn($0) } ?? .silence)
  }

  public func unloadedSpeechSpans(fromMs: Int, throughMs: Int) -> [RenderedTrackSpan] {
    let fromFrame = ledger.frames(fromMilliseconds: fromMs)
    let throughFrame = ledger.frames(fromMilliseconds: throughMs)
    return ledger.segments.enumerated().compactMap { index, segment in
      guard segment.kind == .speech, trackBuffers[index] == nil, segment.endFrame > fromFrame,
        segment.startFrame < throughFrame
      else { return nil }
      return RenderedTrackSpan(
        startMs: ledger.milliseconds(fromFrames: segment.startFrame),
        durationMs: ledger.milliseconds(fromFrames: segment.frameCount))
    }
  }

  public func restoreSpeech(_ buffer: PcmAudioBuffer, atMilliseconds startMs: Int) {
    let frame = ledger.frames(fromMilliseconds: startMs)
    guard
      let index = ledger.segments.firstIndex(where: { $0.startFrame == frame && $0.kind == .speech }
      ),
      trackBuffers[index] == nil,
      let avBuffer = RenderBufferFactory.makeRenderBuffer(from: buffer),
      let fitted = RenderBufferFactory.fit(avBuffer, toFrames: ledger.segments[index].frameCount)
    else { return }  // re-synthesized local speech may differ by a few frames: fit it
    trackBuffers[index] = fitted
    renderIfAllowed()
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
    playbackRate = rate.isFinite ? min(2.0, max(0.75, rate)) : 1.0
    timePitchNode.rate = Float(playbackRate)
  }

  public func pause() {
    isPausedByListener = true
    canResumeAfterInterruption = false
    holdSpeechNode()
  }

  /// Pauses the node without losing track time. A starved node has been rendering silence and its
  /// sample time ran past the audio; re-anchor first, or resuming would jump ahead by that gap.
  func holdSpeechNode() {
    observePosition()
    if let sampleTime = currentNodeSampleTime() {
      ledger.reanchorStarvedRun(nodeSampleTime: sampleTime)
    }
    speechNode.pause()
  }

  public func resume() {
    isPausedByListener = false
    isSuspendedBySystem = false
    canResumeAfterInterruption = false
    renderIfAllowed()
  }

  public func stop() {
    speechNode.stop()
    earconNode.stop()
    trackBuffers.removeAll()
    ledger.reset()
    isPausedByListener = false
    isSuspendedBySystem = false
    canResumeAfterInterruption = false
  }

  public func seek(toMilliseconds positionMs: Int) {
    speechNode.stop()
    ledger.beginRun(atFrame: ledger.frames(fromMilliseconds: positionMs))
    renderIfAllowed()
  }

  public func transportSnapshot() -> RenderTransportSnapshot {
    observePosition()
    releasePlayedSpeech()
    let isRendering =
      !isPausedByListener && !isSuspendedBySystem && engine.isRunning && speechNode.isPlaying
      && ledger.lastKnownFrame < ledger.scheduledThroughFrame
    return RenderTransportSnapshot(
      positionMs: ledger.positionMs, scheduledEndMs: ledger.endMs, isRendering: isRendering,
      isSuspendedBySystem: isSuspendedBySystem,
      canResumeAfterInterruption: canResumeAfterInterruption)
  }

  // MARK: - Track scheduling

  @discardableResult
  private func appendToTrack(_ buffer: PcmAudioBuffer, kind: SpeechTrackSegmentKind)
    -> SpeechTrackSegment?
  {
    guard let avBuffer = RenderBufferFactory.makeRenderBuffer(from: buffer),
      avBuffer.frameLength > 0
    else {
      return nil
    }
    observePosition()
    // Pure silence is rebuilt on demand; keeping its samples would only cost memory.
    trackBuffers.append(kind == .silence ? nil : avBuffer)
    let segment = ledger.append(frameCount: Int(avBuffer.frameLength), kind: kind)
    renderIfAllowed()
    return segment
  }

  /// Releases speech that is well behind the playhead (the node has already played it).
  private func releasePlayedSpeech() {
    let keepFromFrame = ledger.lastKnownFrame - ledger.frames(fromMilliseconds: retainBehindMs)
    for (index, segment) in ledger.segments.enumerated()
    where segment.kind == .speech && segment.endFrame < keepFromFrame {
      trackBuffers[index] = nil
    }
  }

  /// Hands pending audio to the node and plays it, unless the listener or the system holds it.
  func renderIfAllowed() {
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

  /// Hands the node every contiguous playable segment; stops at the first released speech segment,
  /// which the owner restores before the playhead gets there.
  private func scheduleUnscheduledAudio() {
    let limitFrame = ledger.schedulableEndFrame { trackBuffers[$0] != nil }
    for piece in ledger.pendingPieces() {
      let segment = ledger.segments[piece.segmentIndex]
      guard segment.startFrame < limitFrame,
        let source = trackBuffers[piece.segmentIndex] ?? silenceBuffer(for: segment)
      else { break }
      if piece.offsetFrames == 0 {
        speechNode.scheduleBuffer(source)
      } else if let tail = RenderBufferFactory.makeTail(
        of: source, droppingFrames: piece.offsetFrames)
      {
        speechNode.scheduleBuffer(tail)
      }
    }
    ledger.markScheduled(throughFrame: limitFrame)
  }

  private func silenceBuffer(for segment: SpeechTrackSegment) -> AVAudioPCMBuffer? {
    guard segment.kind == .silence else { return nil }
    return RenderBufferFactory.makeSilence(frameCount: segment.frameCount)
  }

  func observePosition() {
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
    guard activateSession() else { return false }
    do {
      try engine.start()
    } catch {
      recordSessionFailure(.startEngine, error)
      return false
    }
    speechNode.stop()
    ledger.beginRun(atFrame: ledger.lastKnownFrame)
    return true
  }

  private func configureGraphIfNeeded() {
    guard !isGraphConfigured else { return }
    startObservingSystemEvents()
    configureSessionCategoryIfNeeded()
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
}
