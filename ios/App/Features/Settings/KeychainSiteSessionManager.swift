import Foundation
import SharedKit

/// Site logins stored only through the Keychain protocol: one secret per site plus a small index.
/// Nothing here touches a database, user defaults or a shared container.
actor KeychainSiteSessionManager: SiteSessionManaging {
  private static let indexKey = "site.index"
  private let keychain: any KeychainStoring
  private var continuations: [UUID: AsyncStream<[SiteSessionSummary]>.Continuation] = [:]

  init(keychain: any KeychainStoring) { self.keychain = keychain }

  func signedInSites() async -> [SiteSessionSummary] {
    (try? await loadIndex()) ?? []
  }

  nonisolated func siteUpdates() -> AsyncStream<[SiteSessionSummary]> {
    let (stream, continuation) = AsyncStream<[SiteSessionSummary]>.makeStream()
    Task { await self.register(continuation) }
    return stream
  }

  func storeSiteLogin(domain: String, cookiePayload: Data, nowEpochMs: Int64)
    async throws(StorageSecurityError)
  {
    try await keychain.saveSecret(cookiePayload, accountKey: Self.cookieKey(domain))
    var sites = try await loadIndex().filter { $0.domain != domain }
    sites.append(SiteSessionSummary(domain: domain, lastSignedInEpochMs: nowEpochMs))
    try await saveIndex(sites)
  }

  func signOutOfSite(domain: String) async throws(StorageSecurityError) {
    try await keychain.deleteSecret(accountKey: Self.cookieKey(domain))
    try await saveIndex(try await loadIndex().filter { $0.domain != domain })
  }

  static func cookieKey(_ domain: String) -> String { "cookie.\(domain)" }

  private func register(_ continuation: AsyncStream<[SiteSessionSummary]>.Continuation) {
    continuations[UUID()] = continuation
  }

  private func loadIndex() async throws(StorageSecurityError) -> [SiteSessionSummary] {
    guard let data = try await keychain.loadSecret(accountKey: Self.indexKey),
      let entries = try? JSONDecoder().decode([IndexEntry].self, from: data)
    else { return [] }
    return entries.map {
      SiteSessionSummary(domain: $0.domain, lastSignedInEpochMs: $0.lastSignedInEpochMs)
    }
  }

  private func saveIndex(_ sites: [SiteSessionSummary]) async throws(StorageSecurityError) {
    let entries = sites.map {
      IndexEntry(domain: $0.domain, lastSignedInEpochMs: $0.lastSignedInEpochMs)
    }
    guard let data = try? JSONEncoder().encode(entries) else { throw .ioFailure(reason: "index") }
    try await keychain.saveSecret(data, accountKey: Self.indexKey)
    for continuation in continuations.values { continuation.yield(sites) }
  }

  private struct IndexEntry: Codable {
    let domain: String
    let lastSignedInEpochMs: Int64
  }
}
