import Foundation

public struct VADResult: Sendable, Equatable {
  public let hasSpeech: Bool
  public let activeFrameRatio: Double
  public let rmsModulationCV: Double

  public init(hasSpeech: Bool, activeFrameRatio: Double, rmsModulationCV: Double) {
    self.hasSpeech = hasSpeech
    self.activeFrameRatio = activeFrameRatio
    self.rmsModulationCV = rmsModulationCV
  }
}

public protocol VoiceActivityDetecting: Sendable {
  func detectSpeech(pcmSamples: [Float], sampleRateHz: Double) -> VADResult
}

/// Lightweight 20ms-frame energy & modulation VAD separating steady BGM/silence from human speech.
public struct EnergyZCRVoiceActivityDetector: VoiceActivityDetecting {
  private static let activeRmsThreshold = 0.015
  private static let minMeanRms = 0.008
  private static let minModulationCV = 0.18

  public init() {}

  public func detectSpeech(pcmSamples: [Float], sampleRateHz: Double) -> VADResult {
    guard !pcmSamples.isEmpty, sampleRateHz > 0 else {
      return VADResult(hasSpeech: false, activeFrameRatio: 0.0, rmsModulationCV: 0.0)
    }

    let frameLength = max(1, Int(sampleRateHz * 0.02))
    let frameRmsValues = computeFrameRmsValues(pcmSamples: pcmSamples, frameLength: frameLength)
    guard !frameRmsValues.isEmpty else {
      return VADResult(hasSpeech: false, activeFrameRatio: 0.0, rmsModulationCV: 0.0)
    }

    let frameCount = Double(frameRmsValues.count)
    let meanRms = frameRmsValues.reduce(0.0, +) / frameCount
    let variance =
      frameRmsValues.reduce(0.0) { acc, value in
        let diff = value - meanRms
        return acc + diff * diff
      } / frameCount
    let modulationCV = meanRms > 1e-6 ? sqrt(variance) / meanRms : 0.0

    let activeCount = frameRmsValues.filter { $0 >= Self.activeRmsThreshold }.count
    let activeRatio = Double(activeCount) / frameCount
    let burstSpeech = activeRatio >= 0.05 && activeRatio <= 0.90
    let hasSpeech =
      activeCount > 0 && meanRms >= Self.minMeanRms
      && (modulationCV >= Self.minModulationCV || burstSpeech)

    return VADResult(
      hasSpeech: hasSpeech,
      activeFrameRatio: activeRatio,
      rmsModulationCV: modulationCV
    )
  }

  private func computeFrameRmsValues(pcmSamples: [Float], frameLength: Int) -> [Double] {
    var frameRmsValues: [Double] = []
    frameRmsValues.reserveCapacity(pcmSamples.count / frameLength + 1)

    var index = 0
    while index < pcmSamples.count {
      let end = min(index + frameLength, pcmSamples.count)
      var sumSquares = 0.0
      for sampleIdx in index..<end {
        let sample = Double(pcmSamples[sampleIdx])
        sumSquares += sample * sample
      }
      frameRmsValues.append(sqrt(sumSquares / Double(end - index)))
      index = end
    }
    return frameRmsValues
  }
}
