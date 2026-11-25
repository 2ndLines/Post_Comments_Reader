import Foundation
import SharedKit
import Testing

struct PresentationProtocolsTests {
  @Test func `Auth phase gate only opens when signed in`() {
    let account = AccountSummary(displayName: "tester", homeRegion: .cnRegion, tier: .free)
    #expect(!AuthPhase.signedOut.isSignedIn)
    #expect(AuthPhase.signedIn(account).isSignedIn)
  }

  @Test func `Resend countdown counts down and unlocks at zero`() {
    let countdown = ResendCountdown(startedAtEpochMs: 1_000, cooldownSec: 120)
    #expect(countdown.remainingSec(nowEpochMs: 1_000) == 120)
    #expect(countdown.remainingSec(nowEpochMs: 1_000 + 61_000) == 59)
    #expect(!countdown.isResendAllowed(nowEpochMs: 1_000 + 119_999))
    #expect(countdown.isResendAllowed(nowEpochMs: 1_000 + 120_000))
    #expect(countdown.remainingSec(nowEpochMs: 1_000 + 500_000) == 0)
  }

  @Test func `Resend countdown never goes above cooldown when clock moves back`() {
    let countdown = ResendCountdown(startedAtEpochMs: 10_000, cooldownSec: 120)
    #expect(countdown.remainingSec(nowEpochMs: 0) == 120)
  }

  @Test func `Capture status separates waiting from terminal states`() {
    #expect(PostCaptureStatus.ready(postId: "p1").isTerminal)
    #expect(PostCaptureStatus.failed(.fetchFailed).isTerminal)
    #expect(!PostCaptureStatus.fetching.isTerminal)
    #expect(!PostCaptureStatus.awaitingSiteLogin(domain: "example.com").isTerminal)
    #expect(!PostCaptureStatus.awaitingForegroundCapture(domain: "example.com").isTerminal)
    #expect(PostCaptureStatus.awaitingSiteLogin(domain: "example.com").needsUserAction)
    #expect(!PostCaptureStatus.awaitingForegroundCapture(domain: "example.com").needsUserAction)
  }

  @Test func `Post card model carries no platform counters`() {
    let names = Set(Mirror(reflecting: samplePost()).children.compactMap(\.label))
    let banned: Set<String> = ["likeCount", "favoriteCount", "viewCount", "hotScore", "rank"]
    #expect(names.isDisjoint(with: banned))
  }

  @Test func `Site session summary is identified by domain`() {
    let site = SiteSessionSummary(domain: "example.com", lastSignedInEpochMs: 5)
    #expect(site.id == "example.com")
  }

  @Test func `Pending share intent expires after time to live`() throws {
    let url = try #require(URL(string: "https://example.com/p/1"))
    let intent = PendingShareIntent(url: url, receivedAtEpochMs: 0)
    #expect(!intent.isExpired(nowEpochMs: 1_000, timeToLiveSec: 60))
    #expect(intent.isExpired(nowEpochMs: 61_000, timeToLiveSec: 60))
  }

  @Test func `Sensitive values never print their contents`() throws {
    let url = try #require(URL(string: "https://example.com/secret-path"))
    let intent = PendingShareIntent(url: url, receivedAtEpochMs: 0)
    let credential = AppleSignInCredential(
      identityToken: Data("tok".utf8), authorizationCode: Data("code".utf8))
    #expect(!"\(intent)".contains("secret-path"))
    #expect(!"\(credential)".contains("tok"))
    #expect(!String(reflecting: intent).contains("example.com"))
  }

  private func samplePost() -> PostCardModel {
    PostCardModel(
      postId: "p1", title: "标题", sourceDomain: "example.com", excerpt: nil,
      mediaKind: .none, isSample: false, isFavorite: false)
  }
}
