import Foundation
import ShareExtensionCore
import SharedKit
import SwiftUI
import UIKit

/// Stateless ShareExtension overlay controller (<= 15 MB RAM, zero WebKit/Vision/SQLite/Keychain).
@MainActor
@objc(ShareExtensionEntrypoint)
public final class ShareExtensionEntrypoint: UIViewController {
  private static let appGroupIdentifier = "group.com.pcr.shared"
  private static let publicKeyFileName = "inbox_public_key.bin"
  private static let inboxFolderName = "Inbox"

  private var hostingController: UIHostingController<ShareOverlayView>?
  private var overlayState: ShareOverlayState = .checking
  private var pendingSharedURL: URL?

  public override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .clear
    let containerURL = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier)
    let isSignedIn = FileSignInMarker(directory: containerURL).isSignedIn()
    let plan = ShareOverlayPolicy.plan(isSignedIn: isSignedIn)
    overlayState = plan.initialState
    mountOverlay(state: overlayState)

    let items = (extensionContext?.inputItems ?? []).compactMap { $0 as? NSExtensionItem }
    Task { @MainActor [weak self] in
      guard let self else { return }
      let sharedURL = await Self.extractFirstSharedURL(from: items)
      self.pendingSharedURL = sharedURL
      guard plan.shouldProcessLink else { return }
      let nextState = await Self.processSignedInShare(url: sharedURL, containerURL: containerURL)
      self.updateOverlay(state: nextState)
    }
  }

  private func mountOverlay(state: ShareOverlayState) {
    let rootView = makeOverlayView(state: state)
    let host = UIHostingController(rootView: rootView)
    host.view.backgroundColor = .clear
    host.view.translatesAutoresizingMaskIntoConstraints = false
    addChild(host)
    view.addSubview(host.view)
    NSLayoutConstraint.activate([
      host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      host.view.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
    ])
    host.didMove(toParent: self)
    hostingController = host
  }

  private func updateOverlay(state: ShareOverlayState) {
    overlayState = state
    hostingController?.rootView = makeOverlayView(state: state)
  }

  private func makeOverlayView(state: ShareOverlayState) -> ShareOverlayView {
    ShareOverlayView(
      state: state,
      onOpenApp: { [weak self] in self?.openMainAppAndDismiss() },
      onDismiss: { [weak self] in self?.dismissExtension() }
    )
  }

  private func openMainAppAndDismiss() {
    let deepLink = Self.makeMainAppURL(pendingURL: pendingSharedURL, state: overlayState)
    guard let deepLink, let extensionContext else {
      dismissExtension()
      return
    }
    extensionContext.open(deepLink) { [weak self] _ in
      Task { @MainActor in self?.dismissExtension() }
    }
  }

  private func dismissExtension() {
    extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
  }

  static func makeMainAppURL(pendingURL: URL?, state: ShareOverlayState) -> URL? {
    var components = URLComponents()
    components.scheme = "pcr"
    components.host = state == .needsSignIn ? "share" : "open"
    if state == .needsSignIn, let pendingURL {
      components.queryItems = [URLQueryItem(name: "url", value: pendingURL.absoluteString)]
    }
    return components.url
  }

  private static func processSignedInShare(url: URL?, containerURL: URL?) async
    -> ShareOverlayState
  {
    guard let url, let containerURL else {
      return ShareOverlayPolicy.state(after: .failed)
    }
    let publicKeyURL = containerURL.appendingPathComponent(Self.publicKeyFileName)
    let inboxDirectory = containerURL.appendingPathComponent(
      Self.inboxFolderName, isDirectory: true)
    let coordinator = ShareExtensionGrabCoordinator(
      publicKeyProvider: FileInboxPublicKeyProvider(publicKeyURL: publicKeyURL),
      inboxDirectory: inboxDirectory
    )
    do {
      let coreOutcome = try await coordinator.processSharedURL(url)
      switch coreOutcome {
      case .deliveredPublicPost:
        return ShareOverlayPolicy.state(after: .accepted)
      case .deliveredDeferredLoginURL:
        return ShareOverlayPolicy.state(after: .needsAuthorization)
      }
    } catch {
      return ShareOverlayPolicy.state(after: .failed)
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
