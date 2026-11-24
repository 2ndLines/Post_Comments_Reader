import SharedKit
import XCTest
import os

@testable import PostCommentsReader

private final class ClockBox: Sendable {
  private let state = OSAllocatedUnfairLock(initialState: Int64(1_000_000))
  var nowMs: Int64 {
    get { state.withLock { $0 } }
    set { state.withLock { $0 = newValue } }
  }
}

actor FakeAuthenticator: AccountAuthenticating {
  var requestResult: Result<EmailCodeChallenge, SignInFailure>
  var confirmResult: Result<AccountSummary, SignInFailure> = .success(FakeAuthenticator.summary)
  var appleResult: Result<AccountSummary, SignInFailure> = .success(FakeAuthenticator.summary)
  private(set) var appleCalls = 0

  static let summary = AccountSummary(displayName: "t", homeRegion: .cnRegion, tier: .free)

  init(issuedAtEpochMs: Int64) {
    requestResult = .success(
      EmailCodeChallenge(resendCooldownSec: 120, issuedAtEpochMs: issuedAtEpochMs))
  }

  func setConfirm(_ value: Result<AccountSummary, SignInFailure>) { confirmResult = value }
  func setApple(_ value: Result<AccountSummary, SignInFailure>) { appleResult = value }
  func setRequest(_ value: Result<EmailCodeChallenge, SignInFailure>) { requestResult = value }

  func currentPhase() async -> AuthPhase { .signedOut }
  nonisolated func phaseUpdates() -> AsyncStream<AuthPhase> { AsyncStream { $0.finish() } }
  func requestEmailCode(email: String) async throws(SignInFailure) -> EmailCodeChallenge {
    try requestResult.get()
  }
  func confirmEmailCode(email: String, code: String) async throws(SignInFailure) -> AccountSummary {
    try confirmResult.get()
  }
  func signInWithApple(credential: AppleSignInCredential) async throws(SignInFailure)
    -> AccountSummary
  {
    appleCalls += 1
    return try appleResult.get()
  }
  func signOut() async {}
  func eraseAccountAndLocalData() async throws(AccountErasureFailure) {}
}

@MainActor
final class SignInViewModelTests: XCTestCase {
  private var clock = ClockBox()

  private func makeModel(_ auth: FakeAuthenticator) -> SignInViewModel {
    let box = clock
    return SignInViewModel(authenticator: auth, epochMsProvider: { box.nowMs })
  }

  private func sentModel(_ auth: FakeAuthenticator) async -> SignInViewModel {
    let model = makeModel(auth)
    model.email = "a@b.co"
    await model.requestCode()
    return model
  }

  func testEmailValidationRejectsMalformedAddresses() {
    let model = makeModel(FakeAuthenticator(issuedAtEpochMs: clock.nowMs))
    for bad in [
      "dev.droid747@gmail.c", "a@b", "a@@b.co", "a..b@c.co", "a@b..co", ".a@b.co", "a@-b.co",
      "a b@c.co", "a@b.c0",
    ] {
      model.email = bad
      XCTAssertFalse(model.isEmailValid, bad)
    }
    for good in ["a@b.co", "dev.droid747@gmail.com", "x+tag@sub.example.org"] {
      model.email = good
      XCTAssertTrue(model.isEmailValid, good)
    }
  }

  func testResendLockedFor120SecondsThenAllowed() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = await sentModel(auth)
    XCTAssertTrue(model.isCountingDown)
    XCTAssertFalse(model.canRequestCode)
    clock.nowMs += 119_000
    model.tick()
    XCTAssertFalse(model.canRequestCode)
    XCTAssertEqual(model.countdownText, "00:01")
    clock.nowMs += 1_000
    model.tick()
    XCTAssertTrue(model.isCodeExpired)
    XCTAssertTrue(model.canRequestCode)
  }

  func testInvalidAndExpiredCodeShowUnderCodeField() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = await sentModel(auth)
    model.code = "123456"
    await auth.setConfirm(.failure(.invalidCode))
    await model.confirm()
    XCTAssertEqual(model.error?.target, .code)
    await auth.setConfirm(.failure(.codeExpired))
    await model.confirm()
    XCTAssertEqual(model.error?.message, String(localized: "验证码已过期，请重新获取"))
  }

  func testNetworkFailureOnConfirmAndRequest() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = await sentModel(auth)
    model.code = "123456"
    await auth.setConfirm(.failure(.networkUnavailable))
    await model.confirm()
    XCTAssertEqual(model.error?.target, .code)
    await auth.setRequest(.failure(.networkUnavailable))
    clock.nowMs += 120_000
    model.tick()
    await model.requestCode()
    XCTAssertEqual(model.error?.target, .email)
  }

  func testCodeFiltersToSixDigitsAndEmailChangeResets() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = await sentModel(auth)
    model.code = "12a34567"
    XCTAssertEqual(model.code, "123456")
    XCTAssertTrue(model.canConfirm)
    model.email = "c@d.co"
    XCTAssertFalse(model.isCodeSent)
    XCTAssertEqual(model.code, "")
    // Editing the address must not unlock an early resend.
    XCTAssertFalse(model.canRequestCode)
    XCTAssertTrue(model.isResendLocked)
    clock.nowMs += 120_000
    model.tick()
    XCTAssertTrue(model.canRequestCode)
  }

  func testCodeHintAsksToRequestCodeFirstAndCodeInputIsLockedUntilSent() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = makeModel(auth)
    model.email = "a@b.co"
    XCTAssertEqual(model.codeHint, String(localized: "请先获取验证码"))
    XCTAssertFalse(model.isCountingDown)
    await model.requestCode()
    XCTAssertTrue(model.isCountingDown)
    XCTAssertNotEqual(model.codeHint, String(localized: "请先获取验证码"))
  }

  func testAppleGrantedCancelledFailed() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = makeModel(auth)
    let credential = AppleSignInCredential(identityToken: Data([1]), authorizationCode: Data([2]))
    await model.finishApple(.granted(credential))
    let calls = await auth.appleCalls
    XCTAssertEqual(calls, 1)
    XCTAssertNil(model.error)
    await model.finishApple(.cancelled)
    XCTAssertNil(model.error)
    await model.finishApple(.failed)
    XCTAssertEqual(model.error?.target, .apple)
    await auth.setApple(.failure(.rejected))
    await model.finishApple(.granted(credential))
    XCTAssertEqual(model.error?.target, .apple)
  }
}

@MainActor
final class DesignTokensTests: XCTestCase {
  func testElevenTextStylesWithTableSizes() {
    XCTAssertEqual(DSTextStyle.allCases.count, 11)
    XCTAssertEqual(DSTextStyle.marketingTitle.spec.sizePt, 28)
    XCTAssertEqual(DSTextStyle.badge.spec.lineHeightPt, 14)
  }

  func testButtonMinimumHeight() {
    XCTAssertGreaterThanOrEqual(DSButtonStyle.minHeightPt, 44)
    XCTAssertEqual(DSButtonStyle.pressedScale, 0.97)
  }
}

@MainActor
final class AppRootModelTests: XCTestCase {
  func testPhaseIsUnknownUntilStoredSessionIsRead() async {
    let model = AppRootModel(
      authenticator: FakeAuthenticator(issuedAtEpochMs: 0), epochMsProvider: { 0 })
    XCTAssertNil(model.phase)
    let task = Task { await model.start() }
    for _ in 0..<50 where model.phase == nil { await Task.yield() }
    XCTAssertEqual(model.phase, .signedOut)
    task.cancel()
  }
}
