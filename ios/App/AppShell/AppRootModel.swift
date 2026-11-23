import SharedKit
import SwiftUI

/// Follows the authentication phase: signed out stays in the sign-in flow, signed in shows the main interface.
@MainActor
final class AppRootModel: ObservableObject {
  @Published private(set) var phase: AuthPhase = .signedOut
  let signIn: SignInViewModel
  private let authenticator: any AccountAuthenticating

  init(authenticator: any AccountAuthenticating, clock: @escaping @Sendable () -> Int64) {
    self.authenticator = authenticator
    signIn = SignInViewModel(authenticator: authenticator, clock: clock)
  }

  func start() async {
    phase = await authenticator.currentPhase()
    for await next in authenticator.phaseUpdates() { phase = next }
  }
}

struct AppRootView: View {
  @StateObject var model: AppRootModel

  var body: some View {
    Group {
      if model.phase.isSignedIn {
        DeferredRootPlaceholderView()
      } else {
        AuthFlowView(model: model.signIn)
      }
    }
    .task { await model.start() }
  }
}
