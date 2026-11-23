import SharedKit
import SwiftUI

/// Follows the authentication phase: signed out stays in the sign-in flow, signed in shows the main interface.
@MainActor
final class AppRootModel: ObservableObject {
  /// nil until the stored session has been read, so a signed-in user never sees the sign-in flow flash.
  @Published private(set) var phase: AuthPhase?
  let signIn: SignInViewModel
  let home: HomeViewModel
  let addLink: AddLinkViewModel
  let shareIntents: ShareIntentCoordinator
  @Published var isAddLinkPresented = false
  private let authenticator: any AccountAuthenticating

  init(authenticator: any AccountAuthenticating, epochMsProvider: @escaping @Sendable () -> Int64) {
    self.authenticator = authenticator
    let stubPlayback = StubPostPlayback()
    home = HomeViewModel(
      library: StubPostLibrary(), queue: StubPlaybackQueue(), playback: stubPlayback,
      quota: stubPlayback)
    let capturer = StubPostCapturer()
    let addLink = AddLinkViewModel(
      capturer: capturer, queue: StubPlaybackQueue(), clipboard: SystemClipboard())
    self.addLink = addLink
    shareIntents = ShareIntentCoordinator(
      store: InMemoryPendingShareIntentStore(), epochMsProvider: epochMsProvider,
      process: { url in await addLink.submit(url: url, origin: .shareHandoff) })
    signIn = SignInViewModel(authenticator: authenticator, epochMsProvider: epochMsProvider)
  }

  func start() async {
    await apply(await authenticator.currentPhase())
    for await next in authenticator.phaseUpdates() { await apply(next) }
  }
}

extension AppRootModel {
  fileprivate func apply(_ next: AuthPhase) async {
    phase = next
    await shareIntents.phaseDidChange(next)
  }
}

struct AppRootView: View {
  @StateObject var model: AppRootModel

  var body: some View {
    Group {
      switch model.phase {
      case .none:
        DSColor.background.ignoresSafeArea()
      case .some(let phase) where phase.isSignedIn:
        HomeView(model: model.home, onAdd: { model.isAddLinkPresented = true })
          .sheet(isPresented: $model.isAddLinkPresented) {
            AddLinkView(model: model.addLink, onClose: { model.isAddLinkPresented = false })
          }
      case .some:
        AuthFlowView(model: model.signIn)
      }
    }
    .task { await model.start() }
  }
}
