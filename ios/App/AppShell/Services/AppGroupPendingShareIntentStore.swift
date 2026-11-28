import Foundation
import ShareExtensionCore
import SharedKit

typealias PendingShareIntentStoring = PendingShareIntentHandling

/// App-Group-backed pending share intent store surviving cold starts between ShareExtension and Main App.
actor AppGroupPendingShareIntentStore: PendingShareIntentStoring {
  static let timeToLiveSec = 600
  private let storage: SharedPendingShareIntentStorage

  init(directory: URL? = nil) {
    self.storage = SharedPendingShareIntentStorage(directory: directory)
  }

  func holdUntilSignedIn(_ intent: PendingShareIntent) async {
    storage.save(url: intent.url, receivedAtEpochMs: intent.receivedAtEpochMs)
  }

  func resolveAfterSignIn(nowEpochMs: Int64) async -> PendingShareIntent? {
    defer { storage.clear() }
    guard let intent = storage.load(),
      !intent.isExpired(nowEpochMs: nowEpochMs, timeToLiveSec: Self.timeToLiveSec)
    else { return nil }
    return intent
  }

  func discard() async {
    storage.clear()
  }
}
