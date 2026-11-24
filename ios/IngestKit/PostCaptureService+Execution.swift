import Foundation
import ShareExtensionCore
import SharedKit
import os

extension PostCaptureService {
  public func ingestSharedInboxEnvelopes() async -> [PostCaptureEntry] {
    guard let inboxConsumer else { return [] }
    let importedPosts = (try? await inboxConsumer.consumeInboxEnvelopes()) ?? []
    var entries: [PostCaptureEntry] = []
    for post in importedPosts {
      let title = PostCaptureMapper.extractDisplayTitle(from: post)
      await onPostPersisted?(post, title)
      let record = CaptureRecord(
        id: post.postId,
        url: URL(string: post.sourceUrl) ?? URL(fileURLWithPath: "/"),
        origin: .shareHandoff,
        sourceDomain: post.sourceDomain,
        title: title,
        status: .ready(postId: post.postId)
      )
      recordsById[record.id] = record
      if !recordOrder.contains(record.id) { recordOrder.append(record.id) }
      entries.append(record.entry)
    }
    let deferred = await inboxConsumer.pendingDeferredTasks()
    for task in deferred where !recordsById.values.contains(where: { $0.url == task.url }) {
      if let entry = try? await submitLink(task.url, origin: .shareHandoff) {
        entries.append(entry)
      }
    }
    emitSnapshot()
    return entries
  }

  func processCapture(id: String) async {
    guard let record = recordsById[id] else { return }
    let classification = publicPolicy.classify(domain: record.sourceDomain)
    if classification == .publicAllowlisted {
      await processPublicCapture(record)
    } else {
      await processSiteGatedCapture(record)
    }
  }

  private func processPublicCapture(_ record: CaptureRecord) async {
    if !isForegroundScreenActive && !isBackgroundAudioPlaybackActive {
      updateStatus(id: record.id, status: .awaitingForegroundCapture(domain: record.sourceDomain))
      return
    }
    updateStatus(id: record.id, status: .fetching)
    if await tryNativeHttpCapture(record) { return }
    if isForegroundScreenActive {
      await processSiteGatedCapture(record)
    } else {
      updateStatus(id: record.id, status: .awaitingForegroundCapture(domain: record.sourceDomain))
    }
  }

  private func processSiteGatedCapture(_ record: CaptureRecord) async {
    guard isForegroundScreenActive else {
      updateStatus(id: record.id, status: .awaitingForegroundCapture(domain: record.sourceDomain))
      return
    }
    let hasSiteCookie = await hasStoredSiteCookie(domain: record.sourceDomain)
    if hasSiteCookie {
      await runWebKitCapture(id: record.id)
    } else {
      updateStatus(id: record.id, status: .awaitingSiteLogin(domain: record.sourceDomain))
    }
  }

  private func tryNativeHttpCapture(_ record: CaptureRecord) async -> Bool {
    do {
      let response = try await httpClient.fetch(url: record.url)
      guard (200...299).contains(response.statusCode),
        let html = PostCaptureMapper.decodeHTML(response.body)
      else {
        return false
      }
      let cacheDomain = publicPolicy.resolveEffectiveCacheDomain(
        for: response.finalTicket.originalHost,
        usedCredentials: false
      )
      let post = domExtractor.extractPost(
        rawHTML: html,
        sourceURL: response.finalTicket.originalURL,
        clientCacheDomain: cacheDomain,
        config: config
      )
      try await persistAndMarkReady(id: record.id, post: post)
      return true
    } catch {
      Self.logger.notice("Native capture deferred for id=\(record.id, privacy: .public)")
      return false
    }
  }

  func runWebKitCapture(id: String) async {
    guard isForegroundScreenActive, let record = recordsById[id] else { return }
    updateStatus(id: id, status: .fetching)
    do {
      let post = try await webKitExtractor.extractSinglePost(
        url: record.url, sourceDomain: record.sourceDomain)
      try await persistAndMarkReady(id: id, post: post)
    } catch {
      if isForegroundScreenActive {
        updateStatus(id: id, status: .failed(.siteLoginRejected))
      } else {
        updateStatus(id: id, status: .awaitingForegroundCapture(domain: record.sourceDomain))
      }
    }
  }

  func resumeForegroundDeferredCaptures() async {
    let deferredIds = recordOrder.filter { id in
      guard let status = recordsById[id]?.status else { return false }
      if case .awaitingForegroundCapture = status { return true }
      return false
    }
    for captureId in deferredIds.prefix(config.nPrePosts) {
      await processCapture(id: captureId)
    }
  }

  func runBackgroundNativePrefetch() async {
    let publicDeferredIds = recordOrder.filter { id in
      guard let record = recordsById[id] else { return false }
      guard publicPolicy.classify(domain: record.sourceDomain) == .publicAllowlisted else {
        return false
      }
      switch record.status {
      case .queued, .awaitingForegroundCapture: return true
      default: return false
      }
    }
    for captureId in publicDeferredIds.prefix(config.nPrePosts) where !isForegroundScreenActive {
      guard isBackgroundAudioPlaybackActive, let record = recordsById[captureId] else { break }
      await processPublicCapture(record)
    }
  }

  private func persistAndMarkReady(id: String, post: CanonicalPost) async throws {
    let title = PostCaptureMapper.extractDisplayTitle(from: post)
    try await postStore.savePost(post, nowEpochMs: clock.nowEpochMs())
    await onPostPersisted?(post, title)
    guard var record = recordsById[id] else { return }
    record.title = title
    record.status = .ready(postId: post.postId)
    recordsById[id] = record
    emitSnapshot()
  }

  private func hasStoredSiteCookie(domain: String) async -> Bool {
    let key = "cookie.\(PublicSourcePolicy.normalizeHost(domain))"
    guard let data = try? await keychain.loadSecret(accountKey: key) else { return false }
    return !data.isEmpty
  }

  func updateStatus(id: String, status: PostCaptureStatus) {
    guard var record = recordsById[id] else { return }
    record.status = status
    recordsById[id] = record
    emitSnapshot()
  }

  func registerContinuation(
    _ id: UUID,
    _ continuation: AsyncStream<[PostCaptureEntry]>.Continuation
  ) {
    continuations[id] = continuation
    continuation.yield(recordOrder.compactMap { recordsById[$0]?.entry })
  }

  func removeContinuation(_ id: UUID) {
    continuations.removeValue(forKey: id)
  }

  func emitSnapshot() {
    let snapshot = recordOrder.compactMap { recordsById[$0]?.entry }
    for continuation in continuations.values {
      continuation.yield(snapshot)
    }
  }
}
