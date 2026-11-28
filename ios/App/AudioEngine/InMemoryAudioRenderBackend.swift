import Foundation

/// Deterministic headless backend for unit tests: the playhead only moves when a test advances it,
/// and only while scheduled audio is audible, mirroring the production semantics.
public actor InMemoryAudioRenderBackend: AudioRenderBackend {
  private static let ledgerSampleRateHz = 48_000
  private let retainBehindMs: Int
  private var speechEntries: [RenderedBufferEntry] = []
  private var silenceBuffers: [PcmAudioBuffer] = []
  private var earcons: [EarconCue] = []
  private var cueLeadIns: [(cue: EarconCue, startMs: Int)] = []
  private var ledger = SpeechTrackLedger(
    sampleRateHz: InMemoryAudioRenderBackend.ledgerSampleRateHz)
  private var loaded: [Bool] = []
  private(set) var isPaused = false
  private(set) var isStopped = false
  private(set) var isSuspendedBySystem = false
  private(set) var canResumeAfterInterruption = false
  private(set) var isAudioSessionActive = false
  private(set) var audioSessionReleaseCount = 0
  private(set) var playbackRate = 1.0

  public init(retainBehindMs: Int = 30_000) {
    self.retainBehindMs = max(0, retainBehindMs)
  }

  @discardableResult
  public func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String)
    -> RenderedTrackSpan
  {
    isStopped = false
    speechEntries.append(
      RenderedBufferEntry(utteranceId: utteranceId, chapterId: chapterId, buffer: buffer)
    )
    let segment = append(buffer, kind: .speech)
    return RenderedTrackSpan(
      startMs: ledger.milliseconds(fromFrames: segment.startFrame),
      durationMs: ledger.milliseconds(fromFrames: segment.frameCount))
  }

  public func scheduleLeadIn(_ buffer: PcmAudioBuffer, cue: EarconCue?) {
    silenceBuffers.append(buffer)
    if let cue { cueLeadIns.append((cue, ledger.endMs)) }
    append(buffer, kind: cue.map { .cueLeadIn($0) } ?? .silence)
  }

  public func playEarcon(_ cue: EarconCue, buffer: PcmAudioBuffer) {
    guard !isPaused, !isSuspendedBySystem else { return }
    earcons.append(cue)
  }

  public func setPlaybackRate(_ rate: Double) {
    playbackRate = rate.isFinite ? min(2.0, max(0.75, rate)) : 1.0
  }

  public func pause() {
    isPaused = true
    canResumeAfterInterruption = false
  }

  public func resume() {
    isPaused = false
    isStopped = false
    isSuspendedBySystem = false
    canResumeAfterInterruption = false
    isAudioSessionActive = true
  }

  public func stop() {
    isStopped = true
    isPaused = false
    isSuspendedBySystem = false
    canResumeAfterInterruption = false
    ledger.reset()
    loaded.removeAll()
  }

  public func releaseAudioSession() {
    guard isAudioSessionActive else { return }
    isAudioSessionActive = false
    audioSessionReleaseCount += 1
  }

  public func seek(toMilliseconds positionMs: Int) {
    ledger.beginRun(atFrame: ledger.frames(fromMilliseconds: positionMs))
    scheduleLoadedAudio()
  }

  public func transportSnapshot() -> RenderTransportSnapshot {
    RenderTransportSnapshot(
      positionMs: ledger.positionMs, scheduledEndMs: ledger.endMs,
      isRendering: isAudible && ledger.lastKnownFrame < ledger.scheduledThroughFrame,
      isSuspendedBySystem: isSuspendedBySystem,
      canResumeAfterInterruption: canResumeAfterInterruption)
  }

  public func unloadedSpeechSpans(fromMs: Int, throughMs: Int) -> [RenderedTrackSpan] {
    let fromFrame = ledger.frames(fromMilliseconds: fromMs)
    let throughFrame = ledger.frames(fromMilliseconds: throughMs)
    return ledger.segments.enumerated().compactMap { index, segment in
      guard segment.kind == .speech, !loaded[index], segment.endFrame > fromFrame,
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
      let index = ledger.segments.firstIndex(where: {
        $0.startFrame == frame && $0.kind == .speech
      })
    else { return }
    loaded[index] = true
    scheduleLoadedAudio()
  }

  /// Test hook: lets wall-clock time pass. Track time advances only while audio is audible.
  public func advancePlayheadForTesting(byMilliseconds elapsedMs: Int) {
    guard isAudible else { return }
    let target = ledger.lastKnownFrame + ledger.frames(fromMilliseconds: elapsedMs)
    ledger.observe(nodeSampleTime: target - ledger.runOriginFrame)
    evictPlayedSpeech()
  }

  /// Test hook: the system takes the audio session away (phone call, headphones unplugged).
  public func simulateSystemSuspensionForTesting() {
    isSuspendedBySystem = true
    canResumeAfterInterruption = false
  }

  /// Test hook: the interruption ended; `shouldResume` mirrors the system's resume hint.
  public func simulateInterruptionEndedForTesting(shouldResume: Bool) {
    canResumeAfterInterruption = isSuspendedBySystem && shouldResume
  }

  /// Test hook: how many speech segments still hold samples.
  public func loadedSpeechSegmentCountForTesting() -> Int {
    ledger.segments.indices.filter { ledger.segments[$0].kind == .speech && loaded[$0] }.count
  }

  public func scheduledCueLeadIns() -> [EarconCue] { cueLeadIns.map(\.cue) }
  public func scheduledCueStartsMs() -> [Int] { cueLeadIns.map(\.startMs) }

  private var isAudible: Bool { !isPaused && !isStopped && !isSuspendedBySystem }

  @discardableResult
  private func append(_ buffer: PcmAudioBuffer, kind: SpeechTrackSegmentKind)
    -> SpeechTrackSegment
  {
    let seconds = Double(buffer.frameCount) / Double(max(1, buffer.sampleRateHz))
    let frames = Int((seconds * Double(Self.ledgerSampleRateHz)).rounded())
    let segment = ledger.append(frameCount: frames, kind: kind)
    loaded.append(true)
    if isAudible { isAudioSessionActive = true }  // production starts output, activating it
    scheduleLoadedAudio()
    return segment
  }

  private func scheduleLoadedAudio() {
    let limit = ledger.schedulableEndFrame { loaded[$0] }
    ledger.markScheduled(throughFrame: limit)
  }

  private func evictPlayedSpeech() {
    let keepFrom = ledger.lastKnownFrame - ledger.frames(fromMilliseconds: retainBehindMs)
    for (index, segment) in ledger.segments.enumerated()
    where segment.kind == .speech && segment.endFrame < keepFrom {
      loaded[index] = false
    }
  }

  public func scheduledSpeechBuffers() -> [RenderedBufferEntry] {
    speechEntries
  }

  public func scheduledSilenceBuffers() -> [PcmAudioBuffer] {
    silenceBuffers
  }

  public func playedEarcons() -> [EarconCue] {
    earcons
  }
}
