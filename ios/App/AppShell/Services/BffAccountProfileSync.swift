import ConvergedAPI
import Foundation
import SharedKit

/// Synchronizes account summary, language preferences, and director preferences between iOS and BFF.
actor BffAccountProfileSync {
  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let playbackEngine: PlaybackEngine?

  init(
    config: BffRuntimeConfig,
    transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore,
    playbackEngine: PlaybackEngine? = nil
  ) {
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.playbackEngine = playbackEngine
  }

  func fetchRemoteProfile() async -> RemoteAccountProfileSnapshot? {
    guard
      let client = await makeConvergedAPIClient(
        config: config, transport: transport, sessionStore: sessionStore),
      case .ok(let success) = try? await client.accountMe(),
      let decoded = try? success.body.json
    else {
      return nil
    }
    return await applyDecodedProfile(decoded)
  }

  func pushPreferences(
    targetLanguageCode: String,
    passthroughLanguageCodes: Set<String>,
    perPostOverride: PerPostOverride = .auto,
    directorPreferences: DirectorPreferences
  ) async {
    let validTarget = TargetLanguageCode(rawValue: targetLanguageCode) ?? .zhCn
    let validPassthrough = passthroughLanguageCodes.compactMap {
      TargetLanguageCode(rawValue: $0)
    }.sorted { $0.rawValue < $1.rawValue }
    guard
      let body = Components.Schemas.UpdateAccountPreferencesRequest(
        target: validTarget, passthrough: validPassthrough, perPostOverride: perPostOverride,
        director: directorPreferences),
      let client = await makeConvergedAPIClient(
        config: config, transport: transport, sessionStore: sessionStore)
    else { return }
    _ = try? await client.accountPreferences(body: .json(body))
  }

  func applyEngineLanguagePreferences(
    targetLanguageCode: String,
    passthroughLanguageCodes: Set<String>,
    perPostOverride: PerPostOverride = .auto
  ) async {
    guard let playbackEngine else { return }
    let target = TargetLanguageCode(rawValue: targetLanguageCode) ?? .zhCn
    let passthrough = passthroughLanguageCodes.compactMap { TargetLanguageCode(rawValue: $0) }
    await playbackEngine.configureLanguagePreferences(
      LanguagePreferences(
        targetLang: target,
        passthroughLangs: passthrough,
        perPostOverride: perPostOverride
      )
    )
  }

  private func applyDecodedProfile(_ decoded: Components.Schemas.AccountMeResponse) async
    -> RemoteAccountProfileSnapshot
  {
    let existing = await sessionStore.loadSession()
    let remainingMc = max(0, decoded.account.remainingMc)
    let summary = AccountSummary(
      displayName: decoded.account.displayName,
      homeRegion: decoded.account.domainHomeRegion,
      tier: decoded.account.domainTier,
      signInMethod: existing?.signInMethod ?? .email,
      accountIdentifier: existing?.accountIdentifier,
      remainingMc: remainingMc,
      supportCode: decoded.account.supportCode ?? existing?.supportCode
    )
    await sessionStore.updateAccountProfile(
      displayName: summary.displayName,
      tier: summary.tier,
      homeRegion: summary.homeRegion,
      remainingMc: remainingMc,
      supportCode: summary.supportCode
    )
    let languagePrefs = decoded.iosPrefs?.languagePrefs
    if let languagePrefs, let playbackEngine {
      await playbackEngine.configureLanguagePreferences(languagePrefs.toAudioLanguagePreferences())
    }
    return RemoteAccountProfileSnapshot(
      summary: summary,
      remainingMc: remainingMc,
      remainingQuotaPct: decoded.account.resolvedRemainingQuotaPct,
      quotaResetAtEpochMs: decoded.account.quotaResetAtEpochMs.map(Int64.init),
      quotaReferenceRates: decoded.quotaReferenceRates?.map { $0.toDisplay() } ?? [],
      targetLanguageCode: languagePrefs?.targetLang.rawValue,
      passthroughLanguageCodes: languagePrefs.map { Set($0.passthroughLangs.map(\.rawValue)) },
      perPostOverride: languagePrefs.flatMap {
        PerPostOverride(rawValue: $0.perPostOverride.rawValue)
      },
      directorPreferences: decoded.iosPrefs?.directorPrefs?.toDirectorPreferences()
    )
  }
}
