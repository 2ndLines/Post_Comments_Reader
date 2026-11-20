import CryptoKit
import Foundation
import SharedKit

/// Dual pre-playback cryptographic integrity gate (SDD v2.6 Section 4.3).
/// Verifies text_sha256 against EncryptedPostStoring and audio_sha256 before any decoding.
public actor IntegrityAssertionGate {
  private let postStore: any EncryptedPostStoring
  private let audioCache: EncryptedAudioCacheStore?
  public private(set) var clientSha256VerifyFailTotal = 0

  public init(
    postStore: any EncryptedPostStoring,
    audioCache: EncryptedAudioCacheStore? = nil
  ) {
    self.postStore = postStore
    self.audioCache = audioCache
  }

  public func verifyUtteranceTextBeforeDecode(postId: String, utterance: UtteranceReadyEvent)
    async throws -> String?
  {
    switch utterance.payload {
    case .sameLangVerbatim(let unitId, let textSha256):
      return try await verifyAndLoadLocalCleanText(
        postId: postId, unitId: unitId, expectedSha256: textSha256)
    case .crossLangTranslated(let unitId, let sourceTextSha256, _):
      return try await verifyAndLoadLocalCleanText(
        postId: postId, unitId: unitId, expectedSha256: sourceTextSha256)
    case .hostTransition, .mediaNotice:
      return nil
    }
  }

  public func verifyHandoverUnit(postId: String, handoverUnit: HandoverUnit) async throws -> String
  {
    let localCleanText = try await verifyAndLoadLocalCleanText(
      postId: postId,
      unitId: handoverUnit.unitId,
      expectedSha256: handoverUnit.textSha256
    )
    switch handoverUnit.utteranceKind {
    case .sameLangVerbatim, .hostTransition, .mediaNotice:
      return localCleanText
    case .crossLangTranslated:
      return handoverUnit.translatedTtsText ?? localCleanText
    }
  }

  public func verifyAudioPayload(
    postId: String,
    unitOrUtteranceId: String,
    audioData: Data,
    expectedAudioSha256: String
  ) throws {
    let normalizedExpected = expectedAudioSha256.lowercased()
    let actualSha = SHA256.hash(data: audioData).map { String(format: "%02x", $0) }.joined()
    guard !audioData.isEmpty, actualSha == normalizedExpected else {
      clientSha256VerifyFailTotal += 1
      throw AudioEngineError.integrityViolation(postId: postId, unitId: unitOrUtteranceId)
    }
  }

  public func incrementVerifyFailureCount() {
    clientSha256VerifyFailTotal += 1
  }

  private func verifyAndLoadLocalCleanText(
    postId: String,
    unitId: String,
    expectedSha256: String
  ) async throws -> String {
    let normalizedExpected = expectedSha256.lowercased()
    let storeMatched =
      (try? await postStore.verifyUnitSha256(
        postId: postId,
        unitId: unitId,
        expectedSha256: normalizedExpected
      )) ?? false

    guard storeMatched,
      let post = try? await postStore.loadPost(postId: postId),
      let unit = post.units.first(where: { $0.unitId == unitId })
    else {
      clientSha256VerifyFailTotal += 1
      throw AudioEngineError.integrityViolation(postId: postId, unitId: unitId)
    }

    let recomputed = DeterministicTextCleaner.computeUnitSha256(
      unitId: unit.unitId,
      authorId: unit.authorId,
      cleanText: unit.cleanText
    ).lowercased()

    guard recomputed == normalizedExpected else {
      clientSha256VerifyFailTotal += 1
      throw AudioEngineError.integrityViolation(postId: postId, unitId: unitId)
    }
    return unit.cleanText
  }
}
