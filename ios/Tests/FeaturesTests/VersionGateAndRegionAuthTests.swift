import ConvergedAPI
import CryptoKit
import Foundation
import MediaPlayer
import SharedKit
import Testing
import os

@testable import PostCommentsReader

private final class MutableClock: Sendable {
  private let state: OSAllocatedUnfairLock<Int64>
  init(_ initialMs: Int64) { state = OSAllocatedUnfairLock(initialState: initialMs) }
  var nowMs: Int64 {
    get { state.withLock { $0 } }
    set { state.withLock { $0 = newValue } }
  }
}

private struct StaticStorefrontReader: StorefrontReading {
  let code: String?
  func currentCountryCode() async -> String? { code }
}

private struct RecordedRequest: Sendable {
  let url: URL
  let method: String
  let headers: [String: String]
  let body: Data?
}

private actor RecordingHttpTransport: StreamingHttpTransport {
  private(set) var requests: [RecordedRequest] = []
  private var responder: @Sendable (RecordedRequest) throws -> (statusCode: Int, data: Data)

  init(responder: @escaping @Sendable (RecordedRequest) throws -> (statusCode: Int, data: Data)) {
    self.responder = responder
  }

  func setResponder(
    _ next: @escaping @Sendable (RecordedRequest) throws -> (statusCode: Int, data: Data)
  ) {
    responder = next
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    let req = RecordedRequest(url: url, method: method, headers: headers, body: body)
    requests.append(req)
    return try responder(req)
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

private actor StubSiteSessions: SiteSessionManaging {
  private var sites: [SiteSessionSummary]
  private(set) var signedOutDomains: [String] = []

  init(sites: [SiteSessionSummary]) { self.sites = sites }

  func signedInSites() async -> [SiteSessionSummary] { sites }
  nonisolated func siteUpdates() -> AsyncStream<[SiteSessionSummary]> {
    AsyncStream { $0.finish() }
  }
  func storeSiteLogin(
    domain: String,
    cookiePayload: Data,
    nowEpochMs: Int64
  ) async throws(StorageSecurityError) {
    _ = (domain, cookiePayload, nowEpochMs)
  }
  func signOutOfSite(domain: String) async throws(StorageSecurityError) {
    signedOutDomains.append(domain)
    sites.removeAll { $0.domain == domain }
  }
}

private struct StubAudioPayloadTransport: AudioDataTransport {
  let payloadsByUrl: [String: Data]
  func downloadAudio(url: URL) async throws -> Data {
    guard let payload = payloadsByUrl[url.absoluteString] else {
      throw AudioEngineError.audioDownloadFailed(reason: "missing")
    }
    return payload
  }
}

private actor StubSseStreamTransport: StreamingHttpTransport {
  let ssePayload: Data
  init(ssePayload: Data) { self.ssePayload = ssePayload }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    (200, Data())
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    let payload = ssePayload
    return AsyncThrowingStream { continuation in
      continuation.yield(payload)
      continuation.finish()
    }
  }
}

private struct FixedAccessTokenProvider: AccessTokenProviding {
  func currentAccessToken() async -> String { "pcr_at_test_token_1234567890" }
}

private struct FixedSigningKeyProvider: HmacSigningKeyProviding {
  func currentSigningKeyData() async -> Data { Data("hmac-signing-key-test-1234567890".utf8) }
}

private func makeSignedBundleData(
  privateKey: Curve25519.Signing.PrivateKey,
  regionCode: RegionCode = .globalRegion,
  bundleVersion: String = "2026.11.28-remote",
  minSupportedVersion: String = "1.0.0",
  recommendedVersion: String = "1.0.0",
  upgradePolicy: ClientUpgradePolicy = .none,
  serviceMaintenance: Bool = false,
  crossLangDisabled: Bool = false,
  disabledSiteRuleIds: [String] = [],
  issuedAtEpochMs: Int64 = 1_764_300_000_000,
  tamperSignature: Bool = false
) throws -> Data {
  let payload = ClientConfigBundlePayload(
    regionCode: regionCode,
    bundleVersion: bundleVersion,
    minSupportedVersion: minSupportedVersion,
    recommendedVersion: recommendedVersion,
    upgradePolicy: upgradePolicy,
    serviceMaintenance: serviceMaintenance,
    crossLangDisabled: crossLangDisabled,
    disabledSiteRuleIds: disabledSiteRuleIds,
    issuedAtEpochMs: issuedAtEpochMs
  )
  let headerBytes = Data(#"{"alg":"EdDSA","typ":"JWT","kid":"test-k1"}"#.utf8)
  let snakeEncoder = ClientConfigBundleVerifier.makeSnakeCaseEncoder()
  let payloadBytes = try snakeEncoder.encode(payload)
  let headerB64 = base64UrlEncode(headerBytes)
  let payloadB64 = base64UrlEncode(payloadBytes)
  let signingInput = Data("\(headerB64).\(payloadB64)".utf8)
  var sigBytes = try privateKey.signature(for: signingInput)
  if tamperSignature {
    var corrupted = Data(sigBytes)
    corrupted[0] ^= 0xFF
    sigBytes = corrupted
  }
  let jws = "\(headerB64).\(payloadB64).\(base64UrlEncode(sigBytes))"
  let wire = ClientConfigBundleWire(payload: payload, signedBundleJws: jws)
  return try snakeEncoder.encode(wire)
}

private func base64UrlEncode(_ data: Data) -> String {
  data.base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

private func makeLocalBffConfig(region: RegionCode = .globalRegion) -> BffRuntimeConfig {
  BffRuntimeConfig(
    defaultRegion: region,
    baseURL: URL(string: "http://127.0.0.1:8787") ?? URL(fileURLWithPath: "/"),
    allowsLocalPlaintextHTTP: true
  )
}

struct VersionGateAndRegionAuthTests {
  @Test func `testForceUpgradePausesPlaybackLocksRemoteCommandsAndCannotBeDismissed`()
    async throws
  {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_force_upgrade_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit1 = CanonicalUnit(
      unitId: "u_f1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "强制升级前正在播放的第一章内容"
    )
    let unit2 = CanonicalUnit(
      unitId: "u_f2", unitKind: .comment, authorId: "c1", isAnonymous: false, parentId: nil,
      rawText: "强制升级后不允许切换到的第二章内容"
    )
    let post = CanonicalPost(
      postId: "post_force_gate",
      sourceUrl: "https://example.com/force",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit1, unit2]
    )
    try await postStore.savePost(post, nowEpochMs: 1_764_300_000_000)

    let pcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 48_000), sampleRateHz: 48_000, channelCount: 1))
    let sha = SHA256.hash(data: pcm).map { String(format: "%02x", $0) }.joined()
    let events =
      "data: {\"event\":\"session_meta\",\"ephemeral_task_id\":\"tsk_fu_01\",\"detected_source_lang\":\"zh-CN\",\"effective_target_lang\":\"zh-CN\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\",\"compliance_flags\":{\"ai_generated_disclosure\":true,\"deep_synthesis_watermark\":false},\"override_rejected_reason\":null}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_01\",\"chapter_index\":0,\"title\":\"主贴\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + "data: {\"event\":\"utterance_ready\",\"utterance_seq\":1,\"utterance_id\":\"utt_1\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_f1\",\"text_sha256\":\"\(unit1.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"https://global-edge.reader.internal/fu1.pcm\",\"duration_ms\":10000,\"audio_sha256\":\"\(sha)\"}}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_02\",\"chapter_index\":1,\"title\":\"评论\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + "data: {\"event\":\"utterance_ready\",\"utterance_seq\":2,\"utterance_id\":\"utt_2\",\"chapter_id\":\"ch_02\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_f2\",\"text_sha256\":\"\(unit2.textSha256)\",\"voice_slot\":\"NETIZEN_SLOT_0\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"https://global-edge.reader.internal/fu2.pcm\",\"duration_ms\":10000,\"audio_sha256\":\"\(sha)\"}}\n\n"

    let renderBackend = InMemoryAudioRenderBackend()
    let audioCache = try EncryptedAudioCacheStore(
      cacheDirectory: dir.appendingPathComponent("cache"), keychain: keychain, postStore: postStore)
    let integrityGate = IntegrityAssertionGate(postStore: postStore, audioCache: audioCache)
    let router = RegionalEndpointRouter(homeRegion: .globalRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: FixedSigningKeyProvider(),
      accessTokenProvider: FixedAccessTokenProvider())
    let sseClient = SseStreamingOrchestrationClient(
      router: router, signer: signer,
      transport: StubSseStreamTransport(ssePayload: Data(events.utf8)),
      postStore: postStore)
    let mixer = AudioMixerPipeline(
      renderBackend: renderBackend,
      audioTransport: StubAudioPayloadTransport(payloadsByUrl: [
        "https://global-edge.reader.internal/fu1.pcm": pcm,
        "https://global-edge.reader.internal/fu2.pcm": pcm,
      ]))
    let localSynth = await MainActor.run { SystemLocalSpeechSynthesizer() }
    let localReading = LocalReadingCoordinator(
      postStore: postStore, integrityGate: integrityGate,
      speechSynthesizer: localSynth,
      textTranslator: SystemLocalTextTranslator())
    let engine = PlaybackEngine(
      postStore: postStore, sseClient: sseClient, integrityGate: integrityGate,
      audioCache: audioCache, mixer: mixer, localReading: localReading,
      privacyGuard: LockScreenPrivacyGuard())

    try await engine.startPlayback(postId: "post_force_gate", preferences: DirectorPreferences())
    let remoteRouter = RemoteCommandRouter(engine: engine)
    await remoteRouter.bindSystemRemoteCommandCenter()
    #expect(await remoteRouter.isCommandsLockedForForceUpgrade == false)

    // Activate Force Upgrade Gate (Review Focus #2)
    await ForceUpgradeEnforcer.activate(
      playbackController: engine, remoteCommandRouter: remoteRouter)
    #expect(await remoteRouter.isCommandsLockedForForceUpgrade == true)
    guard case .paused(let pausedPostId, let pausedChapterId, _) = await engine.currentState()
    else {
      Issue.record("Expected engine to pause immediately when force upgrade activates")
      return
    }
    #expect(pausedPostId == "post_force_gate")
    #expect(pausedChapterId == "ch_01")

    // All hardware / lock-screen / CarPlay commands must reject without resuming or switching chapters
    for action: RemoteCommandAction in [
      .togglePlayPause, .play, .pause, .nextChapter, .previousChapter,
    ] {
      #expect(remoteRouter.handleSystemRemoteCommand(action) == .commandFailed)
    }
    await remoteRouter.handleSingleClickToggle()
    await remoteRouter.handlePlayCommand()
    await remoteRouter.handleDoubleClickNextChapter()
    await remoteRouter.handleTripleClickPreviousChapter()
    await remoteRouter.handlePauseCommand()

    let stateAfterLockedCommands = await engine.currentState()
    #expect(
      stateAfterLockedCommands
        == .paused(postId: "post_force_gate", chapterId: "ch_01", elapsedMs: 0))

    let centerState = await MainActor.run {
      let center = MPRemoteCommandCenter.shared()
      return (
        center.togglePlayPauseCommand.isEnabled,
        center.playCommand.isEnabled,
        center.pauseCommand.isEnabled,
        center.nextTrackCommand.isEnabled,
        center.previousTrackCommand.isEnabled
      )
    }
    #expect(centerState.0 == false)
    #expect(centerState.1 == false)
    #expect(centerState.2 == false)
    #expect(centerState.3 == false)
    #expect(centerState.4 == false)

    // Overlay contract: non-dismissible, single 「前往更新」 button, opens App Store URL
    let openedURL = OSAllocatedUnfairLock<URL?>(initialState: nil)
    let expectedURL = try #require(URL(string: "https://apps.apple.com/app/id123456"))
    let overlayMeta = await MainActor.run {
      let overlay = ForceUpgradeOverlayView(appStoreURL: expectedURL) { url in
        openedURL.withLock { $0 = url }
      }
      overlay.triggerAppStoreUpdate()
      return (
        ForceUpgradeOverlayView.allowsDismissal,
        ForceUpgradeOverlayView.actionTitles,
        ForceUpgradeOverlayView.messageText
      )
    }
    #expect(overlayMeta.0 == false)
    #expect(overlayMeta.1 == ["前往更新"])
    #expect(overlayMeta.2 == "当前版本已停止服务，请更新到最新版本")
    #expect(openedURL.withLock { $0 } == expectedURL)
  }

  @Test func `testRecommendedUpgradePromptsAtMostOncePerVersion`() async throws {
    let key = Curve25519.Signing.PrivateKey()
    let pubB64 = key.publicKey.rawRepresentation.base64EncodedString()
    let clock = MutableClock(1_764_300_000_000)

    let bundledData = try makeSignedBundleData(
      privateKey: key, bundleVersion: "2026.11.28-bundled", minSupportedVersion: "1.0.0",
      recommendedVersion: "1.0.0", upgradePolicy: .none)
    let recV12 = try makeSignedBundleData(
      privateKey: key, bundleVersion: "2026.11.29-r1", minSupportedVersion: "1.0.0",
      recommendedVersion: "1.2.0", upgradePolicy: .recommended)
    let recV13 = try makeSignedBundleData(
      privateKey: key, bundleVersion: "2026.12.01-r2", minSupportedVersion: "1.0.0",
      recommendedVersion: "1.3.0", upgradePolicy: .recommended)

    let transport = RecordingHttpTransport { _ in (200, recV12) }
    let manager = ClientConfigBundleManager(
      config: makeLocalBffConfig(), transport: transport, currentClientVersion: "1.1.0",
      trustedPublicKeyBase64: pubB64, bundledConfigDataProvider: { bundledData },
      nowEpochMs: { clock.nowMs })

    // First refresh fetches 1.2.0 recommended -> shouldShowRecommendedPrompt == true
    let eval1 = await manager.refreshIfDue(force: false)
    #expect(eval1.upgradePolicy == .recommended)
    #expect(eval1.recommendedVersion == "1.2.0")
    #expect(eval1.shouldShowRecommendedPrompt == true)
    #expect(await transport.requests.count == 1)

    // Dismissing 1.2.0 suppresses further prompts for 1.2.0
    await manager.markRecommendedPromptShown(version: "1.2.0")
    let eval2 = await manager.currentEvaluation()
    #expect(eval2.shouldShowRecommendedPrompt == false)

    // Refresh within 15 minutes (< 900_000 ms) is throttled (no network call)
    clock.nowMs += 899_999
    let throttled = await manager.refreshIfDue(force: false)
    #expect(await transport.requests.count == 1)
    #expect(throttled.shouldShowRecommendedPrompt == false)

    // After 15 minutes with same 1.2.0 recommended version -> still suppressed
    clock.nowMs += 1
    let evalSameVersion = await manager.refreshIfDue(force: false)
    #expect(await transport.requests.count == 2)
    #expect(evalSameVersion.shouldShowRecommendedPrompt == false)

    // When a NEW recommended version 1.3.0 arrives, it prompts once again
    await transport.setResponder { _ in (200, recV13) }
    clock.nowMs += ClientConfigBundleManager.minimumRefreshIntervalMs
    let evalNewVersion = await manager.refreshIfDue(force: false)
    #expect(evalNewVersion.recommendedVersion == "1.3.0")
    #expect(evalNewVersion.shouldShowRecommendedPrompt == true)
  }

  @Test func `testInvalidSignatureConfigBundleFallsBackToBundledSignedConfig`() async throws {
    // 1. Default bundled_config_bundle.json verifies offline on first launch
    let offlineTransport = RecordingHttpTransport { _ in throw URLError(.notConnectedToInternet) }
    let bundledManager = ClientConfigBundleManager(
      config: makeLocalBffConfig(region: .cnRegion), transport: offlineTransport,
      currentClientVersion: "1.0.0", nowEpochMs: { 1_764_300_000_000 })
    let initial = await bundledManager.currentEvaluation()
    #expect(initial.activeBundleVersion == "2026.11.28-bundled")
    #expect(initial.isUsingBundledFallback == true)
    #expect(initial.upgradePolicy == .none)

    // 2. Tampered Ed25519 signature is rejected and bundled signed config is retained
    let trustedKey = Curve25519.Signing.PrivateKey()
    let untrustedKey = Curve25519.Signing.PrivateKey()
    let pubB64 = trustedKey.publicKey.rawRepresentation.base64EncodedString()
    let bundledData = try makeSignedBundleData(
      privateKey: trustedKey, bundleVersion: "2026.11.28-bundled",
      minSupportedVersion: "1.0.0", recommendedVersion: "1.0.0", upgradePolicy: .none)
    let tamperedData = try makeSignedBundleData(
      privateKey: trustedKey, bundleVersion: "2026.12.01-tampered",
      minSupportedVersion: "1.0.0", recommendedVersion: "2.0.0", upgradePolicy: .force,
      serviceMaintenance: true, tamperSignature: true)
    let wrongKeyData = try makeSignedBundleData(
      privateKey: untrustedKey, bundleVersion: "2026.12.02-wrongkey",
      minSupportedVersion: "1.0.0", recommendedVersion: "2.0.0", upgradePolicy: .recommended)
    let incompatibleMinVersionData = try makeSignedBundleData(
      privateKey: trustedKey, bundleVersion: "2026.12.03-incompat",
      minSupportedVersion: "3.0.0", recommendedVersion: "3.0.0", upgradePolicy: .none,
      disabledSiteRuleIds: ["should_not_apply"])

    let transport = RecordingHttpTransport { _ in (200, tamperedData) }
    let manager = ClientConfigBundleManager(
      config: makeLocalBffConfig(), transport: transport, currentClientVersion: "1.0.0",
      trustedPublicKeyBase64: pubB64, bundledConfigDataProvider: { bundledData },
      nowEpochMs: { 1_764_300_000_000 })

    let afterTamper = await manager.refreshIfDue(force: true)
    #expect(afterTamper.activeBundleVersion == "2026.11.28-bundled")
    #expect(afterTamper.isUsingBundledFallback == true)
    #expect(afterTamper.upgradePolicy == .none)
    #expect(afterTamper.activeRuntimeFlags.serviceMaintenance == false)
    #expect(afterTamper.lastRejectionReason == .invalidSignature)

    // Wrong signing key rejected as well
    await transport.setResponder { _ in (200, wrongKeyData) }
    let afterWrongKey = await manager.refreshIfDue(force: true)
    #expect(afterWrongKey.activeBundleVersion == "2026.11.28-bundled")
    #expect(afterWrongKey.lastRejectionReason == .invalidSignature)

    // Signed bundle declaring min_supported_version > current client version (non-force) is rejected
    await transport.setResponder { _ in (200, incompatibleMinVersionData) }
    let afterIncompat = await manager.refreshIfDue(force: true)
    #expect(afterIncompat.activeBundleVersion == "2026.11.28-bundled")
    #expect(afterIncompat.activeRuntimeFlags.disabledSiteRuleIds.isEmpty)
    #expect(afterIncompat.lastRejectionReason == .incompatibleMinVersion)

    // Signed bundle with upgrade_policy == .force surfaces FORCE while keeping previous rule bundle
    let forceData = try makeSignedBundleData(
      privateKey: trustedKey, bundleVersion: "2026.12.04-force",
      minSupportedVersion: "2.0.0", recommendedVersion: "2.1.0", upgradePolicy: .force)
    await transport.setResponder { _ in (200, forceData) }
    let afterForce = await manager.refreshIfDue(force: true)
    #expect(afterForce.upgradePolicy == .force)
    #expect(afterForce.minSupportedVersion == "2.0.0")
    #expect(afterForce.activeBundleVersion == "2026.11.28-bundled")
  }

  @Test @MainActor func `testRegionMismatchDialogPresentsRegisterNowAndConfirmButtonsOnly`()
    async throws
  {
    #expect(RegionMismatchAlertCopy.title == "账号区域不匹配")
    #expect(
      RegionMismatchAlertCopy.message
        == "您的账号注册于其他国家/地区，当前版本仅支持本区账号，请立即注册新账号或确认返回。")
    #expect(RegionMismatchAlertCopy.buttonTitles == ["立即注册", "确认"])

    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_region_mismatch_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .globalRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let mismatchJson =
      #"{"error_code":"REGION_MISMATCH","message":"Storefront CN rejected","trace_id":"trc_1"}"#
    let clients = StubConvergedClients()
    clients.api.reply(Operations.AuthEmailCodeSend.self, status: 403, json: mismatchJson)
    clients.api.reply(Operations.AuthApple.self, status: 403, json: mismatchJson)

    let authenticator = BffAccountAuthenticator(
      config: makeLocalBffConfig(region: .globalRegion), transport: NoNetworkTransport(),
      clients: clients, sessionStore: sessionStore, signer: signer, postStore: postStore,
      epochMsProvider: { 1_764_300_000_000 },
      storefrontReader: StaticStorefrontReader(code: "CHN"))

    let viewModel = SignInViewModel(
      authenticator: authenticator, epochMsProvider: { 1_764_300_000_000 })
    viewModel.email = "cn_user@example.com"
    await viewModel.requestCode()

    // Request payload carries storefront_country_code="CHN" and hits ConvergedApiRoute.authEmailCodeSend
    let sent = clients.api.inputs(of: Operations.AuthEmailCodeSend.self)
    #expect(sent.count == 1)
    let sentInput = try #require(sent.first)
    guard case .json(let sentBody) = sentInput.body else {
      Issue.record("expected a JSON body")
      return
    }
    #expect(sentBody.storefrontCountryCode == "CHN")
    #expect(clients.requests.first == .init(region: .globalRegion, accessToken: nil, signed: false))

    // Alert is presented with no inline error
    #expect(viewModel.isRegionMismatchAlertPresented == true)
    #expect(viewModel.error == nil)

    // Tapping 「立即注册」 dismisses dialog and resets form to fresh registration flow
    viewModel.handleRegionMismatchRegisterNow()
    #expect(viewModel.isRegionMismatchAlertPresented == false)
    #expect(viewModel.email.isEmpty)
    #expect(viewModel.code.isEmpty)

    // Apple sign-in mismatch also triggers alert, and 「确认」 dismisses dialog cleanly
    await viewModel.finishApple(
      .granted(
        AppleSignInCredential(
          identityToken: Data("id_tok".utf8), authorizationCode: Data("auth_code".utf8))))
    #expect(viewModel.isRegionMismatchAlertPresented == true)
    viewModel.handleRegionMismatchConfirm()
    #expect(viewModel.isRegionMismatchAlertPresented == false)
    #expect(await authenticator.currentPhase() == .signedOut)
  }

  @Test func `testRevokedSessionRefreshFailureTriggersFullSignOutCleanupAndBanner`() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_refresh_revoked_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .globalRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let siteSessions = StubSiteSessions(sites: [
      SiteSessionSummary(domain: "reddit.com", lastSignedInEpochMs: 1_764_200_000_000)
    ])
    let localEraseCounter = OSAllocatedUnfairLock(initialState: 0)
    let capturedNotice = OSAllocatedUnfairLock<String?>(initialState: nil)

    let initialSession = StoredBffSession(
      accountId: "usr_refresh_1", displayName: "r***", homeRegion: .globalRegion, tier: .plus,
      accessToken: "pcr_at_initial_token_0001", hmacSigningKey: "hmac_initial_key_00000001",
      signInMethod: .email, accountIdentifier: "r@example.com", remainingMc: 5000,
      supportCode: "SUP-ABCD-123")
    try await sessionStore.saveSession(initialSession)

    let savedPost = CanonicalPost(
      postId: "post_local_secret", sourceUrl: "https://reddit.com/r/swift/1",
      sourceDomain: "reddit.com", clientCacheDomain: .privateDomain, detectedSourceLang: "en-US",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
          rawText: "Private cached post before session revocation.")
      ])
    try await postStore.savePost(savedPost, nowEpochMs: 1_764_300_000_000)

    let refreshedOutcomeJson = """
      {
        "account": {
          "account_id": "usr_refresh_1",
          "support_code": "SUP-ABCD-123",
          "display_name": "r***",
          "home_region": "Global-Region",
          "tier": "PRO",
          "remaining_mc": 8000,
          "granted_mc": 10000,
          "remaining_quota_pct": 80,
          "quota_reset_at_epoch_ms": 1767225600000
        },
        "session": {
          "access_token": "pcr_at_rotated_token_0002",
          "home_region": "Global-Region",
          "hmac_signing_key": "hmac_rotated_key_00000002"
        }
      }
      """
    let clients = StubConvergedClients()
    clients.api.reply(Operations.AuthRefresh.self, json: refreshedOutcomeJson)

    let authenticator = BffAccountAuthenticator(
      config: makeLocalBffConfig(region: .globalRegion), transport: NoNetworkTransport(),
      clients: clients, sessionStore: sessionStore, signer: signer, postStore: postStore,
      epochMsProvider: { 1_764_300_000_000 }, siteSessions: siteSessions,
      onEraseLocalState: { localEraseCounter.withLock { $0 += 1 } },
      onSessionExpired: { notice in capturedNotice.withLock { $0 = notice } })

    // 1. Active refresh succeeds, hits ConvergedApiRoute.authRefresh, and rotates credentials
    let refreshed = await authenticator.refreshSessionIfNeeded()
    #expect(refreshed == true)
    #expect(await sessionStore.currentAccessToken() == "pcr_at_rotated_token_0002")
    #expect(clients.api.callCount(of: Operations.AuthRefresh.self) == 1)
    #expect(
      clients.requests.first
        == .init(region: .globalRegion, accessToken: "pcr_at_initial_token_0001", signed: false))

    // 2. Revoked refresh returns 401 AUTH_REVOKED -> triggers full signOut cleanup + banner notice
    clients.api.reply(
      Operations.AuthRefresh.self, status: 401,
      json: #"{"error_code":"AUTH_REVOKED","message":"Session revoked","trace_id":"trc_rev"}"#)
    clients.api.reply(Operations.AuthLogout.self, json: #"{"logged_out":true}"#)

    let refreshAfterRevoke = await authenticator.refreshSessionIfNeeded()
    #expect(refreshAfterRevoke == false)
    #expect(await authenticator.currentPhase() == .signedOut)
    #expect(await sessionStore.loadSession() == nil)
    #expect(await siteSessions.signedOutDomains == ["reddit.com"])
    #expect(localEraseCounter.withLock { $0 } == 1)
    #expect(await authenticator.sessionExpiredNotice == "登录已失效，请重新登录")
    #expect(capturedNotice.withLock { $0 } == "登录已失效，请重新登录")
    let postAfterShred = try? await postStore.loadPost(postId: "post_local_secret")
    #expect(postAfterShred == nil)
  }
}
