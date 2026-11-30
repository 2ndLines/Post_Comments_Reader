import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

struct ConvergedAPISignedRequestComponentTests {
  /// The HMAC v3 signature must cover the exact bytes the generated client sends (batch C):
  /// it verifies against the captured body and fails once a single byte of that body changes.
  @Test
  func signedRequestHmacCoversTheExactSentBody() async throws {
    let harness = try await ConvergedAPIHarness()
    let path = ConvergedApiRoute.accountFeedbackSubmit.rawValue
    await harness.transport.serve(
      path: path, status: 200,
      json: #"{"feedback_id":"fb_fixture_01","submitted_at_epoch_ms":1764250000000}"#)
    let service = BffFeedbackAndComplaintsService(
      config: harness.config, transport: harness.transport, sessionStore: harness.sessionStore,
      signer: RequestHmacSigner(
        signingKeyProvider: harness.sessionStore, accessTokenProvider: harness.sessionStore),
      epochMsProvider: { 1_764_250_000_000 })

    let result = try await service.submitFeedback(
      content: "Playback skipped a sentence", appVersion: "1.0", osVersion: "18.0",
      recentTaskIds: [])

    #expect(result.feedbackId == "fb_fixture_01")
    let sentBody = try #require(await harness.transport.requestBodies[path])
    let sentHeaders = try #require(await harness.transport.requestHeaders[path])
    let verifier = RequestHmacSigner(
      signingKey: SymmetricKey(data: Data("fixture_hmac_signing_key_01".utf8)))
    #expect(
      verifier.verifyHeaders(
        sentHeaders, method: "POST", path: path, region: .globalRegion, body: sentBody))
    var tampered = sentBody
    tampered[tampered.startIndex] ^= 0x01
    #expect(
      !verifier.verifyHeaders(
        sentHeaders, method: "POST", path: path, region: .globalRegion, body: tampered))
  }
}
