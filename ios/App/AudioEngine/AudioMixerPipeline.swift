import CryptoKit
import Foundation

public struct HedgedAudioFetchResult: Sendable, Equatable {
  public let data: Data
  public let usedHedgedSecondary: Bool
  public let switchDurationMs: Double
}

/// Multi-track audio mixer & preload buffer governor (SDD v2.6 Section 6.3 & 9.1).
/// Enforces 10s sliding preload window, <=50ms hedged failover, single-pass -16 LUFS AGC,
/// -1 dBTP lookahead peak limiting, and exact pause_before_ms silence frame insertion.
public actor AudioMixerPipeline {
  private let renderBackend: any AudioRenderBackend
  private let audioTransport: any AudioDataTransport
  private let clock: any AudioClock
  private let config: AudioRuntimeConfig
  private let agc: SinglePassAgcProcessor
  private let limiter: LookaheadPeakLimiter

  public private(set) var bufferedDurationMs = 0
  public private(set) var lastFailoverSwitchDurationMs = 0.0
  public private(set) var playbackStallCount = 0

  public init(
    renderBackend: any AudioRenderBackend,
    audioTransport: any AudioDataTransport,
    clock: any AudioClock = SystemAudioClock(),
    config: AudioRuntimeConfig = AudioRuntimeConfig()
  ) {
    self.renderBackend = renderBackend
    self.audioTransport = audioTransport
    self.clock = clock
    self.config = config
    self.agc = SinglePassAgcProcessor(targetLoudnessLufs: config.targetLoudnessLufs)
    self.limiter = LookaheadPeakLimiter(maxTruePeakDbtp: config.maxTruePeakDbtp)
  }

  public func shouldPreloadNextSegment() -> Bool {
    bufferedDurationMs < Int(config.audioPreloadBufferSec * 1000.0)
  }

  public func enqueuePreloadDuration(durationMs: Int) {
    bufferedDurationMs += max(0, durationMs)
  }

  public func consumePlayedDuration(durationMs: Int) {
    bufferedDurationMs = max(0, bufferedDurationMs - max(0, durationMs))
  }

  public func recordPlaybackStall() {
    playbackStallCount += 1
  }

  public func processNativeTrackChunk(_ rawBuffer: PcmAudioBuffer) -> PcmAudioBuffer {
    let leveled = agc.process(buffer: rawBuffer)
    return limiter.process(buffer: leveled)
  }

  public func playEarcon(_ cue: EarconCue) async {
    let raw = EarconSoundSynthesizer.synthesize(cue)
    let safe = limiter.process(buffer: agc.process(buffer: raw))
    await renderBackend.playEarcon(cue, buffer: safe)
  }

  public func renderVerifiedUtterance(
    audioData: Data,
    utteranceId: String,
    chapterId: String,
    pauseBeforeMs: Int,
    durationMs: Int
  ) async throws -> RenderedTrackSpan {
    if pauseBeforeMs > 0 {
      let silence = SilenceFrameGenerator.generate(
        pauseBeforeMs: pauseBeforeMs,
        maxSilenceMs: config.tSilMaxMs
      )
      await renderBackend.scheduleSilenceBuffer(silence)
    }
    let decoded = try AudioPayloadDecoder.decode(audioData)
    let limited = limiter.process(buffer: decoded)
    let span = await renderBackend.scheduleSpeechBuffer(
      limited, utteranceId: utteranceId, chapterId: chapterId)
    enqueuePreloadDuration(durationMs: span.durationMs)
    return span
  }

  public func setPlaybackRate(_ rate: Double) async {
    await renderBackend.setPlaybackRate(rate)
  }

  public func renderNativeTrackChapter(
    rawBuffer: PcmAudioBuffer,
    chapterId: String,
    utteranceId: String
  ) async {
    let mixed = processNativeTrackChunk(rawBuffer)
    await renderBackend.scheduleSpeechBuffer(mixed, utteranceId: utteranceId, chapterId: chapterId)
  }

  public func pauseRendering() async {
    await renderBackend.pause()
  }

  public func resumeRendering() async {
    await renderBackend.resume()
  }

  public func stopRendering() async {
    await renderBackend.stop()
    bufferedDurationMs = 0
  }

  public func seekRendering(toMilliseconds positionMs: Int) async {
    await renderBackend.seek(toMilliseconds: positionMs)
  }

  /// The only authority on what is audible and where the playhead is.
  public func transportSnapshot() async -> RenderTransportSnapshot {
    let snapshot = await renderBackend.transportSnapshot()
    bufferedDurationMs = max(0, snapshot.scheduledEndMs - snapshot.positionMs)
    return snapshot
  }

  public func fetchAudioWithHedgedBackup(
    primaryUrl: String,
    hedgedBackupUrl: String?,
    expectedAudioSha256: String
  ) async throws -> HedgedAudioFetchResult {
    guard let pUrl = URL(string: primaryUrl) else {
      throw AudioEngineError.audioDownloadFailed(reason: "Invalid primary stream URL")
    }
    guard let backupStr = hedgedBackupUrl, let bUrl = URL(string: backupStr) else {
      let data = try await audioTransport.downloadAudio(url: pUrl)
      return HedgedAudioFetchResult(data: data, usedHedgedSecondary: false, switchDurationMs: 0)
    }
    return try await racePrimaryAndHedgedBackup(
      primaryUrl: pUrl,
      backupUrl: bUrl,
      expectedSha256: expectedAudioSha256
    )
  }

  private func racePrimaryAndHedgedBackup(
    primaryUrl: URL,
    backupUrl: URL,
    expectedSha256: String
  ) async throws -> HedgedAudioFetchResult {
    let transport = audioTransport
    let hedgeDelayMs = config.tHedgeMs
    let remainingTimeoutMs = max(1, config.tTtsTimeoutMs - hedgeDelayMs)
    let primaryTask = Task { try await transport.downloadAudio(url: primaryUrl) }

    // Phase A: wait up to t_hedge_ms for primary before launching hedged backup.
    switch await awaitPrimaryWindow(primaryTask: primaryTask, windowMs: hedgeDelayMs) {
    case .succeeded(let data):
      return HedgedAudioFetchResult(data: data, usedHedgedSecondary: false, switchDurationMs: 0)
    case .failed:
      return try await executeDirectFailover(backupUrl: backupUrl, primaryTask: primaryTask)
    case .timedOut:
      break
    }

    // Phase B: primary still pending at t_hedge_ms -> fire hedged backup in parallel.
    let backupTask = Task { try await transport.downloadAudio(url: backupUrl) }
    switch await awaitPrimaryWindow(primaryTask: primaryTask, windowMs: remainingTimeoutMs) {
    case .succeeded(let data):
      backupTask.cancel()
      return HedgedAudioFetchResult(data: data, usedHedgedSecondary: false, switchDurationMs: 0)
    case .failed, .timedOut:
      let switchStartNs = DispatchTime.now().uptimeNanoseconds
      primaryTask.cancel()
      let backupData = try await backupTask.value
      let switchMs = Double(DispatchTime.now().uptimeNanoseconds - switchStartNs) / 1_000_000.0
      lastFailoverSwitchDurationMs = switchMs
      return HedgedAudioFetchResult(
        data: backupData,
        usedHedgedSecondary: true,
        switchDurationMs: switchMs
      )
    }
  }

  private func executeDirectFailover(backupUrl: URL, primaryTask: Task<Data, Error>) async throws
    -> HedgedAudioFetchResult
  {
    let switchStartNs = DispatchTime.now().uptimeNanoseconds
    primaryTask.cancel()
    let backupData = try await audioTransport.downloadAudio(url: backupUrl)
    let switchMs = Double(DispatchTime.now().uptimeNanoseconds - switchStartNs) / 1_000_000.0
    lastFailoverSwitchDurationMs = switchMs
    return HedgedAudioFetchResult(
      data: backupData,
      usedHedgedSecondary: true,
      switchDurationMs: switchMs
    )
  }

  private enum PrimaryWindowOutcome: Sendable {
    case succeeded(Data)
    case failed
    case timedOut
  }

  private func awaitPrimaryWindow(primaryTask: Task<Data, Error>, windowMs: Int) async
    -> PrimaryWindowOutcome
  {
    await withTaskGroup(of: PrimaryWindowOutcome.self) { group in
      group.addTask {
        do {
          return .succeeded(try await primaryTask.value)
        } catch {
          return .failed
        }
      }
      group.addTask {
        try? await Task.sleep(nanoseconds: UInt64(max(1, windowMs)) * 1_000_000)
        return .timedOut
      }
      let first = await group.next() ?? .timedOut
      group.cancelAll()
      return first
    }
  }
}
