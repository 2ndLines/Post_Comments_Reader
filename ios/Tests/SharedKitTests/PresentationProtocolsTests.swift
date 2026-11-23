import Foundation
import SharedKit
import XCTest

final class PresentationProtocolsTests: XCTestCase {
  func testAuthPhaseGateOnlyOpensWhenSignedIn() {
    let account = AccountSummary(displayName: "tester", homeRegion: .cnRegion, tier: .free)
    XCTAssertFalse(AuthPhase.signedOut.isSignedIn)
    XCTAssertTrue(AuthPhase.signedIn(account).isSignedIn)
  }

  func testResendCountdownCountsDownAndUnlocksAtZero() {
    let countdown = ResendCountdown(startedAtEpochMs: 1_000, cooldownSec: 120)
    XCTAssertEqual(countdown.remainingSec(nowEpochMs: 1_000), 120)
    XCTAssertEqual(countdown.remainingSec(nowEpochMs: 1_000 + 61_000), 59)
    XCTAssertFalse(countdown.isResendAllowed(nowEpochMs: 1_000 + 119_999))
    XCTAssertTrue(countdown.isResendAllowed(nowEpochMs: 1_000 + 120_000))
    XCTAssertEqual(countdown.remainingSec(nowEpochMs: 1_000 + 500_000), 0)
  }

  func testResendCountdownNeverGoesAboveCooldownWhenClockMovesBack() {
    let countdown = ResendCountdown(startedAtEpochMs: 10_000, cooldownSec: 120)
    XCTAssertEqual(countdown.remainingSec(nowEpochMs: 0), 120)
  }

  func testCaptureStatusSeparatesWaitingFromTerminalStates() {
    XCTAssertTrue(PostCaptureStatus.ready(postId: "p1").isTerminal)
    XCTAssertTrue(PostCaptureStatus.failed(.fetchFailed).isTerminal)
    XCTAssertFalse(PostCaptureStatus.fetching.isTerminal)
    XCTAssertFalse(PostCaptureStatus.awaitingSiteLogin(domain: "example.com").isTerminal)
    XCTAssertFalse(PostCaptureStatus.awaitingForegroundCapture(domain: "example.com").isTerminal)
    XCTAssertTrue(PostCaptureStatus.awaitingSiteLogin(domain: "example.com").needsUserAction)
    XCTAssertFalse(
      PostCaptureStatus.awaitingForegroundCapture(domain: "example.com").needsUserAction)
  }

  func testPostCardModelCarriesNoPlatformCounters() {
    let names = Set(Mirror(reflecting: samplePost()).children.compactMap(\.label))
    let banned: Set<String> = ["likeCount", "favoriteCount", "viewCount", "hotScore", "rank"]
    XCTAssertTrue(names.isDisjoint(with: banned))
  }

  func testSiteSessionSummaryIsIdentifiedByDomain() {
    let site = SiteSessionSummary(domain: "example.com", lastSignedInEpochMs: 5)
    XCTAssertEqual(site.id, "example.com")
  }

  func testPendingShareIntentExpiresAfterTimeToLive() {
    let intent = PendingShareIntent(
      url: URL(string: "https://example.com/p/1")!, receivedAtEpochMs: 0)
    XCTAssertFalse(intent.isExpired(nowEpochMs: 1_000, timeToLiveSec: 60))
    XCTAssertTrue(intent.isExpired(nowEpochMs: 61_000, timeToLiveSec: 60))
  }

  func testSensitiveValuesNeverPrintTheirContents() {
    let intent = PendingShareIntent(
      url: URL(string: "https://example.com/secret-path")!, receivedAtEpochMs: 0)
    let credential = AppleSignInCredential(
      identityToken: Data("tok".utf8), authorizationCode: Data("code".utf8))
    XCTAssertFalse("\(intent)".contains("secret-path"))
    XCTAssertFalse("\(credential)".contains("tok"))
    XCTAssertFalse(String(reflecting: intent).contains("example.com"))
  }

  private func samplePost() -> PostCardModel {
    PostCardModel(
      postId: "p1", title: "标题", sourceDomain: "example.com", excerpt: nil,
      mediaKind: .none, isSample: false, isFavorite: false)
  }
}
