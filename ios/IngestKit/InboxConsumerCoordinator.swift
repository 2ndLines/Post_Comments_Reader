import Darwin
import Foundation
import ShareExtensionCore
import SharedKit

/// Main-App-only Inbox consumer that opens App Groups envelopes with exclusive Keychain private key,
/// imports into encrypted SQLite store, securely wipes consumed/corrupt envelopes, and queues deep grabs.
public actor InboxConsumerCoordinator: IngestionCoordinating {
  private let inboxDirectory: URL
  private let keychain: any KeychainStoring
  private let postStore: any EncryptedPostStoring
  private let webKitExtractor: OnDemandWebKitExtractor
  private let clock: any IngestionClock
  private let privateKeyAccountKey: String
  private let config: IngestionRuntimeConfig

  private var deferredQueue: [PendingGrabTask] = []
  private var totalCorruptedShredded = 0

  public init(
    inboxDirectory: URL,
    keychain: any KeychainStoring,
    postStore: any EncryptedPostStoring,
    webKitExtractor: OnDemandWebKitExtractor,
    clock: any IngestionClock = SystemIngestionClock(),
    privateKeyAccountKey: String = "inbox.ecdh.private.v1",
    config: IngestionRuntimeConfig = IngestionRuntimeConfig()
  ) {
    self.inboxDirectory = inboxDirectory
    self.keychain = keychain
    self.postStore = postStore
    self.webKitExtractor = webKitExtractor
    self.clock = clock
    self.privateKeyAccountKey = privateKeyAccountKey
    self.config = config
  }

  public func pendingDeferredTasks() -> [PendingGrabTask] {
    deferredQueue
  }

  public func corruptedEnvelopesShreddedCount() -> Int {
    totalCorruptedShredded
  }

  public func enqueuePrefetchQueue(_ tasks: [PendingGrabTask]) {
    for task in tasks
    where !deferredQueue.contains(where: { $0.url == task.url }) {
      deferredQueue.append(task)
    }
  }

  public func consumeInboxEnvelopes() async throws -> [CanonicalPost] {
    let fileManager = FileManager.default
    guard fileManager.fileExists(atPath: inboxDirectory.path) else {
      return []
    }
    let items = try fileManager.contentsOfDirectory(
      at: inboxDirectory,
      includingPropertiesForKeys: nil,
      options: [.skipsHiddenFiles]
    )
    let readyFiles = items.filter { url in
      let name = url.lastPathComponent
      return name.hasPrefix("ready_") && name.hasSuffix(".env")
    }.sorted { $0.lastPathComponent < $1.lastPathComponent }

    guard !readyFiles.isEmpty else {
      return []
    }

    guard let privateKeyRaw = try await keychain.loadSecret(accountKey: privateKeyAccountKey)
    else {
      throw StorageSecurityError.encryptionKeyUnavailable
    }

    var importedPosts: [CanonicalPost] = []
    for fileURL in readyFiles {
      if let post = try await processSingleEnvelope(at: fileURL, privateKeyRaw: privateKeyRaw) {
        importedPosts.append(post)
      }
    }
    return importedPosts
  }

  public func processPendingDeepGrabs(maxPosts: Int? = nil) async throws -> [CanonicalPost] {
    let limit = min(maxPosts ?? config.nPrePosts, config.nPrePosts)
    guard limit > 0, !deferredQueue.isEmpty else {
      return []
    }
    let batch = Array(deferredQueue.prefix(limit))
    let urls = batch.map(\.url)
    let extracted = try await webKitExtractor.extractPrefetchBatch(urls: urls)
    let nowMs = clock.nowEpochMs()

    for post in extracted {
      try await postStore.savePost(post, nowEpochMs: nowMs)
    }
    deferredQueue.removeFirst(min(batch.count, deferredQueue.count))
    return extracted
  }

  public func handleDidEnterBackground() async {
    await webKitExtractor.handleDidEnterBackground()
  }

  private func processSingleEnvelope(at fileURL: URL, privateKeyRaw: Data) async throws
    -> CanonicalPost?
  {
    let payload: InboxEnvelopePayload
    do {
      let rawData = try Data(contentsOf: fileURL)
      let sealed = try JSONDecoder().decode(SealedInboxEnvelope.self, from: rawData)
      payload = try InboxEnvelopeCrypto.open(
        envelope: sealed,
        recipientPrivateKeyRaw: privateKeyRaw
      )
    } catch {
      secureEraseFile(at: fileURL)
      totalCorruptedShredded += 1
      return nil
    }

    switch payload {
    case .grabbedPublicPost(let post):
      try await postStore.savePost(post, nowEpochMs: clock.nowEpochMs())
      secureEraseFile(at: fileURL)
      return post

    case .deferredLoginRequiredUrl(let urlString, let sourceDomain):
      if let parsedURL = URL(string: urlString) {
        enqueuePrefetchQueue([PendingGrabTask(url: parsedURL, sourceDomain: sourceDomain)])
      }
      secureEraseFile(at: fileURL)
      return nil
    }
  }

  private func secureEraseFile(at url: URL) {
    let path = url.path
    if let attrs = try? FileManager.default.attributesOfItem(atPath: path),
      let fileSize = attrs[.size] as? Int,
      fileSize > 0
    {
      let fileDescriptor = Darwin.open(path, O_WRONLY)
      if fileDescriptor >= 0 {
        let zeros = Data(count: min(fileSize, 65_536))
        var remaining = fileSize
        while remaining > 0 {
          let chunk = min(remaining, zeros.count)
          _ = zeros.withUnsafeBytes { ptr -> Int in
            guard let base = ptr.baseAddress else { return 0 }
            return Darwin.write(fileDescriptor, base, chunk)
          }
          remaining -= chunk
        }
        _ = Darwin.fsync(fileDescriptor)
        _ = Darwin.close(fileDescriptor)
      }
    }
    try? FileManager.default.removeItem(at: url)
  }
}
