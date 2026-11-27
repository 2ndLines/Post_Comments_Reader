import Foundation
import SharedKit
import Testing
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
struct SignInViewModelTests {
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

  @Test func `Email validation rejects malformed addresses`() {
    let model = makeModel(FakeAuthenticator(issuedAtEpochMs: clock.nowMs))
    for bad in [
      "dev.droid747@gmail.c", "a@b", "a@@b.co", "a..b@c.co", "a@b..co", ".a@b.co", "a@-b.co",
      "a b@c.co", "a@b.c0",
    ] {
      model.email = bad
      #expect(!model.isEmailValid, Comment(rawValue: bad))
    }
    for good in ["a@b.co", "dev.droid747@gmail.com", "x+tag@sub.example.org"] {
      model.email = good
      #expect(model.isEmailValid, Comment(rawValue: good))
    }
  }

  @Test func `Resend locked for 120 seconds then allowed`() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = await sentModel(auth)
    #expect(model.isCountingDown)
    #expect(!model.canRequestCode)
    clock.nowMs += 119_000
    model.tick()
    #expect(!model.canRequestCode)
    #expect(model.countdownText == "00:01")
    clock.nowMs += 1_000
    model.tick()
    #expect(model.isCodeExpired)
    #expect(model.canRequestCode)
  }

  @Test func `Invalid and expired code show under code field`() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = await sentModel(auth)
    model.code = "123456"
    await auth.setConfirm(.failure(.invalidCode))
    await model.confirm()
    #expect((model.error?.target) == .code)
    await auth.setConfirm(.failure(.codeExpired))
    await model.confirm()
    #expect((model.error?.message) == String(localized: "验证码已过期，请重新获取"))
  }

  @Test func `Network failure on confirm and request`() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = await sentModel(auth)
    model.code = "123456"
    await auth.setConfirm(.failure(.networkUnavailable))
    await model.confirm()
    #expect((model.error?.target) == .code)
    await auth.setRequest(.failure(.networkUnavailable))
    clock.nowMs += 120_000
    model.tick()
    await model.requestCode()
    #expect((model.error?.target) == .email)
  }

  @Test func `Code filters to six digits and email change resets`() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = await sentModel(auth)
    model.code = "12a34567"
    #expect(model.code == "123456")
    #expect(model.canConfirm)
    model.email = "c@d.co"
    #expect(!model.isCodeSent)
    #expect(model.code == "")
    // Editing the address must not unlock an early resend.
    #expect(!model.canRequestCode)
    #expect(model.isResendLocked)
    clock.nowMs += 120_000
    model.tick()
    #expect(model.canRequestCode)
  }

  @Test func `Code hint asks to request code first and code input is locked until sent`() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = makeModel(auth)
    model.email = "a@b.co"
    #expect(model.codeHint == String(localized: "请先获取验证码"))
    #expect(!model.isCountingDown)
    await model.requestCode()
    #expect(model.isCountingDown)
    #expect(model.codeHint != String(localized: "请先获取验证码"))
  }

  @Test func `Apple granted cancelled failed`() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = makeModel(auth)
    let credential = AppleSignInCredential(identityToken: Data([1]), authorizationCode: Data([2]))
    await model.finishApple(.granted(credential))
    let calls = await auth.appleCalls
    #expect(calls == 1)
    #expect(model.error == nil)
    await model.finishApple(.cancelled)
    #expect(model.error == nil)
    await model.finishApple(.failed)
    #expect((model.error?.target) == .apple)
    await auth.setApple(.failure(.rejected))
    await model.finishApple(.granted(credential))
    #expect((model.error?.target) == .apple)
  }

  @Test func `Endpoint mismatch displays version mismatch message`() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: clock.nowMs)
    let model = makeModel(auth)
    model.email = "a@b.co"
    await auth.setRequest(.failure(.endpointMismatch))
    await model.requestCode()
    #expect(model.error?.target == .email)
    #expect(model.error?.message == String(appLocalized: "服务接口版本不匹配，请更新应用或稍后重试"))
  }
}

@MainActor
struct DesignTokensTests {
  @Test func `Eleven text styles with table sizes`() {
    #expect(DSTextStyle.allCases.count == 11)
    #expect(DSTextStyle.marketingTitle.spec.sizePt == 28)
    #expect(DSTextStyle.badge.spec.lineHeightPt == 14)
  }

  @Test func `Button minimum height`() {
    #expect(DSButtonStyle.minHeightPt >= 44)
    #expect(DSButtonStyle.pressedScale == 0.97)
  }
}

@MainActor
struct AppRootModelTests {
  @Test func `Phase is unknown until stored session is read`() async {
    let model = AppRootModel(
      authenticator: FakeAuthenticator(issuedAtEpochMs: 0), epochMsProvider: { 0 })
    #expect(model.phase == nil)
    let task = Task { await model.start() }
    for _ in 0..<50 where model.phase == nil { await Task.yield() }
    #expect(model.phase == .signedOut)
    task.cancel()
  }
}
