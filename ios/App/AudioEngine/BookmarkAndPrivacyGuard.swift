import CryptoKit
import Foundation
import MediaPlayer
import SharedKit

public struct PlaybackBookmark: Codable, Sendable, Equatable {
  public let bookmarkId: String
  public let postId: String
  public let unitId: String
  public let chapterId: String
  public let offsetMs: Int
  public let createdAtEpochMs: Int64

  enum CodingKeys: String, CodingKey {
    case bookmarkId = "bookmark_id"
    case postId = "post_id"
    case unitId = "unit_id"
    case chapterId = "chapter_id"
    case offsetMs = "offset_ms"
    case createdAtEpochMs = "created_at_epoch_ms"
  }
}

public protocol BookmarkPersisting: Sendable {
  func saveBookmark(_ bookmark: PlaybackBookmark) async throws
  func loadBookmarks(postId: String) async throws -> [PlaybackBookmark]
  func deleteAllBookmarks() async throws
}

/// AES-256-GCM encrypted bookmark persistence aligned with .completeUntilFirstUserAuthentication.
public actor FileEncryptedBookmarkStore: BookmarkPersisting {
  private static let keyAccount = "bookmarks.dek.v1"
  private let directory: URL
  private let keychain: any KeychainStoring
  private var inMemoryIndex: [PlaybackBookmark] = []
  private var hasLoadedFromDisk = false

  public init(directory: URL, keychain: any KeychainStoring) throws(StorageSecurityError) {
    self.directory = directory
    self.keychain = keychain
    do {
      try FileManager.default.createDirectory(
        at: directory,
        withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
      )
      var mutable = directory
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try mutable.setResourceValues(values)
    } catch {
      throw .ioFailure(reason: "Failed to configure bookmark directory")
    }
  }

  public func saveBookmark(_ bookmark: PlaybackBookmark) async throws {
    await loadFromDiskIfNeeded()
    inMemoryIndex.append(bookmark)
    let key = try await obtainOrCreateKey()
    let encoded = try JSONEncoder().encode(inMemoryIndex)
    let sealed = try AES.GCM.seal(encoded, using: key)
    guard let combined = sealed.combined else {
      throw StorageSecurityError.ioFailure(reason: "Failed to seal bookmarks")
    }
    let fileUrl = directory.appendingPathComponent("bookmarks.enc")
    try combined.write(
      to: fileUrl, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  public func loadBookmarks(postId: String) async throws -> [PlaybackBookmark] {
    await loadFromDiskIfNeeded()
    return inMemoryIndex.filter { $0.postId == postId }
  }

  public func deleteAllBookmarks() async throws {
    inMemoryIndex.removeAll()
    hasLoadedFromDisk = true
    try await keychain.deleteSecret(accountKey: Self.keyAccount)
    let fileUrl = directory.appendingPathComponent("bookmarks.enc")
    try? FileManager.default.removeItem(at: fileUrl)
  }

  private func loadFromDiskIfNeeded() async {
    guard !hasLoadedFromDisk else { return }
    hasLoadedFromDisk = true
    let fileUrl = directory.appendingPathComponent("bookmarks.enc")
    guard FileManager.default.fileExists(atPath: fileUrl.path),
      let keyRaw = try? await keychain.loadSecret(accountKey: Self.keyAccount),
      let encrypted = try? Data(contentsOf: fileUrl),
      let box = try? AES.GCM.SealedBox(combined: encrypted),
      let plaintext = try? AES.GCM.open(box, using: SymmetricKey(data: keyRaw)),
      let decoded = try? JSONDecoder().decode([PlaybackBookmark].self, from: plaintext)
    else {
      return
    }
    inMemoryIndex = decoded
  }

  private func obtainOrCreateKey() async throws(StorageSecurityError) -> SymmetricKey {
    if let existing = try await keychain.loadSecret(accountKey: Self.keyAccount) {
      return SymmetricKey(data: existing)
    }
    let key = SymmetricKey(size: .bits256)
    try await keychain.saveSecret(key.withUnsafeBytes { Data($0) }, accountKey: Self.keyAccount)
    return key
  }
}

public struct SensitiveNowPlayingSource: Sendable, Equatable {
  public let postId: String
  public let postTitle: String
  public let authorLabel: String
  public let chapterTitle: String
  public let subtitleSnippet: String?
  public let hasArtwork: Bool
  public let elapsedSec: Double
  public let durationSec: Double
  public let playbackRate: Double

  public init(
    postId: String,
    postTitle: String,
    authorLabel: String,
    chapterTitle: String,
    subtitleSnippet: String?,
    hasArtwork: Bool,
    elapsedSec: Double,
    durationSec: Double,
    playbackRate: Double
  ) {
    self.postId = postId
    self.postTitle = postTitle
    self.authorLabel = authorLabel
    self.chapterTitle = chapterTitle
    self.subtitleSnippet = subtitleSnippet
    self.hasArtwork = hasArtwork
    self.elapsedSec = elapsedSec
    self.durationSec = durationSec
    self.playbackRate = playbackRate
  }
}

public struct NowPlayingMetadata: Sendable, Equatable {
  public let title: String
  public let artist: String?
  public let chapterTitle: String?
  public let subtitleSnippet: String?
  public let hasArtwork: Bool
  public let elapsedSec: Double
  public let durationSec: Double
  public let playbackRate: Double
}

public protocol NowPlayingInfoPublishing: Sendable {
  func publish(_ metadata: NowPlayingMetadata) async
}

public struct SystemNowPlayingPublisher: NowPlayingInfoPublishing {
  public init() {}

  @MainActor
  public func publish(_ metadata: NowPlayingMetadata) async {
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: metadata.title,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: metadata.elapsedSec,
      MPMediaItemPropertyPlaybackDuration: metadata.durationSec,
      MPNowPlayingInfoPropertyPlaybackRate: metadata.playbackRate,
    ]
    if let artist = metadata.artist {
      info[MPMediaItemPropertyArtist] = artist
    }
    if let chapter = metadata.chapterTitle {
      info[MPMediaItemPropertyAlbumTitle] = chapter
    }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }
}

/// Lock-screen & CarPlay metadata privacy filter (SDD v2.6 Section 7.2).
/// Erases post title, author, artwork, and subtitles when privacy mode is enabled.
public actor LockScreenPrivacyGuard {
  private let publisher: any NowPlayingInfoPublishing

  public init(publisher: any NowPlayingInfoPublishing = SystemNowPlayingPublisher()) {
    self.publisher = publisher
  }

  public func publish(source: SensitiveNowPlayingSource, isPrivacyEnabled: Bool) async {
    let filtered = Self.filterMetadata(source: source, isPrivacyEnabled: isPrivacyEnabled)
    await publisher.publish(filtered)
  }

  public static func filterMetadata(
    source: SensitiveNowPlayingSource,
    isPrivacyEnabled: Bool
  ) -> NowPlayingMetadata {
    if isPrivacyEnabled {
      return NowPlayingMetadata(
        title: "私密收听中",
        artist: nil,
        chapterTitle: nil,
        subtitleSnippet: nil,
        hasArtwork: false,
        elapsedSec: source.elapsedSec,
        durationSec: source.durationSec,
        playbackRate: source.playbackRate
      )
    }
    return NowPlayingMetadata(
      title: source.postTitle,
      artist: source.authorLabel,
      chapterTitle: source.chapterTitle,
      subtitleSnippet: source.subtitleSnippet,
      hasArtwork: source.hasArtwork,
      elapsedSec: source.elapsedSec,
      durationSec: source.durationSec,
      playbackRate: source.playbackRate
    )
  }

  public static func shouldRenderTranscriptCards(
    isAppForeground: Bool,
    isDeviceUnlocked: Bool
  ) -> Bool {
    isAppForeground && isDeviceUnlocked
  }
}
