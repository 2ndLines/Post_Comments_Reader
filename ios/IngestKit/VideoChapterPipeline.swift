import Foundation
import ShareExtensionCore
import SharedKit
import Speech

public protocol LocalSpeechRecognizing: Sendable {
  func transcribeOnDevice(
    audioURL: URL?,
    pcmSamples: [Float],
    sampleRateHz: Double,
    localeIdentifier: String
  ) async throws -> String
}

/// On-device SFSpeechRecognizer wrapper enforcing requiresOnDeviceRecognition so raw audio stays local.
public struct SystemOnDeviceSpeechRecognizer: LocalSpeechRecognizing {
  public init() {}

  public func transcribeOnDevice(
    audioURL: URL?,
    pcmSamples: [Float],
    sampleRateHz: Double,
    localeIdentifier: String
  ) async throws -> String {
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeIdentifier)),
      recognizer.supportsOnDeviceRecognition
    else {
      throw IngestError.onDeviceRecognitionUnavailable(localeIdentifier: localeIdentifier)
    }
    guard let audioURL else {
      throw IngestError.asrRecognitionFailed(reason: "Missing local audio file URL")
    }
    let request = SFSpeechURLRecognitionRequest(url: audioURL)
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = false

    return try await withCheckedThrowingContinuation { continuation in
      recognizer.recognitionTask(with: request) { result, error in
        if let error {
          continuation.resume(
            throwing: IngestError.asrRecognitionFailed(reason: error.localizedDescription))
          return
        }
        if let result, result.isFinal {
          continuation.resume(returning: result.bestTranscription.formattedString)
        }
      }
    }
  }
}

public struct VideoTrackInput: Sendable, Equatable {
  public let postId: String
  public let dashAudioStreamURL: URL?
  public let fallbackVideoURL: URL?
  public let pcmSamples: [Float]
  public let sampleRateHz: Double
  public let detectedAudioLang: String?
  public let authorId: String
  public let isAnonymous: Bool

  public init(
    postId: String,
    dashAudioStreamURL: URL?,
    fallbackVideoURL: URL?,
    pcmSamples: [Float],
    sampleRateHz: Double,
    detectedAudioLang: String?,
    authorId: String,
    isAnonymous: Bool = false
  ) {
    self.postId = postId
    self.dashAudioStreamURL = dashAudioStreamURL
    self.fallbackVideoURL = fallbackVideoURL
    self.pcmSamples = pcmSamples
    self.sampleRateHz = sampleRateHz
    self.detectedAudioLang = detectedAudioLang
    self.authorId = authorId
    self.isAnonymous = isAnonymous
  }
}

public struct VideoChapterResult: Sendable, Equatable {
  public let descriptor: VideoChapterDescriptor
  public let transcriptUnit: CanonicalUnit?
  public let retainedOriginalAudioURL: URL?

  public init(
    descriptor: VideoChapterDescriptor,
    transcriptUnit: CanonicalUnit?,
    retainedOriginalAudioURL: URL?
  ) {
    self.descriptor = descriptor
    self.transcriptUnit = transcriptUnit
    self.retainedOriginalAudioURL = retainedOriginalAudioURL
  }
}

/// Chapter 0 DASH audio preference, VAD gating, and 3-way routing (SKIP_BGM / NATIVE_TRACK / LOCAL_ASR_TRANSLATE).
public struct VideoChapterPipeline: Sendable {
  private let vad: any VoiceActivityDetecting
  private let speechRecognizer: any LocalSpeechRecognizing
  private let urlValidator: OutboundURLSecurityValidator

  public init(
    vad: any VoiceActivityDetecting = EnergyZCRVoiceActivityDetector(),
    speechRecognizer: any LocalSpeechRecognizing = SystemOnDeviceSpeechRecognizer(),
    urlValidator: OutboundURLSecurityValidator = OutboundURLSecurityValidator()
  ) {
    self.vad = vad
    self.speechRecognizer = speechRecognizer
    self.urlValidator = urlValidator
  }

  public func process(
    input: VideoTrackInput,
    targetLang: String,
    passthroughLangs: Set<String>
  ) async throws -> VideoChapterResult {
    let preferredAudioURL = input.dashAudioStreamURL ?? input.fallbackVideoURL
    try await validateExternalStreamURLIfNeeded(preferredAudioURL)

    let vadResult = vad.detectSpeech(
      pcmSamples: input.pcmSamples, sampleRateHz: input.sampleRateHz)
    guard vadResult.hasSpeech else {
      return skippedBgmResult()
    }

    let detectedLang = input.detectedAudioLang ?? targetLang
    if isPassthroughLanguage(
      detectedLang: detectedLang, targetLang: targetLang, passthroughLangs: passthroughLangs)
    {
      return nativeTrackResult(detectedLang: detectedLang, audioURL: preferredAudioURL)
    }

    return try await runLocalAsrResult(
      input: input,
      detectedLang: detectedLang,
      audioURL: preferredAudioURL
    )
  }

  private func validateExternalStreamURLIfNeeded(_ url: URL?) async throws {
    guard let url, let scheme = url.scheme?.lowercased(),
      scheme == "http" || scheme == "https"
    else { return }
    _ = try await urlValidator.validateAndIssueTicket(for: url)
  }

  private func isPassthroughLanguage(
    detectedLang: String,
    targetLang: String,
    passthroughLangs: Set<String>
  ) -> Bool {
    let normalizedDetected = detectedLang.lowercased()
    let normalizedPassthrough = Set(passthroughLangs.map { $0.lowercased() })
    return normalizedDetected == targetLang.lowercased()
      || normalizedPassthrough.contains(normalizedDetected)
  }

  private func skippedBgmResult() -> VideoChapterResult {
    VideoChapterResult(
      descriptor: VideoChapterDescriptor(
        hasVideo: true, videoChapterMode: .skipBgm, detectedAudioLang: nil),
      transcriptUnit: nil,
      retainedOriginalAudioURL: nil
    )
  }

  private func nativeTrackResult(detectedLang: String, audioURL: URL?) -> VideoChapterResult {
    VideoChapterResult(
      descriptor: VideoChapterDescriptor(
        hasVideo: true, videoChapterMode: .nativeTrack, detectedAudioLang: detectedLang),
      transcriptUnit: nil,
      retainedOriginalAudioURL: audioURL
    )
  }

  private func runLocalAsrResult(
    input: VideoTrackInput,
    detectedLang: String,
    audioURL: URL?
  ) async throws -> VideoChapterResult {
    let rawTranscript = try await speechRecognizer.transcribeOnDevice(
      audioURL: audioURL,
      pcmSamples: input.pcmSamples,
      sampleRateHz: input.sampleRateHz,
      localeIdentifier: detectedLang
    )
    let unit = CanonicalUnit(
      unitId: "\(input.postId)_video_ch0",
      unitKind: .videoTranscript,
      authorId: input.authorId,
      isAnonymous: input.isAnonymous,
      parentId: nil,
      domConfidence: 1.0,
      lineageThreshold: 0.85,
      mediaOnlyType: .none,
      upvotes: 0,
      publishedOffsetHours: 0.0,
      rawText: rawTranscript
    )
    return VideoChapterResult(
      descriptor: VideoChapterDescriptor(
        hasVideo: true, videoChapterMode: .localAsrTranslate, detectedAudioLang: detectedLang),
      transcriptUnit: unit,
      retainedOriginalAudioURL: audioURL
    )
  }
}
