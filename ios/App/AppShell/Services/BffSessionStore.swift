import Foundation
import SharedKit

/// Persisted BFF account session stored exclusively in the Main-App Keychain.
struct StoredBffSession: Codable, Sendable, Equatable, CustomStringConvertible,
  CustomDebugStringConvertible
{
  let accountId: String
  let displayName: String
  let homeRegion: RegionCode
  let tier: SubscriptionTier
  let accessToken: String
  let hmacSigningKey: String
  let signInMethod: AccountSignInMethod?
  let accountIdentifier: String?
  let remainingMc: Int?
  let supportCode: String?

  init(
    accountId: String,
    displayName: String,
    homeRegion: RegionCode,
    tier: SubscriptionTier,
    accessToken: String,
    hmacSigningKey: String,
    signInMethod: AccountSignInMethod? = .email,
    accountIdentifier: String? = nil,
    remainingMc: Int? = nil,
    supportCode: String? = nil
  ) {
    self.accountId = accountId
    self.displayName = displayName
    self.homeRegion = homeRegion
    self.tier = tier
    self.accessToken = accessToken
    self.hmacSigningKey = hmacSigningKey
    self.signInMethod = signInMethod
    self.accountIdentifier = accountIdentifier
    self.remainingMc = remainingMc
    self.supportCode = supportCode
  }

  var summary: AccountSummary {
    AccountSummary(
      displayName: displayName,
      homeRegion: homeRegion,
      tier: tier,
      signInMethod: signInMethod ?? .email,
      accountIdentifier: accountIdentifier,
      remainingMc: remainingMc ?? 0,
      supportCode: supportCode
    )
  }

  var description: String { "StoredBffSession(region: \(homeRegion.rawValue), <redacted>)" }
  var debugDescription: String { description }
}

/// Actor-isolated Keychain-backed session store supplying live Bearer tokens and HMAC signing keys.
actor BffSessionStore: AccessTokenProviding, HmacSigningKeyProviding {
  static let sessionAccountKey = "bff.session.v1"

  private let keychain: any KeychainStoring
  private let defaultRegion: RegionCode
  private var cachedSession: StoredBffSession?
  private var hasLoadedFromKeychain = false

  init(keychain: any KeychainStoring, defaultRegion: RegionCode = .cnRegion) {
    self.keychain = keychain
    self.defaultRegion = defaultRegion
  }

  func loadSession() async -> StoredBffSession? {
    if hasLoadedFromKeychain {
      return cachedSession
    }
    hasLoadedFromKeychain = true
    guard let raw = try? await keychain.loadSecret(accountKey: Self.sessionAccountKey),
      let decoded = try? JSONDecoder().decode(StoredBffSession.self, from: raw)
    else {
      cachedSession = nil
      return nil
    }
    cachedSession = decoded
    return decoded
  }

  func saveSession(_ session: StoredBffSession) async throws(StorageSecurityError) {
    guard let encoded = try? JSONEncoder().encode(session) else {
      throw .ioFailure(reason: "session-encode")
    }
    try await keychain.saveSecret(encoded, accountKey: Self.sessionAccountKey)
    cachedSession = session
    hasLoadedFromKeychain = true
  }

  func updateTier(_ tier: SubscriptionTier) async {
    guard let current = await loadSession(), current.tier != tier else { return }
    await updateAccountProfile(
      displayName: current.displayName,
      tier: tier,
      homeRegion: current.homeRegion,
      remainingMc: current.remainingMc,
      supportCode: current.supportCode
    )
  }

  func updateAccountProfile(
    displayName: String,
    tier: SubscriptionTier,
    homeRegion: RegionCode,
    remainingMc: Int? = nil,
    supportCode: String? = nil
  ) async {
    guard let current = await loadSession() else { return }
    let nextRemainingMc = remainingMc ?? current.remainingMc
    let nextSupportCode = supportCode ?? current.supportCode
    guard
      current.displayName != displayName || current.tier != tier
        || current.homeRegion != homeRegion || current.remainingMc != nextRemainingMc
        || current.supportCode != nextSupportCode
    else { return }
    let updated = StoredBffSession(
      accountId: current.accountId,
      displayName: displayName,
      homeRegion: homeRegion,
      tier: tier,
      accessToken: current.accessToken,
      hmacSigningKey: current.hmacSigningKey,
      signInMethod: current.signInMethod,
      accountIdentifier: current.accountIdentifier,
      remainingMc: nextRemainingMc,
      supportCode: nextSupportCode
    )
    try? await saveSession(updated)
  }

  func invalidateCache() {
    cachedSession = nil
    hasLoadedFromKeychain = false
  }

  func clearSession() async {
    cachedSession = nil
    hasLoadedFromKeychain = false
    try? await keychain.deleteSecret(accountKey: Self.sessionAccountKey)
  }

  func currentAccountId() async -> String? {
    await loadSession()?.accountId
  }

  func currentRegion() async -> RegionCode {
    await loadSession()?.homeRegion ?? defaultRegion
  }

  func currentAccessToken() async -> String {
    await loadSession()?.accessToken ?? ""
  }

  func currentSigningKeyData() async -> Data {
    Data((await loadSession()?.hmacSigningKey ?? "").utf8)
  }
}
