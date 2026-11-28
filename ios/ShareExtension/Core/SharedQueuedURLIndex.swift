import CryptoKit
import Foundation

/// Privacy-preserving SHA-256 fingerprint index of URLs already queued in the App Group inbox or playlist.
/// Stores only cryptographic hashes (never raw URLs, titles, or credentials) without opening SQLite.
public struct SharedQueuedURLIndex: Sendable {
  public static let fileName = "queued_url_hashes.json"
  private static let maxStoredHashes = 500

  public let directory: URL

  private struct Snapshot: Codable, Sendable {
    var inboxHashes: [String] = []
    var playlistHashes: [String] = []
  }

  public init(directory: URL) {
    self.directory = directory
  }

  private var fileURL: URL {
    directory.appendingPathComponent(Self.fileName)
  }

  public func contains(_ url: URL) -> Bool {
    guard let digest = Self.urlDigest(url) else { return false }
    let snapshot = loadSnapshot()
    return snapshot.inboxHashes.contains(digest) || snapshot.playlistHashes.contains(digest)
  }

  public func recordInboxURL(_ url: URL) {
    guard let digest = Self.urlDigest(url) else { return }
    var snapshot = loadSnapshot()
    if !snapshot.inboxHashes.contains(digest) {
      snapshot.inboxHashes.append(digest)
      if snapshot.inboxHashes.count > Self.maxStoredHashes {
        snapshot.inboxHashes = Array(snapshot.inboxHashes.suffix(Self.maxStoredHashes))
      }
      saveSnapshot(snapshot)
    }
  }

  public func syncPlaylistURLs(_ urls: [URL], clearInbox: Bool = false) {
    var snapshot = loadSnapshot()
    if clearInbox {
      snapshot.inboxHashes = []
    }
    var seen = Set<String>()
    var ordered: [String] = []
    for url in urls {
      if let digest = Self.urlDigest(url), seen.insert(digest).inserted {
        ordered.append(digest)
      }
    }
    snapshot.playlistHashes = Array(ordered.prefix(Self.maxStoredHashes))
    saveSnapshot(snapshot)
  }

  public func clearAll() {
    try? FileManager.default.removeItem(at: fileURL)
  }

  public static func urlDigest(_ url: URL) -> String? {
    guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      let scheme = components.scheme?.lowercased(),
      scheme == "http" || scheme == "https",
      let host = components.host?.lowercased(),
      !host.isEmpty
    else { return nil }
    components.scheme = scheme
    components.host = host
    components.fragment = nil
    if components.path.count > 1, components.path.hasSuffix("/") {
      components.path.removeLast()
    }
    let normalized = components.string ?? url.absoluteString
    let digest = SHA256.hash(data: Data(normalized.utf8))
    return digest.map { String(format: "%02x", $0) }.joined()
  }

  private func loadSnapshot() -> Snapshot {
    guard let data = try? Data(contentsOf: fileURL),
      let decoded = try? JSONDecoder().decode(Snapshot.self, from: data)
    else { return Snapshot() }
    return decoded
  }

  private func saveSnapshot(_ snapshot: Snapshot) {
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    guard let data = try? JSONEncoder().encode(snapshot) else { return }
    do {
      try data.write(
        to: fileURL,
        options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
      )
    } catch {
      try? data.write(to: fileURL, options: [.atomic])
    }
  }
}
