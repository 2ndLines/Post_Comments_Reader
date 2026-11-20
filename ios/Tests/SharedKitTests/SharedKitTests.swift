import Foundation
import SharedKit
import XCTest

final class SharedKitTests: XCTestCase {
  func testDeterministicCleanerStripsHiddenControlsAndEscapesMarkup() {
    let dirty = "正常文本\u{200B}\u{202E}<speak>注入</speak>&测试\u{0007}"
    let unit = CanonicalUnit(
      unitId: "u_cmt_1",
      unitKind: .comment,
      authorId: "uid_10",
      isAnonymous: false,
      parentId: "u_post_main",
      domConfidence: 0.92,
      lineageThreshold: 0.85,
      rawText: dirty
    )
    XCTAssertEqual(unit.cleanText, "正常文本&lt;speak&gt;注入&lt;/speak&gt;&amp;测试")
    XCTAssertFalse(unit.lineageDegraded)
    XCTAssertEqual(unit.parentId, "u_post_main")
    XCTAssertEqual(unit.textSha256.count, 64)
  }

  func testLowConfidenceLineageDegradesToFlatComment() {
    let unit = CanonicalUnit(
      unitId: "u_cmt_2",
      unitKind: .comment,
      authorId: "uid_20",
      isAnonymous: false,
      parentId: "u_cmt_1",
      domConfidence: 0.50,
      lineageThreshold: 0.85,
      rawText: "低置信度回复"
    )
    XCTAssertTrue(unit.lineageDegraded)
    XCTAssertNil(unit.parentId)
  }

  func testPublicKeyInboxEnvelopeAtomicRoundTripAndTamperRejection() throws {
    let keys = InboxEnvelopeCrypto.generateKeyPair()
    let unit = CanonicalUnit(
      unitId: "u_post_main",
      unitKind: .postBody,
      authorId: "op_1",
      isAnonymous: false,
      parentId: nil,
      rawText: "公开免登样帖正文"
    )
    let post = CanonicalPost(
      postId: "reddit_1",
      sourceUrl: "https://www.reddit.com/r/test/1",
      sourceDomain: "www.reddit.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit]
    )

    let sealed = try InboxEnvelopeCrypto.seal(
      payload: .grabbedPublicPost(post),
      recipientPublicKeyRaw: keys.publicKeyRaw,
      envelopeId: "env_test_01",
      nowEpochMs: 1_763_600_000_000
    )

    let tmpInbox = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_inbox_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmpInbox) }

    let deliveredUrl = try InboxEnvelopeCrypto.atomicDeliverToInbox(
      envelope: sealed, inboxDirectory: tmpInbox)
    XCTAssertTrue(deliveredUrl.lastPathComponent.hasPrefix("ready_"))

    let diskData = try Data(contentsOf: deliveredUrl)
    let decodedEnvelope = try JSONDecoder().decode(SealedInboxEnvelope.self, from: diskData)
    let opened = try InboxEnvelopeCrypto.open(
      envelope: decodedEnvelope, recipientPrivateKeyRaw: keys.privateKeyRaw)
    XCTAssertEqual(opened, .grabbedPublicPost(post))

    // Verify wrong private key cannot open envelope
    let wrongKeys = InboxEnvelopeCrypto.generateKeyPair()
    XCTAssertThrowsError(
      try InboxEnvelopeCrypto.open(
        envelope: decodedEnvelope, recipientPrivateKeyRaw: wrongKeys.privateKeyRaw)
    )
  }

  func testEncryptedStoreSha256VerificationLruEvictionAndCryptoShredding() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_store_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let store = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)

    let unit = CanonicalUnit(
      unitId: "u_1",
      unitKind: .postBody,
      authorId: "op_1",
      isAnonymous: false,
      parentId: nil,
      rawText: "加密落盘完整性核验测试"
    )
    let post = CanonicalPost(
      postId: "p_enc_1",
      sourceUrl: "https://www.zhihu.com/question/1",
      sourceDomain: "www.zhihu.com",
      clientCacheDomain: .privateDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit]
    )

    try await store.savePost(post, nowEpochMs: 1_000_000)
    let validMatch = try await store.verifyUnitSha256(
      postId: "p_enc_1",
      unitId: "u_1",
      expectedSha256: unit.textSha256
    )
    XCTAssertTrue(validMatch)

    let tamperedMatch = try await store.verifyUnitSha256(
      postId: "p_enc_1",
      unitId: "u_1",
      expectedSha256: String(repeating: "0", count: 64)
    )
    XCTAssertFalse(tamperedMatch)

    // Verify aborted fragment cleanup and 100 MB LRU cap
    try await store.recordAudioSegment(
      AudioSegmentRecord(
        segmentId: "seg_aborted",
        postId: "p_enc_1",
        byteSize: 10_000_000,
        audioSha256: String(repeating: "a", count: 64),
        isComplete: false,
        lastAccessedEpochMs: 100
      )
    )
    try await store.recordAudioSegment(
      AudioSegmentRecord(
        segmentId: "seg_old",
        postId: "p_enc_1",
        byteSize: 60_000_000,
        audioSha256: String(repeating: "b", count: 64),
        isComplete: true,
        lastAccessedEpochMs: 200
      )
    )
    try await store.recordAudioSegment(
      AudioSegmentRecord(
        segmentId: "seg_new",
        postId: "p_enc_1",
        byteSize: 60_000_000,
        audioSha256: String(repeating: "c", count: 64),
        isComplete: true,
        lastAccessedEpochMs: 300
      )
    )

    try await store.enforceStoragePolicy(
      maxAudioBytes: 100_000_000,
      retentionDays: 30,
      nowEpochMs: 1_000_500
    )
    let remainingBytes = await store.totalCompleteAudioBytes()
    XCTAssertEqual(remainingBytes, 60_000_000)

    // Verify cryptographic shredding destroys DEK and prevents decryption
    try await store.performCryptoShredding(scope: .allLocalUserData)
    do {
      _ = try await store.loadPost(postId: "p_enc_1")
      XCTFail("Expected encryptionKeyUnavailable after crypto-shredding")
    } catch let err {
      XCTAssertEqual(err, .encryptionKeyUnavailable)
    }
  }
}
