import Foundation
import ShareExtensionCore
import SharedKit

/// Stateless ShareExtension entrypoint (<= 15 MB RAM, zero WebKit/Vision/SQLite/Keychain).
@MainActor
@objc(ShareExtensionEntrypoint)
public final class ShareExtensionEntrypoint: NSObject, @preconcurrency NSExtensionRequestHandling {
  private static let appGroupIdentifier = "group.com.pcr.shared"
  private static let publicKeyFileName = "inbox_public_key.bin"
  private static let inboxFolderName = "Inbox"

  public func beginRequest(with context: NSExtensionContext) {
    let items = context.inputItems.compactMap { $0 as? NSExtensionItem }
    Task { @MainActor in
      if let sharedURL = await Self.extractFirstSharedURL(from: items),
        let containerURL = FileManager.default.containerURL(
          forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier)
      {
        let publicKeyURL = containerURL.appendingPathComponent(Self.publicKeyFileName)
        let inboxDirectory = containerURL.appendingPathComponent(
          Self.inboxFolderName, isDirectory: true)
        let coordinator = ShareExtensionGrabCoordinator(
          publicKeyProvider: FileInboxPublicKeyProvider(publicKeyURL: publicKeyURL),
          inboxDirectory: inboxDirectory
        )
        _ = try? await coordinator.processSharedURL(sharedURL)
      }
      context.completeRequest(returningItems: [], completionHandler: nil)
    }
  }

  private static func extractFirstSharedURL(from items: [NSExtensionItem]) async -> URL? {
    for item in items {
      for provider in item.attachments ?? [] {
        if provider.hasItemConformingToTypeIdentifier("public.url"),
          let url = try? await loadURL(from: provider, typeIdentifier: "public.url")
        {
          return url
        }
        if provider.hasItemConformingToTypeIdentifier("public.plain-text"),
          let url = try? await loadURL(from: provider, typeIdentifier: "public.plain-text")
        {
          return url
        }
      }
    }
    return nil
  }

  private static func loadURL(from provider: NSItemProvider, typeIdentifier: String) async throws
    -> URL?
  {
    try await withCheckedThrowingContinuation { continuation in
      provider.loadItem(forTypeIdentifier: typeIdentifier, options: nil) { loaded, error in
        if let error {
          continuation.resume(throwing: error)
          return
        }
        if let url = loaded as? URL {
          continuation.resume(returning: url)
        } else if let str = loaded as? String,
          let parsed = URL(string: str.trimmingCharacters(in: .whitespacesAndNewlines))
        {
          continuation.resume(returning: parsed)
        } else {
          continuation.resume(returning: nil)
        }
      }
    }
  }
}
