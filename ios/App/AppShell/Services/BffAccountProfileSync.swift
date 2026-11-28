import Foundation
import SharedKit

/// Synchronizes account summary, language preferences, and director preferences between iOS and BFF.
actor BffAccountProfileSync {
  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let playbackEngine: PlaybackEngine?
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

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
    let token = await sessionStore.currentAccessToken()
    let region = await sessionStore.currentRegion()
    guard !token.isEmpty else { return nil }
    let url = config.makeRouter(for: region).baseURL().appendingPathComponent(
      ConvergedApiRoute.accountMe.relativePath)
    let headers = [
      "Authorization": "Bearer \(token)",
      "Accept": "application/json",
      "X-Region-Code": region.rawValue,
    ]
    guard
      let (status, data) = try? await transport.fetchData(
        url: url, method: "GET", headers: headers, body: nil),
      status == 200,
      let decoded = try? decoder.decode(BffAccountMeFullWire.self, from: data)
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
    let token = await sessionStore.currentAccessToken()
    let region = await sessionStore.currentRegion()
    guard !token.isEmpty else { return }
    let validTarget = TargetLanguageCode(rawValue: targetLanguageCode) ?? .zhCn
    let validPassthrough = passthroughLanguageCodes.compactMap {
      TargetLanguageCode(rawValue: $0)
    }.sorted { $0.rawValue < $1.rawValue }
    let languageWire = BffRemoteLanguagePrefsWire(
      targetLang: validTarget.rawValue,
      passthroughLangs: validPassthrough.map(\.rawValue),
      perPostOverride: perPostOverride.rawValue
    )
    let payload = BffRemoteIosPrefsWire(
      languagePrefs: languageWire,
      directorPrefs: BffRemoteDirectorPrefsWire(from: directorPreferences)
    )
    guard let body = try? encoder.encode(payload) else { return }
    let url = config.makeRouter(for: region).baseURL()
      .appendingPathComponent(ConvergedApiRoute.accountPreferences.relativePath)
    let headers = [
      "Authorization": "Bearer \(token)",
      "Content-Type": "application/json",
      "Accept": "application/json",
      "X-Region-Code": region.rawValue,
    ]
    _ = try? await transport.fetchData(url: url, method: "PATCH", headers: headers, body: body)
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

  private func applyDecodedProfile(_ decoded: BffAccountMeFullWire) async
    -> RemoteAccountProfileSnapshot
  {
    let existing = await sessionStore.loadSession()
    let remainingMc = max(0, decoded.account.remainingMc)
    let summary = AccountSummary(
      displayName: decoded.account.displayName,
      homeRegion: decoded.account.homeRegion,
      tier: decoded.account.tier,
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
    if let langWire = decoded.iosPrefs?.languagePrefs, let playbackEngine {
      await playbackEngine.configureLanguagePreferences(langWire.toAudioLanguagePreferences())
    }
    return RemoteAccountProfileSnapshot(
      summary: summary,
      remainingMc: remainingMc,
      remainingQuotaPct: decoded.account.resolvedRemainingQuotaPct,
      quotaResetAtEpochMs: decoded.account.quotaResetAtEpochMs,
      quotaReferenceRates: decoded.quotaReferenceRates?.map { $0.toDisplay() } ?? [],
      targetLanguageCode: decoded.iosPrefs?.languagePrefs?.targetLang,
      passthroughLanguageCodes: decoded.iosPrefs?.languagePrefs.map { Set($0.passthroughLangs) },
      perPostOverride: decoded.iosPrefs?.languagePrefs.flatMap {
        PerPostOverride(rawValue: $0.perPostOverride)
      },
      directorPreferences: decoded.iosPrefs?.directorPrefs?.toDirectorPreferences()
    )
  }
}
