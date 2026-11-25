import AVFoundation
import Foundation

extension AVAudioEngineRenderBackend {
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
