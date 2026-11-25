import AVFoundation
import Foundation

extension AVAudioEngineRenderBackend {
  /// After a media-services reset every AVFoundation object is invalid and must be recreated.
  func rebuildGraph() {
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
    case interruptionEnded(shouldResume: Bool)
    case outputRouteLost
    case engineConfigurationChanged
    case mediaServicesReset
  }

  func handleSystemEvent(_ event: SystemEvent) {
    switch event {
    case .interruptionBegan:
      // The system deactivated our session (call, Siri, navigation prompt, another app).
      isSuspendedBySystem = true
      canResumeAfterInterruption = false
      isSessionActive = false
      holdSpeechNode()
    case .outputRouteLost:
      // Headphones unplugged: stay paused until the listener asks (Apple HIG), never auto-resume.
      isSuspendedBySystem = true
      canResumeAfterInterruption = false
      holdSpeechNode()
    case .interruptionEnded(let shouldResume):
      // Only report the hint; the engine resumes if the listener had not paused meanwhile.
      canResumeAfterInterruption = isSuspendedBySystem && shouldResume
    case .engineConfigurationChanged:
      // The engine stopped itself and reset its nodes; rebuild the run where the listener was.
      renderIfAllowed()
    case .mediaServicesReset:
      rebuildGraph()
      isSuspendedBySystem = true
      canResumeAfterInterruption = false
      isSessionActive = false
      isSessionCategoryConfigured = false  // the reset discarded the category too
    }
  }

  /// Test hook: drives the same path as a real system notification.
  func simulateSystemEventForTesting(_ event: SystemEvent) {
    if event == .engineConfigurationChanged { engine.stop() }
    handleSystemEvent(event)
  }

  func startObservingSystemEvents() {
    guard !isObservingSystemEvents else { return }
    isObservingSystemEvents = true
    let center = NotificationCenter.default
    observe(center, AVAudioSession.interruptionNotification) { userInfo in
      let raw = userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
      guard raw != AVAudioSession.InterruptionType.began.rawValue else { return .interruptionBegan }
      let options = AVAudioSession.InterruptionOptions(
        rawValue: userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
      return .interruptionEnded(shouldResume: options.contains(.shouldResume))
    }
    observe(center, AVAudioSession.routeChangeNotification) { userInfo in
      let raw = userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
      return raw == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
        ? .outputRouteLost : nil
    }
    observe(center, .AVAudioEngineConfigurationChange) { _ in .engineConfigurationChanged }
    observe(center, AVAudioSession.mediaServicesWereResetNotification) { _ in .mediaServicesReset }
  }

  /// Forwards one system notification to the actor. The `Notification` never crosses isolation:
  /// only the classified, Sendable `SystemEvent` does.
  nonisolated func observe(
    _ center: NotificationCenter, _ name: Notification.Name,
    classify: @escaping @Sendable ([AnyHashable: Any]?) -> SystemEvent?
  ) {
    Task { [weak self] in
      for await note in center.notifications(named: name) {
        guard let event = classify(note.userInfo) else { continue }
        await self?.handleSystemEvent(event)
      }
    }
  }
}

/// Builds render-format (48 kHz mono Float32) buffers for the speech and earcon lanes.
enum RenderBufferFactory {
  static func makeRenderBuffer(from pcm: PcmAudioBuffer) -> AVAudioPCMBuffer? {
    let normalized = AudioPayloadDecoder.resampleToMono(
      pcm, targetSampleRateHz: AVAudioEngineRenderBackend.renderSampleRateHz)
    guard
      let format = AVAudioFormat(
        standardFormatWithSampleRate: Double(normalized.sampleRateHz),
        channels: AVAudioChannelCount(normalized.channelCount)),
      let avBuffer = AVAudioPCMBuffer(
        pcmFormat: format, frameCapacity: AVAudioFrameCount(normalized.frameCount)),
      let channelData = avBuffer.floatChannelData
    else { return nil }
    avBuffer.frameLength = AVAudioFrameCount(normalized.frameCount)
    for channelIdx in 0..<normalized.channelCount {
      for frame in 0..<normalized.frameCount {
        channelData[channelIdx][frame] =
          normalized.samples[frame * normalized.channelCount + channelIdx]
      }
    }
    return avBuffer
  }

  /// Pads with silence or truncates `source` to exactly `frames` frames.
  static func fit(_ source: AVAudioPCMBuffer, toFrames frames: Int) -> AVAudioPCMBuffer? {
    guard Int(source.frameLength) != frames else { return source }
    guard frames > 0,
      let fitted = AVAudioPCMBuffer(
        pcmFormat: source.format, frameCapacity: AVAudioFrameCount(frames)),
      let sourceData = source.floatChannelData, let fittedData = fitted.floatChannelData
    else { return nil }
    fitted.frameLength = AVAudioFrameCount(frames)
    let copied = min(frames, Int(source.frameLength))
    for channelIdx in 0..<Int(source.format.channelCount) {
      fittedData[channelIdx].update(from: sourceData[channelIdx], count: copied)
      (fittedData[channelIdx] + copied).update(repeating: 0, count: frames - copied)
    }
    return fitted
  }

  static func makeSilence(frameCount: Int) -> AVAudioPCMBuffer? {
    guard frameCount > 0,
      let format = AVAudioFormat(
        standardFormatWithSampleRate: Double(AVAudioEngineRenderBackend.renderSampleRateHz),
        channels: 1),
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frameCount))
    else { return nil }
    buffer.frameLength = AVAudioFrameCount(frameCount)
    if let channel = buffer.floatChannelData?[0] {
      channel.update(repeating: 0, count: frameCount)
    }
    return buffer
  }

  static func makeTail(of source: AVAudioPCMBuffer, droppingFrames offset: Int)
    -> AVAudioPCMBuffer?
  {
    let remaining = Int(source.frameLength) - offset
    guard remaining > 0,
      let tail = AVAudioPCMBuffer(
        pcmFormat: source.format, frameCapacity: AVAudioFrameCount(remaining)),
      let sourceData = source.floatChannelData, let tailData = tail.floatChannelData
    else { return nil }
    tail.frameLength = AVAudioFrameCount(remaining)
    for channelIdx in 0..<Int(source.format.channelCount) {
      for frame in 0..<remaining {
        tailData[channelIdx][frame] = sourceData[channelIdx][offset + frame]
      }
    }
    return tail
  }
}
