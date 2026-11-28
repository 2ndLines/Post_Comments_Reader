import Foundation
import SharedKit

/// Lightweight file-backed storage for an unauthenticated share intent in the App Group container.
/// Used by both the Share Extension (to persist a URL when signed out) and the Main App (to consume or discard it).
public struct SharedPendingShareIntentStorage: Sendable {
  public static let appGroupIdentifier = "group.com.pcr.shared"
  public static let fileName = "pending_share_intent.json"

  public let directory: URL

  private struct StoredRecord: Codable, Sendable {
    let url: String
    let receivedAtEpochMs: Int64
  }

  public init(directory: URL? = nil) {
    self.directory = directory ?? Self.defaultDirectory()
  }

  public static func defaultDirectory() -> URL {
    if let shared = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroupIdentifier
    ) {
      return shared
    }
    let root =
      FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    return root.appendingPathComponent("PostCommentsReader/SharedPendingIntent", isDirectory: true)
  }

  private var fileURL: URL {
    directory.appendingPathComponent(Self.fileName)
  }

  public func save(url: URL, receivedAtEpochMs: Int64) {
    guard Self.isValidHTTPURL(url) else { return }
    let fileManager = FileManager.default
    try? fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    let record = StoredRecord(url: url.absoluteString, receivedAtEpochMs: receivedAtEpochMs)
    guard let data = try? JSONEncoder().encode(record) else { return }
    do {
      try data.write(
        to: fileURL,
        options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
      )
    } catch {
      try? data.write(to: fileURL, options: [.atomic])
    }
  }

  public func load() -> PendingShareIntent? {
    guard let data = try? Data(contentsOf: fileURL),
      let record = try? JSONDecoder().decode(StoredRecord.self, from: data),
      let url = URL(string: record.url),
      Self.isValidHTTPURL(url)
    else { return nil }
    return PendingShareIntent(url: url, receivedAtEpochMs: record.receivedAtEpochMs)
  }

  public func clear() {
    try? FileManager.default.removeItem(at: fileURL)
  }

  private static func isValidHTTPURL(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
      let host = url.host, !host.isEmpty
    else { return false }
    return true
  }
}
